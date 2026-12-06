package com.example.scheduler;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestBuilders.formLogin;
import static org.springframework.security.test.web.servlet.response.SecurityMockMvcResultMatchers.authenticated;
import static org.springframework.security.test.web.servlet.response.SecurityMockMvcResultMatchers.unauthenticated;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.nimbusds.jose.jwk.JWKSet;
import com.nimbusds.jwt.SignedJWT;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.security.core.userdetails.UserDetailsService;
import org.springframework.security.core.userdetails.UsernameNotFoundException;
import org.springframework.test.web.servlet.MockMvc;
import tools.jackson.databind.json.JsonMapper;

/** {@code GET /token} for the signed-in user, and the JWKS, through the app's own login (decision 4). */
@SpringBootTest
@AutoConfigureMockMvc
class TokenControllerTest {

    @Autowired
    MockMvc mvc;

    @Autowired
    UserDetailsService users;

    final JsonMapper json = JsonMapper.builder().build();

    MockHttpSession signIn(String username, String password) throws Exception {
        return (MockHttpSession) mvc.perform(formLogin().user(username).password(password))
                .andExpect(authenticated().withUsername(username))
                .andReturn()
                .getRequest()
                .getSession();
    }

    SignedJWT tokenFor(MockHttpSession session) throws Exception {
        String body = mvc.perform(get("/token").session(session))
                .andExpect(status().isOk())
                .andExpect(header().string("Cache-Control", "no-store"))
                .andReturn()
                .getResponse()
                .getContentAsString();
        Map<?, ?> answer = json.readValue(body, Map.class);
        assertThat(answer.get("expires_in")).isEqualTo(300);
        return SignedJWT.parse((String) answer.get("token"));
    }

    @Test
    void signedOutTokenAnswers401NotTheLoginPage() throws Exception {
        mvc.perform(get("/token")).andExpect(status().isUnauthorized());
    }

    @Test
    void aWrongPasswordSignsNobodyIn() throws Exception {
        mvc.perform(formLogin().user("alice").password("wrong")).andExpect(unauthenticated());
    }

    @Test
    void alicesTokenNamesHerAndHerGroups() throws Exception {
        SignedJWT token = tokenFor(signIn("alice", "alice-demo-password"));
        assertThat(token.getJWTClaimsSet().getSubject()).isEqualTo("alice");
        assertThat(token.getJWTClaimsSet().getStringClaim("name")).isEqualTo("Alice Admin");
        assertThat(token.getJWTClaimsSet().getStringListClaim("groups")).containsExactly("scheduler-admins", "staff");
    }

    @Test
    void bobsTokenHasTheStaffGroupOnly() throws Exception {
        SignedJWT token = tokenFor(signIn("bob", "bob-demo-password"));
        assertThat(token.getJWTClaimsSet().getSubject()).isEqualTo("bob");
        assertThat(token.getJWTClaimsSet().getStringClaim("name")).isEqualTo("Bob Member");
        assertThat(token.getJWTClaimsSet().getStringListClaim("groups")).containsExactly("staff");
    }

    @Test
    void theJwksAnswersWithoutASessionAndChecksTheTokens() throws Exception {
        String body = mvc.perform(get("/.well-known/jwks.json"))
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getContentAsString();
        JWKSet jwks = JWKSet.parse(body);
        SignedJWT token = tokenFor(signIn("bob", "bob-demo-password"));
        var key = jwks.getKeyByKeyId(token.getHeader().getKeyID()).toRSAKey();
        assertThat(token.verify(new com.nimbusds.jose.crypto.RSASSAVerifier(key))).isTrue();
    }

    @Test
    void theAppsOwnIdentityIsNoUserAnyoneCanSignInAs() {
        assertThatThrownBy(() -> users.loadUserByUsername(TokenIssuer.APP_SUBJECT))
                .isInstanceOf(UsernameNotFoundException.class);
    }
}
