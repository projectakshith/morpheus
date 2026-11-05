---
name: ui-ux
category: design
description: Design clear, accessible, and resilient interfaces across web and GUI applications
triggers: ["ui design", "ux", "interface design", "frontend layout", "visual design", "css layout", "tailwind", "design system"]
---

# UI/UX Design Systems & Interface Engineering

Exceptional interface engineering marries visual hierarchy, cognitive ergonomics, and accessibility. Interfaces exist to reduce user cognitive load and guide intentional action with minimum friction.

---

## 1. Foundational Design Principles

### Don Norman — *The Design of Everyday Things*
- **Affordances & Signifiers**: An affordance is what an object *can* do (e.g., a button can be clicked); a signifier indicates *how and where* to interact (e.g., drop shadows, borders, cursor changes, hover states). Never leave users guessing whether an element is interactive.
- **Mapping & Natural Relationships**: Controls should physically and spatially mirror the results they produce (e.g., a slider moving left-to-right reflects increasing numerical value; an up-arrow scrolls up).
- **Feedback & The Action Cycle**: Every interaction requires immediate perceptual feedback within 100ms. If an operation takes longer than 300ms, provide a deterministic progress indicator.

### Jakob Nielsen's Usability Heuristics
1. **Visibility of System Status**: Always communicate the active state (syncing, offline, unsaved changes, background compiling).
2. **User Control and Freedom**: Provide clear undo, cancel, and escape routes. Never trap users in modal dialogs without clear exits.
3. **Consistency & Standards**: Adhere to platform conventions (macOS/Windows shortcuts, common web patterns). Do not invent proprietary gestures or non-standard keybindings without compelling necessity.
4. **Error Prevention Over Error Recovery**: Design constraints that make errors impossible (e.g., disabling invalid date ranges, parsing formatted inputs automatically) rather than yelling at the user post-submission.

---

## 2. The 5 Core Component States

Every production UI component, view, or data table must explicitly design and implement all five lifecycle states:

```
  ┌───────────────┐
  │   1. EMPTY    │ ──> No data present yet (first run, zero search results).
  └───────┬───────┘     Provide clear guidance, onboarding prompt, or CTA.
          ▼
  ┌───────────────┐
  │  2. LOADING   │ ──> Async fetch in progress.
  └───────┬───────┘     Use skeleton screens matching content shape, not generic spinners.
          ▼
  ┌───────────────┐
  │  3. STREAMING │ ──> Partial chunks arriving (LLM tokens, live logs).
  └───────┬───────┘     Maintain pinned scroll positions without jarring layout jumps.
          ▼
  ┌───────────────┐
  │   4. ERROR    │ ──> Network drop, invalid validation, server 500.
  └───────┬───────┘     Explain exact cause, preserve user input, provide retry CTA.
          ▼
  ┌───────────────┐
  │  5. SUCCESS   │ ──> Settled, valid domain data rendered with high clarity.
  └───────────────┘
```

---

## 3. Visual Hierarchy & Spatial Geometry

### The 8-Point Spatial Grid
- Build all padding, margins, and gaps on an **8px base grid** (or 4px for compact utility tools):
  - `4px` (micro): Tag padding, tight icon-text gaps.
  - `8px` (compact): Form input inner padding, list item gaps.
  - `16px` (regular): Card padding, standard element spacing.
  - `24px` (relaxed): Section gutters, modal interior padding.
  - `32px` / `48px` (macro): Page margins, structural content separators.
- **Whitespace Over Borders**: Use whitespace, alignment, and background contrast to group related elements before reaching for heavy borders, boxes, and dividing lines.

### Typography Scale & Readability
- Use a disciplined modular scale (e.g., Major Third: 1.25x or Perfect Fourth: 1.333x):
  - **Heading 1**: 32px (bold, line-height: 1.2)
  - **Heading 2**: 24px (semibold, line-height: 1.25)
  - **Heading 3**: 18px (semibold, line-height: 1.3)
  - **Body / Base**: 14px–16px (regular, line-height: 1.5)
  - **Caption / Meta**: 12px (medium, line-height: 1.4)
- **Measure (Line Length)**: Optimal reading width for prose is **45 to 75 characters per line** (`max-w-prose` / ~65ch). Unbounded full-width paragraphs severely degrade reading speed and cause eye tracking fatigue.

---

## 4. Accessibility (WCAG 2.2 AA Compliance)

### Color Contrast Standards
- **Standard Text**: Minimum contrast ratio of **4.5:1** against its background.
- **Large Text (18pt+ or 14pt bold)**: Minimum contrast ratio of **3.0:1**.
- **Interactive UI Components & Borders**: Minimum contrast ratio of **3.0:1** for form boundaries, radio buttons, and active tabs.
- **Never Rely on Color Alone**: Always pair color with an icon, badge, or explicit text (e.g., do not indicate "Offline" with only a red dot—pair with a label or icon).

### Keyboard Navigation & Screen Readers
- **Visible Focus Rings**: Never set `outline: none` without providing an explicit, high-contrast replacement focus style (e.g. `focus-visible:ring-2 focus-visible:ring-blue-500`).
- **Tab Order**: Logical top-to-bottom, left-to-right DOM flow. Ensure modal dialogs trap focus and return focus to the triggering element upon closure.
- **ARIA & Semantic HTML**:
  - Prefer native HTML elements (`<button>`, `<dialog>`, `<nav>`, `<aside>`) over generic `<div>` soup.
  - Provide accessible labels (`aria-label`) for icon-only buttons.
  - Use `aria-live="polite"` for non-critical live updates, and `aria-live="assertive"` for critical security alerts.

---

## 5. Micro-Interactions & Cognitive Ergonomics

- **Optimistic UI with Rollback**: For low-risk user actions (favoriting, toggling switches, staging items), update the UI immediately without waiting for network round-trips. If the mutation fails, gracefully roll back state and present a non-intrusive toast alert with a retry button.
- **Progressive Disclosure**: Keep primary tasks immediately visible. Defer advanced configuration, technical debug logs, and rare filters behind accordion menus, tabs, or contextual disclosure toggles to prevent visual overwhelming.
- **Destructive Action Safety**:
  - Require friction (confirmation dialog or explicit typing of confirmation word) before executing irreversible actions (account deletion, database drop).
  - Use red styling exclusively for destructive buttons, never for primary positive CTAs.
