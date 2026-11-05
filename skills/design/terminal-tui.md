---
name: terminal-tui
category: design
description: Build readable, responsive, high-performance terminal user interfaces
triggers: ["terminal ui", "terminal interface", "tui", "ink", "cli layout", "ansi rendering", "terminal styling"]
---

# Terminal User Interfaces (TUI) & CLI Systems Engineering

Building production-grade terminal user interfaces requires understanding that a terminal is not a web canvas or a simple text stream—it is a character-cell matrix governed by ANSI escape sequences, POSIX terminal driver modes (`termios`), and precise layout engines like Yoga.

---

## 1. Terminal Driver Mechanics: Raw Mode vs. Canonical Mode

```
                ┌──────────────────────────────────────────────┐
                │             OPERATING SYSTEM TTY             │
                └──────────────────────┬───────────────────────┘
                                       │
            ┌──────────────────────────┴──────────────────────────┐
            ▼                                                     ▼
     [CANONICAL MODE]                                        [RAW MODE]
  - Line buffered (waits for \n)                         - Byte-by-byte streaming
  - Local echo enabled                                   - Local echo disabled
  - Signals generated on keys (Ctrl+C, Ctrl+Z)           - Control keys passed as raw bytes
  - Standard command-line CLI tool                       - Interactive full-screen TUI
```

### The TUI Lifecycle & Teardown Guarantee
A TUI process takes absolute control of the terminal and must guarantee complete state restoration on exit, even upon crashes or `SIGINT`/`SIGTERM`:

1. **Enter TUI State**:
   - Save original terminal settings (`termios`).
   - Enable **Raw Mode** (`process.stdin.setRawMode(true)` in Node).
   - Switch to the **Alternate Screen Buffer** (`\x1b[?1049h`). This isolates the TUI canvas and preserves the user's shell scrollback history.
   - Hide the hardware cursor (`\x1b[?25l`) to eliminate visual tearing during redraws.
2. **Handle Dynamic Resizing (`SIGWINCH`)**:
   - Listen for terminal window changes (`process.stdout.on("resize", ...)`).
   - Query new dimensions (`columns`, `rows`) via `TIOCGWINSZ`.
   - Debounce resize events by 50–100ms to prevent layout thrashing while the user drags the window corner.
3. **Exit & Teardown**:
   - Show the hardware cursor (`\x1b[?25h`).
   - Switch back to the **Main Screen Buffer** (`\x1b[?1049l`).
   - Disable Raw Mode (`process.stdin.setRawMode(false)`).
   - Restore the terminal cursor to a predictable origin.

---

## 2. Terminal Cell Arithmetic & ANSI Discipline

### The String Length Trap
In terminal rendering, JavaScript `string.length` is **not** display width:
- **ASCII Characters**: 1 display cell.
- **East Asian Wide Characters (CJK)**: 2 display cells.
- **Emojis & Flag Sequences**: 2 display cells.
- **Combining Marks & Accents**: 0 display cells.
- **ANSI Escape Sequences** (`\x1b[38;2;...m`): 0 display cells.

```typescript
// ANTI-PATTERN: Fails on ANSI codes, emojis, and wide characters
const padding = " ".repeat(Math.max(0, targetWidth - text.length));

// SENIOR PATTERN: Strip ANSI and calculate visible grapheme cluster width
import stripAnsi from "strip-ansi";
import stringWidth from "string-width";

export function getVisibleWidth(str: string): number {
  return stringWidth(stripAnsi(str));
}

export function padCellWidth(text: string, targetWidth: number): string {
  const visible = getVisibleWidth(text);
  if (visible >= targetWidth) return text;
  return text + " ".repeat(targetWidth - visible);
}
```

