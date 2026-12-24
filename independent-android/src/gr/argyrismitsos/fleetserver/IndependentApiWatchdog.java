package gr.argyrismitsos.fleetserver;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.concurrent.TimeUnit;

/** Observes the same API lane from the service's independent watchdog thread. */
final class IndependentApiWatchdog {
    static final long PROBE_MS = 3000;
    private static final long NORMAL_MS = 30000;
    private static final long STALLED_MS = 65000;

    interface Diagnostics {
        void record(JSONObject event) throws Exception;
    }

    private final Diagnostics diagnostics;
    private IndependentWorkQueue.Task<String> probe;
    private long deadline, nextProbe;
    private int failures;
    private volatile long lastReadyAt;
    private volatile JSONObject publicState = new JSONObject(), privateState = new JSONObject();
    private String state = "unknown", reason = "starting";
    private long measuredAt, probeMs, lastObserved;

    IndependentApiWatchdog(Diagnostics diagnostics) {
        this.diagnostics = diagnostics;
    }

    void tick(IndependentWorkQueue queue, java.util.concurrent.Callable<String> check,
              IndependentHttps origin, boolean paused, long now) throws Exception {
        if (queue == null || queue.isShutdown() || paused) {
            if (probe != null && (probe.isDone() || probe.cancelPending())) probe = null;
            nextProbe = now;
            failures = 0;
            observe("unknown", paused ? "host_paused" : "runtime_starting", queue, origin, now);
            return;
        }

        if (probe != null && probe.finishedAt != 0) {
            String result;
            try { result = probe.get(); }
            catch (java.util.concurrent.ExecutionException failure) { result = "runtime_error"; }
            probeMs = TimeUnit.NANOSECONDS.toMillis(probe.finishedAt - probe.queuedAt);
            probe = null;
            if ("ok".equals(result) && probeMs <= PROBE_MS) {
                lastReadyAt = System.currentTimeMillis();
                failures = 0;
                nextProbe = now + NORMAL_MS;
                observe("ready", "ok", queue, origin, now);
            } else {
                failed("ok".equals(result) ? "probe_timeout" : result, queue, origin, now);
            }
        } else if (probe != null && now >= deadline && now >= nextProbe) {
            boolean pending = probe.cancelPending();
            if (pending) probe = null;
            probeMs = now - deadline + PROBE_MS;
            failed(pending ? "queue_wait" : "probe_timeout", queue, origin, now);
        } else if (probe == null && now >= nextProbe) {
            try {
                probe = queue.submit(check, 1, IndependentWorkQueue.Lane.PROBE, null, null);
                deadline = now + PROBE_MS;
            } catch (java.util.concurrent.RejectedExecutionException busy) {
                failed("queue_full", queue, origin, now);
            }
        }
        if (now - lastObserved >= 2000) snapshot(queue, origin, now);
    }

    private void failed(String code, IndependentWorkQueue queue, IndependentHttps origin, long now) throws Exception {
        failures = Math.min(7, failures + 1);
        IndependentWorkQueue.Task<?> active = queue.active();
        boolean stalled = failures >= 2 && active != null && age(active.startedAt) >= STALLED_MS;
        if (stalled) queue.markStalled(active);
        nextProbe = now + Math.min(60000, 5000L << failures);
        observe(failures == 1 ? "degraded" : "unavailable",
                stalled ? "writer_stalled" : code, queue, origin, now);
    }

    private void observe(String nextState, String nextReason, IndependentWorkQueue queue,
                         IndependentHttps origin, long now) throws Exception {
        boolean changed = !state.equals(nextState) || !reason.equals(nextReason);
        state = nextState;
        reason = nextReason;
        measuredAt = System.currentTimeMillis();
        snapshot(queue, origin, now);
        if (changed) {
            JSONObject event = new JSONObject(privateState.toString());
            if (!"ok".equals(reason) && queue != null && queue.active() != null) {
                JSONArray stack = new JSONArray();
                for (StackTraceElement frame : queue.writerStack()) {
                    String name = frame.getClassName();
                    if (name.startsWith("gr.argyrismitsos.") || name.startsWith("android.database.sqlite.")
                            || name.startsWith("org.sqlite.database.sqlite.") || name.startsWith("org.mozilla.javascript.") || name.startsWith("java.util.concurrent.")
                            || name.startsWith("java.net.") || name.startsWith("com.android.org.conscrypt.")) {
                        stack.put(name + "." + frame.getMethodName() + ":" + frame.getLineNumber());
                    }
                    if (stack.length() == 12) break;
                }
                event.put("writerStack", stack);
            }
            diagnostics.record(event);
        }
    }

    private void snapshot(IndependentWorkQueue queue, IndependentHttps origin, long now) throws Exception {
        lastObserved = now;
        String readiness = "ready".equals(state) && System.currentTimeMillis() - lastReadyAt > 90000
                ? "unknown" : state;
        JSONObject status = new JSONObject().put("readiness", readiness).put("observedAt", measuredAt)
                .put("lastReadyAt", lastReadyAt == 0 ? JSONObject.NULL : lastReadyAt);
        publicState = status;
        JSONObject details = new JSONObject(status.toString()).put("reason", reason).put("failures", failures)
                .put("probeMs", probeMs).put("escalation", "writer_stalled".equals(reason) ? "operator_review" : "none");
        if (queue != null) {
            IndependentWorkQueue.Task<?> active = queue.active();
            details.put("queueDepth", queue.getQueue().size()).put("queueOldestMs", queue.oldestWaitMs())
                    .put("activeLane", active == null ? "idle" : active.lane.name())
                    .put("activeMs", active == null ? 0 : age(active.startedAt))
                    .put("lastCompletedAt", queue.lastCompletedAt).put("lastSucceededAt", queue.lastSucceededAt);
        }
        if (origin != null) details.put("connections", origin.connectionMetrics());
        privateState = details;
    }

    private static long age(long started) {
        return TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started);
    }

    JSONObject health() throws Exception {
        JSONObject snapshot = new JSONObject(publicState.toString());
        if (snapshot.optString("readiness", "unknown").equals("ready")
                && System.currentTimeMillis() - lastReadyAt > 90000) snapshot.put("readiness", "unknown");
        if (!snapshot.has("readiness")) snapshot.put("readiness", "unknown").put("observedAt", 0).put("lastReadyAt", JSONObject.NULL);
        return snapshot;
    }

    JSONObject details() throws Exception { return new JSONObject(privateState.toString()); }
}
