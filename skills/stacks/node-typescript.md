---
name: node-typescript
category: stacks
description: Node.js 22+, Fastify, Prisma/Drizzle, pure ESM, and streams
triggers: ["nodejs", "node", "fastify", "prisma", "drizzle", "express", "backend typescript", "node esm"]
---

# Node.js 22+ & TypeScript Backend Systems Architecture

Modern backend Node.js applications run on native ECMAScript Modules (ESM), leverage strict schema-driven web frameworks like Fastify, manage database connections through bounded pools, and protect the Libuv event loop from CPU starvation using streaming pipelines and worker threads.

---

## 1. Pure ESM & Modern TypeScript Configuration

Legacy CommonJS (`require()`, `module.exports`, `__dirname`) introduces synchronous module loading penalties and complicates tree-shaking. Standardize on native ESM:

#### `package.json`:
```json
{
  "type": "module",
  "engines": {
    "node": ">=22.0.0"
  }
}
```

#### `tsconfig.json`:
```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "verbatimModuleSyntax": true,
    "noUncheckedIndexedAccess": true
  }
}
```

---

## 2. High-Throughput HTTP Architecture (Fastify)

Fastify compiles incoming request and outgoing response schemas into high-performance serialization functions (via `fast-json-stringify`), outperforming Express by 2x–5x.

### Schema-Driven Endpoint Blueprint:
```typescript
import Fastify from 'fastify';
import { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { Type } from '@sinclair/typebox';

export const app = Fastify({
  logger: true,
  disableRequestLogging: false,
}).withTypeProvider<TypeBoxTypeProvider>();

const CreateSessionSchema = {
  body: Type.Object({
    title: Type.String({ minLength: 3, maxLength: 80 }),
    timeoutSeconds: Type.Optional(Type.Integer({ minimum: 60, maximum: 86400 })),
  }),
  response: {
    201: Type.Object({
      sessionId: Type.String(),
      createdAt: Type.String(),
    }),
  },
};

app.post('/api/v1/sessions', { schema: CreateSessionSchema }, async (request, reply) => {
  // request.body is strongly typed with zero manual casting!
  const { title, timeoutSeconds } = request.body;

  const session = {
    sessionId: `sess_${Date.now()}`,
    createdAt: new Date().toISOString(),
  };

  return reply.status(201).send(session);
});
```

---

## 3. Database Connection Pooling & Transaction Isolation

### The Connection Pool Trap
- Never allow connection pools to float unbounded (`max: 100`). If you scale 5 container instances with a pool size of 50 each, you will open 250 connections, exhausting database socket limits.
- Set conservative pool limits (`max: 10–20` per container instance) and configure aggressive idle timeouts (`idleTimeoutMillis: 30000`).

### Explicit Database Transactions
Execute multi-table mutations inside explicit transactions to guarantee atomicity:
```typescript
import { db } from '@/lib/db';

export async function transferOwnership(fromUserId: string, toUserId: string, assetId: string) {
  return await db.$transaction(async (tx) => {
    // 1. Verify and decrement sender
    const sender = await tx.user.update({
      where: { id: fromUserId },
      data: { assetCount: { decrement: 1 } },
    });

    // 2. Transfer asset
    await tx.asset.update({
      where: { id: assetId },
      data: { ownerId: toUserId },
    });

    // 3. Increment receiver
    await tx.user.update({
      where: { id: toUserId },
      data: { assetCount: { increment: 1 } },
    });
  });
}
```

---

## 4. Event Loop Protection & Worker Threads

Node's event loop executes on a single thread. CPU-intensive operations (image transcoding, large dataset hashing, complex PDF generation) will stall all incoming network requests.

### Offloading CPU Work to Worker Threads
```typescript
import { Worker } from 'node:worker_threads';
import path from 'node:path';

export function runCpuWorker<TInput, TOutput>(workerScript: string, data: TInput): Promise<TOutput> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.resolve(workerScript), {
      workerData: data,
    });

    worker.on('message', resolve);
    worker.on('error', reject);
    worker.on('exit', (code) => {
      if (code !== 0) reject(new Error(`Worker stopped with exit code ${code}`));
    });
  });
}
```

---

## 5. Agent Anti-Patterns & Catastrophic Traps
*   **The N+1 Query Cascade**: Querying a list of items and then issuing another database query inside a `.map()` loop for each item. Always use eager loading (`include`, `with`) or a batch `WHERE id IN (...)` query.
*   **Unbounded `fs.readFile` on Large Files**: Buffering 500MB files into V8 heap memory. Always use `fs.createReadStream` and `node:stream/promises.pipeline`.
*   **Dangling Process Termination**: Calling `process.exit(1)` abruptly before buffered logs or database teardown hooks complete. Set `process.exitCode = 1` instead.
