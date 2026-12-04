package app.rflix.tv;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.media.MediaCodecInfo;
import android.media.MediaCodecList;
import android.webkit.JavascriptInterface;
import android.content.SharedPreferences;
import android.net.ConnectivityManager;
import android.net.Network;
import android.os.Handler;
import android.os.Looper;
import android.widget.LinearLayout;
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
    private static final String KEY_URL = "url";        // Tailscale (remote) address, typed on the TV
    private static final String KEY_LOCAL = "local";    // home-network address, e.g. http://192.168.1.50:8080
    private static final String KEY_ASKED = "asked";
    private static final int REQ_PLAY = 7;
    private static final String TAILSCALE_PKG = "com.tailscale.ipn";

    private FrameLayout root;
    private WebView web;
    private TextView errorView;
    private View customView;
    private WebChromeClient.CustomViewCallback customViewCallback;
    private long lastBack;
    private String baseUrl = "";
    private boolean detecting;
    private boolean everLoaded;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private ConnectivityManager.NetworkCallback netCallback;
    private AlertDialog unreachableDialog;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        root = new FrameLayout(this);
        root.setBackgroundColor(0xFF0A0A12);
        setContentView(root);
        setupWebView();
        web.addJavascriptInterface(new NativeBridge(), "RflixNative");
        setupErrorView();

        if (localUrl().isEmpty() && remoteUrl().isEmpty()) askForUrl(false);
        else if (!prefs().getBoolean(KEY_ASKED, false) && localUrl().isEmpty()) {
            // First run with no home address: offer to add one (leave empty to always use Tailscale).
            prefs().edit().putBoolean(KEY_ASKED, true).apply();
            askForUrl();
        } else connect();
        watchNetwork();
    }

    /** Home-network address (empty = not set). A saved value wins over the one built into the APK. */
    private String localUrl() {
        String v = prefs().getString(KEY_LOCAL, null);
        return clean(v != null ? v : BuildConfig.RFLIX_LOCAL_URL);
    }

    /** Tailscale address. */
    private String remoteUrl() {
        String v = prefs().getString(KEY_URL, "");
        return clean(v.isEmpty() ? BuildConfig.RFLIX_URL : v);
    }

    private static String clean(String u) {
        u = u == null ? "" : u.trim().replaceAll("/+$", "");
        if (u.isEmpty()) return "";
        return u.matches("(?i)https?://.+") ? u : "http://" + u;
    }

    /** Is there an r_flix server at this address? (/api/health answers {"ok":true}.) */
    private static boolean reachable(String base, int timeoutMs) {
        if (base.isEmpty()) return false;
        java.net.HttpURLConnection c = null;
        try {
            c = (java.net.HttpURLConnection) new java.net.URL(base + "/api/health").openConnection();
            c.setConnectTimeout(timeoutMs);
            c.setReadTimeout(timeoutMs);
            if (c.getResponseCode() != 200) return false;
            byte[] buf = new byte[200];
            int n = c.getInputStream().read(buf);
            return n > 0 && new String(buf, 0, n).contains("\"ok\"");
        } catch (Exception e) {
            return false;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    /**
     * Pick the address: the home one if it answers quickly (we are on the home network, no Tailscale needed),
     * else the Tailscale one, else ask the viewer to connect Tailscale.
     */
    private void connect() {
        if (detecting) return;
        detecting = true;
        if (!everLoaded) showStatus("Finding r_flix…");
        final String local = localUrl();
        final String remote = remoteUrl();
        new Thread(() -> {
            String chosen = null;
            if (reachable(local, 1500)) chosen = local;
            else if (reachable(remote, 5000)) chosen = remote;
            final String pick = chosen;
            ui.post(() -> {
                detecting = false;
                if (isFinishing()) return;
                if (pick == null) { showUnreachable(!remote.isEmpty()); return; }
                errorView.setVisibility(View.GONE);
                if (unreachableDialog != null) { unreachableDialog.dismiss(); unreachableDialog = null; }
                boolean changed = !pick.equals(baseUrl);
                baseUrl = pick;
                if (changed || !everLoaded) { everLoaded = true; web.loadUrl(pick); }
                else if (web.getUrl() == null) web.loadUrl(pick);
            });
        }).start();
    }

    /** Re-check when the network changes (leaving the house, Wi-Fi coming back, Tailscale connecting). */
    private void watchNetwork() {
        ConnectivityManager cm = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
        if (cm == null) return;
        netCallback = new ConnectivityManager.NetworkCallback() {
            @Override public void onAvailable(Network n) { ui.removeCallbacks(redetect); ui.postDelayed(redetect, 2000); }
            @Override public void onLost(Network n) { ui.removeCallbacks(redetect); ui.postDelayed(redetect, 2000); }
        };
        try { cm.registerDefaultNetworkCallback(netCallback); } catch (Exception ignored) { netCallback = null; }
    }

    private final Runnable redetect = this::connect;

    private void showStatus(String msg) {
        errorView.setText(msg);
        errorView.setVisibility(View.VISIBLE);
    }

    /** Nothing answered: guide the viewer instead of showing a dead page. */
    private void showUnreachable(boolean hasRemote) {
        showStatus("Can't reach r_flix.\n\nAt home: check the TV is on your Wi-Fi.\nAway from home: connect Tailscale, then press OK to retry.");
        if (unreachableDialog != null && unreachableDialog.isShowing()) return; // already asking
        AlertDialog.Builder d = new AlertDialog.Builder(this)
            .setTitle("Can't reach r_flix")
            .setMessage(hasRemote
                ? "Not on your home network? Connect Tailscale, then retry."
                : "No address is set. Add your r_flix address in Settings.")
            .setPositiveButton("Retry", (x, w) -> connect())
            .setNeutralButton("Open Tailscale", (x, w) -> openTailscale())
            .setNegativeButton("Settings", (x, w) -> askForUrl(false));
        unreachableDialog = d.create();
        unreachableDialog.show();
    }

    private void openTailscale() {
        Intent i = getPackageManager().getLeanbackLaunchIntentForPackage(TAILSCALE_PKG);
        if (i == null) i = getPackageManager().getLaunchIntentForPackage(TAILSCALE_PKG);
        if (i == null) {
            Toast.makeText(this, "Tailscale isn't installed on this TV. Install it from the app store, sign in, then come back.", Toast.LENGTH_LONG).show();
            return;
        }
        startActivity(i);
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
                if (req.isForMainFrame()) { everLoaded = false; connect(); } // network changed under us: find the right address again
            }

            @Override public void onReceivedSslError(WebView v, SslErrorHandler h, SslError e) {
                h.cancel(); // never bypass certificate errors
                showStatus("Certificate problem for " + baseUrl + ".\nCheck the address and that Tailscale HTTPS is enabled.\n\nMenu: change addresses");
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

    private void hideCustomView() {
        if (customView == null) return;
        root.removeView(customView);
        customView = null;
        web.setVisibility(View.VISIBLE);
        if (customViewCallback != null) customViewCallback.onCustomViewHidden();
        customViewCallback = null;
        web.requestFocus();
    }

    /** Settings: the home-network address and the Tailscale address (either may be left empty). */
    private void askForUrl() { askForUrl(true); }

    private void askForUrl(boolean connectOnCancel) {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(48, 24, 48, 0);
        EditText local = field("Home address, e.g. http://192.168.1.50:8080", localUrl());
        EditText remote = field("Tailscale address, e.g. https://rflix.your-tailnet.ts.net", remoteUrl());
        TextView t1 = new TextView(this); t1.setText("At home (used first, no Tailscale needed)");
        TextView t2 = new TextView(this); t2.setText("Away from home (Tailscale)"); t2.setPadding(0, 24, 0, 0);
        box.addView(t1); box.addView(local); box.addView(t2); box.addView(remote);
        new AlertDialog.Builder(this)
            .setTitle("r_flix addresses")
            .setView(box)
            .setPositiveButton("Save & connect", (d, w) -> {
                prefs().edit()
                    .putString(KEY_LOCAL, clean(local.getText().toString()))
                    .putString(KEY_URL, clean(remote.getText().toString()))
                    .putBoolean(KEY_ASKED, true).apply();
                everLoaded = false;
                connect();
            })
            .setNegativeButton("Cancel", (d, w) -> { if (connectOnCancel && !everLoaded) connect(); })
            .setOnCancelListener((d) -> { if (connectOnCancel && !everLoaded) connect(); })
            .show();
    }

    private EditText field(String hint, String value) {
        EditText e = new EditText(this);
        e.setInputType(InputType.TYPE_TEXT_VARIATION_URI);
        e.setSingleLine(true);
        e.setHint(hint);
        e.setText(value);
        return e;
    }

    @Override
    public boolean onKeyDown(int code, KeyEvent e) {
        if (errorView.getVisibility() == View.VISIBLE) {
            if (code == KeyEvent.KEYCODE_DPAD_CENTER || code == KeyEvent.KEYCODE_ENTER) { everLoaded = false; connect(); return true; }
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

    /**
     * What the web player uses to hand playback to the native ExoPlayer screen. Only pages from the r_flix address
     * ever load in this WebView (other hosts are blocked), so only r_flix's own page can call it.
     */
    private class NativeBridge {
        /** Comma-separated list of what this TV can decode, probed from its hardware (sent to the server). */
        @JavascriptInterface public String caps() { return probeCaps(); }

        /** Play a title natively. `json` = {id, url, mode, title, subtitle, startSeconds, ...} from /api/play. */
        @JavascriptInterface public void play(String json) {
            runOnUiThread(() -> {
                Intent i = new Intent(MainActivity.this, PlayerActivity.class);
                i.putExtra(PlayerActivity.EXTRA_JSON, json);
                i.putExtra(PlayerActivity.EXTRA_BASE, baseUrl);
                startActivityForResult(i, REQ_PLAY);
            });
        }
    }

    @Override
    protected void onActivityResult(int req, int result, Intent data) {
        super.onActivityResult(req, result, data);
        if (req != REQ_PLAY) return;
        try {
            org.json.JSONObject o = new org.json.JSONObject();
            if (data != null) {
                o.put("positionSeconds", data.getDoubleExtra("positionSeconds", 0));
                o.put("ended", data.getBooleanExtra("ended", false));
                if (data.hasExtra("nextId")) o.put("nextId", data.getStringExtra("nextId"));
                if (data.hasExtra("prevId")) o.put("prevId", data.getStringExtra("prevId"));
                if (data.hasExtra("error")) o.put("error", data.getStringExtra("error"));
                if (data.hasExtra("reloadQuality")) o.put("reloadQuality", data.getStringExtra("reloadQuality"));
                if (data.hasExtra("reloadAudio")) o.put("reloadAudio", data.getIntExtra("reloadAudio", 0));
            }
            web.evaluateJavascript("window.__rflixNativeDone && window.__rflixNativeDone(" + o + ")", null);
        } catch (Exception ignored) { }
    }

    /** Ask Android's decoders (and the HDMI/audio output) what they can play. */
    private String probeCaps() {
        java.util.LinkedHashSet<String> caps = new java.util.LinkedHashSet<>();
        caps.add("native");
        caps.add("mkv");
        try {
            for (MediaCodecInfo info : new MediaCodecList(MediaCodecList.ALL_CODECS).getCodecInfos()) {
                if (info.isEncoder()) continue;
                for (String type : info.getSupportedTypes()) {
                    switch (type.toLowerCase()) {
                        case "video/hevc":
                            caps.add("hevc");
                            for (MediaCodecInfo.CodecProfileLevel pl : info.getCapabilitiesForType(type).profileLevels) {
                                if (pl.profile == MediaCodecInfo.CodecProfileLevel.HEVCProfileMain10
                                    || pl.profile == MediaCodecInfo.CodecProfileLevel.HEVCProfileMain10HDR10) caps.add("hevc10");
                            }
                            break;
                        case "video/av01": caps.add("av1"); break;
                        case "video/x-vnd.on2.vp9": caps.add("vp9"); break;
                        case "audio/ac3": caps.add("ac3"); break;
                        case "audio/eac3": caps.add("eac3"); break;
                        case "audio/vnd.dts": case "audio/vnd.dts.hd": caps.add("dts"); break;
                        case "audio/true-hd": caps.add("truehd"); break;
                        case "audio/opus": caps.add("opus"); break;
                        case "audio/flac": caps.add("flac"); break;
                        default: break;
                    }
                }
            }
            // Surround formats can also be passed straight to an HDMI receiver / soundbar without decoding.
            androidx.media3.exoplayer.audio.AudioCapabilities ac = androidx.media3.exoplayer.audio.AudioCapabilities.getCapabilities(this);
            if (ac.supportsEncoding(androidx.media3.common.C.ENCODING_AC3)) caps.add("ac3");
            if (ac.supportsEncoding(androidx.media3.common.C.ENCODING_E_AC3)) caps.add("eac3");
            if (ac.supportsEncoding(androidx.media3.common.C.ENCODING_DTS) || ac.supportsEncoding(androidx.media3.common.C.ENCODING_DTS_HD)) caps.add("dts");
            if (ac.supportsEncoding(androidx.media3.common.C.ENCODING_DOLBY_TRUEHD)) caps.add("truehd");
            if (ac.getMaxChannelCount() >= 6) caps.add("surround");
        } catch (Throwable ignored) { /* report what we have */ }
        return android.text.TextUtils.join(",", caps);
    }

    /** Always full screen: hide the system bars (matters on phones; TVs have none). */
    @Override public void onWindowFocusChanged(boolean focus) {
        super.onWindowFocusChanged(focus);
        if (focus) getWindow().getDecorView().setSystemUiVisibility(
            View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
            | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
    }

    @Override protected void onPause() { super.onPause(); web.onPause(); }
    @Override protected void onResume() { super.onResume(); web.onResume(); web.requestFocus(); }
    @Override protected void onDestroy() {
        ConnectivityManager cm = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
        if (cm != null && netCallback != null) try { cm.unregisterNetworkCallback(netCallback); } catch (Exception ignored) { }
        ui.removeCallbacksAndMessages(null);
        root.removeAllViews(); web.destroy(); super.onDestroy();
    }
}
