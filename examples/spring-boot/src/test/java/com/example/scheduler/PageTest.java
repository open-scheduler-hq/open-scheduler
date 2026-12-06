package com.example.scheduler;

import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.not;
import static org.mockito.Mockito.when;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.user;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.redirectedUrl;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

/** The page at {@code /} (decision 8): the timeline pointed at the engine, for the signed-in user. */
@SpringBootTest
@AutoConfigureMockMvc
class PageTest {

    static final String WORKSPACE = "01a24ab5-c7b3-7184-91bf-05aab17a3cd9";

    @Autowired
    MockMvc mvc;

    @MockitoBean
    RoomsSetup setup;

    @Test
    void signedOutThePageSendsToTheLoginPage() throws Exception {
        mvc.perform(get("/")).andExpect(status().isFound()).andExpect(redirectedUrl("/login"));
    }

    @Test
    void signedInThePageNamesTheUserAndPointsTheTimelineAtTheEnginesWorkspace() throws Exception {
        when(setup.state()).thenReturn(new RoomsSetup.State(WORKSPACE, true, null));
        mvc.perform(get("/").with(user("alice").roles(TokenIssuer.ADMINS)))
                .andExpect(status().isOk())
                .andExpect(content().string(containsString("Alice Admin")))
                .andExpect(content().string(containsString("data-engine=\"http://localhost:8083\"")))
                .andExpect(content().string(containsString("data-workspace=\"" + WORKSPACE + "\"")))
                .andExpect(content().string(containsString("/elements/os-elements.js")))
                .andExpect(content().string(containsString("name=\"_csrf\""))) // the sign-out form
                .andExpect(content().string(not(containsString("being set up"))));
    }

    @Test
    void beforeTheSetupHasFinishedThePageSaysSoAndHasNoTimeline() throws Exception {
        when(setup.state()).thenReturn(new RoomsSetup.State(null, false, "I/O error: Connection refused"));
        mvc.perform(get("/").with(user("bob").roles(TokenIssuer.STAFF)))
                .andExpect(status().isOk())
                .andExpect(content().string(containsString("Bob Member")))
                .andExpect(content().string(containsString("being set up")))
                .andExpect(content().string(not(containsString("data-workspace="))));
    }
}
