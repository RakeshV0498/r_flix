package app.rflix.tv;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.net.http.SslError;
import android.os.Bundle;
import android.text.InputType;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.PermissionRequest;
import android.webkit.SslErrorHandler;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.TextView;
import android.widget.Toast;

/** Full-screen WebView around the r_flix web app, driven by a TV remote. */
public class MainActivity extends Activity {
    private static final String PREFS = "rflix";
    private static final String KEY_URL = "url";

    private FrameLayout root;
    private WebView web;
    private TextView errorView;
    private View customView;
    private WebChromeClient.CustomViewCallback customViewCallback;
    private long lastBack;
    private String baseUrl;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        root = new FrameLayout(this);
        root.setBackgroundColor(0xFF0A0A12);
        setContentView(root);
        setupWebView();
        setupErrorView();

        baseUrl = prefs().getString(KEY_URL, "");   // an address typed on the TV wins
        if (baseUrl.isEmpty()) baseUrl = BuildConfig.RFLIX_URL;
        if (baseUrl.isEmpty()) askForUrl(); else web.loadUrl(baseUrl);
        if (b != null) web.restoreState(b);
    }

    private SharedPreferences prefs() { return getSharedPreferences(PREFS, MODE_PRIVATE); }

    @SuppressLint("SetJavaScriptEnabled")
    private void setupWebView() {
        web = new WebView(this);
        web.setBackgroundColor(0xFF0A0A12);
        web.setFocusable(true);
        web.setFocusableInTouchMode(true);
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);                       // session/login state
        s.setMediaPlaybackRequiresUserGesture(false);       // autoplay from the remote's OK button
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setUserAgentString(s.getUserAgentString() + " rflix-androidtv/" + BuildConfig.VERSION_NAME);

        web.setWebViewClient(new WebViewClient() {
            @Override public void onPageStarted(WebView v, String url, Bitmap icon) { errorView.setVisibility(View.GONE); }

            @Override public void onReceivedError(WebView v, WebResourceRequest req, WebResourceError err) {
                if (req.isForMainFrame()) showError("Can't reach " + baseUrl + "\n(" + err.getDescription() + ")");
            }

            @Override public void onReceivedSslError(WebView v, SslErrorHandler h, SslError e) {
                h.cancel(); // never bypass certificate errors
                showError("Certificate problem for " + baseUrl + ".\nCheck the address and that Tailscale HTTPS is enabled.");
            }

            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                // Stay inside r_flix; ignore navigation to other sites.
                return !sameHost(req.getUrl().toString());
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override public void onShowCustomView(View view, CustomViewCallback cb) {
                if (customView != null) { cb.onCustomViewHidden(); return; }
                customView = view; customViewCallback = cb;
                web.setVisibility(View.GONE);
                root.addView(view, new FrameLayout.LayoutParams(-1, -1));
            }
            @Override public void onHideCustomView() { hideCustomView(); }
            @Override public void onPermissionRequest(PermissionRequest r) { r.deny(); }
            @Override public boolean onConsoleMessage(ConsoleMessage m) { return true; }
        });
    }

    private boolean sameHost(String url) {
        try {
            return java.net.URI.create(url).getHost() != null
                && java.net.URI.create(url).getHost().equalsIgnoreCase(java.net.URI.create(baseUrl).getHost());
        } catch (Exception e) { return false; }
    }

    private void setupErrorView() {
        errorView = new TextView(this);
        errorView.setTextColor(0xFFFFFFFF);
        errorView.setTextSize(22);
        errorView.setGravity(android.view.Gravity.CENTER);
        errorView.setPadding(80, 80, 80, 80);
        errorView.setBackgroundColor(0xFF0A0A12);
        errorView.setVisibility(View.GONE);
        root.addView(errorView, new FrameLayout.LayoutParams(-1, -1));
    }

    private void showError(String msg) {
        errorView.setText(msg + "\n\nOK / Enter: retry     Menu: change server address");
        errorView.setVisibility(View.VISIBLE);
    }

    private void hideCustomView() {
        if (customView == null) return;
        root.removeView(customView);
        customView = null;
        web.setVisibility(View.VISIBLE);
        if (customViewCallback != null) customViewCallback.onCustomViewHidden();
        customViewCallback = null;
        web.requestFocus();
    }

    private void askForUrl() {
        EditText input = new EditText(this);
        input.setInputType(InputType.TYPE_TEXT_VARIATION_URI);
        input.setSingleLine(true);
        input.setHint("https://rflix.your-tailnet.ts.net");
        input.setText(baseUrl == null || baseUrl.isEmpty() ? "https://" : baseUrl);
        input.setSelection(input.getText().length());
        new AlertDialog.Builder(this)
            .setTitle("r_flix server address")
            .setView(input)
            .setCancelable(baseUrl != null && !baseUrl.isEmpty())
            .setPositiveButton("Connect", (d, w) -> {
                String u = input.getText().toString().trim().replaceAll("/+$", "");
                if (!u.matches("(?i)https?://.+")) u = "https://" + u;
                baseUrl = u;
                prefs().edit().putString(KEY_URL, u).apply();
                web.loadUrl(u);
            })
            .setNegativeButton("Cancel", null)
            .show();
    }

    @Override
    public boolean onKeyDown(int code, KeyEvent e) {
        if (errorView.getVisibility() == View.VISIBLE) {
            if (code == KeyEvent.KEYCODE_DPAD_CENTER || code == KeyEvent.KEYCODE_ENTER) { web.reload(); return true; }
        }
        if (code == KeyEvent.KEYCODE_MENU) {
            // In the player, Menu opens the audio/subtitles/speed panel; elsewhere it changes the server address.
            web.evaluateJavascript("document.body.classList.contains('in-player')", inPlayer -> {
                if ("true".equals(inPlayer)) {
                    web.evaluateJavascript("document.dispatchEvent(new KeyboardEvent('keydown',{key:'a',bubbles:true}))", null);
                } else askForUrl();
            });
            return true;
        }
        return super.onKeyDown(code, e);
    }

    @Override
    public void onBackPressed() {
        if (customView != null) { hideCustomView(); return; }
        if (errorView.getVisibility() == View.VISIBLE) { finish(); return; }
        // In the player, Back is handled by the page itself (closes menus, then leaves the video).
        web.evaluateJavascript("document.body.classList.contains('in-player')", inPlayer -> {
            if ("true".equals(inPlayer)) {
                web.evaluateJavascript("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',keyCode:27,bubbles:true}))", null);
            } else if (web.canGoBack()) {
                web.goBack();
            } else {
                long now = System.currentTimeMillis();
                if (now - lastBack < 2000) finish();
                else { lastBack = now; Toast.makeText(this, "Press Back again to exit", Toast.LENGTH_SHORT).show(); }
            }
        });
    }

    /** Always full screen: hide the system bars (matters on phones; TVs have none). */
    @Override public void onWindowFocusChanged(boolean focus) {
        super.onWindowFocusChanged(focus);
        if (focus) getWindow().getDecorView().setSystemUiVisibility(
            View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
            | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
    }

    @Override protected void onSaveInstanceState(Bundle b) { super.onSaveInstanceState(b); web.saveState(b); }
    @Override protected void onPause() { super.onPause(); web.onPause(); }
    @Override protected void onResume() { super.onResume(); web.onResume(); web.requestFocus(); }
    @Override protected void onDestroy() { root.removeAllViews(); web.destroy(); super.onDestroy(); }
}
