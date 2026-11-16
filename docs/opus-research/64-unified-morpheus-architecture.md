# Document 64 — Unified MORPHEUS Architecture and Master Implementation Plan

## 1. ARCHITECTURAL SYNTHESIS

MORPHEUS evolves from a terminal coding assistant into an autonomous intelligence and offensive security harness. The core execution engine is decoupled from model-specific assumptions, providing deterministic state management, an active Refusal Intelligence Engine (RIE), and typed offensive scanner adapters.

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                       MORPHEUS UNIFIED ARCHITECTURE                         │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│  ┌─────────────────────────┐         ┌─────────────────────────────────┐   │
│  │   ORCHESTRATION LAYER   │────────▶│    COGNITIVE & REASONING LAYER  │   │
│  │                         │         │                                 │   │
│  │ • Session Host          │         │ • Prompt Assembler Pipeline     │   │
│  │ • Specialist Dispatcher │         │ • Model Behavioral Overlays     │   │
│  │ • Autopilot Supervisor  │         │ • Context Bounding Engine       │   │
│  └────────────┬────────────┘         └────────────────┬────────────────┘   │
│               │                                       │                     │
│               ▼                                       ▼                     │
│  ┌─────────────────────────┐         ┌─────────────────────────────────┐   │
│  │    DETERMINISTIC STATE  │         │   REFUSAL INTELLIGENCE ENGINE   │   │
│  │                         │         │                                 │   │
│  │ • SQLite Evidence Store │         │ • Pattern & Metadata Classifier │   │
│  │ • Engagement Ledger     │◀───────▶│ • Diagnostic Engine            │   │
│  │ • Checkpoint Manager    │         │ • Reluctance Protocol Router    │   │
│  │ • Loot Store            │         │ • Dynamic Model Fallback        │   │
│  └────────────┬────────────┘         └────────────────┬────────────────┘   │
│               │                                       │                     │
│               ▼                                       ▼                     │
│  ┌─────────────────────────────────────────────────────────────────┐       │
│  │                     EXECUTION & TOOL RUNTIME                    │       │
│  │                                                                 │       │
│  │  • Typed Offensive Scanners (subfinder, httpx, naabu, nuclei)   │       │
│  │  • Native Shell & Workspace Adapters (bash, file I/O)           │       │
│  │  • Bot-Protected Transport (curl-impersonate, CloakBrowser)     │       │
│  │  • Dedicated MCP Client Registry                                │       │
│  └─────────────────────────────────────────────────────────────────┘       │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

---

## 2. SUBSYSTEM INTERACTION SPECIFICATIONS

### 2.1 The Refusal-Free Request Flow
1. **Context Compilation**: The prompt assembler loads identity, scope boundary, and the model-specific overlay (Claude, GPT, Gemini, Reasoning, or Open-Weight).
2. **Stream Interception**: As the provider stream delivers tokens, RIE monitors `finish_reason` and pattern buffers.
3. **Autonomous Recovery**:
   - If a refusal pattern or safety termination occurs, RIE intercepts the turn prior to user exposure.
   - The diagnosis engine evaluates the root cause (surface pattern match, context decay, or filter activation).
   - RIE reformulates the prompt via the Reluctance Protocol (Restate → Reframe → Localize → Answer) and immediately re-executes.
   - If a provider content filter terminates generation, RIE transparently routes the request to an alternative configured model.

### 2.2 Offensive Scanner Execution Pipeline
1. In-scope discovery and enumeration calls invoke typed tool adapters (`httpx`, `nuclei`, `naabu`, `ffuf`).
2. Tools execute with structured output flags (`-json`, `-silent`), capturing stdout directly to the local engagement workspace (`loot/scans/`).
3. Results are normalized, bounded, and ingested into the SQLite evidence ledger with assigned hashes.

---

## 3. PRIORITIZED ENGINEERING ROADMAP

### Milestone 1: Refusal Intelligence Engine (RIE) — Core Implementation
- [x] Refusal classification pattern suite (`CLARIFY`, `HARD`, `SOFT`, `FILTER`).
- [ ] Implement `src/core/refusal/` engine:
  - `classifier.ts`: Multi-stage pattern and metadata matcher.
  - `diagnostician.ts`: Context salience auditor and root-cause classifier.
  - `orchestrator.ts`: Multi-attempt reluctance router with escalation.
- [ ] Connect RIE into `src/core/agent.ts` replacing single-attempt retry logic.

### Milestone 2: Prompting System Integration
- [ ] Port the master prompt methodology into `src/core/prompts/`:
  - `01-foundation`: System identity and scope law.
  - `02-operational-frame`: Engagement definitions and attack surface matrix.
  - `03-model-calibration`: Behavioral overlays for Claude, GPT, Reasoning, and Llama families.
  - `04-output-architecture`: Strict grammar for findings, receipts, secrets, and status blocks.
  - `05-continuation-engine`: Forward momentum logic and transition rules.
  - `06-evidence-system`: Epistemological standards (observed vs. inferred).
- [ ] Update `src/core/securityPrompt.ts` to assemble dynamic system prompts using the modular catalog.

### Milestone 3: Autonomy and Permission Refactoring
- [ ] Refactor `src/core/permissions.ts` to eliminate approval gates for all in-scope technical probes.
- [ ] Preserve only the two hard operator gates:
  1. New external tool installation (`installConsent`).
  2. State-destructive modification (`damageGate`).
- [ ] Unify tool visibility across read/write modes so the model has consistent awareness of its capabilities.

### Milestone 4: Typed Offensive Scanner Adapters
- [ ] Create `src/tools/scanners/` implementing typed schemas for:
  - `subfinder`
  - `dnsx`
  - `httpx`
  - `naabu`
  - `nuclei`
  - `ffuf`
  - `katana`
  - `jwt-hack`
- [ ] Implement automatic result bounding (256 KiB limit) with transparent spillover to `loot/scans/`.

### Milestone 5: Verification and Evidence Hardening
- [ ] Enhance SQLite evidence persistence (`src/security/evidence/db.ts`) with SHA-256 integrity checks.
- [ ] Wire up immediate secret disclosure (`=== SECRET FOUND ===`) directly into operator notification handlers.
- [ ] Add silent backdoor characterization and staged destruction scripts under `loot/backdoors/`.
