package org.jibo.healthoverview;

import android.content.Context;
import android.content.pm.PackageManager;
import android.health.connect.AggregateRecordsRequest;
import android.health.connect.HealthConnectException;
import android.health.connect.HealthConnectManager;
import android.health.connect.ReadRecordsRequestUsingFilters;
import android.health.connect.TimeInstantRangeFilter;
import android.health.connect.datatypes.AggregationType;
import android.health.connect.datatypes.DistanceRecord;
import android.health.connect.datatypes.ActiveCaloriesBurnedRecord;
import android.health.connect.datatypes.ExerciseSessionRecord;
import android.health.connect.datatypes.SleepSessionRecord;
import android.health.connect.datatypes.HydrationRecord;
import android.health.connect.datatypes.WeightRecord;
import android.health.connect.datatypes.RestingHeartRateRecord;
import android.health.connect.datatypes.StepsRecord;
import android.os.OutcomeReceiver;
import java.time.Instant;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.ToDoubleFunction;
import org.json.JSONObject;

final class HealthReader {
    static final String STEPS = "android.permission.health.READ_STEPS";
    static final String RESTING = "android.permission.health.READ_RESTING_HEART_RATE";

    private static final String DISTANCE = "android.permission.health.READ_DISTANCE";
    private static final String ACTIVE_CALORIES_BURNED = "android.permission.health.READ_ACTIVE_CALORIES_BURNED";
    private static final String EXERCISE = "android.permission.health.READ_EXERCISE";
    private static final String SLEEP = "android.permission.health.READ_SLEEP";
    private static final String HYDRATION = "android.permission.health.READ_HYDRATION";
    private static final String WEIGHT = "android.permission.health.READ_WEIGHT";
    static final List<String> PERMISSIONS = List.of(STEPS, RESTING, DISTANCE, ACTIVE_CALORIES_BURNED, EXERCISE, SLEEP, HYDRATION, WEIGHT);

    static List<String> missing(Context context) {
        List<String> needed = new ArrayList<>();
        for (String permission : PERMISSIONS) {
            if (context.checkSelfPermission(permission) != PackageManager.PERMISSION_GRANTED) {
                needed.add(permission);
            }
        }
        return needed;
    }

    private static <T> OutcomeReceiver<T, HealthConnectException> receiver(CompletableFuture<T> result) {
        return new OutcomeReceiver<>() {
            @Override public void onResult(T value) { result.complete(value); }
            @Override public void onError(HealthConnectException error) { result.completeExceptionally(error); }
        };
    }

    private static <T> CompletableFuture<Metric> aggregate(HealthConnectManager manager,
            TimeInstantRangeFilter range, AggregationType<T> type, String key, ToDoubleFunction<T> convert) {
        var result = new CompletableFuture<android.health.connect.AggregateRecordsResponse<T>>();
        manager.aggregate(new AggregateRecordsRequest.Builder<T>(range).addAggregationType(type).build(),
            Runnable::run, receiver(result));
        return result.handle((response, error) -> {
            if (error != null) return null;
            T value = response.get(type);
            return value == null ? null : new Metric(key, convert.applyAsDouble(value));
        });
    }

    private record Metric(String key, double value) {}

    static JSONObject read(Context context) throws Exception {
        HealthConnectManager manager = context.getSystemService(HealthConnectManager.class);
        if (manager == null) throw new IllegalStateException("Health Connect is not available");
        List<String> missing = missing(context);
        Instant end = Instant.now();
        ZoneId zone = ZoneId.systemDefault();
        var date = end.atZone(zone).toLocalDate();
        Instant start = date.atStartOfDay(zone).toInstant();
        JSONObject overview = new JSONObject().put("day", date.toString());
        if (!end.isAfter(start)) return overview;
        var range = new TimeInstantRangeFilter.Builder().setStartTime(start).setEndTime(end).build();
        var metrics = new ArrayList<CompletableFuture<Metric>>();
        if (!missing.contains(STEPS)) {
            metrics.add(aggregate(manager, range, StepsRecord.STEPS_COUNT_TOTAL, "steps", Long::doubleValue));
        }
        if (!missing.contains(DISTANCE)) {
            metrics.add(aggregate(manager, range, DistanceRecord.DISTANCE_TOTAL, "distanceKm",
                value -> value.getInMeters() / 1000.0));
        }
        if (!missing.contains(ACTIVE_CALORIES_BURNED)) {
            metrics.add(aggregate(manager, range, ActiveCaloriesBurnedRecord.ACTIVE_CALORIES_TOTAL, "activeCalories",
                value -> value.getInCalories() / 1000.0));
        }
        if (!missing.contains(EXERCISE)) {
            metrics.add(aggregate(manager, range, ExerciseSessionRecord.EXERCISE_DURATION_TOTAL, "exerciseMinutes",
                value -> value / 60000.0));
        }
        if (!missing.contains(SLEEP)) {
            metrics.add(aggregate(manager, range, SleepSessionRecord.SLEEP_DURATION_TOTAL, "sleepMinutes",
                value -> value / 60000.0));
        }
        if (!missing.contains(HYDRATION)) {
            metrics.add(aggregate(manager, range, HydrationRecord.VOLUME_TOTAL, "waterLiters",
                value -> value.getInLiters()));
        }
        if (!missing.contains(WEIGHT)) {
            metrics.add(aggregate(manager, range, WeightRecord.WEIGHT_AVG, "weightKg",
                value -> value.getInGrams() / 1000.0));
        }
        if (!missing.contains(RESTING)) {
            var heart = new CompletableFuture<android.health.connect.ReadRecordsResponse<RestingHeartRateRecord>>();
            manager.readRecords(new ReadRecordsRequestUsingFilters.Builder<>(RestingHeartRateRecord.class)
                .setTimeRangeFilter(range).setAscending(false).setPageSize(1).build(), Runnable::run, receiver(heart));
            metrics.add(heart.handle((response, error) -> {
                if (error != null || response.getRecords().isEmpty()) return null;
                return new Metric("restingHeartRate", response.getRecords().get(0).getBeatsPerMinute());
            }));
        }
        try {
            CompletableFuture.allOf(metrics.toArray(new CompletableFuture<?>[0])).get(8, TimeUnit.SECONDS);
        } catch (java.util.concurrent.TimeoutException ignored) {
            // Keep the records that arrived within the sync deadline.
        }
        for (var future : metrics) {
            Metric metric = future.getNow(null);
            if (metric != null && Double.isFinite(metric.value())) overview.put(metric.key(), metric.value());
        }
        return overview;
    }

    private HealthReader() {}
}
