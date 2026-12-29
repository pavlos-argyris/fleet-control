package gr.argyrismitsos.fleetserver;

import java.io.BufferedInputStream;
import java.io.DataInputStream;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.cert.CertificateException;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import javax.net.ssl.SSLParameters;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;
import org.json.JSONObject;

/** Listener-lane policy. Local transport health is independent of API/SQLite readiness. */
final class IndependentHttpsWatchdog {
    private static final long INITIAL_COOLDOWN_MS = 120_000L;
    private static final long MAX_COOLDOWN_MS = 600_000L;
    private int failures;
    private int successes;
    private long nextRecoveryAt = Long.MIN_VALUE;
    private long cooldown = INITIAL_COOLDOWN_MS;

    enum Result { OK, TCP_FAILED, TLS_FAILED, TLS_IDENTITY_FAILED, HTTP_FAILED, ACCEPTOR_DOWN }

    void observe(Result result) {
        if (result == Result.OK) {
            failures = 0;
            if (++successes >= 3) {
                successes = 3;
                cooldown = INITIAL_COOLDOWN_MS;
            }
        } else {
            successes = 0;
            failures = result == Result.TLS_IDENTITY_FAILED ? 0 : Math.min(3, failures + 1);
        }
    }

    boolean shouldRecover(Result result, long now) {
        return (result == Result.ACCEPTOR_DOWN || failures >= 3) && now >= nextRecoveryAt;
    }

    boolean retryAllowed(long now) { return now >= nextRecoveryAt; }

    int failures() { return failures; }

    void clearObservations() { failures = successes = 0; }

    void recovering(long now) {
        clearObservations();
        nextRecoveryAt = now + cooldown;
        cooldown = Math.min(MAX_COOLDOWN_MS, cooldown * 2);
    }

    static Result probe(SSLSocketFactory factory, InetSocketAddress local, String host,
                        ScheduledExecutorService deadlines, int timeoutMs) {
        Result stage = Result.TCP_FAILED;
        try (Socket tcp = new Socket()) {
            // Close the underlying TCP socket, including during TLS writes or a trickle read.
            ScheduledFuture<?> deadline = deadlines.schedule(() -> {
                try { tcp.close(); } catch (IOException ignored) { }
            }, timeoutMs, TimeUnit.MILLISECONDS);
            try {
                tcp.connect(local, timeoutMs);
                stage = Result.TLS_FAILED;
                try (SSLSocket socket = (SSLSocket) factory.createSocket(tcp, host, local.getPort(), true)) {
                    SSLParameters parameters = socket.getSSLParameters();
                    parameters.setEndpointIdentificationAlgorithm("HTTPS");
                    socket.setSSLParameters(parameters);
                    socket.setSoTimeout(timeoutMs);
                    socket.startHandshake();
                    stage = Result.HTTP_FAILED;
                    byte[] request = ("GET /health HTTP/1.1\r\nHost: " + host
                            + "\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.US_ASCII);
                    socket.getOutputStream().write(request);
                    DataInputStream input = new DataInputStream(new BufferedInputStream(socket.getInputStream()));
                    if (!IndependentHttps.line(input, 128).startsWith("HTTP/1.1 200 ")) return stage;
                    int length = -1;
                    for (int i = 0; i < 32; i++) {
                        String line = IndependentHttps.line(input, 2048);
                        if (line.isEmpty()) {
                            if (length <= 0 || length > 4096) return stage;
                            byte[] body = new byte[length];
                            input.readFully(body);
                            JSONObject health = new JSONObject(new String(body, StandardCharsets.UTF_8));
                            return health.optString("server").equals("independent") && health.optBoolean("online")
                                    ? Result.OK : stage;
                        }
                        if (line.regionMatches(true, 0, "Content-Length:", 0, 15)) {
                            if (length != -1) return stage;
                            length = Integer.parseInt(line.substring(15).trim());
                        }
                    }
                    return stage;
                }
            } finally {
                deadline.cancel(false);
            }
        } catch (Exception failure) {
            for (Throwable cause = failure; cause != null; cause = cause.getCause()) {
                if (cause instanceof CertificateException || cause instanceof javax.net.ssl.SSLPeerUnverifiedException) {
                    return Result.TLS_IDENTITY_FAILED;
                }
            }
            return stage;
        }
    }
}
