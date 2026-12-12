package com.example.scheduler;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.hamcrest.Matchers.startsWith;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.content;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.header;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.method;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.queryParam;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withException;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withStatus;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess;

import com.nimbusds.jwt.SignedJWT;
import java.io.IOException;
import java.net.ConnectException;
import java.net.URI;
import java.time.Clock;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.test.json.JsonCompareMode;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.test.web.client.ResponseActions;
import org.springframework.web.client.ResourceAccessException;
import org.springframework.web.client.RestClient;

/** The setup through the engine's REST API (decisions 5 and 6), against a stub of the API. */
class RoomsSetupTest {

    static final String ENGINE = "http://engine.test";
    static final String HOOK_URL = "http://app.test/webhooks/open-scheduler";
    static final String EMPTY = "{\"items\":[]}";

    MockRestServiceServer server;
    WebhookSecret secret;
    RoomsSetup setup;
    final List<String> tokens = new ArrayList<>();

    @BeforeEach
    void stub() throws Exception {
        ExampleProperties properties = new ExampleProperties(
                URI.create("http://app.test"),
                URI.create(ENGINE),
                URI.create(ENGINE),
                URI.create(HOOK_URL),
                null,
                "a",
                "b");
        RestClient.Builder builder = RestClient.builder();
        server = MockRestServiceServer.bindTo(builder).build();
        secret = new WebhookSecret();
        TokenIssuer issuer = new TokenIssuer(properties, Clock.systemUTC());
        setup = new RoomsSetup(new EngineClient(builder, properties, issuer), properties, secret);
    }

    ResponseActions expect(HttpMethod verb, String path) {
        return server.expect(requestTo(startsWith(ENGINE + "/v1" + path)))
                .andExpect(method(verb))
                .andExpect(request -> tokens.add(request.getHeaders().getFirst("Authorization")));
    }

    void found(String path, String externalId, String json) {
        expect(HttpMethod.GET, path)
                .andExpect(queryParam("external_id", externalId))
                .andRespond(withSuccess(json, MediaType.APPLICATION_JSON));
    }

    static String hook(String url, String events, boolean active) {
        return "{\"id\":\"h1\",\"url\":\"" + url + "\",\"events\":" + events + ",\"active\":" + active + "}";
    }

    static final String OUR_HOOK = hook(HOOK_URL, "[\"booking.*\"]", true);

    static String page(String item) {
        return "{\"items\":[" + item + "]}";
    }

    void created(String path, String bodyJson, String answer) {
        expect(HttpMethod.POST, path)
                .andExpect(header("Content-Type", startsWith("application/json")))
                .andExpect(content().json(bodyJson))
                .andRespond(withStatus(HttpStatus.CREATED).contentType(MediaType.APPLICATION_JSON).body(answer));
    }

    void bookingTypeFound(String json) {
        expect(HttpMethod.GET, "/booking-types")
                .andExpect(queryParam("workspace_id", "w1"))
                .andExpect(queryParam("external_id", "spring-example:meeting"))
                .andRespond(withSuccess(json, MediaType.APPLICATION_JSON));
    }

    void nodes(String json) {
        expect(HttpMethod.GET, "/workspaces/w1/nodes").andRespond(withSuccess(json, MediaType.APPLICATION_JSON));
    }

    void everythingExists(String nodesJson) {
        found("/workspaces", "spring-example:rooms", page("{\"id\":\"w1\"}"));
        found("/resource-types", "spring-example:room-type", page("{\"id\":\"t1\"}"));
        for (int i = 1; i <= 3; i++) {
            found("/resources", "spring-example:room-" + i, page("{\"id\":\"r" + i + "\"}"));
        }
        bookingTypeFound(page("{\"id\":\"m1\"}"));
        nodes(nodesJson);
    }

    static final String ALL_NODES = "[{\"id\":\"n1\",\"resource_id\":\"r1\"},{\"id\":\"n2\",\"resource_id\":\"r2\"},"
            + "{\"id\":\"n3\",\"resource_id\":\"r3\"}]";

