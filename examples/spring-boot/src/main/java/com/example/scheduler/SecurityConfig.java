package com.example.scheduler;

import jakarta.servlet.DispatcherType;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.security.config.Customizer;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.core.userdetails.User;
import org.springframework.security.core.userdetails.UserDetailsService;
import org.springframework.security.crypto.factory.PasswordEncoderFactories;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.provisioning.InMemoryUserDetailsManager;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.HttpStatusEntryPoint;
import org.springframework.security.web.authentication.LoginUrlAuthenticationEntryPoint;
import org.springframework.security.web.servlet.util.matcher.PathPatternRequestMatcher;
import org.springframework.security.web.savedrequest.HttpSessionRequestCache;
import org.springframework.security.web.util.matcher.AndRequestMatcher;
import org.springframework.security.web.util.matcher.AnyRequestMatcher;
import org.springframework.security.web.util.matcher.NegatedRequestMatcher;
import org.springframework.security.web.util.matcher.OrRequestMatcher;

/**
 * Spring Security: its own form login with the two demo users (decision 4). Open to anyone: the health check, the
 * JWKS (the engine fetches it) and the webhook receiver (it checks the signature instead of a session or a CSRF
 * token). {@code /token} and {@code /events} answer 401 when signed out, since the page's script asks for them.
 */
@Configuration
class SecurityConfig {

    static final String WEBHOOK_PATH = "/webhooks/open-scheduler";

    @Bean
    PasswordEncoder passwordEncoder() {
        return PasswordEncoderFactories.createDelegatingPasswordEncoder();
    }

    @Bean
    UserDetailsService users(DemoUsers demoUsers, PasswordEncoder encoder) {
        return new InMemoryUserDetailsManager(demoUsers.all().stream()
                .map(user -> User.withUsername(user.username())
                        .password(encoder.encode(user.password()))
                        .roles(user.roles().toArray(String[]::new))
                        .build())
                .toList());
    }

    @Bean
    SecurityFilterChain filterChain(HttpSecurity http) throws Exception {
        PathPatternRequestMatcher.Builder paths = PathPatternRequestMatcher.withDefaults();
        // What the page's script asks for is never where signing in leads, and asking signed out makes no session:
        // only a page asked for signed out is remembered.
        HttpSessionRequestCache pages = new HttpSessionRequestCache();
        pages.setRequestMatcher(new AndRequestMatcher(
                paths.matcher(HttpMethod.GET, "/**"),
                new NegatedRequestMatcher(new OrRequestMatcher(
                        paths.matcher("/token"),
                        paths.matcher("/events"),
                        paths.matcher("/favicon.ico"),
                        paths.matcher("/error")))));
        http.authorizeHttpRequests(requests -> requests
                        // An error page shows the status of what failed: a 405 on the receiver stays a 405.
                        .dispatcherTypeMatchers(DispatcherType.ERROR)
                        .permitAll()
                        .requestMatchers("/healthz", "/.well-known/jwks.json", WEBHOOK_PATH)
                        .permitAll()
                        .anyRequest()
                        .authenticated())
                .formLogin(Customizer.withDefaults())
                .requestCache(cache -> cache.requestCache(pages))
                .csrf(csrf -> csrf.ignoringRequestMatchers(paths.matcher(WEBHOOK_PATH)))
                .exceptionHandling(errors -> {
                    // The page's script asks for these: 401, not a redirect that fetch follows to the login page.
                    var unauthorized = new HttpStatusEntryPoint(HttpStatus.UNAUTHORIZED);
                    errors.defaultAuthenticationEntryPointFor(unauthorized, paths.matcher("/token"));
                    errors.defaultAuthenticationEntryPointFor(unauthorized, paths.matcher("/events"));
                    // Every other request, whatever it accepts, goes to the login page.
                    errors.defaultAuthenticationEntryPointFor(
                            new LoginUrlAuthenticationEntryPoint("/login"), AnyRequestMatcher.INSTANCE);
                });
        return http.build();
    }
}
