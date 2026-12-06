package com.example.scheduler;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.user;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.time.Instant;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import tools.jackson.databind.json.JsonMapper;

/** {@code POST /webhooks/open-scheduler}: deliveries the engine signs, and the page's list of them. */
@SpringBootTest
@AutoConfigureMockMvc
class WebhookControllerTest {

    static final String SECRET =
            "whsec_" + Base64.getEncoder().encodeToString("0123456789abcdef0123456789abcdef".getBytes());

    @Autowired
    MockMvc mvc;

    @Autowired
    WebhookSecret secret;

    @Autowired
    RecentEvents events;

    final JsonMapper json = JsonMapper.builder().build();

    @BeforeEach
    void freshState() {
        secret.set(SECRET);
        events.clear();
    }

    static String sign(String secret, String id, long timestamp, byte[] body) throws GeneralSecurityException {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(Base64.getDecoder().decode(secret.substring("whsec_".length())), "HmacSHA256"));
        mac.update((id + "." + timestamp + ".").getBytes(StandardCharsets.UTF_8));
        return "v1," + Base64.getEncoder().encodeToString(mac.doFinal(body));
    }

    static byte[] event(String type, String bookingId) {
        return ("{\"id\":\"" + UUID.randomUUID() + "\",\"seq\":7,\"type\":\"" + type
                        + "\",\"occurred_at\":\"2026-12-06T10:00:00Z\",\"actor\":\"alice\",\"workspace_id\":null,"
                        + "\"subject_kind\":\"booking\",\"subject_id\":\"" + bookingId
                        + "\",\"data\":{},\"changes\":null,\"comment\":null,\"overridden\":[]}")
                .getBytes(StandardCharsets.UTF_8);
    }

    ResultActions deliver(String messageId, byte[] body, String signature, long timestamp) throws Exception {
        return mvc.perform(post(SecurityConfig.WEBHOOK_PATH)
                .contentType(MediaType.APPLICATION_JSON)
                .header("webhook-id", messageId)
                .header("webhook-timestamp", Long.toString(timestamp))
                .header("webhook-signature", signature)
                .content(body));
    }

    ResultActions deliver(String messageId, byte[] body) throws Exception {
        long now = Instant.now().getEpochSecond();
        return deliver(messageId, body, sign(SECRET, messageId, now, body), now);
    }

    List<Map<String, Object>> listed() throws Exception {
        String body = mvc.perform(get("/events").with(user("bob")))
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getContentAsString();
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> list = json.readValue(body, List.class);
        return list;
    }

    @Test
    void aSignedDeliveryIsAcceptedWithoutACsrfTokenAndListed() throws Exception {
        deliver("msg_1", event("booking.created", "b-1")).andExpect(status().isNoContent());
        assertThat(listed())
                .singleElement()
                .satisfies(e -> assertThat(e)
                        .containsEntry("type", "booking.created")
                        .containsEntry("booking_id", "b-1")
                        .containsEntry("actor", "alice")
                        .containsEntry("occurred_at", "2026-12-06T10:00:00Z"));
    }

    @Test
    void aWrongSignatureIs401AndNotListed() throws Exception {
        byte[] body = event("booking.created", "b-1");
        long now = Instant.now().getEpochSecond();
        String other = "whsec_" + Base64.getEncoder().encodeToString(new byte[32]);
        deliver("msg_1", body, sign(other, "msg_1", now, body), now).andExpect(status().isUnauthorized());
        assertThat(listed()).isEmpty();
    }

    @Test
    void anOldDeliveryIs401() throws Exception {
        byte[] body = event("booking.created", "b-1");
        long then = Instant.now().getEpochSecond() - 600;
        deliver("msg_1", body, sign(SECRET, "msg_1", then, body), then).andExpect(status().isUnauthorized());
        assertThat(listed()).isEmpty();
    }

    @Test
    void missingHeadersAre400() throws Exception {
        mvc.perform(post(SecurityConfig.WEBHOOK_PATH).contentType(MediaType.APPLICATION_JSON).content("{}"))
                .andExpect(status().isBadRequest());
    }

    @Test
    void beforeTheSecretIsKnownADeliveryIs503SoTheEngineRetries() throws Exception {
        secret.clear();
        deliver("msg_1", event("booking.created", "b-1"))
                .andExpect(status().isServiceUnavailable())
                .andExpect(header().exists("Retry-After"));
        assertThat(listed()).isEmpty();
    }

    @Test
    void aSignedBodyThatIsntAnEventIs400() throws Exception {
        deliver("msg_1", "not json".getBytes(StandardCharsets.UTF_8)).andExpect(status().isBadRequest());
        deliver("msg_2", "[1, 2]".getBytes(StandardCharsets.UTF_8)).andExpect(status().isBadRequest());
        assertThat(listed()).isEmpty();
    }

    @Test
    void aSignedPingWhichNamesNoBookingIsAccepted() throws Exception {
        byte[] ping = ("{\"id\":\"" + UUID.randomUUID() + "\",\"type\":\"webhook.ping\","
                        + "\"occurred_at\":\"2026-12-06T10:00:00Z\",\"webhook_id\":\"" + UUID.randomUUID() + "\"}")
                .getBytes(StandardCharsets.UTF_8);
        deliver("msg_ping", ping).andExpect(status().isNoContent());
        assertThat(listed()).singleElement().satisfies(e -> assertThat(e)
                .containsEntry("type", "webhook.ping")
                .containsEntry("booking_id", ""));
    }

    @Test
    void aBodyOverOneMebibyteIs413() throws Exception {
        byte[] body = new byte[1024 * 1024 + 1];
        java.util.Arrays.fill(body, (byte) ' ');
        deliver("msg_1", body).andExpect(status().is(413));
    }

    @Test
    void aRepeatedDeliveryIsAcceptedAndListedOnce() throws Exception {
        byte[] body = event("booking.updated", "b-1");
        deliver("msg_1", body).andExpect(status().isNoContent());
        deliver("msg_1", body).andExpect(status().isNoContent());
        assertThat(listed()).hasSize(1);
    }

    @Test
    void theListHoldsTheLastTwentyNewestFirst() throws Exception {
        for (int i = 1; i <= 25; i++) {
            deliver("msg_" + i, event("booking.created", "b-" + i)).andExpect(status().isNoContent());
        }
        List<Map<String, Object>> list = listed();
        assertThat(list).hasSize(20);
        assertThat(list.getFirst()).containsEntry("booking_id", "b-25");
        assertThat(list.getLast()).containsEntry("booking_id", "b-6");
    }

    @Test
    void signedOutTheListIs401() throws Exception {
        mvc.perform(get("/events")).andExpect(status().isUnauthorized());
    }
}
