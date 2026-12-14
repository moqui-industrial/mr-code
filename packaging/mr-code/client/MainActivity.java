package org.moqui.mrcode;

import android.app.Activity;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.*;
import android.widget.Toast;
import java.net.HttpURLConnection;
import java.net.URL;
import java.io.InputStream;
import java.util.Scanner;
import org.json.JSONObject;

public final class MainActivity extends Activity {
    private static final String HOME = "file:///android_asset/index.html";
    private WebView view;
    private String server;
    private int attempt;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        view = new WebView(this);
        setContentView(view);
        view.setOnApplyWindowInsetsListener((v, insets) -> {
            v.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                    insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets;
        });
        WebSettings settings = view.getSettings();
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        view.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (!"https".equals(uri.getScheme()) || uri.getHost() == null || uri.getUserInfo() != null) {
                    return true;
                }
                if (server == null && request.isForMainFrame() && HOME.equals(v.getUrl())) {
                    int current = ++attempt;
                    if ("/qapps/code".equals(uri.getPath())) {
                        new Thread(() -> checkServer(uri, current)).start();
                        return true;
                    }
                    if (!"/".equals(uri.getPath())) return true;
                    server = uri.getEncodedAuthority();
                }
                return !uri.getEncodedAuthority().equals(server);
            }

            @Override public void onReceivedError(WebView v, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame() && !HOME.equals(request.getUrl().toString())) {
                    Toast.makeText(MainActivity.this, error.getDescription(), Toast.LENGTH_LONG).show();
                    home();
                }
            }
        });
        home();
    }

    private void checkServer(Uri uri, int current) {
        HttpURLConnection request = null;
        try {
            URL url = new URL("https://" + uri.getEncodedAuthority() + "/.well-known/moqui/agent-code");
            request = (HttpURLConnection) url.openConnection();
            request.setInstanceFollowRedirects(false);
            request.setConnectTimeout(10000);
            request.setReadTimeout(10000);
            if (request.getResponseCode() != 200) throw new IllegalArgumentException();
            try (InputStream stream = request.getInputStream(); Scanner scanner = new Scanner(stream, "UTF-8")) {
                JSONObject info = new JSONObject(scanner.useDelimiter("\\A").next());
                if (info.getInt("protocol") != 1 || info.getString("environmentId").isEmpty()
                        || !info.getJSONObject("capabilities").getBoolean("moquiNativeEngine")) {
                    throw new IllegalArgumentException();
                }
            }
            runOnUiThread(() -> {
                if (attempt != current || isDestroyed()) return;
                server = uri.getEncodedAuthority();
                view.loadUrl(uri.toString());
            });
        } catch (Exception error) {
            runOnUiThread(() -> {
                if (attempt != current || isDestroyed()) return;
                Toast.makeText(this, "Check the address and make sure MR Moqui Agent Code is enabled.",
                        Toast.LENGTH_LONG).show();
            });
        } finally {
            if (request != null) request.disconnect();
        }
    }

    private void home() {
        ++attempt;
        server = null;
        view.loadUrl(HOME);
    }

    @Override public void onBackPressed() {
        if (HOME.equals(view.getUrl())) finish();
        else home();
    }
}
