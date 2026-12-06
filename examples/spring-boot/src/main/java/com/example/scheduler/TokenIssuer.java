package com.example.scheduler;

import com.nimbusds.jose.JOSEException;
import com.nimbusds.jose.JWSAlgorithm;
import com.nimbusds.jose.jwk.JWKSet;
import com.nimbusds.jose.jwk.KeyUse;
import com.nimbusds.jose.jwk.RSAKey;
import com.nimbusds.jose.jwk.source.ImmutableJWKSet;
import java.io.IOException;
import java.math.BigInteger;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.KeyPairGenerator;
import java.security.interfaces.RSAPrivateCrtKey;
import java.security.interfaces.RSAPublicKey;
import java.security.spec.PKCS8EncodedKeySpec;
import java.security.spec.RSAPublicKeySpec;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.oauth2.jose.jws.SignatureAlgorithm;
import org.springframework.security.oauth2.jwt.JwsHeader;
import org.springframework.security.oauth2.jwt.JwtClaimsSet;
import org.springframework.security.oauth2.jwt.JwtEncoder;
import org.springframework.security.oauth2.jwt.JwtEncoderParameters;
import org.springframework.security.oauth2.jwt.NimbusJwtEncoder;
import org.springframework.stereotype.Component;

/**
 * Signs the short-lived tokens the engine accepts (M6 spec §7): RS256, 5 minutes, {@code iss} the app's public URL,
 * {@code aud} {@code open-scheduler}, {@code sub} the username, {@code name} and {@code groups}. The key pair is made
 * at start, unless {@code example.key-file} names a PKCS#8 PEM file; its {@code kid} is its RFC 7638 thumbprint, so a
 * new key never reuses an old {@code kid}. The engine fetches the public half from {@link #jwks()}.
 */
@Component
public class TokenIssuer {

    /** The app's own identity, for its calls to the engine: no user can sign in as it. */
    public static final String APP_SUBJECT = "spring-app";
    /** The group the engine's role map makes owners (spec §7). */
    public static final String ADMINS = "scheduler-admins";
    /** The group it makes members. */
    public static final String STAFF = "staff";
    public static final String AUDIENCE = "open-scheduler";
    public static final Duration LIFETIME = Duration.ofMinutes(5);

    /** A signed token and how many seconds it lasts. */
    public record IssuedToken(String token, long expiresIn) {}

    private final String issuer;
    private final Clock clock;
    private final RSAKey key;
    private final JwtEncoder encoder;

    @Autowired
    public TokenIssuer(ExampleProperties properties) throws IOException, GeneralSecurityException, JOSEException {
        this(properties, Clock.systemUTC());
    }

    TokenIssuer(ExampleProperties properties, Clock clock) throws IOException, GeneralSecurityException, JOSEException {
        this.issuer = properties.issuer();
        this.clock = clock;
        RSAKey pair = properties.keyFile() == null ? newKey() : readKey(properties.keyFile());
        this.key = new RSAKey.Builder(pair)
                .keyUse(KeyUse.SIGNATURE)
                .algorithm(JWSAlgorithm.RS256)
                .keyID(pair.computeThumbprint().toString())
                .build();
        this.encoder = new NimbusJwtEncoder(new ImmutableJWKSet<>(new JWKSet(key)));
    }

    /** A token for {@code subject}, lasting {@link #LIFETIME}. */
    public IssuedToken issue(String subject, String name, List<String> groups) {
        Instant now = clock.instant();
        JwtClaimsSet claims = JwtClaimsSet.builder()
                .issuer(issuer)
                .audience(List.of(AUDIENCE))
                .subject(subject)
                .issuedAt(now)
                .expiresAt(now.plus(LIFETIME))
                .id(UUID.randomUUID().toString())
                .claim("name", name)
                .claim("groups", List.copyOf(groups))
                .build();
        JwsHeader header = JwsHeader.with(SignatureAlgorithm.RS256).keyId(key.getKeyID()).build();
        String token = encoder.encode(JwtEncoderParameters.from(header, claims)).getTokenValue();
        return new IssuedToken(token, LIFETIME.toSeconds());
    }

    /** The app's own token, for its calls to the engine (the setup). */
    public IssuedToken issueForApp() {
        return issue(APP_SUBJECT, "Spring Boot example", List.of(ADMINS));
    }

    /** The public key as a JWK Set, for {@code /.well-known/jwks.json}. */
    public Map<String, Object> jwks() {
        return new JWKSet(key.toPublicJWK()).toJSONObject();
    }

    public String keyId() {
        return key.getKeyID();
    }

    private static RSAKey newKey() throws GeneralSecurityException {
        KeyPairGenerator generator = KeyPairGenerator.getInstance("RSA");
        generator.initialize(2048);
        var pair = generator.generateKeyPair();
        return new RSAKey.Builder((RSAPublicKey) pair.getPublic()).privateKey(pair.getPrivate()).build();
    }

    /** The smallest RSA key the engine accepts tokens from. */
    static final int MIN_BITS = 2048;

    /** A PKCS#8 PEM file ({@code -----BEGIN PRIVATE KEY-----}) holding an RSA key of at least {@link #MIN_BITS}. */
    private static RSAKey readKey(Path file) throws IOException, GeneralSecurityException {
        String pem = Files.readString(file);
        if (!pem.contains("-----BEGIN PRIVATE KEY-----")) {
            throw new IllegalArgumentException(file + " holds no PKCS#8 private key (-----BEGIN PRIVATE KEY-----);"
                    + " make one with: openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out key.pem");
        }
        String body = pem.replaceAll("-----(BEGIN|END) PRIVATE KEY-----", "").replaceAll("\\s", "");
        var factory = KeyFactory.getInstance("RSA");
        var encoded = new PKCS8EncodedKeySpec(Base64.getDecoder().decode(body));
        var privateKey = (RSAPrivateCrtKey) factory.generatePrivate(encoded);
        BigInteger modulus = privateKey.getModulus();
        if (modulus.bitLength() < MIN_BITS) {
            throw new IllegalArgumentException(file + " holds a key of " + modulus.bitLength() + " bits; the engine"
                    + " accepts tokens signed with " + MIN_BITS + " bits or more");
        }
        var publicSpec = new RSAPublicKeySpec(modulus, privateKey.getPublicExponent());
        var publicKey = (RSAPublicKey) factory.generatePublic(publicSpec);
        return new RSAKey.Builder(publicKey).privateKey(privateKey).build();
    }
}
