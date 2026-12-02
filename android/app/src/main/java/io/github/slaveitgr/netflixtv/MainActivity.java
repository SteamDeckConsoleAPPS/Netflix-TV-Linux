package io.github.slaveitgr.netflixtv;

import android.app.Activity;
import android.graphics.Color;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.InputDevice;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import java.util.EnumSet;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

/** Native Android TV host milestone; no WebView, external app or service login. */
public final class MainActivity extends Activity {
    private final NativeRuntimeBridge runtime = new DisconnectedRuntimeBridge();
    private final Handler inputHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService checks = Executors.newSingleThreadExecutor();
    private Future<?> pendingCheck;
    private boolean resumed, destroyed;
    private KeyContract.Action axisHeld;
    private final EnumSet<KeyContract.Action> heldKeys = EnumSet.noneOf(KeyContract.Action.class);
    private TextView inputStatus, report;
    private Button checkButton;
    private final Runnable axisRepeat = new Runnable() {
        @Override public void run() {
            if (!resumed || axisHeld == null) return;
            deliver(axisHeld, true, true, true);
            inputHandler.postDelayed(this, 100);
        }
    };

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        fullscreen();
        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setPadding(dp(48), dp(28), dp(48), dp(24));
        content.setBackgroundColor(Color.rgb(16, 16, 16));
        content.addView(text("Netflix TV · Android preview", 30, Color.WHITE));
        content.addView(text("Runtime not connected", 23, Color.rgb(255, 170, 170)));
        content.addView(text("This first Android TV build provides the native host, controller input and a local device check. The TV interface, sign-in and playback are not connected yet.", 17, Color.LTGRAY));

        LinearLayout actions = new LinearLayout(this);
        actions.setPadding(0, dp(12), 0, dp(8));
        checkButton = new Button(this);
        checkButton.setText("Check this device");
        checkButton.setAllCaps(false);
        checkButton.setOnClickListener(view -> checkDevice());
        actions.addView(checkButton, new LinearLayout.LayoutParams(dp(240), dp(56)));
        Button close = new Button(this);
        close.setText("Close"); close.setAllCaps(false);
        close.setOnClickListener(view -> finish());
        LinearLayout.LayoutParams closeParams = new LinearLayout.LayoutParams(dp(150), dp(56));
        closeParams.setMarginStart(dp(16));
        actions.addView(close, closeParams);
        content.addView(actions);

        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setFocusable(true);
        report = text("No device query has run. The check reads public Android DRM and decoder capabilities only. It does not open a DRM session or contact a service.", 17, Color.WHITE);
        report.setPadding(0, dp(8), dp(16), dp(8));
        scroll.addView(report);
        content.addView(scroll, new LinearLayout.LayoutParams(-1, 0, 1));
        inputStatus = text("D-pad / left stick · A or OK selects · B or Back closes", 15, Color.LTGRAY);
        content.addView(inputStatus);
        setContentView(content);
        checkButton.requestFocus();
    }

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }
    private TextView text(String value, int size, int color) {
        TextView view = new TextView(this);
        view.setText(value); view.setTextSize(size); view.setTextColor(color);
        view.setPadding(0, dp(4), 0, dp(4));
        return view;
    }

    private void fullscreen() {
        getWindow().setFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN, WindowManager.LayoutParams.FLAG_FULLSCREEN);
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_FULLSCREEN
                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                | View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
    }

    private void checkDevice() {
        if (pendingCheck != null && !pendingCheck.isDone()) return;
        checkButton.setEnabled(false);
        report.setText("Reading local Android capabilities…");
        pendingCheck = checks.submit(() -> {
            String value;
            try { value = LocalDeviceCapabilities.query(); }
            catch (RuntimeException ignored) { value = "DEVICE_QUERY_UNAVAILABLE"; }
            final String result = value;
            runOnUiThread(() -> {
                if (destroyed || isFinishing()) return;
                report.setText(result);
                checkButton.setEnabled(true);
            });
        });
    }

    private boolean deliver(KeyContract.Action action, boolean down, boolean repeat, boolean localAxis) {
        if (down) heldKeys.add(action); else heldKeys.remove(action);
        if (inputStatus != null) inputStatus.setText(KeyContract.line(action, down, repeat));
        if (runtime.key(action, down, repeat)) return true;
        if (localAxis && down) {
            int direction = switch (action) {
                case UP -> View.FOCUS_UP;
                case DOWN -> View.FOCUS_DOWN;
                case LEFT -> View.FOCUS_LEFT;
                case RIGHT -> View.FOCUS_RIGHT;
                default -> 0;
            };
            View current = getCurrentFocus();
            View next = current == null || direction == 0 ? null : current.focusSearch(direction);
            if (next != null) next.requestFocus();
        }
        return false;
    }

    @Override public boolean dispatchKeyEvent(KeyEvent event) {
        KeyContract.Action action = KeyContract.forKeyCode(event.getKeyCode());
        if (resumed && action != null && (event.getAction() == KeyEvent.ACTION_DOWN || event.getAction() == KeyEvent.ACTION_UP)) {
            boolean down = event.getAction() == KeyEvent.ACTION_DOWN;
            if (deliver(action, down, down && event.getRepeatCount() > 0, false)) return true;
            if (action == KeyContract.Action.ENTER) {
                View focused = getCurrentFocus();
                if (focused != null && focused.isClickable()) {
                    if (down && event.getRepeatCount() == 0) focused.performClick();
                    return true;
                }
            }
            if (action == KeyContract.Action.BACK && event.getKeyCode() != KeyEvent.KEYCODE_BACK) {
                if (!down) finish();
                return true;
            }
        }
        return super.dispatchKeyEvent(event);
    }

    @Override public boolean onGenericMotionEvent(MotionEvent event) {
        if (resumed && event.isFromSource(InputDevice.SOURCE_JOYSTICK) && event.getAction() == MotionEvent.ACTION_MOVE) {
            KeyContract.Action next = KeyContract.forAxes(event.getAxisValue(MotionEvent.AXIS_X), event.getAxisValue(MotionEvent.AXIS_Y),
                    event.getAxisValue(MotionEvent.AXIS_HAT_X), event.getAxisValue(MotionEvent.AXIS_HAT_Y));
            if (next != axisHeld) {
                releaseAxis(); axisHeld = next;
                if (next != null) { deliver(next, true, false, true); inputHandler.postDelayed(axisRepeat, 400); }
            }
            return true;
        }
        return super.onGenericMotionEvent(event);
    }

    private void releaseAxis() {
        inputHandler.removeCallbacks(axisRepeat);
        if (axisHeld != null) deliver(axisHeld, false, false, false);
        axisHeld = null;
    }

    private void releaseInput() {
        releaseAxis();
        for (KeyContract.Action action : KeyContract.Action.values()) {
            if (heldKeys.contains(action)) deliver(action, false, false, false);
        }
    }

    @Override protected void onStart() { super.onStart(); runtime.start(); }
    @Override protected void onResume() { super.onResume(); resumed = true; runtime.resume(); }
    @Override protected void onPause() { resumed = false; releaseInput(); runtime.pause(); super.onPause(); }
    @Override protected void onStop() { runtime.stop(); super.onStop(); }
    @Override protected void onDestroy() {
        destroyed = true; inputHandler.removeCallbacksAndMessages(null);
        if (pendingCheck != null) pendingCheck.cancel(true);
        checks.shutdownNow(); runtime.surfaceDestroyed(); runtime.close();
        super.onDestroy();
    }
    @Override public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) fullscreen(); else releaseInput();
    }
}
