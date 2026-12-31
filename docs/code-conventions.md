# Repository code conventions

These conventions apply to new and modified code throughout the checker tools.
Existing large checkers should be split incrementally, **without rewriting
working validation behavior solely to change formatting**.

## Organization
- `js/checker_*.js`: UI adapters, file inputs, result rendering and generic logic.
- `js/adoc/`: all ADOC-specific tariff, policy, event and display logic.
- `js/medical_validation_shared.js`: reusable non-ADOC medical rules.
- `data/`: versioned reference datasets; explain where dates and prices come from.
- `scripts/`: executable focused checks. No patient data in test fixtures.
- `docs/`: rule sources, statuses, exclusions, and implementation limitations.

## Readability
- Use descriptive camelCase variables and named functions. Avoid single-letter
  locals except in short, obvious loops.
- Write one business rule per function; extract shared code rather than adding
  another conditional chain to a 4,000-line checker.
- Record a source/version/effective date when a code relies on an external rule.
- Keep formatting and DOM work outside pricing and eligibility arithmetic.
- Use `Valid`, `Invalid`, and `Unknown` consistently. Missing evidence is
  **Unknown**, not automatically Invalid or Valid.
- Prefer direct, actionable remarks: `ADOC D05 must have Net 0.`
- Make DOM content safe; never paste untrusted XML values into innerHTML without
  escaping. Never upload patient data or identifiers to a third-party service.
- Do not attempt to reconstruct previous claims from the current XML.

## Safe refactoring
- Keep public APIs compatible until all HTML import paths and consumers have
  moved. Rename only one domain at a time.
- After changing a shared module, check every standalone HTML checker and the
  unified Check All importer for loading order and cache-busted URLs.
- Do not silently fall back to the wrong tariff when a mandatory reference is
  missing. Show an explicit error or Unknown result.
- Make a small, local code change instead of broadly reformatting unrelated
  scripts with complicated medical business logic.
