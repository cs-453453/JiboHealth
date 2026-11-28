package org.jibo.healthoverview;

import android.app.Activity;
import android.os.Bundle;
import android.widget.ScrollView;
import android.widget.TextView;

public final class PrivacyActivity extends Activity {
    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        ScrollView scroll = new ScrollView(this);
        scroll.setOnApplyWindowInsetsListener((view, insets) -> {
            var bars = insets.getInsets(android.view.WindowInsets.Type.systemBars());
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return insets;
        });
        TextView text = new TextView(this);
        int margin = Math.round(28 * getResources().getDisplayMetrics().density);
        text.setPadding(margin, margin, margin, margin);
        text.setTextSize(18);
        text.setText("Jibo Health privacy\n\nThe app reads today's steps and resting heart rate only when you tap Sync now. "
            + "It sends the available totals to the private HTTPS bridge you pair with. "
            + "The bridge keeps the latest overview temporarily and Jibo can display or read it aloud.\n\n"
            + "You can revoke access in Android Health Connect settings or disconnect the phone from Jibo.");
        scroll.addView(text);
        setContentView(scroll);
    }
}
