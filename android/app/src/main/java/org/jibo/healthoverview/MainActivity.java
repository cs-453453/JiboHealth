package org.jibo.healthoverview;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.health.connect.HealthConnectManager;
import android.net.Uri;
import android.os.Bundle;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import java.time.LocalDate;
import java.util.concurrent.Executors;
import java.util.concurrent.ExecutorService;
import org.json.JSONObject;
import com.google.zxing.client.android.Intents;
import com.journeyapps.barcodescanner.ScanOptions;

public final class MainActivity extends Activity {
    private static final int REQUEST_HEALTH = 11;
    private static final int REQUEST_QR = 12;
    private static final int BG = Color.rgb(242, 250, 244);
    private static final int INK = Color.rgb(15, 41, 29);
    private static final int MUTED = Color.rgb(53, 81, 69);
    private static final int GREEN = Color.rgb(23, 98, 67);

    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private SharedPreferences connection;
    private String pendingOrigin;
    private String pendingCode;
    private String pendingPin;
    private boolean busy;
    private boolean openedPermissions;
    private TextView status;
    private TextView detail;
    private Button pair;
    private Button scan;
    private Button cancelPair;
    private Button allow;
    private Button sync;

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        connection = getSharedPreferences("jibo_connection", MODE_PRIVATE);
        ScrollView screen = new ScrollView(this);
        screen.setFillViewport(true);
        screen.setBackgroundColor(BG);
        screen.setOnApplyWindowInsetsListener((view, insets) -> {
            var bars = insets.getInsets(android.view.WindowInsets.Type.systemBars());
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return insets;
        });

        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setPadding(dp(28), dp(38), dp(28), dp(28));
        screen.addView(content);
        TextView title = label("Jibo Health", 38, INK);
        title.setTypeface(null, Typeface.BOLD);
        content.addView(title);
        content.addView(label("Health Connect", 18, GREEN));
        status = label("", 23, INK);
        status.setTypeface(null, Typeface.BOLD);
        status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        status.setPadding(0, dp(38), 0, dp(10));
        content.addView(status);
        detail = label("", 17, MUTED);
        detail.setPadding(0, 0, 0, dp(23));
        content.addView(detail);

        scan = action("Scan Jibo QR code", true);
        scan.setOnClickListener(view -> startActivityForResult(new ScanOptions()
            .setDesiredBarcodeFormats(ScanOptions.QR_CODE)
            .setPrompt("Scan the QR code on Jibo")
            .setOrientationLocked(false)
            .setBeepEnabled(false)
            .createScanIntent(this), REQUEST_QR));
        content.addView(scan);
        pair = action("Link this phone", true);
        pair.setOnClickListener(view -> pairPhone());
        content.addView(pair);
        cancelPair = action("Cancel", false);
        cancelPair.setOnClickListener(view -> {
            pendingOrigin = null;
            pendingCode = null;
            discardCandidate();
            showOverview();
        });
        content.addView(cancelPair);
        allow = action("Allow Health Connect access", false);
        allow.setOnClickListener(view -> requestHealthAccess());
        content.addView(allow);
        sync = action("Sync now", true);
        sync.setOnClickListener(view -> sync());
        content.addView(sync);
        Button privacy = action("Privacy", false);
        privacy.setOnClickListener(view -> startActivity(new Intent(this, PrivacyActivity.class)));
        content.addView(privacy);
        setContentView(screen);

