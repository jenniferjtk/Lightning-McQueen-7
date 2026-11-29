package com.lightningmcqueen.driver;

import android.content.Intent;
import android.graphics.Typeface;
import android.widget.Button;
import android.widget.TextView;

import androidx.core.content.ContextCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import androidx.appcompat.app.AppCompatActivity;

/** Header bar and sign-out handling shared by the screens behind login. */
abstract class SignedInActivity extends AppCompatActivity {

    protected void setUpHeader(String title, boolean showBack) {
        SystemBars.fit(this, findViewById(R.id.header));
        TextView headerTitle = findViewById(R.id.header_title);
        headerTitle.setText(title);
        Button back = findViewById(R.id.header_back);
        back.setVisibility(showBack ? Button.VISIBLE : Button.GONE);
        back.setOnClickListener(view -> finish());
        findViewById(R.id.header_log_out).setOnClickListener(view -> logOut(null));
    }

    /** The main screens reachable from the bottom navigation. */
    enum Tab { HOME, SPONSORS, ORDERS, ALERTS, ACCOUNT }

    private Tab currentTab;

    /**
     * Wires the bottom navigation. Home stays at the bottom of the back
     * stack; every other tab replaces the current one, so Back from any tab
     * returns Home instead of walking through every tab visited.
     */
    protected void setUpBottomNav(Tab current) {
        currentTab = current;
        bindTab(R.id.tab_home, Tab.HOME, DashboardActivity.class);
        bindTab(R.id.tab_sponsors, Tab.SPONSORS, SponsorsActivity.class);
        bindTab(R.id.tab_orders, Tab.ORDERS, OrdersActivity.class);
        bindTab(R.id.tab_alerts, Tab.ALERTS, NotificationsActivity.class);
        bindTab(R.id.tab_account, Tab.ACCOUNT, AccountActivity.class);
    }

    private void bindTab(int viewId, Tab tab, Class<?> screen) {
        TextView view = findViewById(viewId);
        boolean selected = tab == currentTab;
        view.setSelected(selected);
        view.setTextColor(selected ? ContextCompat.getColor(this, R.color.amber) : 0xFFB9C2CC);
        view.setTypeface(null, selected ? Typeface.BOLD : Typeface.NORMAL);
        view.setContentDescription(selected ? getString(R.string.tab_selected, view.getText()) : null);
        view.setOnClickListener(clicked -> {
            if (selected) return;
            // Tabs switch in place, without a slide animation.
            Intent intent = new Intent(this, screen).addFlags(Intent.FLAG_ACTIVITY_NO_ANIMATION);
            if (tab == Tab.HOME) intent.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            startActivity(intent);
            if (currentTab != Tab.HOME) finish();
        });
    }

    /** Shows how many unread alerts there are on the Alerts tab. */
    protected void refreshAlertCount() {
        if (findViewById(R.id.tab_alerts) == null) return;
        ApiClient.get().get("/api/driver/notifications", new ApiClient.Callback() {
            @Override
            public void onSuccess(JSONObject body) {
                if (gone()) return;
                JSONArray list = body.optJSONArray("notifications");
                showAlertCount(list == null ? 0 : list.length());
            }

            @Override
            public void onError(ApiError error) {
                // The count is a convenience; screens report their own errors.
            }
        });
    }

    protected void showAlertCount(int unread) {
        TextView alerts = findViewById(R.id.tab_alerts);
        if (alerts == null) return;
        alerts.setText(unread > 0 ? getString(R.string.tab_alerts_count, unread) : getString(R.string.tab_alerts));
        if (alerts.isSelected()) alerts.setContentDescription(getString(R.string.tab_selected, alerts.getText()));
    }

    protected void logOut(String message) {
        ApiClient.get().post("/api/auth/logout", null, LoginActivity.ignoreResult());
        ApiClient.get().clearSession();
        returnToLogin(message);
    }

    /** Sends the driver back to sign in, clearing every screen behind this one. */
    protected void returnToLogin(String message) {
        Intent intent = new Intent(this, LoginActivity.class);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK);
        if (message != null) intent.putExtra(LoginActivity.EXTRA_MESSAGE, message);
        startActivity(intent);
        finish();
    }

    /** True once this screen is closing; responses that arrive late are ignored. */
    protected boolean gone() {
        return isFinishing() || isDestroyed();
    }

    /** Handles a 401 from any call; returns true when it did. */
    protected boolean handledSignedOut(ApiError error) {
        if (!error.isSignedOut()) return false;
        ApiClient.get().clearSession();
        returnToLogin(getString(R.string.session_expired));
        return true;
    }
}
