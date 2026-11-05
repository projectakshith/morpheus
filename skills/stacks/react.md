---
name: react
category: stacks
description: Modern React 19, Actions, optimistic UI, Zustand, and error boundaries
triggers: ["react", "react 19", "frontend", "zustand", "useactionstate", "useoptimistic", "react hooks"]
---

# Modern React 19 & Frontend Architecture

React 19 shifts frontend architecture away from manual `useEffect` synchronization cycles toward first-class Actions, native optimistic transitions, and automatic compiler-driven memoization.

---

## 1. React 19 Mutation Architecture: Actions & Transitions

In modern React, mutations should not be managed by hand-rolled `useState(isLoading)` and `useEffect` blocks. React 19 introduces native Actions:

### Production Action Blueprint (`useActionState` & `useOptimistic`):
```tsx
'use client';

import { useActionState, useOptimistic } from 'react';

type Todo = { id: string; title: string };

export function TodoManager({
  initialTodos,
  updateAction,
}: {
  initialTodos: Todo[];
  updateAction: (todos: Todo[], formData: FormData) => Promise<Todo[]>;
}) {
  // 1. Native Action state hook (tracks pending state and errors)
  const [todos, formAction, isPending] = useActionState(updateAction, initialTodos);

  // 2. Native Optimistic UI (renders immediate change before server responds)
  const [optimisticTodos, setOptimisticTodos] = useOptimistic(
    todos,
    (currentTodos, newTitle: string) => [
      ...currentTodos,
      { id: `temp-${Date.now()}`, title: newTitle },
    ]
  );

  return (
    <div>
      <form
        action={async (formData) => {
          const title = formData.get('title') as string;
          if (!title.trim()) return;

          // Instant local state update
          setOptimisticTodos(title);
          // Trigger async server action
          await formAction(formData);
        }}
      >
        <input name="title" placeholder="Add task..." disabled={isPending} />
        <button type="submit" disabled={isPending}>
          {isPending ? 'Saving...' : 'Add'}
        </button>
      </form>

      <ul>
        {optimisticTodos.map((todo) => (
          <li key={todo.id}>{todo.title}</li>
        ))}
      </ul>
    </div>
  );
}
```

---

## 2. Client State Architecture: Zustand vs. React Context

### The Context Re-render Cascade
- **React Context Anti-Pattern**: Putting rapidly changing state (e.g., active user inputs, mouse coordinates, notifications) into a top-level Context. Whenever *any* property changes, **every single component that consumes the context re-renders**, even if it only cares about an unrelated property.
- **Selector-Based Store (Zustand)**: Components subscribe only to the exact slice of state they consume:

```typescript
import { create } from 'zustand';

interface UIState {
  isSidebarOpen: boolean;
  theme: 'light' | 'dark';
  toggleSidebar: () => void;
}

export const useUIStore = create<UIState>((set) => ({
  isSidebarOpen: true,
  theme: 'dark',
  toggleSidebar: () => set((state) => ({ isSidebarOpen: !state.isSidebarOpen })),
}));

// In the component: Only re-renders when isSidebarOpen changes!
export function SidebarToggle() {
  const isSidebarOpen = useUIStore((state) => state.isSidebarOpen);
  const toggle = useUIStore((state) => state.toggleSidebar);

  return <button onClick={toggle}>{isSidebarOpen ? 'Close' : 'Open'}</button>;
}
```

---

## 3. Granular Error Boundary Trees

Never allow an unhandled runtime error in a minor widget (e.g. comment feed or notification bell) to crash the entire application viewport into a blank white screen.

### Segmented Error Boundary Pattern
```tsx
import { ErrorBoundary } from 'react-error-boundary';

function WidgetFallback({ error, resetErrorBoundary }: { error: Error; resetErrorBoundary: () => void }) {
  return (
    <div className="error-card">
      <p>Failed to load widget: {error.message}</p>
      <button onClick={resetErrorBoundary}>Retry</button>
    </div>
  );
}

export function DashboardLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="dashboard-grid">
      <nav>Sidebar Navigation</nav>
      <main>
        {/* Isolated boundary: widget crash does not break sidebar or header */}
        <ErrorBoundary FallbackComponent={WidgetFallback}>
          {children}
        </ErrorBoundary>
      </main>
    </div>
  );
}
```

---

## 4. Agent Anti-Patterns & Catastrophic Traps
*   **Synchronizing State via `useEffect`**: Using `useEffect` to copy props into local state or derive calculations. Derive state on-the-fly during render (`const fullName = `${first} ${last}`;`).
*   **Missing Keys in Lists**: Using array indices (`key={index}`) for dynamic lists that can be reordered, filtered, or deleted. Always use unique domain IDs (`key={item.id}`).
*   **Unbounded Rendering of Large Lists**: Rendering 1,000+ DOM nodes simultaneously, causing browser layout freeze. Use windowing/virtualization (`@tanstack/react-virtual`).
