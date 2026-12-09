package dev.klac.mobile;

import android.content.Intent;
import android.os.Bundle;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

public final class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(PdfSharePlugin.class);
        registerPlugin(NativeAuthPlugin.class);
        if (savedInstanceState != null || isAuthReturn(getIntent())) {
            setIntent(new Intent(Intent.ACTION_MAIN));
        }
        super.onCreate(savedInstanceState);
        if (getBridge() == null) return;
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (getBridge().getWebView().canGoBack()) {
                    getBridge().getWebView().goBack();
                } else {
                    setEnabled(false);
                    getOnBackPressedDispatcher().onBackPressed();
                    setEnabled(true);
                }
            }
        });
    }

    @Override
    protected void onNewIntent(Intent intent) {
        // singleTask brings this activity forward. Never pass the return URI to the bridge.
        super.onNewIntent(isAuthReturn(intent) ? new Intent(Intent.ACTION_MAIN) : intent);
    }

    private static boolean isAuthReturn(Intent intent) {
        return intent != null && Intent.ACTION_VIEW.equals(intent.getAction()) &&
            "zorid".equals(intent.getScheme());
    }
}
