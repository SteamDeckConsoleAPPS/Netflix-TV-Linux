package io.github.slaveitgr.netflixtv;

import android.view.Surface;

/** Deliberately reports no renderer, JS runtime, sign-in or playback connection. */
final class DisconnectedRuntimeBridge implements NativeRuntimeBridge {
    private State state = State.DISCONNECTED;
    public State state() { return state; }
    public void start() { }
    public void resume() { }
    public void pause() { }
    public void stop() { }
    public void surfaceAvailable(Surface surface) { }
    public void surfaceDestroyed() { }
    public boolean key(KeyContract.Action action, boolean down, boolean repeat) { return false; }
    public void close() { state = State.CLOSED; }
}
