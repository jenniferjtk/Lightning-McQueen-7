package com.lightningmcqueen.driver;

import android.content.Intent;
import android.os.Bundle;
import android.view.View;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.TextView;

import org.json.JSONException;
import org.json.JSONObject;

/** The driver's profile, shipping address link, password, and notification settings. */
public class AccountActivity extends SignedInActivity {

    private EditText firstName;
    private EditText lastName;
    private EditText email;
    private EditText phone;
    private EditText currentPassword;
    private EditText newPassword;
    private EditText confirmPassword;
    private CheckBox prefPoints;
    private CheckBox prefOrders;
    private CheckBox prefSponsors;
    private Button saveProfile;
    private Button updatePassword;
    private Button saveSettings;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_account);
        setUpHeader(getString(R.string.account_title), false);
        setUpBottomNav(Tab.ACCOUNT);
        firstName = findViewById(R.id.first_name);
        lastName = findViewById(R.id.last_name);
        email = findViewById(R.id.email);
        phone = findViewById(R.id.phone);
        currentPassword = findViewById(R.id.current_password);
        newPassword = findViewById(R.id.new_password);
        confirmPassword = findViewById(R.id.confirm_password);
        prefPoints = findViewById(R.id.pref_points);
        prefOrders = findViewById(R.id.pref_orders);
        prefSponsors = findViewById(R.id.pref_sponsors);
        saveProfile = findViewById(R.id.save_profile);
        updatePassword = findViewById(R.id.update_password);
        saveSettings = findViewById(R.id.save_settings);

        saveProfile.setOnClickListener(view -> saveProfile());
        updatePassword.setOnClickListener(view -> changePassword());
        saveSettings.setOnClickListener(view -> saveSettings());
        findViewById(R.id.open_address).setOnClickListener(view -> startActivity(new Intent(this, AddressActivity.class)));
        findViewById(R.id.account_log_out).setOnClickListener(view -> logOut(null));

        saveProfile.setEnabled(false);
        saveSettings.setEnabled(false);
        loadProfile();
        loadSettings();
    }

    @Override
    protected void onResume() {
        super.onResume();
        refreshAlertCount();
    }

    private void loadProfile() {
        ApiClient.get().get("/api/account", new ApiClient.Callback() {
            @Override
            public void onSuccess(JSONObject body) {
                if (gone()) return;
                JSONObject account = body.optJSONObject("account");
                if (account != null) {
                    firstName.setText(account.optString("firstName"));
                    lastName.setText(account.optString("lastName"));
                    email.setText(account.optString("email"));
                    phone.setText(account.isNull("phone") ? "" : account.optString("phone"));
                }
                saveProfile.setEnabled(true);
            }

            @Override
            public void onError(ApiError apiError) {
                if (gone() || handledSignedOut(apiError)) return;
                show(R.id.profile_error, apiError.message);
                saveProfile.setEnabled(true);
            }
        });
    }

    private void saveProfile() {
        hide(R.id.profile_notice, R.id.profile_error);
        if (text(firstName).isEmpty() || text(lastName).isEmpty() || text(email).isEmpty()) {
            show(R.id.profile_error, getString(R.string.profile_required));
            return;
        }
        JSONObject body = json("firstName", text(firstName), "lastName", text(lastName), "email", text(email), "phone", text(phone));
        saveProfile.setEnabled(false);
        ApiClient.get().put("/api/account", body, new ApiClient.Callback() {
            @Override
            public void onSuccess(JSONObject response) {
                if (gone()) return;
                saveProfile.setEnabled(true);
                show(R.id.profile_notice, getString(R.string.profile_saved));
            }

            @Override
            public void onError(ApiError apiError) {
                if (gone() || handledSignedOut(apiError)) return;
                saveProfile.setEnabled(true);
                show(R.id.profile_error, apiError.message);
            }
        });
    }

    private void changePassword() {
        hide(R.id.password_notice, R.id.password_error);
        String current = currentPassword.getText().toString();
        String next = newPassword.getText().toString();
        if (current.isEmpty() || next.isEmpty()) {
            show(R.id.password_error, getString(R.string.password_fields_required));
            return;
        }
        if (!next.equals(confirmPassword.getText().toString())) {
            show(R.id.password_error, getString(R.string.passwords_dont_match));
            return;
        }
        updatePassword.setEnabled(false);
        ApiClient.get().post("/api/auth/change-password", json("currentPassword", current, "newPassword", next), new ApiClient.Callback() {
            @Override
            public void onSuccess(JSONObject response) {
                if (gone()) return;
                updatePassword.setEnabled(true);
                currentPassword.setText("");
                newPassword.setText("");
                confirmPassword.setText("");
                show(R.id.password_notice, getString(R.string.password_changed));
            }

            @Override
            public void onError(ApiError apiError) {
                if (gone() || handledSignedOut(apiError)) return;
                updatePassword.setEnabled(true);
                show(R.id.password_error, apiError.message);
            }
        });
    }

    private void loadSettings() {
        ApiClient.get().get("/api/driver/notification-preferences", new ApiClient.Callback() {
            @Override
            public void onSuccess(JSONObject body) {
                if (gone()) return;
                JSONObject preferences = body.optJSONObject("preferences");
                if (preferences != null) {
                    prefPoints.setChecked(preferences.optBoolean("pointAlerts", true));
                    prefOrders.setChecked(preferences.optBoolean("orderAlerts", true));
                    prefSponsors.setChecked(preferences.optBoolean("sponsorAlerts", true));
                }
                saveSettings.setEnabled(true);
            }

            @Override
            public void onError(ApiError apiError) {
                if (gone() || handledSignedOut(apiError)) return;
                show(R.id.settings_error, apiError.message);
            }
        });
    }

    private void saveSettings() {
        hide(R.id.settings_notice, R.id.settings_error);
        JSONObject body = new JSONObject();
        try {
            body.put("pointAlerts", prefPoints.isChecked());
            body.put("orderAlerts", prefOrders.isChecked());
            body.put("sponsorAlerts", prefSponsors.isChecked());
        } catch (JSONException impossible) {
            throw new IllegalStateException(impossible);
        }
        saveSettings.setEnabled(false);
        ApiClient.get().put("/api/driver/notification-preferences", body, new ApiClient.Callback() {
            @Override
            public void onSuccess(JSONObject response) {
                if (gone()) return;
                saveSettings.setEnabled(true);
                show(R.id.settings_notice, getString(R.string.settings_saved));
            }

            @Override
            public void onError(ApiError apiError) {
                if (gone() || handledSignedOut(apiError)) return;
                saveSettings.setEnabled(true);
                show(R.id.settings_error, apiError.message);
            }
        });
    }

    private static String text(EditText field) {
        return field.getText().toString().trim();
    }

    private static JSONObject json(String... keysAndValues) {
        JSONObject body = new JSONObject();
        try {
            for (int i = 0; i < keysAndValues.length; i += 2) body.put(keysAndValues[i], keysAndValues[i + 1]);
        } catch (JSONException impossible) {
            throw new IllegalStateException(impossible);
        }
        return body;
    }

    private void show(int viewId, String message) {
        TextView view = findViewById(viewId);
        view.setText(message);
        view.setVisibility(View.VISIBLE);
    }

    private void hide(int... viewIds) {
        for (int id : viewIds) findViewById(id).setVisibility(View.GONE);
    }
}