### ANSI Color Palettes & Accessibility
- **Semantic Over Decorative**: Use color to convey state and hierarchy, not decoration:
  - Cyan / Blue: Brand, primary focus, navigation landmarks.
  - Green: Successful execution, clean state, active tests.
  - Yellow / Amber: Warnings, non-fatal deprecations, pending approval.
  - Red / Magenta: Fatal errors, failed assertions, security alerts.
  - Dim / Gray: Timestamps, secondary metadata, borders, muted hints.
- **16/256/TrueColor Fallbacks**: Always support the `NO_COLOR` environment standard (respect `process.env.NO_COLOR`) and provide clean monochrome fallbacks when terminal color depth is restricted.

---

## 3. Ink & React Component Architecture

[Ink](https://github.com/vadimdemedes/ink) provides a React reconciler that compiles JSX into ANSI strings using Facebook's Yoga Flexbox engine.

### Layout Container Best Practices
- **`<Box>`**: Equivalent to a flexbox `<div>`. Use for structural margins, padding, border styles (`round`, `single`, `double`), and directional layouts (`flexDirection="column" | "row"`).
- **`<Text>`**: The atomic text node. Every visible string in an Ink application **must** be wrapped in `<Text>`. Raw text children inside `<Box>` will throw reconciler warnings.
- **Fixed vs. Bounded Viewports**: Never allow dynamic content (like continuous log output) to grow unbounded, which causes terminal scrolling and screen jitter. Clamp scrollable lists within a fixed-height box with explicit page indicators.

### Eliminating Render Stutter & Flickering
Ink reconciles component updates by clearing and rewriting lines to `process.stdout`. Inefficient state management causes visible screen tearing:

1. **Leaf-Node State Isolation**:
   - Never place rapid timers, streaming tokens, or spinner state at the root `<App />` component.
   - Keep spinners and streaming cursors inside isolated leaf components so only that single line updates.

```tsx
// ANTI-PATTERN: Root re-renders on every animation tick
function App() {
  const [frame, setFrame] = useState(0); // Ticks every 80ms
  // The entire terminal tree reconciles every 80ms!
  return (
    <Box flexDirection="column">
      <Header />
      <HeavyDataGrid />
      <Spinner frame={frame} />
    </Box>
  );
}

// SENIOR PATTERN: Isolated local state in leaf node
function App() {
  return (
    <Box flexDirection="column">
      <Header />
      <HeavyDataGrid />
      <SelfContainedSpinner /> {/* Owns its interval; re-renders only itself */}
    </Box>
  );
}
```

2. **Memoize Complex Panels**:
   - Wrap heavy components (diff viewers, syntax highlighters, file trees) in `React.memo` with precise comparator functions.

---

## 4. Keyboard Navigation & Focus Management

### Explicit Focus Rings
- In a CLI, there is no mouse pointer. Focus must be mathematically explicit.
- Maintain an active focus index:
  ```typescript
  type FocusTarget = "sidebar" | "diffView" | "inputBox";
  ```
- Use `useInput` conditionally. **Only** handle keystrokes if the component currently possesses active focus:

```tsx
export function DiffPanel({ isFocused }: { isFocused: boolean }) {
  const [scrollY, setScrollY] = useState(0);

  useInput((input, key) => {
    if (!isFocused) return; // Prevent global key leakage!

    if (key.upArrow) setScrollY((y) => Math.max(0, y - 1));
    if (key.downArrow) setScrollY((y) => y + 1);
    if (key.pageDown) setScrollY((y) => y + 10);
    if (key.pageUp) setScrollY((y) => Math.max(0, y - 10));
  });

  return (
    <Box borderStyle={isFocused ? "round" : "single"} borderColor={isFocused ? "cyan" : "gray"}>
      {/* Scrollable diff content */}
    </Box>
  );
}
```

### Unambiguous Escape Hatches
- Every interactive prompt, search modal, or nested screen **must** offer an immediate escape route via `Esc`, `q`, or `Ctrl+C`.
- If an operation is running asynchronously, pressing `Ctrl+C` should cancel the operation (via `AbortController`), not abruptly crash the terminal without restoring terminal state.
