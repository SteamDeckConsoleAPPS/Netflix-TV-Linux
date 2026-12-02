package io.github.slaveitgr.netflixtv;

public final class KeyContractTest {
    private static void check(boolean condition) { if (!condition) throw new AssertionError("INPUT_CONTRACT_FAILED"); }
    public static void main(String[] args) {
        check(KeyContract.forKeyCode(19) == KeyContract.Action.UP);
        check(KeyContract.forKeyCode(20) == KeyContract.Action.DOWN);
        check(KeyContract.forKeyCode(21) == KeyContract.Action.LEFT);
        check(KeyContract.forKeyCode(22) == KeyContract.Action.RIGHT);
        for (int code : new int[]{23, 66, 96, 160}) check(KeyContract.forKeyCode(code) == KeyContract.Action.ENTER);
        for (int code : new int[]{4, 97, 111}) check(KeyContract.forKeyCode(code) == KeyContract.Action.BACK);
        for (int code : new int[]{0, -1, 24, 25, 82, Integer.MAX_VALUE}) check(KeyContract.forKeyCode(code) == null);
        check(KeyContract.forAxes(0.49f, 0, 0, 0) == null);
        check(KeyContract.forAxes(-0.9f, 0.1f, 0, 0) == KeyContract.Action.LEFT);
        check(KeyContract.forAxes(0, 0.9f, 0, 0) == KeyContract.Action.DOWN);
        check(KeyContract.forAxes(0.9f, 0, 0, -1) == KeyContract.Action.UP);
        check(KeyContract.forAxes(0, 0, 1, 0) == KeyContract.Action.RIGHT);
        check(KeyContract.forAxes(Float.NaN, 0, 0, 0) == null);
        check(KeyContract.forAxes(0, Float.POSITIVE_INFINITY, 0, 0) == null);
        check(KeyContract.line(KeyContract.Action.LEFT, true, false).equals("KEY left 1 0"));
        check(KeyContract.line(KeyContract.Action.UP, true, true).equals("KEY up 1 1"));
        check(KeyContract.line(KeyContract.Action.ENTER, false, true).equals("KEY enter 0 0"));
        try { KeyContract.line(null, true, false); throw new AssertionError("MISSING_ACTION_ACCEPTED"); }
        catch (IllegalArgumentException expected) { check(expected.getMessage().equals("INPUT_ACTION_REQUIRED")); }
        System.out.println("KeyContract: PASS");
    }
}
