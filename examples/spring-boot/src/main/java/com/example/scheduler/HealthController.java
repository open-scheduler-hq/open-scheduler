package com.example.scheduler;

import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

/** {@code GET /healthz}: the app serves (compose's health check). */
@RestController
class HealthController {

    @GetMapping(value = "/healthz", produces = "text/plain")
    String health() {
        return "ok";
    }
}
