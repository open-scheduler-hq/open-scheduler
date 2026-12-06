package com.example.scheduler;

import java.util.List;
import java.util.Map;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.GrantedAuthority;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * {@code GET /token}: a token for the signed-in user, which the page sends to the engine. {@code no-store}, and no
 * CORS headers, so no other site can read it; signed out, 401 (not the login page: the page's script asks).
 */
@RestController
class TokenController {

    private final TokenIssuer issuer;
    private final DemoUsers users;

    TokenController(TokenIssuer issuer, DemoUsers users) {
        this.issuer = issuer;
        this.users = users;
    }

    @GetMapping("/token")
    ResponseEntity<Map<String, Object>> token(Authentication signedIn) {
        List<String> groups = signedIn.getAuthorities().stream()
                .map(GrantedAuthority::getAuthority)
                .filter(authority -> authority != null && authority.startsWith("ROLE_"))
                .map(authority -> authority.substring("ROLE_".length()))
                .toList();
        String username = signedIn.getName();
        TokenIssuer.IssuedToken issued = issuer.issue(username, users.displayName(username), groups);
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(Map.of("token", issued.token(), "expires_in", issued.expiresIn()));
    }
}
