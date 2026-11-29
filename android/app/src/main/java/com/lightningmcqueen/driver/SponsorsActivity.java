package com.lightningmcqueen.driver;

import android.content.Intent;
import android.os.Bundle;
import android.view.LayoutInflater;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.appcompat.app.AlertDialog;
import androidx.core.content.ContextCompat;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.HashMap;
import java.util.Map;

/** Every sponsor, the driver's application status with each, and apply/withdraw. */
public class SponsorsActivity extends SignedInActivity {

    private TextView notice;
    private TextView error;
    private TextView status;
    private Button retry;
    private LinearLayout sponsorList;
    private boolean busy;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_sponsors);
        setUpHeader(getString(R.string.sponsors_title), false);
        setUpBottomNav(Tab.SPONSORS);
        notice = findViewById(R.id.notice);
        error = findViewById(R.id.error);
        status = findViewById(R.id.status);
        retry = findViewById(R.id.retry);
        sponsorList = findViewById(R.id.sponsor_list);
        retry.setOnClickListener(view -> load());
    }

    @Override
    protected void onResume() {
        super.onResume();
        load();
        refreshAlertCount();
    }

    // Sponsors and the driver's applications load together, then render once.
    private void load() {
        error.setVisibility(View.GONE);
        retry.setVisibility(View.GONE);
        ApiClient.get().get("/api/sponsors", new ApiClient.Callback() {
            @Override
            public void onSuccess(JSONObject sponsors) {
                if (gone()) return;
                ApiClient.get().get("/api/applications", new ApiClient.Callback() {
                    @Override
                    public void onSuccess(JSONObject applications) {
                        if (gone()) return;
                        render(sponsors.optJSONArray("items"), applications.optJSONArray("items"));
                    }

                    @Override
                    public void onError(ApiError apiError) {
                        showLoadError(apiError);
                    }
                });
            }

            @Override
            public void onError(ApiError apiError) {
                showLoadError(apiError);
            }
        });
    }

    private void showLoadError(ApiError apiError) {
        if (gone() || handledSignedOut(apiError)) return;
        status.setVisibility(View.GONE);
        error.setText(apiError.message);
        error.setVisibility(View.VISIBLE);
        retry.setVisibility(View.VISIBLE);
    }

    private void render(JSONArray sponsors, JSONArray applications) {
        // Applications come newest first, so the first one per sponsor is current.
        Map<Integer, JSONObject> latest = new HashMap<>();
        for (int i = 0; applications != null && i < applications.length(); i++) {
            JSONObject application = applications.optJSONObject(i);
            if (application != null) latest.putIfAbsent(application.optInt("sponsor_id"), application);
        }

        sponsorList.removeAllViews();
        if (sponsors == null || sponsors.length() == 0) {
            status.setText(R.string.no_sponsor_orgs);
            status.setVisibility(View.VISIBLE);
            return;
        }
        status.setVisibility(View.GONE);
        LayoutInflater inflater = LayoutInflater.from(this);
        for (int i = 0; i < sponsors.length(); i++) {
            JSONObject sponsor = sponsors.optJSONObject(i);
            if (sponsor == null) continue;
            int sponsorId = sponsor.optInt("sponsor_id");
            String name = sponsor.optString("name");
            JSONObject application = latest.get(sponsorId);
            String state = application == null ? "" : application.optString("status");

            View card = inflater.inflate(R.layout.item_sponsor, sponsorList, false);
            ((TextView) card.findViewById(R.id.sponsor_name)).setText(name);
            TextView description = card.findViewById(R.id.sponsor_description);
            String about = sponsor.isNull("description") ? "" : sponsor.optString("description").trim();
            description.setText(about);
            description.setVisibility(about.isEmpty() ? View.GONE : View.VISIBLE);
            ((TextView) card.findViewById(R.id.sponsor_value)).setText(Points.pointValue(sponsor.optDouble("point_conversion_rate", 0)));

            TextView statusView = card.findViewById(R.id.sponsor_status);
            String label = Points.applicationLabel(state);
            if (!label.isEmpty()) {
                statusView.setText(label);
                statusView.setTextColor(ContextCompat.getColor(this,
                    "approved".equals(state) ? R.color.positive : "rejected".equals(state) ? R.color.negative : R.color.slate));
                statusView.setVisibility(View.VISIBLE);
            }

            Button action = card.findViewById(R.id.sponsor_action);
            if ("approved".equals(state)) {
                action.setText(R.string.open_catalog);
                action.setOnClickListener(view -> {
                    Intent intent = new Intent(this, CatalogActivity.class);
                    intent.putExtra(CatalogActivity.EXTRA_SPONSOR_ID, sponsorId);
                    intent.putExtra(CatalogActivity.EXTRA_SPONSOR_NAME, name);
                    startActivity(intent);
                });
            } else if ("pending".equals(state)) {
                action.setText(R.string.withdraw);
                action.setContentDescription(getString(R.string.withdraw_described, name));
                action.setOnClickListener(view -> confirmWithdraw(application.optInt("application_id"), name));
            } else {
                action.setText(state.isEmpty() ? R.string.apply : R.string.apply_again);
                action.setContentDescription(getString(R.string.apply_described, name));
                action.setOnClickListener(view -> apply(sponsorId, name));
            }
            sponsorList.addView(card);
        }
    }

    private void apply(int sponsorId, String name) {
        if (busy) return;
        JSONObject body = new JSONObject();
        try {
            body.put("sponsorId", sponsorId);
        } catch (JSONException impossible) {
            throw new IllegalStateException(impossible);
        }
        run(() -> ApiClient.get().post("/api/applications", body, result(getString(R.string.applied, name))));
    }

    private void confirmWithdraw(int applicationId, String name) {
        new AlertDialog.Builder(this)
            .setTitle(R.string.withdraw_title)
            .setMessage(getString(R.string.withdraw_message, name))
            .setPositiveButton(R.string.withdraw, (dialog, which) -> run(() ->
                ApiClient.get().patch("/api/applications/" + applicationId + "/withdraw", null, result(getString(R.string.withdrawn, name)))))
            .setNegativeButton(R.string.keep_application, null)
            .show();
    }

    private void run(Runnable request) {
        busy = true;
        notice.setVisibility(View.GONE);
        error.setVisibility(View.GONE);
        request.run();
    }

    private ApiClient.Callback result(String successMessage) {
        return new ApiClient.Callback() {
            @Override
            public void onSuccess(JSONObject body) {
                busy = false;
                if (gone()) return;
                notice.setText(successMessage);
                notice.setVisibility(View.VISIBLE);
                load();
            }

            @Override
            public void onError(ApiError apiError) {
                busy = false;
                if (gone() || handledSignedOut(apiError)) return;
                error.setText(apiError.message);
                error.setVisibility(View.VISIBLE);
                load();
            }
        };
    }
}
