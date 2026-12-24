package gr.argyrismitsos.fleetserver;

import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.Consumer;

/** One SQLite/Rhino writer, bounded priorities and reserved interactive capacity. */
final class IndependentWorkQueue extends ThreadPoolExecutor {
    enum Lane { LOCAL, API_READ, API_WRITE, PROJECTION, BACKGROUND, BACKUP_CAPTURE, PROBE }

    final class Task<T> extends FutureTask<T> implements Comparable<Task<?>> {
        final int priority;
        final Lane lane;
        final long order = sequence.getAndIncrement();
        final long queuedAt = System.nanoTime();
        volatile long startedAt, finishedAt;
        private final Runnable cleanup;
        private final Consumer<T> discard;
        private boolean started, abandoned, disposed;

        Task(Callable<T> call, int priority, Lane lane, Runnable cleanup, Consumer<T> discard) {
            super(call);
            this.priority = priority;
            this.lane = lane;
            this.cleanup = cleanup;
            this.discard = discard;
        }

        @Override public int compareTo(Task<?> other) {
            int rank = Integer.compare(priority, other.priority);
            return rank != 0 ? rank : Long.compare(order, other.order);
        }

        @Override public void run() {
            synchronized (this) {
                if (isCancelled()) return;
                started = true;
            }
            startedAt = System.nanoTime();
            active = this;
            try {
                super.run();
            } finally {
                active = null;
                Thread.interrupted();
            }
        }

        // A caller timeout cannot decide the outcome of an already running transaction.
        synchronized boolean cancelPending() {
            if (started || !cancel(false)) return false;
            remove(this);
            return true;
        }

        synchronized boolean abandon() {
            abandoned = true;
            boolean cancelled = cancelPending();
            discardIfAbandoned();
            return cancelled;
        }

        /** The snapshot caller retains its database and backup directory until capture returns. */
        T awaitOwnedResult(boolean interrupted) throws ExecutionException {
            try {
                for (;;) {
                    try { return get(); }
                    catch (InterruptedException stopped) { interrupted = true; }
                }
            } finally {
                if (interrupted) Thread.currentThread().interrupt();
            }
        }

        @Override protected synchronized void done() {
            if (!isCancelled()) {
                finishedAt = System.nanoTime();
                lastCompletedAt = System.currentTimeMillis();
                try {
                    get();
                    lastSucceededAt = lastCompletedAt;
                } catch (ExecutionException failed) {
                    // Keep the separate timestamp for work that completed successfully.
                } catch (InterruptedException stopped) {
                    Thread.currentThread().interrupt();
                }
            }
            try {
                if (cleanup != null) cleanup.run();
            } finally {
                discardIfAbandoned();
            }
        }

        private void discardIfAbandoned() {
            if (discard == null || !abandoned || disposed || !isDone() || isCancelled()) return;
            disposed = true;
            try {
                discard.accept(get());
            } catch (ExecutionException failed) {
                // A failed operation has no response to dispose of.
            } catch (InterruptedException stopped) {
                Thread.currentThread().interrupt();
            }
        }
    }

    private static final class Queue extends PriorityBlockingQueue<Runnable> {
        @Override public synchronized boolean offer(Runnable value) {
            int priority = ((IndependentWorkQueue.Task<?>) value).priority;
            int maximum = priority >= 2 ? 24 : priority == 1 ? 28 : 32;
            return size() < maximum && super.offer(value);
        }
    }

    private final AtomicLong sequence = new AtomicLong();
    private volatile Task<?> active, stalled;
    private volatile Thread worker;
    volatile long lastCompletedAt, lastSucceededAt;

    IndependentWorkQueue() {
        super(1, 1, 0, TimeUnit.MILLISECONDS, new Queue());
        setThreadFactory(task -> {
            Thread thread = new Thread(task, "fleet-direct-writer");
            worker = thread;
            return thread;
        });
    }

    <T> Task<T> submit(Callable<T> call, int priority) {
        return submit(call, priority, Lane.LOCAL, null, null);
    }

    <T> Task<T> submit(Callable<T> call, int priority, Lane lane, Runnable cleanup, Consumer<T> discard) {
        if (priority < 0 || priority > 2) throw new IllegalArgumentException("Invalid work priority");
        Task<T> task = new Task<>(call, priority, lane, cleanup, discard);
        execute(task);
        return task;
    }

    boolean onWriter() { return Thread.currentThread() == worker; }
    Task<?> active() { return active; }
    void markStalled(Task<?> task) { stalled = task; }

    boolean stalled() {
        Task<?> running = active;
        return running != null && running == stalled;
    }
    StackTraceElement[] writerStack() {
        Thread thread = worker;
        return thread == null ? new StackTraceElement[0] : thread.getStackTrace();
    }

    long oldestWaitMs() {
        long now = System.nanoTime(), oldest = 0;
        for (Runnable pending : getQueue()) {
            oldest = Math.max(oldest, now - ((Task<?>) pending).queuedAt);
        }
        return TimeUnit.NANOSECONDS.toMillis(oldest);
    }
}
