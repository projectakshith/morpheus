---
name: diagrams
category: documents
description: Create readable diagrams that explain structure, sequence, or decisions
triggers: ["diagram", "mermaid", "flowchart", "sequence diagram", "architecture diagram", "state diagram"]
---

# Diagrams

Choose the visual form that answers the reader's question. A diagram is useful when it reveals relationships, order, ownership, or alternatives more clearly than prose. Before drawing, identify the audience, the single question the diagram should answer, and the level of detail they need. Keep facts and inferred relationships distinct.

## Choose a form

- **Flowchart:** actions, decisions, branches, loops, and outcomes. Use a conventional process rectangle for work, a diamond for a decision, and clear start/end markers where they add value.
- **Sequence diagram:** messages between actors or services over time. Order interactions from top to bottom and show only messages needed to explain the behavior.
- **State diagram:** a finite set of meaningful states and the events that move the system between them. Do not make every field value a state.
- **Component or architecture view:** boundaries, ownership, dependencies, and important interfaces. Draw only the components relevant to the question.
- **Data model / entity relationship view:** entities, keys, cardinality, and ownership; use consistent notation and label ambiguous relationships.
- **Timeline:** events on a shared time axis, with dates or durations; distinguish exact dates from estimates.
- **Mind map / tree:** categorization and hierarchy. Do not use it to imply execution order or causal flow.

## Plan the structure

1. Write the intended takeaway in one sentence. If there are several unrelated takeaways, make separate diagrams or coordinated views.
2. List the actors, steps, states, or components that are necessary to explain it. Remove implementation details that do not change the reader's understanding.
3. Establish the main path or central relationship first. Add branches, exceptions, loops, and boundaries only when they affect the explanation.
4. Give each node one concise label. Prefer concrete nouns for things and verb-first phrases for actions. Put caveats, evidence, and long explanations in a caption or adjacent prose.
5. Label every decision edge with the actual condition or outcome. Show where branches rejoin, terminate, or loop back; do not leave an arrow's meaning implicit.
6. Keep direction consistent (top-down or left-right). Use subgraphs only for meaningful boundaries, not as visual decoration.
7. If the drawing becomes too large, split it by audience question or level of detail. A readable overview with links to focused diagrams is better than a dense poster rendered too small.

## Use Mermaid carefully

- Follow the [Mermaid flowchart syntax](https://mermaid.js.org/syntax/flowchart.html) supported by the project's installed renderer; the live documentation may include features unavailable in an older pinned version.
- Use stable, unique node identifiers and readable labels. Quote labels with punctuation, brackets, parentheses, or Mermaid-sensitive characters so the parser does not treat label text as syntax.
- Apply shapes consistently with their meaning. Do not draw a decision diamond for an ordinary action or use color alone to signal status.
- Keep styling restrained and ensure the diagram remains understandable in monochrome. If color has meaning, add a legend and a second cue such as a label or shape.
- Avoid line crossings. If unavoidable, reorganize the layout, use subgraphs for true boundaries, or separate views. Do not route connectors through node labels.
- For interactions, use meaningful participant names and keep message order explicit. For states, label transitions with the triggering event or guard.

## Review the result

- Parse with the exact renderer and version the product uses. Source that looks plausible can still render with a different layout or syntax.
- Inspect the rendered output at the actual display or print size. Check label wrapping, contrast, clipping, line direction, arrowheads, overlaps, and whether decision branches can be followed without guessing.
- Verify completeness: every branch has an outcome, every loop has a reason and return point, and every edge represents a real relation. Check that the diagram does not imply chronology, causality, or ownership that the evidence does not support.
- Add a short title, scope note, and legend only when they help a reader interpret the view. Keep source editable and near the exported image or document.
- Re-render after changes. Report any renderer, font, or environment limitation that prevents visual verification.
