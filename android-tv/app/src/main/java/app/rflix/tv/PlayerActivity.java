package app.rflix.tv;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.app.AlertDialog;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.media3.common.C;
import androidx.media3.common.ForwardingPlayer;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.TrackSelectionOverride;
import androidx.media3.common.TrackSelectionParameters;
import androidx.media3.common.Format;
import androidx.media3.common.Tracks;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.ui.PlayerView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Native player (Media3 ExoPlayer). Opened by the web app for a title; plays the ORIGINAL file with Android's
 * own decoders (HEVC, 10-bit, AV1, AC-3/E-AC-3/DTS passthrough, MKV, PGS subtitles ...).
 *
 * The web app decides what to play (server, resume point, next episode) and passes it in as JSON; this screen
 * plays it, reports watch progress to r_flix itself, and hands back where it stopped and what to do next.
 */
public class PlayerActivity extends Activity {
    public static final String EXTRA_JSON = "json";
    public static final String EXTRA_BASE = "base";

    private static final long REPORT_EVERY_MS = 15_000;

    private final Handler ui = new Handler(Looper.getMainLooper());
    private final ExecutorService net = Executors.newSingleThreadExecutor();

    private ExoPlayer exo;
    private PlayerView view;
    private Button skipBtn;
    private TextView titleView;
    private JSONObject info;
    private String base;
    private boolean started, finished, controllerShown;
    private long lastReport;
    private String nextId, prevId;
    private JSONArray segments = new JSONArray();
    private int shownSegment = -1;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        base = getIntent().getStringExtra(EXTRA_BASE);
        try {
            info = new JSONObject(getIntent().getStringExtra(EXTRA_JSON));
        } catch (Exception e) {
            finishWith(false, null, null, "bad request");
            return;
        }
        nextId = info.optString("nextId", "");
        prevId = info.optString("prevId", "");
        segments = info.optJSONArray("segments") != null ? info.optJSONArray("segments") : new JSONArray();
        buildUi();
        startPlayback();
    }

    // ------------------------------------------------------------------------------------------------- UI

    private void buildUi() {
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);

        view = new PlayerView(this);
        view.setShowBuffering(PlayerView.SHOW_BUFFERING_WHEN_PLAYING);
        view.setControllerShowTimeoutMs(4000);
        view.setShowSubtitleButton(true);
        view.setShowNextButton(!nextId.isEmpty());
        view.setShowPreviousButton(!prevId.isEmpty());
        view.setShowRewindButton(true);
        view.setShowFastForwardButton(true);
        view.setShowShuffleButton(false);
        view.setControllerAutoShow(true);
        root.addView(view, new FrameLayout.LayoutParams(-1, -1));
        // The gear in the control bar (and the remote's Menu key) opens Audio / Subtitles / Speed / Quality.
        View gear = view.findViewById(androidx.media3.ui.R.id.exo_settings);
        if (gear != null) { gear.setVisibility(View.VISIBLE); gear.setOnClickListener(v -> openSettings()); }

        // Title, top left, shown together with the controls.
        LinearLayout top = new LinearLayout(this);
        top.setOrientation(LinearLayout.VERTICAL);
        top.setPadding(64, 40, 64, 0);
        titleView = new TextView(this);
        titleView.setTextColor(Color.WHITE);
        titleView.setTextSize(22);
        titleView.setText(info.optString("title"));
        TextView sub = new TextView(this);
        sub.setTextColor(0xFFCCCCDD);
        sub.setTextSize(15);
        sub.setText(info.optString("subtitle"));
        top.addView(titleView);
        top.addView(sub);
        FrameLayout.LayoutParams tp = new FrameLayout.LayoutParams(-2, -2, Gravity.TOP | Gravity.START);
        root.addView(top, tp);
        view.setControllerVisibilityListener((PlayerView.ControllerVisibilityListener) vis -> {
            controllerShown = vis == View.VISIBLE;
            top.setVisibility(controllerShown ? View.VISIBLE : View.INVISIBLE);
        });

        // "Skip Intro" / "Skip Credits"
        skipBtn = new Button(this);
        skipBtn.setAllCaps(false);
        skipBtn.setTextSize(18);
        skipBtn.setTextColor(Color.WHITE);
        skipBtn.setBackgroundColor(0xE08B5CF6);
        skipBtn.setPadding(56, 24, 56, 24);
        skipBtn.setVisibility(View.GONE);
        skipBtn.setOnClickListener(v -> skipSegment());
        FrameLayout.LayoutParams sp = new FrameLayout.LayoutParams(-2, -2, Gravity.BOTTOM | Gravity.END);
        sp.setMargins(0, 0, 96, 220);
        root.addView(skipBtn, sp);

        setContentView(root);
        immersive();
    }

    private void immersive() {
        getWindow().getDecorView().setSystemUiVisibility(
            View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
            | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
    }

    @Override
    public void onWindowFocusChanged(boolean focus) {
        super.onWindowFocusChanged(focus);
        if (focus) immersive();
    }

    // ------------------------------------------------------------------------------------------- playback

    private String absolute(String url) {
        return url.startsWith("http") ? url : base + url;
    }

    private void startPlayback() {
        // The proxy needs the signed-in session: reuse the WebView's cookie.
        Map<String, String> headers = new HashMap<>();
        String cookie = CookieManager.getInstance().getCookie(base);
        if (cookie != null) headers.put("Cookie", cookie);
        DefaultHttpDataSource.Factory http = new DefaultHttpDataSource.Factory()
            .setUserAgent("rflix-androidtv-native/" + BuildConfig.VERSION_NAME)
            .setAllowCrossProtocolRedirects(true)
            .setConnectTimeoutMs(30_000)
            .setReadTimeoutMs(60_000)
            .setDefaultRequestProperties(headers);

        DefaultRenderersFactory renderers = new DefaultRenderersFactory(this)
            .setEnableDecoderFallback(true)                        // try another decoder if the first one fails
            .setExtensionRendererMode(DefaultRenderersFactory.EXTENSION_RENDERER_MODE_OFF);

        ExoPlayer player = new ExoPlayer.Builder(this, renderers)
            .setMediaSourceFactory(new DefaultMediaSourceFactory(this).setDataSourceFactory(http))
            .setSeekBackIncrementMs(10_000)
            .setSeekForwardIncrementMs(10_000)
            .setHandleAudioBecomingNoisy(true)
            .build();
        exo = player;

        // Prefer the viewer's usual audio / subtitle language, as the web player does.
        TrackSelectionParameters.Builder tp = player.getTrackSelectionParameters().buildUpon();
        String audioLang = info.optString("audioLang", "");
        if (!audioLang.isEmpty()) tp.setPreferredAudioLanguage(audioLang);
        String subLang = info.optString("subLang", "");
        if ("off".equals(subLang)) tp.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true);
        else if (!subLang.isEmpty() && !"on".equals(subLang)) tp.setPreferredTextLanguage(subLang);
        player.setTrackSelectionParameters(tp.build());

        MediaItem.Builder item = new MediaItem.Builder().setUri(absolute(info.optString("url")));
        if ("hls".equals(info.optString("mode"))) item.setMimeType(MimeTypes.APPLICATION_M3U8);
        // Converted streams carry no subtitles of their own: add the server's WebVTT files. (A direct play of the
        // original file already has them inside, so adding these too would only duplicate every track.)
        JSONArray subs = info.optJSONArray("subtitles");
        if ("hls".equals(info.optString("mode")) && subs != null) {
            List<MediaItem.SubtitleConfiguration> cfg = new ArrayList<>();
            for (int i = 0; i < subs.length(); i++) {
                JSONObject s = subs.optJSONObject(i);
                if (s == null) continue;
                cfg.add(new MediaItem.SubtitleConfiguration.Builder(android.net.Uri.parse(absolute(s.optString("url"))))
                    .setMimeType(MimeTypes.TEXT_VTT)
                    .setLanguage(s.optString("lang"))
                    .setLabel(s.optString("label"))
                    .build());
            }
            item.setSubtitleConfigurations(cfg);
        }
        player.setMediaItem(item.build());
        long start = (long) (info.optDouble("startSeconds", 0) * 1000);
        if (start > 0) player.seekTo(start);

        // Next / Previous episode: the controller's buttons end this screen and tell the web app which one to open.
        view.setPlayer(new ForwardingPlayer(player) {
            @Override public Commands getAvailableCommands() {
                Commands.Builder b = super.getAvailableCommands().buildUpon();
                if (!nextId.isEmpty()) b.add(COMMAND_SEEK_TO_NEXT).add(COMMAND_SEEK_TO_NEXT_MEDIA_ITEM);
                if (!prevId.isEmpty()) b.add(COMMAND_SEEK_TO_PREVIOUS).add(COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM);
                return b.build();
            }
            @Override public boolean isCommandAvailable(int command) { return getAvailableCommands().contains(command); }
            @Override public void seekToNext() { if (!nextId.isEmpty()) finishWith(false, nextId, null, null); }
            @Override public void seekToNextMediaItem() { seekToNext(); }
            @Override public void seekToPrevious() { if (!prevId.isEmpty()) finishWith(false, null, prevId, null); }
            @Override public void seekToPreviousMediaItem() { seekToPrevious(); }
        });

        player.addListener(new Player.Listener() {
            @Override public void onPlaybackStateChanged(int state) {
                if (state == Player.STATE_READY && !started) { started = true; report("start"); lastReport = System.currentTimeMillis(); }
                if (state == Player.STATE_ENDED) finishWith(true, nextId.isEmpty() ? null : nextId, null, null);
            }
            @Override public void onIsPlayingChanged(boolean playing) { if (started) report("progress"); }
            @Override public void onPlayerError(PlaybackException e) {
                finishWith(false, null, null, e.getErrorCodeName());
            }
            @Override public void onTracksChanged(Tracks tracks) {
                // The file has a video or audio track this device cannot decode at all: ask the web app to fall back to
                // a converted stream rather than playing without picture or sound.
                boolean v = false, vOk = false, a = false, aOk = false;
                for (Tracks.Group g : tracks.getGroups()) {
                    if (g.getType() == C.TRACK_TYPE_VIDEO) { v = true; if (g.isSupported()) vOk = true; }
                    if (g.getType() == C.TRACK_TYPE_AUDIO) { a = true; if (g.isSupported()) aOk = true; }
                }
                if ((v && !vOk) || (a && !aOk)) finishWith(false, null, null, "unsupported " + ((v && !vOk) ? "video" : "audio") + " format");
            }
        });
        player.prepare();
        player.setPlayWhenReady(true);
        ui.post(tick);
    }

    /** Twice a second: show/hide the skip button; every 15 s: report progress. */
    private final Runnable tick = new Runnable() {
        @Override public void run() {
            if (finished || exo == null) return;
            updateSkip();
            long now = System.currentTimeMillis();
            if (started && exo.isPlaying() && now - lastReport >= REPORT_EVERY_MS) { lastReport = now; report("progress"); }
            ui.postDelayed(this, 500);
        }
    };

    // ------------------------------------------------------------------------------------ skip intro/credits

    private int currentSegment() {
        double t = exo.getCurrentPosition() / 1000.0;
        for (int i = 0; i < segments.length(); i++) {
            JSONObject s = segments.optJSONObject(i);
            if (s == null) continue;
            double a = s.optDouble("start"), z = s.optDouble("end");
            if (t >= a && t < z - 1 && ("outro".equals(s.optString("type")) ? z - t > 3 : true)) return i;
        }
        return -1;
    }

    private void updateSkip() {
        int i = currentSegment();
        if (i == shownSegment) return;
        shownSegment = i;
        if (i < 0) { skipBtn.setVisibility(View.GONE); return; }
        String type = segments.optJSONObject(i).optString("type");
        skipBtn.setText("intro".equals(type) ? "Skip Intro" : "recap".equals(type) ? "Skip Recap" : "outro".equals(type) ? "Skip Credits" : "Skip");
        skipBtn.setVisibility(View.VISIBLE);
    }

    private void skipSegment() {
        int i = currentSegment();
        if (i < 0) return;
        JSONObject s = segments.optJSONObject(i);
        double end = s.optDouble("end");
        double dur = exo.getDuration() > 0 ? exo.getDuration() / 1000.0 : info.optDouble("durationSeconds", 0);
        if ("outro".equals(s.optString("type")) && !nextId.isEmpty() && (dur <= 0 || end >= dur - 5)) { finishWith(false, nextId, null, null); return; }
        exo.seekTo((long) (end * 1000));
        shownSegment = -1;
    }

    // ------------------------------------------------------------------------------------------------ keys

    @Override
    public boolean dispatchKeyEvent(KeyEvent e) {
        int k = e.getKeyCode();
        if (e.getAction() == KeyEvent.ACTION_DOWN && (k == KeyEvent.KEYCODE_MENU || k == KeyEvent.KEYCODE_SETTINGS
            || k == KeyEvent.KEYCODE_CAPTIONS || k == KeyEvent.KEYCODE_TV_AUDIO_DESCRIPTION)) {
            openSettings();
            return true;
        }
        if (e.getAction() == KeyEvent.ACTION_DOWN && skipBtn.getVisibility() == View.VISIBLE && !controllerShown
            && (k == KeyEvent.KEYCODE_DPAD_CENTER || k == KeyEvent.KEYCODE_ENTER)) {
            skipSegment();
            return true;
        }
        if (e.getAction() == KeyEvent.ACTION_DOWN && k == KeyEvent.KEYCODE_BACK && controllerShown) {
            view.hideController();
            return true;
        }
        if (view.dispatchKeyEvent(e)) return true;
        return super.dispatchKeyEvent(e);
    }

    // ---------------------------------------------------------------------------------------------- settings

    private static final String[] SPEED_LABELS = {"0.5×", "0.75×", "Normal", "1.25×", "1.5×", "2×"};
    private static final float[] SPEEDS = {0.5f, 0.75f, 1f, 1.25f, 1.5f, 2f};
    private static final String[] QUALITY_LABELS = {"Auto (best)", "4K / 40 Mbps", "1080p / 16 Mbps", "720p / 6 Mbps", "480p / 2.5 Mbps"};
    private static final String[] QUALITY_VALUES = {"auto", "40", "16", "6", "2.5"};

    private AlertDialog dialog;

    private void openSettings() {
        if (exo == null || finished) return;
        if (dialog != null && dialog.isShowing()) return;
        view.hideController();
        String[] items = {"Audio", "Subtitles", "Speed  (" + speedLabel() + ")", "Quality  (" + qualityLabel() + ")", "Info"};
        dialog = new AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Dialog_Alert)
            .setTitle("Settings")
            .setItems(items, (d, i) -> {
                if (i == 0) pickAudio();
                else if (i == 1) pickSubtitles();
                else if (i == 2) pickSpeed();
                else if (i == 3) pickQuality();
                else showInfo();
            })
            .create();
        dialog.show();
    }

    private String speedLabel() {
        float sp = exo.getPlaybackParameters().speed;
        for (int i = 0; i < SPEEDS.length; i++) if (Math.abs(SPEEDS[i] - sp) < 0.01f) return SPEED_LABELS[i];
        return sp + "×";
    }

    private String qualityLabel() {
        String q = info.optString("quality", "auto");
        for (int i = 0; i < QUALITY_VALUES.length; i++) if (QUALITY_VALUES[i].equals(q)) return QUALITY_LABELS[i];
        return q;
    }

    private void pickSpeed() {
        int cur = 2;
        for (int i = 0; i < SPEEDS.length; i++) if (SPEEDS[i] == exo.getPlaybackParameters().speed) cur = i;
        show("Speed", SPEED_LABELS, cur, i -> exo.setPlaybackSpeed(SPEEDS[i]));
    }

    private void pickQuality() {
        String q = info.optString("quality", "auto");
        int cur = 0;
        for (int i = 0; i < QUALITY_VALUES.length; i++) if (QUALITY_VALUES[i].equals(q)) cur = i;
        // Quality is chosen by the server (it converts the stream), so the web app reloads at the same spot.
        show("Quality", QUALITY_LABELS, cur, i -> {
            if (i == (int) cur0(q)) return;
            reload("reloadQuality", QUALITY_VALUES[i]);
        });
    }

    private int cur0(String q) {
        for (int i = 0; i < QUALITY_VALUES.length; i++) if (QUALITY_VALUES[i].equals(q)) return i;
        return 0;
    }

    private void pickAudio() {
        List<Tracks.Group> groups = new ArrayList<>();
        List<String> labels = new ArrayList<>();
        int cur = 0;
        for (Tracks.Group g : exo.getCurrentTracks().getGroups()) {
            if (g.getType() != C.TRACK_TYPE_AUDIO || !g.isSupported()) continue;
            if (g.isSelected()) cur = groups.size();
            groups.add(g);
            labels.add(trackLabel(g.getTrackFormat(0), groups.size()));
        }
        if (groups.size() > 1) {
            show("Audio", labels.toArray(new String[0]), cur, i -> exo.setTrackSelectionParameters(
                exo.getTrackSelectionParameters().buildUpon()
                    .setOverrideForType(new TrackSelectionOverride(groups.get(i).getMediaTrackGroup(), 0)).build()));
            return;
        }
        // One audio track in this stream (a converted one carries just the chosen language): the server lists the file's tracks.
        JSONArray tr = info.optJSONArray("audioTracks");
        if (tr == null || tr.length() < 2) { toast("Only one audio track"); return; }
        String[] names = new String[tr.length()];
        int sel = 0;
        for (int i = 0; i < tr.length(); i++) {
            JSONObject t = tr.optJSONObject(i);
            names[i] = t.optString("label", "Track " + (i + 1));
            if (t.optInt("index") == info.optInt("audioIndex", -1)) sel = i;
        }
        show("Audio", names, sel, i -> reloadInt("reloadAudio", tr.optJSONObject(i).optInt("index")));
    }

    private void pickSubtitles() {
        List<Tracks.Group> groups = new ArrayList<>();
        List<String> labels = new ArrayList<>();
        labels.add("Off");
        int cur = exo.getTrackSelectionParameters().disabledTrackTypes.contains(C.TRACK_TYPE_TEXT) ? 0 : -1;
        for (Tracks.Group g : exo.getCurrentTracks().getGroups()) {
            if (g.getType() != C.TRACK_TYPE_TEXT || !g.isSupported()) continue;
            if (g.isSelected() && cur != 0) cur = groups.size() + 1;
            groups.add(g);
            labels.add(trackLabel(g.getTrackFormat(0), groups.size()));
        }
        if (groups.isEmpty()) { toast("No subtitles for this title"); return; }
        show("Subtitles", labels.toArray(new String[0]), Math.max(cur, 0), i -> {
            TrackSelectionParameters.Builder b = exo.getTrackSelectionParameters().buildUpon();
            if (i == 0) b.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true);
            else b.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
                  .setOverrideForType(new TrackSelectionOverride(groups.get(i - 1).getMediaTrackGroup(), 0));
            exo.setTrackSelectionParameters(b.build());
        });
    }

    private static String trackLabel(Format f, int n) {
        StringBuilder sb = new StringBuilder();
        String name = f.label != null ? f.label : (f.language != null && !"und".equals(f.language) ? new java.util.Locale(f.language).getDisplayLanguage() : "Track " + n);
        sb.append(name);
        if (f.channelCount > 0) sb.append("  ·  ").append(f.channelCount > 5 ? "5.1" : f.channelCount == 2 ? "stereo" : f.channelCount + "ch");
        if (f.sampleMimeType != null) {
            String m = f.sampleMimeType;
            sb.append("  ").append(m.contains("eac3") ? "E-AC3" : m.contains("ac3") ? "AC3" : m.contains("true-hd") ? "TrueHD" : m.contains("dts") ? "DTS" : m.contains("mp4a") ? "AAC" : "");
        }
        return sb.toString().trim();
    }

    private void showInfo() {
        StringBuilder sb = new StringBuilder();
        sb.append(info.optString("playMethod")).append(" · ").append(info.optString("mode")).append('\n');
        Format v = exo.getVideoFormat(), a = exo.getAudioFormat();
        if (v != null) sb.append("Video: ").append(v.sampleMimeType).append(' ').append(v.width).append('x').append(v.height).append('\n');
        if (a != null) sb.append("Audio: ").append(a.sampleMimeType).append(' ').append(a.channelCount).append("ch\n");
        new AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Dialog_Alert).setTitle("Playback info").setMessage(sb.toString()).setPositiveButton("OK", null).show();
    }

    private interface Pick { void on(int i); }

    private void show(String title, String[] labels, int checked, Pick pick) {
        new AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Dialog_Alert)
            .setTitle(title)
            .setSingleChoiceItems(labels, checked, (d, i) -> { d.dismiss(); pick.on(i); })
            .show();
    }

    private void toast(String m) { android.widget.Toast.makeText(this, m, android.widget.Toast.LENGTH_SHORT).show(); }

    private String reloadKey, reloadStr;
    private int reloadInt;

    private void reload(String key, String value) { reloadKey = key; reloadStr = value; finishWith(false, null, null, null); }
    private void reloadInt(String key, int value) { reloadKey = key; reloadInt = value; reloadStr = null; finishWith(false, null, null, null); }

    @Override
    public void onBackPressed() {
        finishWith(false, null, null, null);
    }

    // ---------------------------------------------------------------------------------------------- reporting

    private void report(String event) {
        if (exo == null || info == null) return;
        try {
            JSONObject o = new JSONObject();
            o.put("uid", info.optString("id"));
            o.put("event", event);
            o.put("positionSeconds", Math.max(0, exo.getCurrentPosition() / 1000.0));
            double dur = exo.getDuration() > 0 ? exo.getDuration() / 1000.0 : info.optDouble("durationSeconds", 0);
            o.put("durationSeconds", dur);
            o.put("playSessionId", info.optString("playSessionId"));
            o.put("serverIndex", info.optInt("serverIndex"));
            o.put("mediaSourceId", info.optString("mediaSourceId"));
            o.put("playMethod", info.optString("playMethod", "DirectPlay"));
            o.put("paused", !exo.isPlaying());
            final String body = o.toString();
            final String cookie = CookieManager.getInstance().getCookie(base);
            net.execute(() -> post(body, cookie));
        } catch (Exception ignored) { }
    }

    private void post(String body, String cookie) {
        java.net.HttpURLConnection c = null;
        try {
            c = (java.net.HttpURLConnection) new java.net.URL(base + "/api/progress").openConnection();
            c.setRequestMethod("POST");
            c.setConnectTimeout(8000);
            c.setReadTimeout(8000);
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json");
            if (cookie != null) c.setRequestProperty("Cookie", cookie);
            c.getOutputStream().write(body.getBytes("UTF-8"));
            c.getResponseCode();
        } catch (Exception ignored) {
        } finally {
            if (c != null) c.disconnect();
        }
    }

    // ------------------------------------------------------------------------------------------------ finish

    /** Stop, tell r_flix, and hand the result back to the web app (where we stopped; next/previous episode; or an error). */
    private void finishWith(boolean ended, String next, String prev, String error) {
        if (finished) return;
        finished = true;
        ui.removeCallbacksAndMessages(null);
        double pos = exo != null ? exo.getCurrentPosition() / 1000.0 : 0;
        if (exo != null && started && error == null) report("stop");
        if (exo != null) { view.setPlayer(null); exo.release(); exo = null; }
        Intent r = new Intent();
        r.putExtra("positionSeconds", pos);
        r.putExtra("ended", ended);
        if (next != null && !next.isEmpty()) r.putExtra("nextId", next);
        if (prev != null && !prev.isEmpty()) r.putExtra("prevId", prev);
        if (error != null) r.putExtra("error", error);
        if (reloadKey != null) { if (reloadStr != null) r.putExtra(reloadKey, reloadStr); else r.putExtra(reloadKey, reloadInt); }
        setResult(RESULT_OK, r);
        // Give the stop report a moment to leave before the process is idle again.
        net.shutdown();
        finish();
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (exo != null && exo.isPlaying()) exo.pause();
        if (started && !finished) report("progress");
    }

    @Override
    protected void onDestroy() {
        ui.removeCallbacksAndMessages(null);
        if (exo != null) { exo.release(); exo = null; }
        super.onDestroy();
    }
}
