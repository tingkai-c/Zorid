package dev.klac.mobile;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.IOException;
import java.security.GeneralSecurityException;
import java.security.ProviderException;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;
import okhttp3.CookieJar;
import okhttp3.HttpUrl;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;
import org.json.JSONException;
import org.json.JSONObject;

@CapacitorPlugin(name = "ZoridNativeAuth")
public final class NativeAuthPlugin extends Plugin {
    private static final Pattern USER_CODE = Pattern.compile("[A-Za-z0-9-]{1,191}");
    private static final Pattern SESSION_TOKEN = Pattern.compile("[!-~]{1,4096}");
    private static final int MAX_JWT_RESPONSE_BYTES = 8192;
    private static final RequestBody EMPTY_JSON = RequestBody.create(
        "{}", MediaType.get("application/json")
    );

    // Capacitor's URLConnection cookie handler is shared with the WebView.
    private final OkHttpClient http = new OkHttpClient.Builder()
        .cookieJar(CookieJar.NO_COOKIES)
        .followRedirects(false)
        .followSslRedirects(false)
        .callTimeout(5, TimeUnit.SECONDS)
        .build();

    @PluginMethod
    public void openVerification(PluginCall call) {
        String code = call.getString("userCode");
        if (code == null || !USER_CODE.matcher(code).matches()) {
            call.reject("Invalid verification code", "auth_error");
            return;
        }
        withTrustedOrigin(call, origin -> {
            HttpUrl verification = origin.newBuilder()
                .addPathSegment("device")
                .addQueryParameter("user_code", code)
                .build();
            getBridge().executeOnMainThread(() -> {
                Intent browser = new Intent(Intent.ACTION_VIEW, Uri.parse(verification.toString()));
                browser.addCategory(Intent.CATEGORY_BROWSABLE);
                try {
                    getActivity().startActivity(browser);
                    call.resolve();
                } catch (ActivityNotFoundException | SecurityException error) {
                    call.reject("No browser is available", "auth_error");
                }
            });
        });
    }

    @PluginMethod
    public void saveSession(PluginCall call) {
        String token = call.getString("token");
        if (token == null || !SESSION_TOKEN.matcher(token).matches()) {
            call.reject("Invalid native session", "auth_error");
            return;
        }
        withTrustedOrigin(call, origin -> {
            try {
                sessionStore(origin).save(token);
                call.resolve();
            } catch (GeneralSecurityException | IOException | ProviderException error) {
                call.reject("Unable to store native session", "secure_storage_unavailable");
            }
        });
    }

    @PluginMethod
    public void getJWT(PluginCall call) {
        withTrustedOrigin(call, origin -> {
            NativeSessionStore store = sessionStore(origin);
            String session = store.read();
            if (session == null) {
                rejectSignedOut(call);
                return;
            }
            try (Response response = http.newCall(authRequest(origin, "token", session).build()).execute()) {
                if (isExpired(response)) {
                    store.clear();
                    rejectSignedOut(call);
                    return;
                }
                ResponseBody body = response.body();
                if (!response.isSuccessful() || body == null || body.source().request(MAX_JWT_RESPONSE_BYTES + 1)) {
                    throw new IOException("The auth service did not issue a token");
                }
                String token = new JSONObject(body.string()).getString("token");
                if (token.isEmpty()) throw new IOException("Empty access token");
                getBridge().executeOnMainThread(() -> {
                    if (isOnOrigin(origin)) call.resolve(new JSObject().put("token", token));
                    else call.reject("Untrusted authentication origin", "auth_error");
                });
            }
        });
    }

    @PluginMethod
    public void signOut(PluginCall call) {
        withTrustedOrigin(call, origin -> {
            NativeSessionStore store = sessionStore(origin);
            String session = store.read();
            if (session != null) {
                Request request = authRequest(origin, "sign-out", session).post(EMPTY_JSON).build();
                try (Response response = http.newCall(request).execute()) {
                    if (!response.isSuccessful() && !isExpired(response)) {
                        throw new IOException("The auth service could not revoke the session");
                    }
                }
                store.clear();
            }
            call.resolve();
        });
    }

    private void withTrustedOrigin(PluginCall call, OriginAction action) {
        String server = getBridge().getServerUrl();
        HttpUrl origin = server == null ? null : HttpUrl.parse(server);
        if (origin == null || !serializeOrigin(origin).equals(server) ||
            (!origin.isHttps() && !"localhost".equals(origin.host()) && !"127.0.0.1".equals(origin.host())) ||
            getBridge().getConfig().isUsingLegacyBridge() ||
            !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            call.reject("Secure authentication is unavailable", "auth_error");
            return;
        }
        getBridge().executeOnMainThread(() -> {
            if (!isOnOrigin(origin)) {
                call.reject("Untrusted authentication origin", "auth_error");
                return;
            }
            getBridge().execute(() -> {
                try {
                    action.run(origin);
                } catch (GeneralSecurityException | IOException | JSONException | ProviderException error) {
                    call.reject("Native authentication request failed", "auth_error");
                }
            });
        });
    }

    private boolean isOnOrigin(HttpUrl origin) {
        String page = getBridge().getWebView().getUrl();
        HttpUrl url = page == null ? null : HttpUrl.parse(page);
        return url != null && origin.equals(originOf(url));
    }

    private static HttpUrl originOf(HttpUrl url) {
        return new HttpUrl.Builder().scheme(url.scheme()).host(url.host()).port(url.port()).build();
    }

    private static String serializeOrigin(HttpUrl url) {
        String origin = originOf(url).toString();
        return origin.substring(0, origin.length() - 1);
    }

    private NativeSessionStore sessionStore(HttpUrl origin) {
        return new NativeSessionStore(getContext(), origin.toString());
    }

    private static Request.Builder authRequest(HttpUrl origin, String endpoint, String session) {
        return new Request.Builder()
            .url(origin.newBuilder().addPathSegments("api/auth").addPathSegment(endpoint).build())
            .header("Authorization", "Bearer " + session)
            .header("Origin", serializeOrigin(origin))
            .header("Cache-Control", "no-store")
            .header("Accept", "application/json");
    }

    private static boolean isExpired(Response response) {
        return response.code() == 401 || response.code() == 403;
    }

    private static void rejectSignedOut(PluginCall call) {
        call.reject("Sign-in required", "signed_out");
    }

    private interface OriginAction {
        void run(HttpUrl origin) throws GeneralSecurityException, IOException, JSONException;
    }
}
