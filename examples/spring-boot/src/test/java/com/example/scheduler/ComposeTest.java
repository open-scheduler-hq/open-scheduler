package com.example.scheduler;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.yaml.snakeyaml.Yaml;

/** The example's Compose files, as far as they can be checked without Docker. */
class ComposeTest {

    /**
     * On its first start, PostgreSQL's image runs a server on its socket only for the init, then restarts it: a
     * readiness check over the socket could pass then, and the engine fail to connect while it restarts. Over TCP it
     * passes only once the real server listens (review of M7 part I), as in deploy/compose.
     */
    @Test
    @SuppressWarnings("unchecked")
    void postgresIsReadyOnlyOnceItAnswersOverTcp() throws IOException {
        Map<String, Object> compose = new Yaml().load(Files.readString(Path.of("compose.postgres.yaml")));
        Map<String, Object> postgres =
                (Map<String, Object>) ((Map<String, Object>) compose.get("services")).get("postgres");
        List<String> test = (List<String>) ((Map<String, Object>) postgres.get("healthcheck")).get("test");
        assertThat(test.subList(0, 2)).containsExactly("CMD", "pg_isready");
        assertThat(test.subList(2, 4)).containsExactly("-h", "127.0.0.1");
    }
}
