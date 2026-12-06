package com.example.scheduler;

import java.net.URI;
import java.nio.file.Path;
import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * The example's settings, from {@code application.yaml} or the environment ({@code EXAMPLE_PUBLIC_URL}, …).
 *
 * @param publicUrl the app's URL as the browser reaches it; also the tokens' issuer ({@code iss})
 * @param engineUrl the engine's URL as the app reaches it
 * @param enginePublicUrl the engine's URL as the browser reaches it: the timeline's {@code api-base}
 * @param webhookUrl the app's webhook receiver as the engine reaches it
 * @param keyFile a PKCS#8 PEM file with the RSA key that signs tokens; empty: a key made at start
 * @param alicePassword Alice's password (a demo value unless set)
 * @param bobPassword Bob's password (a demo value unless set)
 */
@ConfigurationProperties("example")
public record ExampleProperties(
        URI publicUrl,
        URI engineUrl,
        URI enginePublicUrl,
        URI webhookUrl,
        Path keyFile,
        String alicePassword,
        String bobPassword) {

    /** The tokens' issuer: the public URL as it is written, without a trailing slash. */
    public String issuer() {
        return publicUrl.toString().replaceAll("/+$", "");
    }
}
