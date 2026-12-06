package com.example.scheduler;

import static org.assertj.core.api.Assertions.assertThat;

import com.nimbusds.jose.jwk.JWKSet;
import com.nimbusds.jose.jwk.RSAKey;
import java.math.BigInteger;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.MessageDigest;
import java.security.interfaces.RSAPublicKey;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Base64;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.jwt.NimbusJwtDecoder;

/** The tokens the app signs for the engine (M6 spec §7), and the JWKS the engine checks them with. */
class TokenIssuerTest {

    static final Instant NOW = Instant.parse("2026-12-06T10:00:00Z");

    static ExampleProperties properties(Path keyFile) {
        return new ExampleProperties(
                URI.create("http://localhost:8082/"),
                URI.create("http://localhost:8083"),
                URI.create("http://localhost:8083"),
                URI.create("http://localhost:8082/webhooks/open-scheduler"),
                keyFile,
                "a",
                "b");
    }

    static TokenIssuer issuer(Path keyFile) throws Exception {
        return new TokenIssuer(properties(keyFile), Clock.fixed(NOW, ZoneOffset.UTC));
    }

    /** The JWKS's one key, parsed as the engine would. */
    static RSAKey published(TokenIssuer issuer) throws Exception {
        List<com.nimbusds.jose.jwk.JWK> keys = JWKSet.parse(issuer.jwks()).getKeys();
        assertThat(keys).hasSize(1);
        return keys.getFirst().toRSAKey();
    }

    /** RFC 7638: the base64url SHA-256 of the required members, in this order, without spaces. */
    static String thumbprint(RSAPublicKey key) throws Exception {
        Base64.Encoder url = Base64.getUrlEncoder().withoutPadding();
        String e = url.encodeToString(unsigned(key.getPublicExponent()));
        String n = url.encodeToString(unsigned(key.getModulus()));
        String json = "{\"e\":\"" + e + "\",\"kty\":\"RSA\",\"n\":\"" + n + "\"}";
        return url.encodeToString(MessageDigest.getInstance("SHA-256").digest(json.getBytes(StandardCharsets.UTF_8)));
    }

    static byte[] unsigned(BigInteger value) {
        byte[] bytes = value.toByteArray();
        return bytes[0] == 0 ? java.util.Arrays.copyOfRange(bytes, 1, bytes.length) : bytes;
    }

    @Test
    void aTokenHoldsTheClaimsTheEngineChecksAndLastsFiveMinutes() throws Exception {
        TokenIssuer issuer = issuer(null);
        TokenIssuer.IssuedToken issued = issuer.issue("alice", "Alice Admin", List.of("scheduler-admins", "staff"));
        assertThat(issued.expiresIn()).isEqualTo(300);
        Jwt jwt = NimbusJwtDecoder.withPublicKey(published(issuer).toRSAPublicKey())
                .build()
                .decode(issued.token());
        assertThat(jwt.getIssuer()).hasToString("http://localhost:8082"); // without the trailing slash
        assertThat(jwt.getAudience()).containsExactly("open-scheduler");
        assertThat(jwt.getSubject()).isEqualTo("alice");
        assertThat(jwt.getClaimAsString("name")).isEqualTo("Alice Admin");
        assertThat(jwt.getClaimAsStringList("groups")).containsExactly("scheduler-admins", "staff");
        assertThat(jwt.getIssuedAt()).isEqualTo(NOW);
        assertThat(Duration.between(jwt.getIssuedAt(), jwt.getExpiresAt())).isEqualTo(Duration.ofMinutes(5));
        assertThat(jwt.getHeaders()).containsEntry("alg", "RS256").containsEntry("kid", issuer.keyId());
        assertThat(jwt.getId()).isNotBlank();
    }

    @Test
    void theKeyIdIsTheKeysRfc7638ThumbprintAndANewKeyHasANewOne() throws Exception {
        TokenIssuer one = issuer(null);
        TokenIssuer two = issuer(null);
        RSAKey key = published(one);
        assertThat(key.getKeyID()).isEqualTo(one.keyId()).isEqualTo(thumbprint(key.toRSAPublicKey()));
        assertThat(two.keyId()).isNotEqualTo(one.keyId());
    }

    @Test
    void theJwksHoldsThePublicKeyOnly() throws Exception {
        RSAKey key = published(issuer(null));
        assertThat(key.isPrivate()).isFalse();
        assertThat(issuer(null).jwks().toString()).doesNotContain("\"d\"");
        assertThat(key.getAlgorithm()).hasToString("RS256");
        assertThat(key.getKeyUse()).hasToString("sig");
    }

    @Test
    void aKeyFromAFileSignsTheTokensAndKeepsItsKeyIdAcrossRestarts(@TempDir Path folder) throws Exception {
        KeyPairGenerator generator = KeyPairGenerator.getInstance("RSA");
        generator.initialize(2048);
        KeyPair pair = generator.generateKeyPair();
        String pem = "-----BEGIN PRIVATE KEY-----\n"
                + Base64.getMimeEncoder(64, "\n".getBytes(StandardCharsets.US_ASCII))
                        .encodeToString(pair.getPrivate().getEncoded())
                + "\n-----END PRIVATE KEY-----\n";
        Path file = folder.resolve("key.pem");
        Files.writeString(file, pem);
        TokenIssuer issuer = issuer(file);
        RSAPublicKey expected = (RSAPublicKey) pair.getPublic();
        assertThat(published(issuer).toRSAPublicKey().getModulus()).isEqualTo(expected.getModulus());
        assertThat(issuer(file).keyId()).isEqualTo(issuer.keyId()).isEqualTo(thumbprint(expected));
        String token = issuer.issue("bob", "Bob Member", List.of("staff")).token();
        assertThat(NimbusJwtDecoder.withPublicKey(expected).build().decode(token).getSubject()).isEqualTo("bob");
    }
}
