package com.example.scheduler;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.restclient.RestClientCustomizer;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.ApplicationContext;
import org.springframework.core.env.Environment;
import org.springframework.test.web.servlet.MockMvc;

@SpringBootTest
@AutoConfigureMockMvc
class ApplicationTest {

    @Autowired
    MockMvc mvc;

    @Autowired
    ExampleProperties properties;

    @Autowired
    Environment environment;

    @Autowired
    ApplicationContext context;

    @Test
    void theSettingsComeFromApplicationYaml() {
        assertThat(properties.issuer()).isEqualTo("http://localhost:8082");
        assertThat(properties.enginePublicUrl()).hasToString("http://localhost:8083");
        assertThat(properties.keyFile()).isNull();
    }

    @Test
    void theAppListensOnLoopbackOnlyAndItsSessionCookieIsSameSiteLax() {
        // Its demo passwords are public: only the image opens it to its network (SERVER_ADDRESS=0.0.0.0).
        assertThat(environment.getProperty("server.address")).isEqualTo("127.0.0.1");
        assertThat(environment.getProperty("server.servlet.session.cookie.same-site")).isEqualTo("lax");
    }

    @Test
    void theEngineClientsTimeoutsAndHttp11ApplyToTheInjectedRestClientBuilder() {
        assertThat(context.getBeansOfType(RestClientCustomizer.class)).containsKey("engineHttp");
    }

    @Test
    void healthzAnswersWithoutASession() throws Exception {
        mvc.perform(get("/healthz")).andExpect(status().isOk()).andExpect(content().string("ok"));
    }
}
