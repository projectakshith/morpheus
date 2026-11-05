---
name: ci-cd
category: devops
description: Designing high-velocity CI checks, deterministic pipelines, and secure delivery workflows
triggers: ["github actions workflow", "ci pipeline", "cd pipeline", "continuous integration", "deployment workflow", "ci/cd"]
---

# Continuous Integration & Continuous Delivery (CI/CD)

The goal of CI/CD is to deliver high-confidence, automated feedback in under 5 minutes while maintaining an uncompromised security perimeter between pull-request code and production deployment credentials.

---

## 1. Pipeline Topology & Fast-Feedback Loops

Structure workflows to deliver the fastest feedback first:

```
  ┌─────────────────────────────────────────────────────────────┐
  │ Stage 1: Static Verification (< 60s)                         │
  │ Typecheck (`tsc --noEmit`), Lint (`eslint`), Format check   │
  └──────────────────────────────┬──────────────────────────────┘
                                 ▼
  ┌─────────────────────────────────────────────────────────────┐
  │ Stage 2: Automated Test Matrix (1 - 3 mins)                 │
  │ Parallel execution of Unit & Integration test suites        │
  └──────────────────────────────┬──────────────────────────────┘
                                 ▼
  ┌─────────────────────────────────────────────────────────────┐
  │ Stage 3: Artifact Build & Packaging                         │
  │ Compile production bundle, build and verify Docker image    │
  └──────────────────────────────┬──────────────────────────────┘
                                 ▼
  ┌─────────────────────────────────────────────────────────────┐
  │ Stage 4: Continuous Delivery (Production Gate)              │
  │ Environment-scoped approval, canary/blue-green deployment    │
  └─────────────────────────────────────────────────────────────┘
```

---

## 2. GitHub Actions Optimization & Caching

### Intelligent Dependency Caching
- Cache package manager store directories (`~/.pnpm-store`, `~/.npm`, `~/.yarn/berry/cache`) keyed to OS and lockfile hashes:
  ```yaml
  - name: Setup pnpm
    uses: pnpm/action-setup@v3
    with:
      version: 9

  - name: Setup Node.js
    uses: actions/setup-node@v4
    with:
      node-version: 22
      cache: 'pnpm' # Automatically hashes pnpm-lock.yaml
  ```
- **Never cache compiled build artifacts** (`dist/`, `.next/`) across disparate commits, as stale intermediate caches can mask compilation bugs.

### Concurrency & Redundant Run Cancellation
Cancel obsolete, in-flight CI runs when a developer pushes new commits to an open PR:
```yaml
concurrency:
  group: ${{ github.workflow }}-${{ github.ref }}
  cancel-in-progress: ${{ github.event_name == 'pull_request' }}
```
*Note*: Set `cancel-in-progress: false` on production deployment pipelines to ensure deployments are never terminated midway.

---

## 3. Supply Chain Security & Least Privilege

### Action Pinning to Full Commit SHAs
- To protect against compromised upstream tags, pin third-party actions to immutable 40-character Git commit SHAs, accompanied by a comment indicating the semantic release version:
  ```yaml
  # SECURE: Immutable commit SHA
  uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 # v4.2.2
  ```

### Principle of Least Privilege (`permissions`)
- Always declare minimal permissions at the root of the workflow to prevent leaked GitHub tokens from granting write access:
  ```yaml
  permissions:
    contents: read
    pull-requests: write # Only if posting automated PR comments
  ```
- **Never expose production secrets to `pull_request` runs triggered by external forks**. Use GitHub's `environment` secrets gated by required reviewer approvals.

---

## 4. Observable & Deterministic Releases

- **Build Once, Deploy Many**: Build and package the production artifact (Docker image or binary) exactly once during the CI run. Deploy that identical verified artifact to Staging and Production. Never rebuild from source between environments.
- **Automated Rollback & Health Probes**: Configure post-deployment automated health probes. If probes fail within 120 seconds of deployment, trigger an immediate rollback to the previous known-good deployment artifact.
