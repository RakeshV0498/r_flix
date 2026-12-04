package app.rflix.tv;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.RectF;
import android.graphics.Shader;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Handler;
import android.os.Looper;
import android.text.SpannableString;
import android.text.Spanned;
import android.text.style.AbsoluteSizeSpan;
import android.text.style.ForegroundColorSpan;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import androidx.media3.common.Player;

import java.text.DateFormat;
import java.util.Date;
import java.util.Locale;

/**
 * The player's on-screen controls: a Netflix/Prime-style overlay drawn by us (not Media3's stock bar).
 * Title and back top-left; big timeline; transport buttons; and Audio / Subtitles / Speed / Quality as
 * always-visible pills (no settings gear). Choices open in a slide-in side sheet that works with a D-pad.
 */
public class PlayerControls extends FrameLayout {
    public interface Host {
        Player player();
        void audio();
        void subtitles();
        void speed();
        void quality();
        void next();
        void prev();
        void close();
    }
    public interface Pick { void on(int i); }

    static final int ACCENT = 0xFF8B5CF6, ACCENT2 = 0xFFEC4899, DARK = 0xFF12121C;
    private static final long HIDE_AFTER_MS = 4500;

    private final Host host;
    private final Handler h = new Handler(Looper.getMainLooper());
    private final FrameLayout layer;
    private final Timeline timeline;
    private final TextView posText, endText;
    private final ImageView playIcon;
    private final View playBtn;
    private final Pill audioPill, subsPill, speedPill, qualityPill;
    private final FrameLayout panelWrap;
    private final LinearLayout sheet;
    private View panelReturnFocus;
    private boolean shown;
    private long pending = -1;

    private final Runnable hideTask = new Runnable() { @Override public void run() { hide(); } };
    private final Runnable commitSeek = new Runnable() {
        @Override public void run() {
            Player p = PlayerControls.this.host.player();
            if (p != null && pending >= 0) p.seekTo(pending);
            pending = -1;
        }
    };
    private final Runnable refreshTask = new Runnable() {
        @Override public void run() {
            refresh();
            h.postDelayed(this, 250);
        }
    };

    private int dp(float v) { return Math.round(v * getResources().getDisplayMetrics().density); }

