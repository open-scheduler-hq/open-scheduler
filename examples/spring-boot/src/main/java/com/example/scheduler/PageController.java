package com.example.scheduler;

import org.springframework.security.core.Authentication;
import org.springframework.stereotype.Controller;
import org.springframework.ui.Model;
import org.springframework.web.bind.annotation.GetMapping;

/** {@code GET /}: the page with the timeline, pointed at the engine and the Rooms workspace (decision 8). */
@Controller
class PageController {

    private final ExampleProperties properties;
    private final RoomsSetup setup;
    private final DemoUsers users;

    PageController(ExampleProperties properties, RoomsSetup setup, DemoUsers users) {
        this.properties = properties;
        this.setup = setup;
        this.users = users;
    }

    @GetMapping("/")
    String page(Authentication signedIn, Model model) {
        RoomsSetup.State state = setup.state();
        model.addAttribute("name", users.displayName(signedIn.getName()));
        model.addAttribute("engine", properties.enginePublicUrl().toString().replaceAll("/+$", ""));
        model.addAttribute("workspace", state.ready() ? state.workspaceId() : null);
        model.addAttribute("problem", state.problem());
        return "index";
    }
}
