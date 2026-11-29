package com.lightningmcqueen.driver;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.CookieHandler;
import java.net.CookieManager;
import java.net.CookiePolicy;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Talks to the same Express API the website uses. The login session is the
 * same cookie the browser gets; CookieManager sends it with every request
 * after login, and PersistentCookieStore keeps it across restarts when the
 * driver chose to stay signed in.
 */
public final class ApiClient {

    public interface Callback {
        void onSuccess(JSONObject body);

        void onError(ApiError error);
    }

    private static final ApiClient INSTANCE = new ApiClient();

    private final ExecutorService executor = Executors.newFixedThreadPool(3);
    private final Handler mainThread = new Handler(Looper.getMainLooper());

    private PersistentCookieStore cookies;

    private ApiClient() {
    }

    /** Called once from DriverApp, before any request. */
    static synchronized void init(Context context) {
        if (INSTANCE.cookies != null) return;
        INSTANCE.cookies = new PersistentCookieStore(context.getApplicationContext(), URI.create(BuildConfig.API_BASE_URL));
        CookieHandler.setDefault(new CookieManager(INSTANCE.cookies, CookiePolicy.ACCEPT_ORIGINAL_SERVER));
    }

    public static ApiClient get() {
        return INSTANCE;
    }

    /** True when a sign-in saved on an earlier run may still be valid. */
    boolean hasSavedSession() {
        return cookies != null && cookies.hasSavedCookies();
    }

    boolean remembersSignIn() {
        return cookies == null || cookies.remembers();
    }

    void setRememberSignIn(boolean remember) {
        if (cookies != null) cookies.setRemember(remember);
    }

    public void get(String path, Callback callback) {
        request("GET", path, null, callback);
    }

    public void post(String path, JSONObject body, Callback callback) {
        request("POST", path, body, callback);
    }

    public void put(String path, JSONObject body, Callback callback) {
        request("PUT", path, body, callback);
    }

    public void patch(String path, JSONObject body, Callback callback) {
        request("PATCH", path, body, callback);
    }

    /** Forgets the session cookie, so the next request is signed out. */
    public void clearSession() {
        CookieHandler handler = CookieHandler.getDefault();
        if (handler instanceof CookieManager) ((CookieManager) handler).getCookieStore().removeAll();
    }

    private void request(String method, String path, JSONObject body, Callback callback) {
        executor.execute(() -> {
            HttpURLConnection connection = null;
            try {
                connection = (HttpURLConnection) new URL(BuildConfig.API_BASE_URL + path).openConnection();
                connection.setRequestMethod(method);
                connection.setConnectTimeout(10_000);
                connection.setReadTimeout(20_000);
                connection.setRequestProperty("Accept", "application/json");
                if (body != null) {
                    connection.setDoOutput(true);
                    connection.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                    try (OutputStream out = connection.getOutputStream()) {
                        out.write(body.toString().getBytes(StandardCharsets.UTF_8));
                    }
                }
                int status = connection.getResponseCode();
                InputStream stream = status >= 400 ? connection.getErrorStream() : connection.getInputStream();
                JSONObject json = parseObject(stream == null ? "" : readAll(stream));
                if (status >= 200 && status < 300) {
                    mainThread.post(() -> callback.onSuccess(json));
                } else {
                    ApiError error = ApiError.fromResponse(status, json);
                    mainThread.post(() -> callback.onError(error));
                }
            } catch (IOException exception) {
                mainThread.post(() -> callback.onError(ApiError.network()));
            } finally {
                if (connection != null) connection.disconnect();
            }
        });
    }

    // Error pages (an HTML 404, an empty 204) become an empty object, and a
    // top-level list (GET /api/sponsors, /api/applications) arrives as
    // {"items": [...]}, so callers only ever deal with a JSON object.
    static JSONObject parseObject(String text) {
        String trimmed = text.trim();
        try {
            if (trimmed.startsWith("{")) return new JSONObject(trimmed);
            if (trimmed.startsWith("[")) return new JSONObject().put("items", new JSONArray(trimmed));
            return new JSONObject();
        } catch (JSONException exception) {
            return new JSONObject();
        }
    }

    static String readAll(InputStream stream) throws IOException {
        return new String(readBytes(stream), StandardCharsets.UTF_8);
    }

    static byte[] readBytes(InputStream stream) throws IOException {
        ByteArrayOutputStream buffer = new ByteArrayOutputStream();
        byte[] chunk = new byte[8192];
        int read;
        while ((read = stream.read(chunk)) != -1) buffer.write(chunk, 0, read);
        return buffer.toByteArray();
    }
}
