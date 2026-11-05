---
name: spreadsheets
category: documents
description: Creating reliable spreadsheet models and data workbooks
triggers: ["excel workbook", "xlsx spreadsheet", "spreadsheet model", "financial model", "google sheet"]
---

# Spreadsheets

Before editing, identify the workbook's purpose, audience, source data, key outputs, update cadence, and whether formulas and formatting must remain editable. Inspect sheet names, dimensions, named ranges, formulas, hidden content, validation, and existing conventions first. Preserve the structure users rely on unless the requested change requires altering it.

## Model and data design

- Keep source inputs, transformations, assumptions, calculations, and outputs distinguishable. Label units, currencies, date basis, and assumptions close to where they are used.
- Use formulas for derived values and consistent formula patterns across equivalent rows. Avoid hardcoding a result that should respond to changing inputs. Keep assumptions in clearly identified cells when that improves auditability.
- Preserve the difference between blank, zero, not applicable, and invalid. Keep identifiers as text when leading zeros or exact representation matter; do not let automatic type conversion silently change them.
- Define how dates, time zones, decimal separators, and currencies are interpreted. Normalize only when the intended meaning is known; retain source values when they are evidence.
- Make errors visible. Do not convert formula errors into zeros or blanks unless that is the intended business rule and the behavior is documented.
- Avoid fragile formulas with unexplained magic constants, inconsistent ranges, or hidden dependencies. Prefer bounded tables/ranges and named values when they make recalculation and review safer.
- Use validation lists, input constraints, and protected formula cells when they prevent realistic data-entry mistakes. Do not lock users out of cells they need to maintain.
- Keep raw data intact when transformation is needed. Record the transformation rules and check row counts, duplicates, missing values, and key totals before and after processing.

## Layout and usability

- Use one clear header row where practical, consistent number formats for dates, percentages, currency, and counts, and clear labels for units.
- Align values for scanning; right-align numeric data and keep text readable. Avoid centering long prose or relying on fill color as the only status signal.
- Freeze headers and add filters when they help navigate longer tables. Use conditional formatting only for a defined rule and keep it understandable to someone who did not build the workbook.
- Set practical widths, wrapping, print areas, repeating print headers, and page orientation for the intended screen or paper use. Do not auto-fit every column to a rare long value.
- Preserve meaningful sheet order, hidden rows/columns, named ranges, merged cells, formula conventions, comments, external links, and data validation unless the request calls for a change. Flag stale external links rather than silently rewriting them.
- Keep chart axes, units, source ranges, and titles accurate. Check whether a truncated axis or aggregation changes the apparent conclusion.

## File formats and verification

- For `.xlsx`, choose a library that preserves the required formulas, styles, charts, macros, data validation, and workbook features. A library may write formulas without calculating cached results; determine whether a spreadsheet engine must recalculate them before delivery.
- For CSV, specify encoding, delimiter, quoting, line endings, header policy, and null representation when they affect interoperability. CSV is one flat table and cannot retain formulas, formatting, multiple sheets, types, or workbook features.
- When a format has established syntax, follow its documentation. RFC 4180 describes common CSV conventions but is informational and does not settle every application's dialect.
- Reopen the saved file with a compatible reader or target application. Verify sheet names, dimensions, representative formulas and styles, validations, named ranges, key totals, and any charts or print settings changed.
- Compare important outputs with independent calculations or source totals. Test first/last rows, inserted rows, empty datasets, unusual values, and boundary dates where relevant.
- If the environment cannot recalculate or render the workbook, state that limitation and distinguish structural inspection from formula-result verification.

References: [openpyxl usage](https://openpyxl.readthedocs.io/en/stable/usage.html) and [ECMA-376 Office Open XML](https://ecma-international.org/publications-and-standards/standards/ecma-376/).
