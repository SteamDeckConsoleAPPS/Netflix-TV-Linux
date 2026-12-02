package io.github.slaveitgr.netflixtv;

import android.view.Surface;

/**
 * Future JNI runtime boundary. Activity calls are ordered on the UI thread.
 * Implementations must queue native work, release a destroyed Surface, and never
 * retain the Activity. Returning false leaves navigation with the status screen.
 */
public interface NativeRuntimeBridge extends AutoCloseable {
    enum State { DISCONNECTED, STARTING, READY, FAILED, CLOSED }
    State state();
    void start();
    void resume();
    void pause();
    void stop();
    void surfaceAvailable(Surface surface);
    void surfaceDestroyed();
    boolean key(KeyContract.Action action, boolean down, boolean repeat);
    @Override void close();
}
