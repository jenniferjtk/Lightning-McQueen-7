package com.lightningmcqueen.driver;

import android.os.Bundle;
import android.view.LayoutInflater;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.core.content.ContextCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.time.ZoneId;

/** Unread updates from sponsors (approvals, rejections, drops, suspensions, orders). */
public class NotificationsActivity extends SignedInActivity {

    private TextView notice;
    private TextView error;
    private TextView status;
    private Button retry;
    private LinearLayout alerts;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_notifications);
        setUpHeader(getString(R.string.alerts_title), false);
        setUpBottomNav(Tab.ALERTS);
        notice = findViewById(R.id.notice);
        error = findViewById(R.id.error);
        status = findViewById(R.id.status);
        retry = findViewById(R.id.retry);
        alerts = findViewById(R.id.alerts);
        retry.setOnClickListener(view -> load());
    }

    @Override
    protected void onResume() {
        super.onResume();
        load();
    }

    private void load() {
        error.setVisibility(View.GONE);
        retry.setVisibility(View.GONE);
        ApiClient.get().get("/api/driver/notifications", new ApiClient.Callback() {
            @Override
            public void onSuccess(JSONObject body) {
                if (gone()) return;
                render(body.optJSONArray("notifications"));
            }

            @Override
            public void onError(ApiError apiError) {
                if (gone() || handledSignedOut(apiError)) return;
                status.setVisibility(View.GONE);
                error.setText(apiError.message);
                error.setVisibility(View.VISIBLE);
                retry.setVisibility(View.VISIBLE);
            }
        });
    }

    private void render(JSONArray list) {
        alerts.removeAllViews();
        int count = list == null ? 0 : list.length();
        showAlertCount(count);
        if (count == 0) {
            status.setText(R.string.no_alerts);
            status.setVisibility(View.VISIBLE);
            return;
        }
        status.setVisibility(View.GONE);
        ZoneId zone = ZoneId.systemDefault();
        LayoutInflater inflater = LayoutInflater.from(this);
        for (int i = 0; i < count; i++) {
            JSONObject alert = list.optJSONObject(i);
            if (alert == null) continue;
            String type = alert.optString("type");
            String text = Points.notificationText(type, alert.optString("sponsorName"),
                alert.isNull("reason") ? null : alert.optString("reason"));
            View card = inflater.inflate(R.layout.item_notification, alerts, false);
            TextView textView = card.findViewById(R.id.alert_text);
            textView.setText(text);
            if (Points.isWarning(type)) textView.setTextColor(ContextCompat.getColor(this, R.color.negative));
            ((TextView) card.findViewById(R.id.alert_date)).setText(Points.orderDate(alert.optString("createdAt"), zone));
            Button dismiss = card.findViewById(R.id.alert_dismiss);
            dismiss.setContentDescription(getString(R.string.dismiss_described, text));
            dismiss.setOnClickListener(view -> dismiss(alert.optInt("id"), dismiss));
            alerts.addView(card);
        }
    }

    private void dismiss(int notificationId, Button button) {
        button.setEnabled(false);
        error.setVisibility(View.GONE);
        ApiClient.get().patch("/api/driver/notifications/" + notificationId + "/read", null, new ApiClient.Callback() {
            @Override
            public void onSuccess(JSONObject body) {
                if (gone()) return;
                load();
            }

            @Override
            public void onError(ApiError apiError) {
                if (gone() || handledSignedOut(apiError)) return;
                button.setEnabled(true);
                error.setText(apiError.message);
                error.setVisibility(View.VISIBLE);
            }
        });
    }
}
