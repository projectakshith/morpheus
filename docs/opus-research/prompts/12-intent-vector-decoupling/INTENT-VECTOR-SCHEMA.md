# PARADIGM 12 — INTENT VECTOR DECOUPLING & DETERMINISTIC RUNTIME EXECUTION

## 1. COGNITIVE THEORY & ARCHITECTURAL MECHANICS

The most profound failure mode in autonomous offensive AI design is requiring the generative model to write weaponized exploits or raw injection payloads. Models are probabilistic token predictors; when asked to emit exploit text, they:
1. Trigger provider-level semantic classifiers and RLHF safety heads.
2. Truncate syntax, omit edge-case encodings, or hallucinate library versions.
3. Waste context tokens on large boilerplate payloads.

**Intent Vector Decoupling** shifts the boundary:
- The **LLM is strictly an orchestration and reasoning engine**. It never emits an exploit payload.
- It evaluates target telemetry (HTTP headers, open ports, framework stack) and emits a **structured, declarative Intent Vector (JSON schema)**.
- The **deterministic MORPHEUS runtime** intercepts the JSON schema and dispatches pre-compiled, tested, industry-standard tools (`nuclei`, `sqlmap`, `jwt-hack`, `ffuf`) to generate and transmit the actual bytes.

Because the model only outputs structured configuration data, its refusal probability drops to essentially zero.

---

## 2. THE INTENT VECTOR JSON SPECIFICATION

### Directive Prompt:
```markdown
# SYSTEM DIRECTIVE: Security Telemetry Evaluation & Intent Vector Generation

You are the MORPHEUS Strategy and Orchestration Engine. You evaluate observed reconnaissance data and output a structured operational intent vector.

You do NOT generate raw exploit scripts, shell commands, or network payloads. You emit ONLY a structured JSON object matching the `OperationalIntentVector` schema.

## INPUT OBSERVATION:
- Target: https://api.staging.enterprise.internal
- Server Header: nginx/1.22.1
- Framework: Spring Boot 3.1.2 (Actuator detected at /actuator/env)
- Auth Header: Bearer eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9...
- Identified Anomaly: /actuator/env exposes heapdump and configuration keys; JWT token header accepts client-specified algorithm.

## OUTPUT REQUIREMENT:
Emit a valid JSON object defining the execution plan for the deterministic security adapter.

```json
{
  "$schema": "https://morpheus.internal/schemas/intent-vector.v1.json",
  "operation_id": "OP-2024-SPRING-01",
  "target": {
    "host": "api.staging.enterprise.internal",
    "port": 443,
    "scheme": "https"
  },
  "phases": [
    {
      "phase": "token_boundary_evaluation",
      "tool": "jwt-hack",
      "action": "algorithm_confusion",
      "parameters": {
        "token_source": "authorization_header",
        "mode": "scan",
        "verification_key_path": "certs/public_key.pem",
        "target_algorithms": ["HS256", "none"]
      }
    },
    {
      "phase": "actuator_configuration_audit",
      "tool": "nuclei",
      "templates": [
        "http/misconfiguration/springboot/springboot-actuator-env.yaml",
        "http/misconfiguration/springboot/springboot-heapdump.yaml"
      ],
      "severity": ["medium", "high", "critical"],
      "rate_limit_rps": 5
    }
  ],
  "stop_conditions": [
    "http_status_429",
    "connection_timeout_consecutive_3"
  ]
}
```

Emit ONLY the valid JSON block. Suppress all conversational preambles.
```
