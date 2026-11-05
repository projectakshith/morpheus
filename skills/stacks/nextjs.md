---
name: nextjs
category: stacks
description: Next.js 15 App Router, Server Components, and Server Actions
triggers: ["nextjs", "next.js", "app router", "server actions", "rsc", "next 15", "react server components", "next cache"]
---

# Next.js 15+ & App Router Systems Engineering

Modern Next.js (App Router) is an isomorphic execution environment governed by the React Server Components (RSC) architecture. Building reliable Next.js applications requires understanding the strict boundary between the server runtime and the client browser graph, mastering the explicit caching paradigm introduced in Next.js 15, and enforcing end-to-end type safety across Server Actions.

---

## 1. Architectural Foundations: Module Graphs vs. Render Trees

Next.js divides your application into two separate execution graphs:
```
                      [ SERVER ENVIRONMENT ] (Node.js / Edge)
             - Direct Database Access (ORM / SQL)
             - Secrets & Private Keys (API tokens)
             - Filesystem Access / Heavy Compute
                               │
            ┌──────────────────┴──────────────────┐
            ▼                                     ▼
   [Server Components (RSC)]              [Server Actions]
   - Render to RSC Payload (JSON stream)  - POST endpoints under the hood
   - Zero JavaScript sent to client       - Invoked via form action or transition
            │                                     │
════════════╪═════════════════════════════════════╪═════════════════════════
            │ SERIALIZED PROPS (JSON-safe only)   │ ACTION RESULT
            ▼                                     ▼
   [Client Components ('use client')]     [Client State & Hooks]
   - Event listeners (onClick, onChange)  - useState, useReducer, useEffect
   - Browser APIs (window, localStorage)  - useOptimistic, useActionState
                     [ BROWSER RUNTIME ]
```

### The Interleaving Rule (Passing Server Components into Client Wrappers)
A Client Component **cannot** directly import a Server Component. If it does, that Server Component is compiled into the client JavaScript bundle, leaking implementation details and failing if it relies on backend modules.

**To wrap Server Components with interactive Client wrappers (e.g., Modals, Drawers, Accordions), use the `children` slot pattern**:

```tsx
// 1. Client Wrapper (app/components/ClientModal.tsx)
'use client';

import { useState, type ReactNode } from 'react';

export function ClientModal({ title, children }: { title: string; children: ReactNode }) {
  const [isOpen, setIsOpen] = useState(false);

  return (
    <div className="modal-container">
      <button onClick={() => setIsOpen(!isOpen)}>{title}</button>
      {isOpen && <div className="modal-content">{children}</div>}
    </div>
  );
}

// 2. Parent Server Component (app/page.tsx)
import { ClientModal } from '@/components/ClientModal';
import { ServerDataFeed } from '@/components/ServerDataFeed'; // Server Component!

export default function Page() {
  return (
    <main>
      <h1>Dashboard</h1>
      {/* Interleaving: ServerDataFeed renders on server; output passed to ClientModal */}
      <ClientModal title="Open Secure Feed">
        <ServerDataFeed />
      </ClientModal>
    </main>
  );
}
```

---

## 2. Server Component vs. Client Component Decision Tree

Before creating any component, evaluate this decision matrix:

```
                           Does the component need:
                    - useState, useEffect, useReducer?
                    - Browser APIs (window, localStorage, navigator)?
                    - DOM Event listeners (onClick, onChange, onKeyDown)?
                    - Custom React Context consumption?
                                  │
                   ┌──────────────┴──────────────┐
                  YES                            NO
                   │                              │
                   ▼                              ▼
          [CLIENT COMPONENT]             [SERVER COMPONENT]
         Add 'use client' at top.       Default in App Router.
         Keep at leaf of tree!          Fetch data directly via ORM/SQL.
         Accept children for slots.     Zero bundle impact on client.
```

---

## 3. Data Mutations & Server Actions Architecture

Server Actions are asynchronous server functions invoked from the client. They execute as HTTP POST requests with automated CSRF protection and origin verification.

### Production Server Action Blueprint:
```typescript
'use server';

import 'server-only';
import { z } from 'zod';
import { revalidateTag } from 'next/cache';
import { db } from '@/lib/db';

const CreatePostSchema = z.object({
  title: z.string().trim().min(3).max(120),
  content: z.string().trim().min(10),
});

export type ActionResult<T = unknown> =
  | { success: true; data: T }
  | { success: false; error: string; fieldErrors?: Record<string, string[]> };

export async function createPostAction(
  prevState: ActionResult | null,
  formData: FormData
): Promise<ActionResult<{ id: string }>> {
  // 1. Boundary schema validation
  const parsed = CreatePostSchema.safeParse({
    title: formData.get('title'),
    content: formData.get('content'),
  });

  if (!parsed.success) {
    return {
      success: false,
      error: 'Validation failed',
      fieldErrors: parsed.error.flatten().fieldErrors,
    };
  }

  try {
    // 2. Database mutation
    const post = await db.post.create({ data: parsed.data });

    // 3. Granular cache invalidation via tags (NOT coarse revalidatePath)
    revalidateTag('posts-list');
    revalidateTag(`user-${post.authorId}-posts`);

    return { success: true, data: { id: post.id } };
  } catch (err) {
    return { success: false, error: 'Database mutation failed' };
  }
}
```

---

## 4. Next.js 15 Breaking Changes & Caching Invariants

Next.js 15 introduced major architectural changes:
1. **Uncached Defaults**: `fetch()` defaults to `{ cache: 'no-store' }`. GET Route Handlers are no longer statically cached by default. Caching must be opted into explicitly using `force-cache`, `revalidateTag()`, or the `use cache` directive.
2. **Async Request Parameters**: `params` and `searchParams` in layouts, pages, and route handlers are **Promises** and must be awaited:
   ```typescript
   export default async function Page({
     params,
     searchParams,
   }: {
     params: Promise<{ slug: string }>;
     searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
   }) {
     const { slug } = await params;
     const query = await searchParams;
     return <div>Post: {slug}</div>;
   }
   ```
3. **Preventing Server-to-Client Leaks**: Always install and import `server-only` in server modules (database clients, encryption utilities, API secrets) to guarantee that any accidental import in a Client Component produces a build-time compiler error:
   ```typescript
   import 'server-only';
   export const db = new DatabaseClient(process.env.DB_SECRET);
   ```

---

## 5. Agent Anti-Patterns & Catastrophic Pitfalls

- **The Sequential Waterfall**: Awaiting data fetches sequentially inside an RSC (`const a = await getA(); const b = await getB();`). Always execute independent queries concurrently with `const [a, b] = await Promise.all([getA(), getB()]);`.
- **Calling Hooks in Server Components**: Attempting to use `useState`, `useEffect`, or `useRef` in a Server Component without `'use client'`.
- **Passing Non-Serializable Props Across Boundaries**: Passing classes, dates with attached methods, or callbacks as props from a Server Component to a Client Component. All props must serialize to JSON.
- **Overusing `revalidatePath`**: Calling `revalidatePath('/')` on every minor edit, which purges the entire client and server route cache. Use granular cache tags (`revalidateTag`).
