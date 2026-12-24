# FY2027 ICD exclusion matching — local-first implementation

Reference: CDC/CMS ICD-10-CM FY2027 exclusion-note derivatives (8,380 explicit references, 7,940 notes) and 74,879 reportable code entries. No patient details are included in local reference files.

## Supported automatic checks

- Direct ICD Excludes1 and Excludes2 references, after normalizing dotted and undotted ICD codes.
- Inherited code/category, ICD block and chapter notes, including singleton block T07.
- Exact targets, category descendants, open-ended code prefixes (`F44.-`, `M54.5-`), same-length and mixed-length intervals (`O00-O07`, `J60-J67.9`), double-dash typos (`I70.2--I70.7-`) and trailing-dash intervals (`T40.0-T40.2-`).
- Every explicitly coded reference in the current FY2027 CSV has a parseable expression; no source blocks are discarded.
- Additional unambiguous expressions recoverable from otherwise empty reference fields (16 reference tokens), with their provenance shown in the local modal.
- Multiple matching source notes for a single diagnosis pair are preserved as distinct pieces of evidence, but the results table avoids duplicate Excludes1/Excludes2 pair rows.
- 256 text-only or conditional reference notes remain readable in the modal. They are not silently promoted to automatic diagnostic exclusions.

## Status meanings

- **Valid** = code found in FY2027 reportable-code index. This is NOT a clinical compatibility guarantee.
- **Review** = known Excludes1 pair; clinical evaluation required, including possible unrelated-conditions exceptions.
- **Info** = known Excludes2 pair, informational.
- **Unverified** = code absent from the FY2027 reportable-code index, not merely a code without exclusion notes.
- An ICD with a conditional or non-coded exclusion note remains a valid *code* while the note is explicitly marked as requiring human review.

## External fallback

Only a diagnosis code, never XML or a claim ID, is submitted to Smart ICD-10. The current external tabular response represents **2025**, so it cannot overrule local FY2027 results. Direct cross-origin JSON requests may fail CORS. The modal can embed the external 2025 tabular page for manual review, subject to iframe policies.

## Tests

`node scripts/test_icd_exclusions_fy2027.cjs`

`node scripts/test_icd_exclusion_endtoend.cjs`

`node scripts/test_icd_smart_fallback.cjs`

These cover actual FY2027 data, reference syntax and scope, inherited notes, historical Smart ICD-10 F45.8 examples, modal output, safe external lookup, and duplicate-claim-ID handling. The repository also has a broader legacy checker suite with previously identified failing cases unrelated to this ICD update.
