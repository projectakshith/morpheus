---
name: docker
category: devops
description: Production container architecture, multi-stage builds, and Compose orchestration
triggers: ["docker", "container", "dockerfile", "docker image", "docker compose", "container build", "containerize app", "container security"]
---

# Production Container Engineering & Docker Architecture

Containerization isolates execution environments to ensure deterministic builds and deployments. Production Docker engineering requires optimizing layer caching, minimizing image attack surfaces, and guaranteeing proper POSIX signal propagation.

---

## 1. Multi-Stage Build Architecture

Multi-stage builds separate the build environment (compilers, build tools, devDependencies, test runners) from the minimal production runtime container:

```dockerfile
# ── Stage 1: Dependency Caching ──────────────────────────────
FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json pnpm-lock.yaml ./
RUN corepack enable && pnpm install --frozen-lockfile --prod=false

# ── Stage 2: Compilation & Asset Building ────────────────────
FROM deps AS builder
WORKDIR /app
COPY . .
RUN pnpm build && pnpm prune --prod

# ── Stage 3: Minimal Production Runtime ──────────────────────
FROM node:22-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production

# Security: Run as unprivileged user
RUN groupadd --gid 10001 appgroup && \
    useradd --uid 10001 --gid appgroup --shell /bin/false appuser
USER appuser:appgroup

# Copy only production bundle and production modules
COPY --from=builder --chown=appuser:appgroup /app/dist ./dist
COPY --from=builder --chown=appuser:appgroup /app/node_modules ./node_modules
COPY --from=builder --chown=appuser:appgroup /app/package.json ./package.json

EXPOSE 3000
# Exec-form ENTRYPOINT ensures Node runs as PID 1 and receives termination signals
ENTRYPOINT ["node", "dist/index.js"]
```

---

## 2. Layer Caching & Build Optimization

Docker caches intermediate layers by hashing command instructions and file inputs:
1. **Order Matters**: Place slow-changing instructions at the top, and fast-changing files at the bottom:
   - System OS updates (`apt-get`) $\to$ Dependency lockfiles $\to$ Dependency installation $\to$ Application source code.
2. **Combine Run Commands**: Every `RUN` creates a distinct image layer. Chain package installations and cleanups in a single layer to avoid bloating:
   ```dockerfile
   RUN apt-get update && \
       apt-get install -y --no-install-recommends ca-certificates && \
       rm -rf /var/lib/apt/lists/*
   ```
3. **Comprehensive `.dockerignore`**:
   - Prevent bloating build contexts by excluding `.git`, `node_modules`, test coverage, temporary files, and `.env*` secrets:
     ```
     .git
     node_modules
     dist
     *.log
     .env*
     coverage
     ```

---

## 3. Signal Handling & Process PID 1

When Docker stops a container (`docker stop`), it sends `SIGTERM`, waits 10 seconds (default grace period), and issues `SIGKILL` if the container has not exited.

### The Shell Form vs. Exec Form Trap
- **Shell Form (`CMD npm start`)**: Spawns a `/bin/sh -c` subshell. The shell becomes PID 1 and **does not forward signals** to the underlying Node process. The app cannot shut down gracefully, resulting in dropped connections and forced `SIGKILL` terminations.
- **Exec Form (`ENTRYPOINT ["node", "dist/index.js"]`)**: Node runs directly as PID 1, intercepts `SIGTERM`, closes HTTP connections, completes ongoing transactions, and exits cleanly:

```typescript
// Graceful termination handling inside Node
process.on("SIGTERM", async () => {
  logger.info("SIGTERM received. Closing HTTP server and database connections...");
  await server.close();
  await db.disconnect();
  process.exit(0);
});
```

---

## 4. Docker Compose & Environment Isolation

- **Distinguish Host Development from Production**: Use `compose.override.yaml` for local development bind-mounts and hot-reloading; keep the base `compose.yaml` production-ready.
- **Health Checks**: Always configure deterministic health checks that test actual readiness:
  ```yaml
  services:
    api:
      build: .
      healthcheck:
        test: ["CMD", "curl", "-f", "http://localhost:3000/healthz"]
        interval: 10s
        timeout: 3s
        retries: 3
        start_period: 5s
      stop_grace_period: 30s
  ```
- **Named Volumes for Persistence**: Use named volumes for stateful databases (`postgres_data:/var/lib/postgresql/data`) to prevent data loss upon container replacement.
