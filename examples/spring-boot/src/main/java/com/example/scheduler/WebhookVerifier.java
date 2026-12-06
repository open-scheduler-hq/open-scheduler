package com.example.scheduler;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.stereotype.Component;

/**
 * The Standard Webhooks signature check, with {@code javax.crypto} alone (M6 spec decision 12): the HMAC-SHA256 of
 * {@code <webhook-id>.<webhook-timestamp>.<body>}, keyed with the bytes whose base64 follows {@code whsec_} in the
 * secret, must equal one of the {@code v1,<base64>} signatures the header lists (space-separated), compared in constant
 * time; and the timestamp must be within 5 minutes of now, so an old delivery can't be replayed.
 */
@Component
public class WebhookVerifier {

    public static final Duration TOLERANCE = Duration.ofMinutes(5);

    /** What a check found. */
    public enum Verdict {
        OK,
        /** A header is missing, empty or malformed. */
        MISSING,
        /** The timestamp is more than {@link #TOLERANCE} away from now. */
        STALE,
        /** No signature in the header matches. */
        BAD_SIGNATURE
    }

    public Verdict check(String id, String timestamp, String signatures, byte[] body, String secret, Instant now) {
        if (isBlank(id) || isBlank(timestamp) || isBlank(signatures)) {
            return Verdict.MISSING;
        }
        long seconds;
        try {
            seconds = Long.parseLong(timestamp.strip());
        } catch (NumberFormatException e) {
            return Verdict.MISSING;
        }
        if (Math.abs(now.getEpochSecond() - seconds) > TOLERANCE.toSeconds()) {
            return Verdict.STALE;
        }
        byte[] expected = hmac(secret, (id + "." + timestamp + ".").getBytes(StandardCharsets.UTF_8), body);
        for (String signature : signatures.strip().split(" +")) {
            if (!signature.startsWith("v1,")) {
                continue;
            }
            byte[] given;
            try {
                given = Base64.getDecoder().decode(signature.substring("v1,".length()));
            } catch (IllegalArgumentException e) {
                continue;
            }
            if (MessageDigest.isEqual(expected, given)) {
                return Verdict.OK;
            }
        }
        return Verdict.BAD_SIGNATURE;
    }

    private static byte[] hmac(String secret, byte[] prefix, byte[] body) {
        String encoded = secret.startsWith("whsec_") ? secret.substring("whsec_".length()) : secret;
        byte[] key = Base64.getDecoder().decode(encoded);
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(key, "HmacSHA256"));
            mac.update(prefix);
            return mac.doFinal(body);
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("HmacSHA256 is part of every Java runtime", e);
        }
    }

    private static boolean isBlank(String value) {
        return value == null || value.isBlank();
    }
}
