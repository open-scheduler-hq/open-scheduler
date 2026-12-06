package com.example.scheduler;

import static org.assertj.core.api.Assertions.assertThat;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;

/** What only a real server shows: error dispatches, and how a session travels. */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class ServerTest {

    @LocalServerPort
    int port;

    final HttpClient http = HttpClient.newBuilder().followRedirects(HttpClient.Redirect.NEVER).build();

    HttpResponse<String> send(String method, String path) throws Exception {
        HttpRequest request = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + path))
                .method(method, HttpRequest.BodyPublishers.noBody())
                .build();
        return http.send(request, HttpResponse.BodyHandlers.ofString());
    }

    @Test
    void anErrorOnAnOpenPathIsAnsweredAsSuchNotWithTheLoginPage() throws Exception {
        // The engine (or anyone) sees the real status, never a redirect to a login page.
        assertThat(send("GET", SecurityConfig.WEBHOOK_PATH).statusCode()).isEqualTo(405);
        assertThat(send("PUT", SecurityConfig.WEBHOOK_PATH).statusCode()).isEqualTo(405);
    }

    @Test
    void theSessionIdTravelsInItsCookieOnlyNeverInAUrl() throws Exception {
        HttpResponse<String> page = send("GET", "/");
        assertThat(page.statusCode()).isEqualTo(302);
        assertThat(page.headers().firstValue("Location")).hasValueSatisfying(location -> assertThat(location)
                .endsWith("/login")
                .doesNotContainIgnoringCase("jsessionid"));
        assertThat(send("GET", "/login").body()).doesNotContainIgnoringCase("jsessionid");
    }
}