        if (!receiveLink(getIntent())) showOverview();
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        receiveLink(intent);
    }

    @Override protected void onResume() {
        super.onResume();
        if (connection == null) return;
        if (openedPermissions) {
            openedPermissions = false;
            showOverview();
        } else {
            updateButtons();
        }
    }

    @Override protected void onDestroy() {
        worker.shutdownNow();
        super.onDestroy();
    }

    private boolean receiveLink(Intent intent) {
        if (!Intent.ACTION_VIEW.equals(intent.getAction()) || intent.getData() == null) return false;
        return receiveLink(intent.getData());
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQUEST_QR || resultCode != RESULT_OK || data == null) return;
        String result = data.getStringExtra(Intents.Scan.RESULT);
        if (result != null) receiveLink(Uri.parse(result));
    }

    private boolean receiveLink(Uri link) {
        if (busy) return true;
        try {
            if (!"jibohealth".equals(link.getScheme()) || !"pair".equals(link.getHost())) {
                throw new IllegalArgumentException();
            }
            String code = link.getQueryParameter("code");
            String origin = link.getQueryParameter("origin");
            String pin = link.getQueryParameter("pin");
            if (code == null || !code.matches("[0-9a-f]{32}") || origin == null || pin == null || !pin.matches("[0-9a-f]{64}")) throw new IllegalArgumentException();
            pendingOrigin = Bridge.origin(origin);
            pendingCode = code;
            pendingPin = pin;
            discardCandidate();
            show("Link this phone?", "Check that " + pendingOrigin.substring("https://".length()) + " is the address of your Jibo.");
        } catch (Exception error) {
            pendingOrigin = null;
            pendingCode = null;
            show("Pairing link is invalid", "Tap Pair phone on Jibo and scan a new code.");
        }
        return true;
    }

    private void pairPhone() {
        String code = pendingCode;
        String scannedOrigin = pendingOrigin;
        String scannedPin = pendingPin;
        if (busy || (code == null && !hasCandidate())) return;
        busy = true;
        show("Linking phone…", "");
        worker.execute(() -> {
            try {
                String origin = connection.getString("candidate_origin", scannedOrigin);
                String pin = connection.getString("candidate_pin", scannedPin);
                String token = hasCandidate() ? connection.getString("candidate_token", null) : null;
                if (token == null) {
                    token = Bridge.claim(origin, pin, code).getString("token");
                    if (!token.matches("[0-9a-f]{64}") ||
                        !connection.edit().putString("candidate_origin", origin).putString("candidate_pin", pin).putString("candidate_token", token).commit()) {
                        throw new IllegalStateException();
                    }
                }
                if (!Bridge.confirm(origin, pin, token).getBoolean("linked")) {
                    throw new IllegalStateException();
                }
                if (!connection.edit().putString("origin", origin).putString("pin", pin).putString("token", token)
                    .remove("candidate_origin").remove("candidate_pin").remove("candidate_token").commit()) {
                    throw new IllegalStateException();
                }
                onMain(() -> {
                    pendingCode = null;
                    pendingOrigin = null;
                    showOverview();
                });
            } catch (Exception error) {
                onMain(() -> {
                    if (error instanceof Bridge.Rejected rejected && rejected.status == 410) {
                        pendingCode = null;
                        pendingOrigin = null;
                        discardCandidate();
                        show("Pairing code expired", "Tap Pair phone on Jibo to create a new code.");
                    } else if (error instanceof javax.net.ssl.SSLException) {
                        show("Couldn’t verify Jibo’s secure connection", "Open Health Overview and scan a fresh QR code.");
                    } else if (error instanceof Bridge.Rejected rejected) {
                        show("Jibo rejected the pairing request", "HTTP " + rejected.status + ". Try a fresh QR code.");
                    } else if (error instanceof org.json.JSONException) {
                        show("Jibo returned an invalid pairing reply", "Try a fresh QR code.");
                    } else {
                        show("Couldn’t link your phone", "Keep Health Overview open on Jibo and check that both devices are on the same Wi-Fi.");
                    }
                });
            }
        });
    }

    private boolean hasCandidate() { return connection.contains("candidate_token") && connection.contains("candidate_pin"); }

    private void discardCandidate() {
        if (hasCandidate()) connection.edit().remove("candidate_origin").remove("candidate_pin").remove("candidate_token").apply();
    }

    private void requestHealthAccess() {
        var permissions = HealthReader.missing(this);
        if (!permissions.isEmpty() && !connection.getBoolean("health_prompted", false)) {
            connection.edit().putBoolean("health_prompted", true).apply();
            requestPermissions(permissions.toArray(String[]::new), REQUEST_HEALTH);
            return;
        }

        try {
            startActivity(new Intent(HealthConnectManager.ACTION_MANAGE_HEALTH_PERMISSIONS)
                .putExtra(Intent.EXTRA_PACKAGE_NAME, getPackageName()));
            openedPermissions = true;
        } catch (ActivityNotFoundException error) {
            show("Health Connect settings are unavailable", "Open Health Connect from Android Settings to review access.");
        }
    }

    @Override public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(request, permissions, results);
        if (request == REQUEST_HEALTH) showOverview();
    }

    private void sync() {
        if (busy || !linked()) return;
        String origin = connection.getString("origin", "");
        String token = connection.getString("token", "");
        String pin = connection.getString("pin", "");
        busy = true;
        show("Syncing today’s overview…", "");
        worker.execute(() -> {
            try {
                JSONObject data = HealthReader.read(this);
                if (data.length() == 1) {
                    onMain(() -> show("No health data for today", "Check that Health Connect has records from your phone or wearable."));
                    return;
                }
                if (!LocalDate.now().toString().equals(data.getString("day"))) {
                    onMain(() -> show("A new day has started", "Tap Sync now to send today’s overview."));
                    return;
                }
                Bridge.sync(origin, pin, token, data);
                onMain(() -> show("Overview sent", "Open Health Overview on Jibo to see it."));
            } catch (Exception error) {
                if (error instanceof Bridge.Rejected rejected && rejected.status == 401) {
                    connection.edit().remove("origin").remove("pin").remove("token").commit();
                    onMain(() -> show("Phone is no longer linked", "Tap Pair phone on Jibo and scan a new code."));
                } else {
                    onMain(() -> show("Couldn’t sync your overview", "Check Health Connect access and keep Health Overview open on Jibo."));
                }
            }
        });
    }

    private void onMain(Runnable action) {
        runOnUiThread(() -> {
            if (isDestroyed()) return;
            busy = false;
            action.run();
        });
    }

    private boolean linked() { return connection.contains("token") && connection.contains("origin") && connection.contains("pin"); }

    private void showOverview() {
        if (hasCandidate()) {
            show("Finish linking this phone", "Confirm the link to your Jibo.");
        } else if (!linked()) {
            show("Pair with Jibo", "Open Health Overview on Jibo, tap Pair phone, then scan the code here.");
        } else if (HealthReader.missing(this).size() == HealthReader.PERMISSIONS.size()) {
            show("Phone linked", "Allow at least one Health Connect permission to send an overview.");
        } else {
            show("Phone linked", "Sync when you want Jibo to show today’s overview.");
        }
    }

    private void show(String heading, String body) {
        status.setText(heading);
        detail.setText(body);
        updateButtons();
    }

    private void updateButtons() {
        boolean pairing = pendingCode != null || hasCandidate();
        int missing = HealthReader.missing(this).size();
        pair.setVisibility(pairing ? View.VISIBLE : View.GONE);
        pair.setText(hasCandidate() ? "Finish linking" : "Link this phone");
        pair.setEnabled(!busy);
        scan.setVisibility(pairing ? View.GONE : View.VISIBLE);
        scan.setEnabled(!busy);
        cancelPair.setVisibility(pairing ? View.VISIBLE : View.GONE);
        cancelPair.setEnabled(!busy);
        allow.setVisibility(!pairing && linked() ? View.VISIBLE : View.GONE);
        allow.setText(connection.getBoolean("health_prompted", false) || missing == 0
            ? "Manage Health Connect access" : "Allow Health Connect access");
        allow.setEnabled(!busy);
        sync.setVisibility(!pairing && linked() ? View.VISIBLE : View.GONE);
        sync.setEnabled(!busy && missing < HealthReader.PERMISSIONS.size());
    }

    private TextView label(String text, int size, int color) {
        TextView view = new TextView(this);
        view.setText(text);
        view.setTextSize(size);
        view.setTextColor(color);
        return view;
    }

    private Button action(String title, boolean primary) {
        Button button = new Button(this);
        button.setText(title);
        button.setAllCaps(false);
        button.setTextSize(16);
        button.setTextColor(primary ? Color.WHITE : GREEN);
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(primary ? GREEN : Color.rgb(222, 241, 229));
        shape.setCornerRadius(dp(14));
        button.setBackground(shape);
        LinearLayout.LayoutParams layout = new LinearLayout.LayoutParams(-1, dp(54));
        layout.bottomMargin = dp(12);
        button.setLayoutParams(layout);
        return button;
    }

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }

}
