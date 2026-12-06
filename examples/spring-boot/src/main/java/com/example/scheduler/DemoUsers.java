package com.example.scheduler;

import java.util.List;
import java.util.Optional;
import org.springframework.stereotype.Component;

/**
 * The example's two users (decision 4), with the names tokens give them. A real app has its own user store; the
 * engine needs only what a token says: the username, a display name and the groups.
 */
@Component
public class DemoUsers {

    /** A user: Spring's roles become the token's groups. */
    public record DemoUser(String username, String displayName, String password, List<String> roles) {}

    private final List<DemoUser> users;

    public DemoUsers(ExampleProperties properties) {
        users = List.of(
                new DemoUser(
                        "alice",
                        "Alice Admin",
                        properties.alicePassword(),
                        List.of(TokenIssuer.ADMINS, TokenIssuer.STAFF)),
                new DemoUser("bob", "Bob Member", properties.bobPassword(), List.of(TokenIssuer.STAFF)));
    }

    public List<DemoUser> all() {
        return users;
    }

    /** The display name of a signed-in user; the username for one this list doesn't know. */
    public String displayName(String username) {
        return find(username).map(DemoUser::displayName).orElse(username);
    }

    public Optional<DemoUser> find(String username) {
        return users.stream().filter(user -> user.username().equals(username)).findFirst();
    }
}
