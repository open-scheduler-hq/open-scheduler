package com.example.scheduler;

import static org.assertj.core.api.Assertions.assertThat;

import com.example.scheduler.WebhookVerifier.Verdict;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import org.junit.jupiter.api.Test;

/** The Standard Webhooks signature check (decision 7), with {@code javax.crypto} alone. */
class WebhookVerifierTest {

    // The test vector of the Standard Webhooks specification (also what the engine's own signer gives for it).
    static final String SECRET = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";
    static final String ID = "msg_p5jXN8AQM9LWM0D4loKWxJek";
    static final String TIMESTAMP = "1614265330";
    static final byte[] BODY = "{\"test\": 2432232314}".getBytes(StandardCharsets.UTF_8);
    static final String SIGNATURE = "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=";
    static final Instant SENT = Instant.ofEpochSecond(1614265330);

    final WebhookVerifier verifier = new WebhookVerifier();

    Verdict check(String id, String timestamp, String signatures, String secret, Instant now) {
        return verifier.check(id, timestamp, signatures, BODY, secret, now);
    }

    @Test
    void theSpecificationsVectorChecks() {
        assertThat(check(ID, TIMESTAMP, SIGNATURE, SECRET, SENT)).isEqualTo(Verdict.OK);
    }

    @Test
    void anotherBodyOrIdOrTimestampDoesNot() {
        assertThat(verifier.check(ID, TIMESTAMP, SIGNATURE, "{\"test\": 1}".getBytes(), SECRET, SENT))
                .isEqualTo(Verdict.BAD_SIGNATURE);
        assertThat(check("msg_other", TIMESTAMP, SIGNATURE, SECRET, SENT)).isEqualTo(Verdict.BAD_SIGNATURE);
        assertThat(check(ID, "1614265331", SIGNATURE, SECRET, SENT)).isEqualTo(Verdict.BAD_SIGNATURE);
    }

    @Test
    void aWrongOrRotatedSecretDoesNot() {
        String other = "whsec_" + java.util.Base64.getEncoder().encodeToString(new byte[32]);
        assertThat(check(ID, TIMESTAMP, SIGNATURE, other, SENT)).isEqualTo(Verdict.BAD_SIGNATURE);
    }

    @Test
    void aTimestampMoreThanFiveMinutesOffEitherWayIsStale() {
        assertThat(check(ID, TIMESTAMP, SIGNATURE, SECRET, SENT.plus(Duration.ofMinutes(6)))).isEqualTo(Verdict.STALE);
        assertThat(check(ID, TIMESTAMP, SIGNATURE, SECRET, SENT.minus(Duration.ofMinutes(6))))
                .isEqualTo(Verdict.STALE);
        assertThat(check(ID, TIMESTAMP, SIGNATURE, SECRET, SENT.plus(Duration.ofMinutes(4)))).isEqualTo(Verdict.OK);
        assertThat(check(ID, TIMESTAMP, SIGNATURE, SECRET, SENT.minus(Duration.ofMinutes(4)))).isEqualTo(Verdict.OK);
    }

    @Test
    void oneMatchingSignatureAmongSeveralIsEnough() {
        String several = "v1,AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA= v1a,whatever " + SIGNATURE;
        assertThat(check(ID, TIMESTAMP, several, SECRET, SENT)).isEqualTo(Verdict.OK);
        assertThat(check(ID, TIMESTAMP, "v1,AAAA v2," + SIGNATURE.substring(3), SECRET, SENT))
                .isEqualTo(Verdict.BAD_SIGNATURE); // a v2 signature isn't a v1 one
    }

    @Test
    void signaturesThatArentBase64OrHaveNoVersionDontCheckAndDontThrow() {
        assertThat(check(ID, TIMESTAMP, "v1,not base64!!", SECRET, SENT)).isEqualTo(Verdict.BAD_SIGNATURE);
        assertThat(check(ID, TIMESTAMP, "g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=", SECRET, SENT))
                .isEqualTo(Verdict.BAD_SIGNATURE);
        assertThat(check(ID, TIMESTAMP, "v1,", SECRET, SENT)).isEqualTo(Verdict.BAD_SIGNATURE);
    }

    @Test
    void missingOrMalformedHeadersAreMissing() {
        assertThat(check(null, TIMESTAMP, SIGNATURE, SECRET, SENT)).isEqualTo(Verdict.MISSING);
        assertThat(check(ID, null, SIGNATURE, SECRET, SENT)).isEqualTo(Verdict.MISSING);
        assertThat(check(ID, TIMESTAMP, null, SECRET, SENT)).isEqualTo(Verdict.MISSING);
        assertThat(check(" ", TIMESTAMP, SIGNATURE, SECRET, SENT)).isEqualTo(Verdict.MISSING);
        assertThat(check(ID, "yesterday", SIGNATURE, SECRET, SENT)).isEqualTo(Verdict.MISSING);
        assertThat(check(ID, "99999999999999999999999", SIGNATURE, SECRET, SENT)).isEqualTo(Verdict.MISSING);
    }
}
