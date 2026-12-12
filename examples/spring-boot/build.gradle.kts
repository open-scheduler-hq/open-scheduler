// The Spring Boot example (M6 spec §7): a backend in another language than Python, using the engine in service mode.
plugins {
    java
    id("org.springframework.boot") version "4.2.0"
    id("io.spring.dependency-management") version "1.1.7"
}

group = "com.example"
version = "0.1.0"


repositories {
    mavenCentral()
}

// Every dependency is Apache-2.0 (JUnit: EPL-2.0, tests only); versions from Spring Boot's BOM.
dependencies {
    implementation("org.springframework.boot:spring-boot-starter-webmvc")
    implementation("org.springframework.boot:spring-boot-starter-security")
    implementation("org.springframework.boot:spring-boot-starter-thymeleaf")
    implementation("org.springframework.boot:spring-boot-starter-restclient")
    implementation("org.springframework.security:spring-security-oauth2-jose") // NimbusJwtEncoder, JWKs
    testImplementation("org.springframework.boot:spring-boot-starter-test")
    testImplementation("org.springframework.boot:spring-boot-starter-webmvc-test")
    testImplementation("org.springframework.boot:spring-boot-starter-security-test")
    testImplementation("org.springframework.boot:spring-boot-starter-restclient-test")
    testRuntimeOnly("org.junit.platform:junit-platform-launcher")
}

// Java 21's language and API, built by any JDK 21 or later: no toolchain to provision.
tasks.withType<JavaCompile>().configureEach {
    options.release = 21
    options.compilerArgs.addAll(listOf("-Xlint:all", "-Werror", "-parameters"))
}

tasks.test {
    useJUnitPlatform()
}

// The elements' standalone bundle (the repository's `just build` makes it), served at
// /elements/os-elements-<its content hash>.js. Tests use a stand-in; the app needs it, so bootRun and bootJar stop at
// once without it. The Dockerfile builds it itself and passes -PelementsDir.
val elementsDir = layout.projectDirectory.dir(
    providers.gradleProperty("elementsDir").getOrElse("../../js/elements/dist/standalone"),
)
val bundle = elementsDir.file("os-elements.js")

tasks.processResources {
    from(elementsDir) {
        include("os-elements.js")
        into("static/elements")
    }
}

val checkElements by tasks.registering {
    val path = bundle.asFile
    doLast {
        if (!path.isFile) {
            throw GradleException("$path is missing: run `just build` in the repository first")
        }
    }
}

tasks.named("bootRun") { dependsOn(checkElements) }
tasks.named("bootJar") { dependsOn(checkElements) }
