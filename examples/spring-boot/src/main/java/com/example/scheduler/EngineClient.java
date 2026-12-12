package com.example.scheduler;

import java.net.http.HttpClient;
import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import org.springframework.boot.restclient.RestClientCustomizer;
import org.springframework.context.annotation.Bean;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatusCode;
import org.springframework.http.MediaType;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import org.springframework.web.util.UriBuilder;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * The app's own calls to the engine's REST API ({@code /v1}), signed with its own token ({@link
 * TokenIssuer#issueForApp()}), made anew a minute before the last one expires. A refusal throws {@link EngineProblem};
 * an engine that can't be reached, or doesn't answer in time ({@link #http}), throws Spring's {@code
 * ResourceAccessException}.
 */
@Component
public class EngineClient {

    static final Duration CONNECT_TIMEOUT = Duration.ofSeconds(5);
    static final Duration READ_TIMEOUT = Duration.ofSeconds(10);

    /**
     * The app's HTTP client settings, for the {@code RestClient.Builder} Spring injects: a call to an engine that
     * doesn't connect within 5 seconds, or doesn't answer within {@code readTimeout}, throws {@code
     * ResourceAccessException} rather than hang (the setup then tries again). Plain HTTP/1.1: the JDK's client would
     * otherwise ask an {@code http://} engine to upgrade to HTTP/2 on every call, which the engine refuses and logs.
     */
    static RestClientCustomizer http(Duration readTimeout) {
        return builder -> {
            HttpClient client = HttpClient.newBuilder()
                    .version(HttpClient.Version.HTTP_1_1)
                    .connectTimeout(CONNECT_TIMEOUT)
                    .build();
            JdkClientHttpRequestFactory factory = new JdkClientHttpRequestFactory(client);
            factory.setReadTimeout(readTimeout);
            builder.requestFactory(factory);
        };
    }

    @Bean
    static RestClientCustomizer engineHttp() {
        return http(READ_TIMEOUT);
    }

    private final RestClient http;
    private final TokenIssuer issuer;
    private final JsonMapper json = JsonMapper.builder().build();
    private String token;
    private Instant renewAt = Instant.MIN;

    public EngineClient(RestClient.Builder builder, ExampleProperties properties, TokenIssuer issuer) {
        this.http = builder.baseUrl(properties.engineUrl().toString().replaceAll("/+$", "") + "/v1")
                .build();
        this.issuer = issuer;
    }

    /** {@code GET path?query…}. */
    public JsonNode get(String path, Map<String, String> query) {
        return call(HttpMethod.GET, path, query, null);
    }

    public JsonNode post(String path, Map<String, ?> body) {
        return call(HttpMethod.POST, path, Map.of(), body);
    }

    public JsonNode patch(String path, Map<String, ?> body) {
        return call(HttpMethod.PATCH, path, Map.of(), body);
    }

    private synchronized String bearer() {
        Instant now = Instant.now();
        if (token == null || !now.isBefore(renewAt)) {
            TokenIssuer.IssuedToken issued = issuer.issueForApp();
            token = issued.token();
            renewAt = now.plusSeconds(issued.expiresIn() - 60);
        }
        return "Bearer " + token;
    }

    private JsonNode call(HttpMethod method, String path, Map<String, String> query, Map<String, ?> body) {
        RestClient.RequestBodySpec request = http.method(method)
                .uri(uri -> {
                    UriBuilder built = uri.path(path);
                    query.forEach(built::queryParam);
                    return built.build();
                })
                .header("Authorization", bearer())
                .accept(MediaType.APPLICATION_JSON);
        if (body != null) {
            request.contentType(MediaType.APPLICATION_JSON).body(json.writeValueAsString(body));
        }
        String answer = request.retrieve()
                .onStatus(HttpStatusCode::isError, (sent, response) -> {
                    String code = "";
                    String detail = "";
                    try {
                        JsonNode problem = json.readTree(response.getBody().readAllBytes());
                        code = problem.path("code").asString("");
                        detail = problem.path("detail").asString("");
                    } catch (RuntimeException ignored) {
                        // not a problem body: the status says enough
                    }
                    throw new EngineProblem(method.name(), path, response.getStatusCode().value(), code, detail);
                })
                .body(String.class);
        return answer == null || answer.isBlank() ? json.nullNode() : json.readTree(answer);
    }
}
