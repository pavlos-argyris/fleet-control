package gr.argyrismitsos.fleetdirect;

import java.util.concurrent.Executor;
import java.util.function.IntConsumer;

/** Coalesces wakeups on the existing Fleet sync lane. */
final class FleetCloudWakeup {
    static final int PERIODIC = 0;
    static final int STARTUP = 1;
    static final int RECONNECT = 2;
    static final int MANUAL = 3;

    private final Executor executor;
    private boolean running;
    private int pending;

    FleetCloudWakeup(Executor executor) { this.executor = executor; }

    void schedule(int reason, IntConsumer work) {
        synchronized (this) {
            if (running) {
                pending = Math.max(pending, reason);
                return;
            }
            running = true;
        }
        executor.execute(() -> drain(reason, work));
    }

    private void drain(int reason, IntConsumer work) {
        try {
            for (;;) {
                work.accept(reason);
                synchronized (this) {
                    if (pending == PERIODIC) {
                        running = false;
                        return;
                    }
                    reason = pending;
                    pending = PERIODIC;
                }
            }
        } catch (RuntimeException failure) {
            int queued;
            synchronized (this) {
                queued = pending;
                pending = PERIODIC;
                running = false;
            }
            if (queued != PERIODIC) schedule(queued, work);
            throw failure;
        }
    }

    static boolean due(long now, long deadline, int reason, boolean capacityLimited) {
        return deadline <= now || reason != PERIODIC && !capacityLimited;
    }
}