    @Test
    void aFirstRunMakesTheWorkspaceItsRoomsTheTreeAndTheWebhookWithTheAppsOwnToken() throws Exception {
        found("/workspaces", "spring-example:rooms", EMPTY);
        created("/workspaces", "{\"name\":\"Rooms\",\"external_id\":\"spring-example:rooms\"}", "{\"id\":\"w1\"}");
        found("/resource-types", "spring-example:room-type", EMPTY);
        created(
                "/resource-types",
                "{\"name\":\"Room\",\"default_capacity\":1,\"external_id\":\"spring-example:room-type\"}",
                "{\"id\":\"t1\"}");
        for (int i = 1; i <= 3; i++) {
            found("/resources", "spring-example:room-" + i, EMPTY);
            created(
                    "/resources",
                    "{\"resource_type_id\":\"t1\",\"name\":\"Room " + i + "\",\"external_id\":\"spring-example:room-"
                            + i + "\"}",
                    "{\"id\":\"r" + i + "\"}");
        }
        bookingTypeFound(EMPTY);
        created(
                "/booking-types",
                "{\"workspace_id\":\"w1\",\"name\":\"Meeting\",\"approval\":\"required\","
                        + "\"external_id\":\"spring-example:meeting\"}",
                "{\"id\":\"m1\"}");
        nodes("[]");
        for (int i = 1; i <= 3; i++) {
            created("/workspaces/w1/nodes", "{\"resource_id\":\"r" + i + "\"}", "{\"id\":\"n" + i + "\"}");
        }
        found("/webhooks", "spring-example:webhook", EMPTY);
        created(
                "/webhooks",
                "{\"url\":\"" + HOOK_URL + "\",\"events\":[\"booking.*\"],\"external_id\":\"spring-example:webhook\"}",
                "{\"id\":\"h1\",\"url\":\"" + HOOK_URL + "\",\"secret\":\"whsec_first\"}");

        assertThat(setup.runOnce()).isEqualTo("w1");
        server.verify();
        assertThat(secret.get()).contains("whsec_first");
        assertThat(setup.state().workspaceId()).isEqualTo("w1");
        assertThat(setup.state().ready()).isTrue();
        assertThat(tokens).isNotEmpty().allSatisfy(header -> assertThat(header).startsWith("Bearer "));
        var claims = SignedJWT.parse(tokens.getFirst().substring("Bearer ".length())).getJWTClaimsSet();
        assertThat(claims.getSubject()).isEqualTo(TokenIssuer.APP_SUBJECT);
        assertThat(claims.getStringListClaim("groups")).containsExactly(TokenIssuer.ADMINS);
    }

    @Test
    void aRestartMakesNothingTwiceAndRotatesTheWebhooksSecret() {
        everythingExists(ALL_NODES);
        found("/webhooks", "spring-example:webhook", page(OUR_HOOK));
        expect(HttpMethod.POST, "/webhooks/h1/rotate-secret")
                .andRespond(withSuccess("{\"id\":\"h1\",\"secret\":\"whsec_second\"}", MediaType.APPLICATION_JSON));

        assertThat(setup.runOnce()).isEqualTo("w1");
        server.verify();
        assertThat(secret.get()).contains("whsec_second");
    }

    @Test
    void aSetupCutOffHalfWayCompletesWhatIsMissing() {
        found("/workspaces", "spring-example:rooms", page("{\"id\":\"w1\"}"));
        found("/resource-types", "spring-example:room-type", page("{\"id\":\"t1\"}"));
        found("/resources", "spring-example:room-1", page("{\"id\":\"r1\"}"));
        for (int i = 2; i <= 3; i++) {
            found("/resources", "spring-example:room-" + i, EMPTY);
            created("/resources", "{\"name\":\"Room " + i + "\"}", "{\"id\":\"r" + i + "\"}");
        }
        bookingTypeFound(page("{\"id\":\"m1\"}"));
        nodes("[{\"id\":\"n1\",\"resource_id\":\"r1\"},{\"id\":\"g\",\"resource_id\":null,\"label\":\"Floor\"}]");
        created("/workspaces/w1/nodes", "{\"resource_id\":\"r2\"}", "{\"id\":\"n2\"}");
        created("/workspaces/w1/nodes", "{\"resource_id\":\"r3\"}", "{\"id\":\"n3\"}");
        found("/webhooks", "spring-example:webhook", page(OUR_HOOK));
        expect(HttpMethod.POST, "/webhooks/h1/rotate-secret")
                .andRespond(withSuccess("{\"secret\":\"whsec_x\"}", MediaType.APPLICATION_JSON));

        setup.runOnce();
        server.verify();
    }

