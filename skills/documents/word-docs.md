---
name: word-docs
category: documents
description: Creating clear, well-structured Word documents
triggers: ["word document", "docx file", "technical specification", "project brief", "white paper", "rfc document"]
---

# Word documents

Identify the reader, purpose, decision or action, length, and required format before drafting. Determine whether the deliverable is for review, publication, signature, or internal use; each has different needs for sources, metadata, and layout. Use only facts and metadata supplied by the user or present in the source. Do not invent authors, dates, approvals, or organizational details.

## Structure and writing

- Put the actual title first. Add an executive summary only when readers need a short decision-oriented view; do not force a standard template onto a simple document.
- Organize the content around the reader's task. Use descriptive headings in logical levels so the outline is navigable and the document remains easy to revise.
- State purpose, scope, and important definitions early. Distinguish facts, assumptions, requirements, options, and recommendations explicitly when confusing them could change a decision.
- Make paragraphs direct and specific. Define acronyms when the intended reader may not know them. Keep one main idea per paragraph and remove repeated setup language.
- Use numbered lists for ordered steps, bullets for parallel items, and tables for compact comparisons or structured data. Do not use tables to fake page layout or create excessively wide cells.
- Include sources near externally supported claims. Use citations that let a reader find the source, including author or organization, title, publication date/version, and direct link where relevant. Preserve citation context if editing a supplied document.
- Add a table of contents for long documents when it helps navigation. Use Word's actual heading styles so it can be generated and updated; avoid manually typed page numbers.
- Use headers, footers, page numbers, callouts, and visual styling only when they improve the document's use. Keep styles consistent and preserve accessible heading order.

## Tables, figures, and page layout

- Give tables clear column headings, sensible widths, and units. Repeat header rows across pages when supported. Avoid splitting a short row or leaving a heading stranded at the foot of a page.
- Give figures descriptive captions and alt text where supported. Mention the key takeaway in nearby text so the argument does not depend on visual perception alone.
- Use page breaks and section breaks for a reason. Check margins, orientation, page numbering, footnotes, cross-references, and headers after changes.
- Prefer paragraph and table styles over one-off manual formatting. This makes future edits consistent and helps repair layout changes.
- Do not use spaces or tabs to align content; use paragraph indents, tab stops, or table layout as appropriate.

## Produce and inspect

1. Inspect the source document and its existing styles, sections, tables, fields, links, comments, and tracked changes before editing. Preserve content outside the requested scope.
2. Create or edit the `.docx` with tools that preserve the features the user needs. Keep editable text and structures; do not flatten the whole document into images.
3. Update fields such as the table of contents, page numbers, and cross-references in a compatible office engine when required.
4. Render the final file to pages and inspect every page, especially page transitions and the final page. Check clipping, blank pages, broken glyphs, awkward breaks, split headings, unreadable tables, and inconsistent spacing.
5. Re-render after fixes. Verify links, footnotes, headers/footers, page numbering, and any tracked changes or comments that are in scope.
6. Deliver the editable source and a PDF preview when useful or requested. State if a feature could not be rendered or checked in this environment.

## References

- [Microsoft Word accessibility guidance](https://support.microsoft.com/en-us/accessibility/word/make-your-word-documents-accessible-to-people-with-disabilities) covers heading structure, tables, links, alt text, and accessibility checks.
- [ECMA-376 Office Open XML](https://ecma-international.org/publications-and-standards/standards/ecma-376/) defines the document format when low-level DOCX structure matters.
