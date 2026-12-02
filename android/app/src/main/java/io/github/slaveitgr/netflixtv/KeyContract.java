package io.github.slaveitgr.netflixtv;

/** Platform-independent mapping to the desktop renderer's KEY name/down/repeat protocol. */
public final class KeyContract {
    private KeyContract() { }

    public enum Action {
        UP("up"), DOWN("down"), LEFT("left"), RIGHT("right"), ENTER("enter"), BACK("back");
        public final String wireName;
        Action(String wireName) { this.wireName = wireName; }
    }

    // Android KeyEvent public constant values; kept independent of android.jar for host tests.
    public static Action forKeyCode(int code) {
        return switch (code) {
            case 19 -> Action.UP;
            case 20 -> Action.DOWN;
            case 21 -> Action.LEFT;
            case 22 -> Action.RIGHT;
            case 23, 66, 96, 160 -> Action.ENTER; // DPAD_CENTER, ENTER, BUTTON_A, NUMPAD_ENTER
            case 4, 97, 111 -> Action.BACK; // BACK, BUTTON_B, ESCAPE
            default -> null;
        };
    }

    public static Action forAxes(float x, float y, float hatX, float hatY) {
        if (!Float.isFinite(x) || !Float.isFinite(y) || !Float.isFinite(hatX) || !Float.isFinite(hatY)) return null;
        if (Math.abs(hatX) >= 0.5f || Math.abs(hatY) >= 0.5f) { x = hatX; y = hatY; }
        if (Math.max(Math.abs(x), Math.abs(y)) < 0.5f) return null;
        if (Math.abs(x) > Math.abs(y)) return x < 0 ? Action.LEFT : Action.RIGHT;
        return y < 0 ? Action.UP : Action.DOWN;
    }

    public static String line(Action action, boolean down, boolean repeat) {
        if (action == null) throw new IllegalArgumentException("INPUT_ACTION_REQUIRED");
        return "KEY " + action.wireName + " " + (down ? "1" : "0") + " " + (down && repeat ? "1" : "0");
    }
}