    @Test
    void aWebhookUrlThatChangedIsUpdatedNotDuplicated() {
        everythingExists(ALL_NODES);
        found("/webhooks", "spring-example:webhook", page(hook("http://old.test/hook", "[\"booking.*\"]", true)));
        expect(HttpMethod.PATCH, "/webhooks/h1")
                .andExpect(content().json("{\"url\":\"" + HOOK_URL + "\"}"))
                .andRespond(withSuccess("{\"id\":\"h1\",\"url\":\"" + HOOK_URL + "\"}", MediaType.APPLICATION_JSON));
        expect(HttpMethod.POST, "/webhooks/h1/rotate-secret")
                .andRespond(withSuccess("{\"secret\":\"whsec_x\"}", MediaType.APPLICATION_JSON));

        setup.runOnce();
        server.verify();
    }

    @Test
    void aWebhookSomeoneTurnedOffOrNarrowedIsTurnedBackOnForBookingEvents() {
        everythingExists(ALL_NODES);
        found("/webhooks", "spring-example:webhook", page(hook(HOOK_URL, "[\"booking.approved\"]", false)));
        expect(HttpMethod.PATCH, "/webhooks/h1")
                .andExpect(content()
                        .json(
                                "{\"url\":\"" + HOOK_URL + "\",\"events\":[\"booking.*\"],\"active\":true}",
                                JsonCompareMode.STRICT))
                .andRespond(withSuccess(OUR_HOOK, MediaType.APPLICATION_JSON));
        expect(HttpMethod.POST, "/webhooks/h1/rotate-secret")
                .andRespond(withSuccess("{\"secret\":\"whsec_x\"}", MediaType.APPLICATION_JSON));

        setup.runOnce();
        server.verify();
    }

    @Test
    void anEngineThatCantBeReachedIsSaidPlainlyWithoutItsInternalUrl() {
        // The JDK's client refuses with a ConnectException without a message: Spring's would end in ": null".
        expect(HttpMethod.GET, "/workspaces").andRespond(withException(new ConnectException()));
        assertThatThrownBy(setup::runOnce).isInstanceOf(ResourceAccessException.class);
        assertThat(setup.state().problem())
                .isEqualTo(RoomsSetup.UNREACHABLE)
                .doesNotContain("null")
                .doesNotContain(ENGINE);
    }

    @Test
    void whileTheEngineIsDownTheStateSaysSoAndTheNextAttemptSucceeds() {
        expect(HttpMethod.GET, "/workspaces").andRespond(withException(new IOException("Connection refused")));
        assertThatThrownBy(setup::runOnce).hasMessageContaining("Connection refused");
        assertThat(setup.state().ready()).isFalse();
        server.verify();
        server.reset();

        everythingExists(ALL_NODES);
        found("/webhooks", "spring-example:webhook", page(OUR_HOOK));
        expect(HttpMethod.POST, "/webhooks/h1/rotate-secret")
                .andRespond(withSuccess("{\"secret\":\"whsec_x\"}", MediaType.APPLICATION_JSON));
        setup.runOnce();
        assertThat(setup.state().ready()).isTrue();
    }

    @Test
    void anEnginesRefusalIsNamedByItsCode() {
        expect(HttpMethod.GET, "/workspaces")
                .andRespond(withStatus(HttpStatus.FORBIDDEN)
                        .contentType(MediaType.APPLICATION_PROBLEM_JSON)
                        .body("{\"status\":403,\"title\":\"Forbidden\",\"code\":\"permission.denied\","
                                + "\"detail\":\"You may not do this.\",\"params\":{}}"));
        assertThatThrownBy(setup::runOnce)
                .isInstanceOf(EngineProblem.class)
                .hasMessageContaining("403")
                .hasMessageContaining("permission.denied")
                .hasMessageContaining("GET");
    }
}
