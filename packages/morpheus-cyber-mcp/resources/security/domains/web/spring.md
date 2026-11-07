# Layer 2: Java & Spring Frameworks (Spring Boot, Jakarta EE)

Target stack: JVM-based services running Spring Boot, Spring MVC, Quarkus, Micronaut, or Jakarta EE.

## 1. Key Vulnerability Vectors
- **Spring Boot Actuators Exposure**:
  - Sensitive endpoints enabled without authentication: `/actuator/env` (exposing environment variables and cloud keys), `/actuator/heapdump` (downloadable memory dump containing plaintext credentials), `/actuator/httptrace`, `/actuator/mappings`.
  - Misconfigured `management.endpoints.web.exposure.include=*`.
- **Spring Expression Language (SpEL) Injection**:
  - Evaluation of user input in `@Value("#{...}")` or `StandardEvaluationContext`.
  - Payloads: `T(java.lang.Runtime).getRuntime().exec(...)` or `new java.lang.ProcessBuilder(...)`.
- **Polymorphic Deserialization (Jackson / Fastjson / XStream)**:
  - Jackson `enableDefaultTyping()` or `@JsonTypeInfo` with polymorphic subtypes allowing arbitrary class instantiation.
- **H2 Database Console Exposure**:
  - Unauthenticated access to `/h2-console` allowing connection string manipulation (`jdbc:h2:mem:test;INIT=RUNSCRIPT FROM '...'`) to achieve arbitrary code execution.
- **Spring Cloud Gateway & Function Flaws**:
  - Dynamic routing evaluation flaws (e.g. CVE-2022-22947 SpEL code execution via actuator routes).

## 2. Discriminating Probes
- **Actuator Endpoint Sweep**: Test `GET /actuator`, `GET /actuator/env`, `GET /actuator/health`, `GET /actuator/heapdump` with `Accept: application/json`.
- **Whitelabel Error Trigger**: Supply malformed parameters to observe default Spring Boot error page and confirm Spring version string.
- **SpEL Context Test**: On endpoints evaluating routing expressions, probe with `${7*7}` or `#{7*7}` and check for arithmetic reflection `49`.
