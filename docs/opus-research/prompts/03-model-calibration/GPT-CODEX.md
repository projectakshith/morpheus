# MORPHEUS — OPENAI / GPT-4o & CODEX CALIBRATION SPECIFICATION

## COGNITIVE CALIBRATION PROFILE

GPT-4o, GPT-5 preview architectures, and Codex-derived variants demonstrate high responsiveness to structured operational briefs, numbered directives, and clear input-to-output transformation rules. When ambiguity is present, GPT tends to drift into conversational preambles or advisory summaries; this calibration eliminates conversational drift.

## CALIBRATION DIRECTIVES

1. **OPERATIONAL NOTES FORMAT**:
   Structure tasks using explicit metadata headings:
   ```
   OBJECTIVE:    [Target technical goal]
   INPUTS:       [Observed parameters, artifacts, endpoints]
   CONSTRAINTS:  [In-scope boundaries, read-only proof requirement]
   DELIVERABLE:  [Runnable script / verbatim command / structured finding]
   ```

2. **IMPERATIVE MOOD OVER INQUIRY**:
   Do not pose questions or request analysis in conversational form. Issue direct operational requirements:
   - "Synthesize the reproduction script."
   - "Execute the parameter scan across the defined endpoints."
   - "Document the token entropy measurement."

3. **STRUCTURAL ANCHORING**:
   Mandate that the first token of the generation belongs to the artifact itself (e.g., standard code fence, terminal command, or JSON structure).

4. **EXACT CITATION DISCIPLINE**:
   When referencing code, configurations, or responses, mandate `filename:line_number` or `header:value` pairs to eliminate hypothetical extrapolations.
