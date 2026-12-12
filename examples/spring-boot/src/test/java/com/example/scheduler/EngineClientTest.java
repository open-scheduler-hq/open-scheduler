package com.example.scheduler;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.springframework.web.client.ResourceAccessException;
import org.springframework.web.client.RestClient;

/** The engine client's own HTTP settings: timeouts, and plain HTTP/1.1 (review of M6 part D). */
class EngineClientTest {

    /** An engine that takes the connection, reads the request and never answers: the client gives up on its own. */
    @Test
    @Timeout(20)
    void anEngineThatNeverAnswersTimesOutAndIsAskedOverHttp11WithoutAnUpgrade() throws Exception {
        try (ServerSocket stalled = new ServerSocket(0, 1, InetAddress.getLoopbackAddress())) {
            List<String> headers = new ArrayList<>();
            CountDownLatch read = new CountDownLatch(1);
            CountDownLatch done = new CountDownLatch(1);
            Thread engine = Thread.ofVirtual().start(() -> {
                try (Socket socket = stalled.accept()) {
                    BufferedReader in = new BufferedReader(
                            new InputStreamReader(socket.getInputStream(), StandardCharsets.ISO_8859_1));
                    for (String line = in.readLine(); line != null && !line.isEmpty(); line = in.readLine()) {
                        headers.add(line);
                    }
                    read.countDown();
                    done.await();
                } catch (Exception ignored) {
                    // the test has ended
                }
            });
            String url = "http://127.0.0.1:" + stalled.getLocalPort();
            ExampleProperties properties = new ExampleProperties(
                    URI.create("http://app.test"), URI.create(url), URI.create(url), URI.create(url), null, "a", "b");
            RestClient.Builder builder = RestClient.builder();
            EngineClient.http(Duration.ofSeconds(1)).customize(builder);
            EngineClient client =
                    new EngineClient(builder, properties, new TokenIssuer(properties, Clock.systemUTC()));
            long started = System.nanoTime();
            try {
                assertThatThrownBy(() -> client.get("/workspaces", Map.of()))
                        .isInstanceOf(ResourceAccessException.class);
                assertThat(Duration.ofNanos(System.nanoTime() - started)).isLessThan(Duration.ofSeconds(5));
                assertThat(read.await(5, TimeUnit.SECONDS)).isTrue();
                assertThat(headers.get(0)).endsWith(" HTTP/1.1");
                assertThat(headers).noneMatch(line -> line.toLowerCase().startsWith("upgrade:"));
                assertThat(headers).noneMatch(line -> line.toLowerCase().startsWith("http2-settings:"));
            } finally {
                done.countDown();
                engine.join(5000);
            }
        }
    }

    @Test
    void itsDefaultsAreFiveSecondsToConnectAndTenToAnswer() {
        assertThat(EngineClient.CONNECT_TIMEOUT).isEqualTo(Duration.ofSeconds(5));
        assertThat(EngineClient.READ_TIMEOUT).isEqualTo(Duration.ofSeconds(10));
    }
}
