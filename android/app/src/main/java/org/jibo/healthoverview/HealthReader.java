package org.jibo.healthoverview;

import android.content.Context;
import android.content.pm.PackageManager;
import android.health.connect.AggregateRecordsRequest;
import android.health.connect.HealthConnectException;
import android.health.connect.HealthConnectManager;
import android.health.connect.ReadRecordsRequestUsingFilters;
import android.health.connect.TimeInstantRangeFilter;
import android.health.connect.datatypes.RestingHeartRateRecord;
import android.health.connect.datatypes.StepsRecord;
import android.os.OutcomeReceiver;
import java.time.Instant;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.json.JSONObject;

final class HealthReader {
    static final String STEPS = "android.permission.health.READ_STEPS";
    static final String RESTING = "android.permission.health.READ_RESTING_HEART_RATE";

    static List<String> missing(Context context) {
        List<String> needed = new ArrayList<>();
        for (String permission : List.of(STEPS, RESTING)) {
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
        CompletableFuture<android.health.connect.AggregateRecordsResponse<Long>> steps = null;
        CompletableFuture<android.health.connect.ReadRecordsResponse<RestingHeartRateRecord>> heart = null;
        if (!missing.contains(STEPS)) {
            steps = new CompletableFuture<>();
            manager.aggregate(new AggregateRecordsRequest.Builder<Long>(range)
                .addAggregationType(StepsRecord.STEPS_COUNT_TOTAL).build(), Runnable::run, receiver(steps));
        }
        if (!missing.contains(RESTING)) {
            heart = new CompletableFuture<>();
            manager.readRecords(new ReadRecordsRequestUsingFilters.Builder<>(RestingHeartRateRecord.class)
                .setTimeRangeFilter(range).setAscending(false).setPageSize(1).build(), Runnable::run, receiver(heart));
        }
        if (steps != null) {
            Long total = steps.get(8, TimeUnit.SECONDS).get(StepsRecord.STEPS_COUNT_TOTAL);
            if (total != null) overview.put("steps", total);
        }
        if (heart != null) {
            var records = heart.get(8, TimeUnit.SECONDS).getRecords();
            if (!records.isEmpty()) overview.put("restingHeartRate", records.get(0).getBeatsPerMinute());
        }
        return overview;
    }

    private HealthReader() {}
}
