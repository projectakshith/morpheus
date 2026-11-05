---
name: testing
category: dev
description: Choose useful tests, design deterministic suites, and verify contracts
triggers: ["test", "tests", "testing", "unit test", "integration test", "regression test", "vitest", "jest", "characterization test"]
---

# Testing Strategies & Verification Engineering

Testing is not an exercise in inflating code coverage metrics; it is an empirical verification harness that guards contracts, documents domain behavior, and enables fearless refactoring.

---

## 1. The Testing Hierarchy (The Testing Trophy)

```
                     / \
                    / E2E \          <-- Minimal, high-value user journeys
                   /-------\
                  /  INTE-  \        <-- SWEET SPOT: Real modules interacting,
                 /  GRATION  \           mocking only network/external I/O boundaries
                /-------------\
               /   UNIT TESTS  \     <-- Pure algorithms, state machines, math
              /-----------------\
             /   STATIC ANALYSIS \   <-- TypeScript strict mode, ESLint, schema validation
            /---------------------\
```

### The Integration Sweet Spot
- **Unit Tests**: Best for pure functions, math, algorithmic transformations, and complex state machines. Brittle when used to test object-to-object wiring.
- **Integration Tests (Primary Focus)**: Test several real modules working together (e.g., repository + service + domain models). Mock only untrusted external I/O boundaries (third-party payment gateways, external HTTP APIs).
- **End-to-End (E2E)**: Restrict to core business-critical workflows (e.g., signup $\to$ purchase $\to$ receipt). High execution cost and flake potential.

---

## 2. Contract Testing & Invariant Verification

### Test Observable Behavior, Not Implementation Details
- Assert what a module **does**, not **how** it does it.
- **Anti-Pattern (Brittle)**: Verifying private method call order, mocking internal helper classes, or checking that a specific SQL query string was generated.
- **Senior Pattern (Resilient)**: Giving an input boundary, observing the output or persistent state change, and verifying that public invariants hold true.

### Characterization Testing (Michael Feathers)
When inheriting legacy or untested code:
1. Do not guess what the code *should* do.
2. Feed representative inputs into the system and record whatever output emerges.
3. Turn those outputs into automated assertions.
4. This forms a **characterization safety net**: now you can refactor or optimize with mathematical certainty that you haven't altered behavior inadvertently.

---

## 3. Determinism & Flake Elimination

Flaky tests erode trust in CI and slow down delivery. A suite must be 100% deterministic:

```
  ┌───────────────────┐     [Time/Timers]   ──> Use Fake Timers (vi.useFakeTimers)
  │                   │     [Randomness]    ──> Seed PRNG generators with fixed values
  │  DETERMINISTIC    │ ──> [Filesystem]    ──> Use OS tmp directories with unique prefixes
  │  TEST SUITE       │     [Network]       ──> Mock HTTP at socket layer (MSW / wiremock)
  │                   │     [Concurrency]   ──> Explicit promises, zero sleep() delays
  └───────────────────┘
```

1. **No Arbitrary `sleep()`**: Never use `setTimeout(100)` to wait for async operations. Await explicit promises, condition events, or polling predicates (`waitFor(() => expect(...))`).
2. **Fake Timers for Time-Dependent Logic**: Fast-forward time using test-runner fake clocks (`vi.useFakeTimers()`, `jest.useFakeTimers()`).
3. **Isolated Sandboxes**: Every test suite must generate its own temporary working directory and tear it down cleanly in `afterEach` or `afterAll`. Never mutate shared global state or project fixtures.

---

## 4. Test Structure & Fixture Architecture

### The AAA Pattern (Arrange, Act, Assert)
Keep test bodies readable and structured into three distinct phases:

```typescript
describe("SessionHost", () => {
  it("terminates child process and notifies observers on session abort", async () => {
    // 1. Arrange: Setup test environment and inputs
    const host = new SessionHost({ timeoutMs: 5000 });
    const session = await host.createSession({ id: "test-sess-1" });
    const notificationSpy = vi.fn();
    host.on("sessionTerminated", notificationSpy);

    // 2. Act: Trigger the operation under test
    await host.abortSession("test-sess-1", "User cancelled");

    // 3. Assert: Verify observable post-conditions and invariants
    expect(session.isActive).toBe(false);
    expect(notificationSpy).toHaveBeenCalledWith({
      sessionId: "test-sess-1",
      reason: "User cancelled",
    });
  });
});
```

### Factory Functions Over Heavy Fixtures
Avoid monolithic, 1,000-line JSON fixtures. Use composable factory functions with smart defaults:

```typescript
export function createTestUser(overrides: Partial<User> = {}): User {
  return {
    id: `usr_${Math.random().toString(36).substring(2, 9)}`,
    email: "test@example.com",
    role: "member",
    createdAt: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  };
}
```

---

## 5. Boundary & Property-Based Testing

Standard happy-path unit tests only test what you anticipate. Test the edge boundaries:
- **Empty / Null / Zero**: Empty arrays, empty strings, `0`, `-1`, `NaN`.
- **String Boundaries**: Strings with leading/trailing whitespace, multi-byte Unicode (emojis, CJK), unescaped HTML/SQL strings (`<script>`, `' OR 1=1`), excessively long strings (10MB+).
- **Network Faults**: Timeout before headers, broken pipe midway through body streaming, non-200 HTTP statuses, rate-limiting (`429 Too Many Requests`).
- **Resource Exhaustion**: Graceful recovery when disk is read-only, port is already bound, or process memory reaches limit.