    public PlayerControls(Context c, Host host, String title, String subtitle, boolean hasNext, boolean hasPrev) {
        super(c);
        this.host = host;

        layer = new FrameLayout(c);
        addView(layer, new LayoutParams(-1, -1));

        View topShade = new View(c);
        topShade.setBackground(new GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM, new int[]{0xCC000000, 0}));
        layer.addView(topShade, new LayoutParams(-1, dp(190), Gravity.TOP));
        View botShade = new View(c);
        botShade.setBackground(new GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM, new int[]{0, 0xF2000000}));
        layer.addView(botShade, new LayoutParams(-1, dp(380), Gravity.BOTTOM));

        // ---- top: back + title
        LinearLayout top = new LinearLayout(c);
        top.setOrientation(LinearLayout.HORIZONTAL);
        top.setGravity(Gravity.CENTER_VERTICAL);
        top.setPadding(dp(44), dp(30), dp(44), 0);
        top.addView(iconButton(R.drawable.ic_back, 48, false, host::close));
        LinearLayout titles = new LinearLayout(c);
        titles.setOrientation(LinearLayout.VERTICAL);
        titles.setPadding(dp(18), 0, 0, 0);
        TextView t = text(title, 26, Color.WHITE, true);
        t.setShadowLayer(8, 0, 2, 0xAA000000);
        titles.addView(t);
        if (subtitle != null && !subtitle.isEmpty()) titles.addView(text(subtitle, 15, 0xFFC4C4D4, false));
        top.addView(titles);
        layer.addView(top, new LayoutParams(-1, -2, Gravity.TOP));

        // ---- bottom: timeline + buttons
        LinearLayout bottom = new LinearLayout(c);
        bottom.setOrientation(LinearLayout.VERTICAL);
        bottom.setPadding(dp(48), 0, dp(48), dp(28));

        LinearLayout times = new LinearLayout(c);
        times.setOrientation(LinearLayout.HORIZONTAL);
        posText = text("0:00", 15, Color.WHITE, true);
        endText = text("", 14, 0xFFC4C4D4, false);
        endText.setGravity(Gravity.END);
        times.addView(posText, new LinearLayout.LayoutParams(0, -2, 1));
        times.addView(endText, new LinearLayout.LayoutParams(0, -2, 3));
        timeline = new Timeline(c);
        bottom.addView(times);
        bottom.addView(timeline, new LinearLayout.LayoutParams(-1, dp(34)));

        LinearLayout row = new LinearLayout(c);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setPadding(0, dp(10), 0, 0);
        if (hasPrev) row.addView(spaced(iconButton(R.drawable.ic_prev, 52, false, host::prev)));
        row.addView(spaced(iconButton(R.drawable.ic_rew, 52, false, () -> scrubBy(-10_000))));
        playBtn = iconButton(R.drawable.ic_pause, 70, true, this::toggle);
        playIcon = (ImageView) playBtn;
        row.addView(spaced(playBtn));
        row.addView(spaced(iconButton(R.drawable.ic_ffwd, 52, false, () -> scrubBy(10_000))));
        if (hasNext) row.addView(spaced(iconButton(R.drawable.ic_next, 52, false, host::next)));
        View spacer = new View(c);
        row.addView(spacer, new LinearLayout.LayoutParams(0, 1, 1));
        audioPill = new Pill(c, R.drawable.ic_audio, "Audio", host::audio);
        subsPill = new Pill(c, R.drawable.ic_subs, "Subtitles", host::subtitles);
        speedPill = new Pill(c, R.drawable.ic_speed, "Speed", host::speed);
        qualityPill = new Pill(c, R.drawable.ic_quality, "Quality", host::quality);
        for (Pill p : new Pill[]{audioPill, subsPill, speedPill, qualityPill}) {
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-2, dp(56));
            lp.leftMargin = dp(12);
            row.addView(p, lp);
        }
        bottom.addView(row);
        layer.addView(bottom, new LayoutParams(-1, -2, Gravity.BOTTOM));

        // ---- side sheet
        panelWrap = new FrameLayout(c);
        panelWrap.setBackgroundColor(0x80000000);
        panelWrap.setVisibility(GONE);
        panelWrap.setOnClickListener(v -> closePanel());
        sheet = new LinearLayout(c);
        sheet.setOrientation(LinearLayout.VERTICAL);
        sheet.setPadding(dp(28), dp(36), dp(28), dp(28));
        GradientDrawable sheetBg = new GradientDrawable();
        sheetBg.setColor(0xF2101018);
        sheetBg.setCornerRadii(new float[]{dp(28), dp(28), 0, 0, 0, 0, dp(28), dp(28)});
        sheet.setBackground(sheetBg);
        sheet.setClickable(true);
        panelWrap.addView(sheet, new LayoutParams(dp(440), -1, Gravity.END));
        addView(panelWrap, new LayoutParams(-1, -1));

        timeline.listener = new Timeline.Listener() {
            @Override public void scrub(long deltaMs) { scrubBy(deltaMs); }
            @Override public void seekTo(float fraction) {
                Player p = host.player();
                if (p == null || p.getDuration() <= 0) return;
                pending = (long) (fraction * p.getDuration());
                h.removeCallbacks(commitSeek);
                h.postDelayed(commitSeek, 250);
                refresh();
            }
        };
        shown = true;
        h.post(refreshTask);
        scheduleHide();
    }

    // ------------------------------------------------------------------------------------ public API

    public boolean isShown2() { return shown; }
    public boolean panelOpen() { return panelWrap.getVisibility() == VISIBLE; }

    public void setValues(String audio, String subs, String speed, String quality) {
        audioPill.setValue(audio);
        subsPill.setValue(subs);
        speedPill.setValue(speed);
        qualityPill.setValue(quality);
    }

    public void release() {
        h.removeCallbacksAndMessages(null);
    }

    public void show() {
        if (!shown) {
            shown = true;
            layer.setVisibility(VISIBLE);
            layer.animate().alpha(1f).setDuration(160).setListener(null).start();
            playBtn.requestFocus();
        }
        scheduleHide();
    }

    public void hide() {
        Player p = host.player();
        if (panelOpen() || p == null || !p.getPlayWhenReady()) { return; } // stay while paused or choosing
        shown = false;
        layer.animate().alpha(0f).setDuration(220).withEndAction(() -> { if (!shown) layer.setVisibility(INVISIBLE); }).start();
    }

    private void scheduleHide() {
        h.removeCallbacks(hideTask);
        h.postDelayed(hideTask, HIDE_AFTER_MS);
    }

    /** Called with every key before normal focus handling; true = handled here. */
    public boolean onKey(KeyEvent e) {
        if (e.getAction() != KeyEvent.ACTION_DOWN) return false;
        int k = e.getKeyCode();
        if (panelOpen()) {
            if (k == KeyEvent.KEYCODE_BACK || k == KeyEvent.KEYCODE_ESCAPE) { closePanel(); return true; }
            return false;
        }
        long step = e.getRepeatCount() > 15 ? 60_000 : e.getRepeatCount() > 5 ? 30_000 : 10_000;
        if (k == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE || k == KeyEvent.KEYCODE_MEDIA_PLAY || k == KeyEvent.KEYCODE_MEDIA_PAUSE) {
            if (k == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE) toggle();
            else host.player().setPlayWhenReady(k == KeyEvent.KEYCODE_MEDIA_PLAY);
            show(); scheduleHide();
            return true;
        }
        if (k == KeyEvent.KEYCODE_MEDIA_REWIND) { show(); scrubBy(-step); return true; }
        if (k == KeyEvent.KEYCODE_MEDIA_FAST_FORWARD) { show(); scrubBy(step); return true; }
        if (!shown) {
            switch (k) {
                case KeyEvent.KEYCODE_DPAD_LEFT: show(); timeline.requestFocus(); scrubBy(-step); return true;
                case KeyEvent.KEYCODE_DPAD_RIGHT: show(); timeline.requestFocus(); scrubBy(step); return true;
                case KeyEvent.KEYCODE_DPAD_CENTER: case KeyEvent.KEYCODE_ENTER: toggle(); show(); return true;
                case KeyEvent.KEYCODE_DPAD_UP: case KeyEvent.KEYCODE_DPAD_DOWN: case KeyEvent.KEYCODE_MENU: show(); return true;
                default: return false;
            }
        }
        scheduleHide();
        if (k == KeyEvent.KEYCODE_BACK) { hide(); if (!shown) return true; /* paused: fall through to leave */ }
        return false;
    }

    private void toggle() {
        Player p = host.player();
        if (p == null) return;
        p.setPlayWhenReady(!p.getPlayWhenReady());
        refresh();
        scheduleHide();
    }

    private void scrubBy(long deltaMs) {
        Player p = host.player();
        if (p == null) return;
        long dur = p.getDuration() > 0 ? p.getDuration() : Long.MAX_VALUE;
        long base = pending >= 0 ? pending : p.getCurrentPosition();
        pending = Math.max(0, Math.min(dur - 1000, base + deltaMs));
        h.removeCallbacks(commitSeek);
        h.postDelayed(commitSeek, 450);
        show();
        refresh();
    }

    private void refresh() {
        Player p = host.player();
        if (p == null || !shown) return;
        long dur = Math.max(0, p.getDuration() == androidx.media3.common.C.TIME_UNSET ? 0 : p.getDuration());
        long pos = pending >= 0 ? pending : p.getCurrentPosition();
        timeline.set(pos, dur, p.getBufferedPosition());
        posText.setText(fmt(pos));
        if (dur > 0) {
            String ends = DateFormat.getTimeInstance(DateFormat.SHORT).format(new Date(System.currentTimeMillis() + (long) ((dur - pos) / Math.max(0.1f, p.getPlaybackParameters().speed))));
            endText.setText(fmt(dur) + "   ·   ends " + ends);
        }
        playIcon.setImageResource(p.getPlayWhenReady() ? R.drawable.ic_pause : R.drawable.ic_play);
    }

    private static String fmt(long ms) {
        long s = Math.max(0, ms / 1000);
        return s >= 3600 ? String.format(Locale.US, "%d:%02d:%02d", s / 3600, s / 60 % 60, s % 60) : String.format(Locale.US, "%d:%02d", s / 60, s % 60);
    }

    // ------------------------------------------------------------------------------------ side sheet

    public void showPanel(String title, String[] labels, int checked, Pick pick) {
        panelReturnFocus = findFocus();
        sheet.removeAllViews();
        TextView t = text(title, 24, Color.WHITE, true);
        t.setPadding(dp(12), 0, 0, dp(14));
        sheet.addView(t);
        LinearLayout list = new LinearLayout(getContext());
        list.setOrientation(LinearLayout.VERTICAL);
        View focus = null;
        for (int i = 0; i < labels.length; i++) {
            final int idx = i;
            LinearLayout rowV = new LinearLayout(getContext());
            rowV.setOrientation(LinearLayout.HORIZONTAL);
            rowV.setGravity(Gravity.CENTER_VERTICAL);
            rowV.setPadding(dp(16), 0, dp(16), 0);
            rowV.setFocusable(true);
            rowV.setClickable(true);
            TextView check = text(i == checked ? "✓" : "", 20, ACCENT, true);
            TextView label = text(labels[i], 18, Color.WHITE, i == checked);
            rowV.addView(check, new LinearLayout.LayoutParams(dp(34), -2));
            rowV.addView(label, new LinearLayout.LayoutParams(0, -2, 1));
            rowBg(rowV, check, label, false);
            rowV.setOnFocusChangeListener((v, f) -> rowBg(rowV, check, label, f));
            rowV.setOnClickListener(v -> { closePanel(); if (pick != null) pick.on(idx); });
            list.addView(rowV, new LinearLayout.LayoutParams(-1, dp(56)));
            if (i == Math.max(checked, 0) || focus == null) { if (i == Math.max(checked, 0)) focus = rowV; else if (focus == null) focus = rowV; }
        }
        ScrollView sv = new ScrollView(getContext());
        sv.setFillViewport(false);
        sv.addView(list);
        sheet.addView(sv, new LinearLayout.LayoutParams(-1, 0, 1));
        panelWrap.setVisibility(VISIBLE);
        panelWrap.setAlpha(0f);
        sheet.setTranslationX(dp(60));
        panelWrap.animate().alpha(1f).setDuration(160).start();
        sheet.animate().translationX(0).setDuration(200).start();
        h.removeCallbacks(hideTask);
        if (focus != null) focus.requestFocus();
    }

    private void rowBg(View row, TextView check, TextView label, boolean focused) {
        GradientDrawable g = new GradientDrawable(GradientDrawable.Orientation.LEFT_RIGHT, focused ? new int[]{ACCENT, ACCENT2} : new int[]{0, 0});
        g.setCornerRadius(dp(14));
        row.setBackground(g);
        label.setTextColor(Color.WHITE);
        check.setTextColor(focused ? Color.WHITE : ACCENT);
    }

    public void closePanel() {
        if (!panelOpen()) return;
        panelWrap.animate().alpha(0f).setDuration(140).withEndAction(() -> panelWrap.setVisibility(GONE)).start();
        if (panelReturnFocus != null) panelReturnFocus.requestFocus();
        scheduleHide();
    }

    // ------------------------------------------------------------------------------------ widgets

    private TextView text(String s, float sp, int color, boolean bold) {
        TextView t = new TextView(getContext());
        t.setText(s);
        t.setTextSize(sp);
        t.setTextColor(color);
        t.setTypeface(Typeface.create("sans-serif-medium", bold ? Typeface.BOLD : Typeface.NORMAL));
        return t;
    }

    private View spaced(View v) {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(v.getLayoutParams());
        lp.rightMargin = dp(14);
        v.setLayoutParams(lp);
        return v;
    }

    private ImageView iconButton(int res, int sizeDp, boolean primary, Runnable onClick) {
        ImageView b = new ImageView(getContext());
        b.setImageResource(res);
        b.setScaleType(ImageView.ScaleType.CENTER_INSIDE);
        int pad = dp(sizeDp * 0.27f);
        b.setPadding(pad, pad, pad, pad);
        b.setFocusable(true);
        b.setClickable(true);
        b.setLayoutParams(new LinearLayout.LayoutParams(dp(sizeDp), dp(sizeDp)));
        styleIcon(b, primary, false);
        b.setOnFocusChangeListener((v, f) -> {
            styleIcon(b, primary, f);
            b.animate().scaleX(f ? 1.16f : 1f).scaleY(f ? 1.16f : 1f).setDuration(120).start();
            if (f) scheduleHide();
        });
        b.setOnClickListener(v -> onClick.run());
        return b;
    }

    private void styleIcon(ImageView b, boolean primary, boolean focused) {
        GradientDrawable g = new GradientDrawable(GradientDrawable.Orientation.TL_BR,
            primary ? new int[]{ACCENT, ACCENT2} : focused ? new int[]{Color.WHITE, Color.WHITE} : new int[]{0x38FFFFFF, 0x38FFFFFF});
        g.setShape(GradientDrawable.OVAL);
        if (primary && focused) g.setStroke(dp(3), Color.WHITE);
        b.setBackground(g);
        b.setColorFilter(!primary && focused ? DARK : Color.WHITE);
    }

    /** A labelled button: small caption over the current value ("Audio / English 5.1"). */
    private class Pill extends LinearLayout {
        private final TextView tv;
        private final ImageView icon;
        private final String caption;
        private boolean focusedNow;

        Pill(Context c, int iconRes, String caption, Runnable onClick) {
            super(c);
            this.caption = caption;
            setOrientation(HORIZONTAL);
            setGravity(Gravity.CENTER_VERTICAL);
            setPadding(dp(18), 0, dp(22), 0);
            setFocusable(true);
            setClickable(true);
            icon = new ImageView(c);
            icon.setImageResource(iconRes);
            addView(icon, new LayoutParams(dp(26), dp(26)));
            tv = new TextView(c);
            tv.setPadding(dp(10), 0, 0, 0);
            tv.setMaxWidth(dp(190));
            tv.setSingleLine(false);
            tv.setMaxLines(2);
            addView(tv);
            style(false);
            setValue("");
            setOnFocusChangeListener((v, f) -> {
                focusedNow = f;
                style(f);
                animate().scaleX(f ? 1.08f : 1f).scaleY(f ? 1.08f : 1f).setDuration(120).start();
                if (f) scheduleHide();
                setValue(lastValue);
            });
            setOnClickListener(v -> onClick.run());
        }

        private String lastValue = "";

        void setValue(String value) {
            lastValue = value == null ? "" : value;
            SpannableString sp = new SpannableString(caption.toUpperCase(Locale.US) + "\n" + (lastValue.isEmpty() ? " " : lastValue));
            int split = caption.length();
            sp.setSpan(new AbsoluteSizeSpan(11, true), 0, split, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
            sp.setSpan(new ForegroundColorSpan(focusedNow ? 0xFF555566 : 0xFFB8B8CC), 0, split, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
            sp.setSpan(new AbsoluteSizeSpan(15, true), split + 1, sp.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
            sp.setSpan(new ForegroundColorSpan(focusedNow ? DARK : Color.WHITE), split + 1, sp.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
            tv.setText(sp);
        }

        private void style(boolean f) {
            GradientDrawable g = new GradientDrawable();
            g.setCornerRadius(dp(28));
            g.setColor(f ? Color.WHITE : 0x38FFFFFF);
            setBackground(g);
            icon.setColorFilter(f ? DARK : Color.WHITE);
        }
    }

    /** The progress bar: buffered (faint), played (accent gradient), thumb. Left/Right scrub when focused. */
    private static class Timeline extends View {
        interface Listener { void scrub(long deltaMs); void seekTo(float fraction); }
        Listener listener;
        private long pos, dur, buf;
        private final Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final RectF r = new RectF();

        Timeline(Context c) {
            super(c);
            setFocusable(true);
            setClickable(true);
        }

        void set(long pos, long dur, long buf) {
            this.pos = pos; this.dur = dur; this.buf = buf;
            invalidate();
        }

        @Override protected void onFocusChanged(boolean gained, int d, android.graphics.Rect rect) {
            super.onFocusChanged(gained, d, rect);
            invalidate();
        }

        @Override protected void onDraw(Canvas c) {
            float d = getResources().getDisplayMetrics().density;
            float w = getWidth(), cy = getHeight() / 2f;
            float th = (isFocused() ? 8 : 5) * d;
            p.setShader(null);
            p.setColor(0x44FFFFFF);
            r.set(0, cy - th / 2, w, cy + th / 2);
            c.drawRoundRect(r, th, th, p);
            if (dur > 0) {
                p.setColor(0x66FFFFFF);
                r.set(0, cy - th / 2, w * Math.min(1f, buf / (float) dur), cy + th / 2);
                c.drawRoundRect(r, th, th, p);
                float x = w * Math.min(1f, pos / (float) dur);
                p.setShader(new LinearGradient(0, 0, Math.max(1, w), 0, ACCENT, ACCENT2, Shader.TileMode.CLAMP));
                r.set(0, cy - th / 2, Math.max(x, th), cy + th / 2);
                c.drawRoundRect(r, th, th, p);
                p.setShader(null);
                p.setColor(Color.WHITE);
                c.drawCircle(x, cy, (isFocused() ? 12 : 8) * d, p);
            }
        }

        @Override public boolean onKeyDown(int k, KeyEvent e) {
            if (k == KeyEvent.KEYCODE_DPAD_LEFT || k == KeyEvent.KEYCODE_DPAD_RIGHT) {
                long step = e.getRepeatCount() > 15 ? 60_000 : e.getRepeatCount() > 5 ? 30_000 : 10_000;
                if (listener != null) listener.scrub(k == KeyEvent.KEYCODE_DPAD_LEFT ? -step : step);
                return true;
            }
            return super.onKeyDown(k, e);
        }

        @Override public boolean onTouchEvent(MotionEvent e) {
            if (listener != null && getWidth() > 0 && (e.getAction() == MotionEvent.ACTION_DOWN || e.getAction() == MotionEvent.ACTION_MOVE)) {
                listener.seekTo(Math.max(0f, Math.min(1f, e.getX() / getWidth())));
                return true;
            }
            return super.onTouchEvent(e);
        }
    }
}
