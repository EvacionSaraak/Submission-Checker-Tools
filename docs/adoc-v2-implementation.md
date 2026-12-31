# ADOC v2.0 reference integration (2027 gate)

Source inputs supplied by the user:
- **ADOC v2.0 - Classification Mapping Tool.xlsx**
- **ADOC v2.0 - Price List.xlsx**
- **Mandatory Tariff 2027 v1.0**, effective 1 January 2027 (115 ADOC class prices).

The source workbooks are not bundled with the public website. Only compact reference
tables are committed, without patient information.

## Activation (unchanged)

**Current internal rollout (workshop 21 December 2026): only Thiqa D001 and Daman Basic D004.** Although the DoH presentation lists ABM in official Wave 1, this checker currently excludes ABM and Daman Enhanced (A001), as explicitly requested. The Header ReceiverID must be known; Claim.PayerID alone cannot distinguish Daman Basic from Enhanced.

ADOC validation applies only when all of these are true:
1. The **claim ID ends in `-AD`** (case-insensitive).
2. **Encounter.Start is 1 January 2027 or later.** Date is based on the
   encounter, not XML upload date.
3. **Header.ReceiverID is D001 or D004**, and the existing scope permits the medical/insured claim.
   The existing dental/self-pay exclusion and Encounter Type rules are unchanged.

Ordinary claims, older encounters, and claim IDs without `-AD` do not receive
v2.0 ADOC checks. Do **not** infer ADOC status from a CPT, activity type or a
class-shaped code on a non-`-AD` claim.

## Implemented now

- **115 v2.0 class codes:** 17 P, 56 C, 31 S, 7 D and 4 M. Stored as the
  version-specific registry in `js/adoc/scope.js`. P12, C52 and
  M01–M04 now exist. Stale codes such as S55 and D08 are no longer accepted.
- **Activity Type 11** and **class-code format** checks run within the existing
  post-2027 `-AD` scope.
- **115 base-price references in AED** in `js/adoc/tariff.js` and `getAdocBasePrice(code)`. N/A is
  represented by `null`, not zero; zero-valued classes are explicitly zero.
  The 2027 tariff corrects **S24 from AED 135.37 to AED 215.00**.
  `getPricingFramework(...)` exposes base-price references only.
- **Classification mapping tool reference:**
  - 6,366 CPT mappings, physician-/non-physician-led alternatives and
    Supporting line / N/A / Refer to specialty classifications.
  - 119 clinician major/specialty/subspecialty records.
  - 1,268 base-class + diagnosis mapping rules (exact, category and
    decimal-prefix matching).
  - All 115 class names, base prices and factor values, available via
    `AdocV2Reference.lookupClassPrice(code)`.
- On an eligible `-AD` claim, the browser loads four `data/adoc_v2_*.gz.b64`
  datasets using `DecompressionStream('gzip')`. Other claims do not download
  this mapping data for classification.
- Lookup methods: `AdocV2Reference.lookupCpt(code,isPhysicianLed)`,
  `lookupSpecialty(major,specialty,subspecialty)`,
  `lookupDiagnosis(baseClass,predominantDiagnosis)`, `suggestClass(...)`,
  `lookupClassPrice(code)`. The claim-level `getClassificationFramework`
  exposes CPT references **as advisory data only**.

## Current-submission ADOC error checking (December 2026 update)

The operational Schema Checker now uses `js/adoc/events.js` for
**only the claims in the uploaded XML**. No previous-claim status, remittance
history, external authorization result, or historical encounter is queried.

Conclusive current-XML checks result in **Invalid**:

- D01–D07 ADOC activities with Net other than zero or non-positive/noninteger Quantity.
- D-/M-Series diagnostic activities with missing RelatedClaimID or RelatedActivityID
  observations, or a demonstrably broken parent relationship where both claims
  are present in the same upload.
- Diagnostic member/parent clinician mismatches demonstrable in the uploaded XML.
- Bundled supporting Type 3 CPTs explicitly linked to a current XML ADOC parent
  with a nonzero Net, except Enhanced FFS shadow-reporting CPTs.
- More than one payable P/C/S/M class in the same series for the same member,
  clinician, calendar day **within the uploaded XML**, excluding Enhanced FFS.
- D-Series diagnostics split into multiple same-class lines for the same member,
  ordering clinician and day, rather than one line with combined Quantity.

Incomplete evidence results in **Unknown**, not Invalid:

- An eligible -AD claim with no confirmed ADOC class.
- Unlinked medical CPTs in government ADOC claims whose inclusion/billing method
  cannot be determined from the XML.
- Pricing of payable P/C/S/M events without the contracted multiplier and
  supporting adjuster evidence.

Parent Claim IDs that refer to an **earlier claim not in the current XML are
not rejected**. Current-XML cross-claim comparisons do not reveal earlier
claim statuses or history.

The Pricing Checker now calls the dedicated `js/adoc/pricing.js` adapter before legacy CPT/facility factors. ADOC **gross base tariffs are not Activity.Net**: payable pricing requires relevant adjusters, a contracted **ADOC series multiplier**, and patient share. The old CPT-level factors do not apply. The tariff cannot by itself establish an expected Net value.

The Pricing Checker now uses an ADOC-aware path for government-funded claims:
D-Series Net 0 and explicitly linked Type 3 supporting CPT Net 0 can be
evaluated without applying legacy CPT tariffs. Payable P/C/S/M prices
remain Unknown where contract multipliers/adjusters are unavailable.
Enhanced (A001) retains FFS CPT and Patient Share pricing with ADOC
shadow-reporting details.

**This is not the final complete ADOC adjudication engine.**
Clinical class appropriateness, full event inclusion/counting exceptions,
historical follow-up and monitoring pathways, the Basic ADOC co-payment
structure, full adjuster eligibility, provider-specific series multipliers
and roundings are not conclusively validated here. Current DoH v2.0
Definitions/Counting Rules and the final production adjudication guidance
remain necessary references.

## Intentionally NOT implemented

Do **not** introduce invalid-claim errors merely because an ADOC class differs
from a single CPT mapping. The spreadsheet classifies **individual activity lines**;
it does not decide which activity lines constitute one billable event.

Deferred pending authoritative rules/evidence:
- Remaining ADOC event-level counting exceptions and class selection beyond the
  same-day/grouping and parent-link rules already enforced.
- Proof of who **led** the event (not automatically the Ordering Clinician)
  and the **predominant** clinical diagnosis.
- Automatic detection that a claim is missing an ADOC event.
- Actual billed-net pricing validation, add-on/secondary event rules,
  payer-specific and contract series multipliers.
- Qualification for paediatric/senior, new-patient, telemedicine,
  follow-up, region and CoE/quaternary adjusters.
- Official rounding, patient share and all final production XML
  observation/privileging requirements.

The mapping workbook notes that its CPT list will need updating for the 2024
CPT code-set. An absent/unmapped CPT is **not** an invalid claim.

## Workshop modifier update

DoH workshop *ADOC Go-Live — Technical Details*, 21 December 2026,
slides 6, 16, 18–19: legacy CPT modifiers **24 and 52** are replaced by
ADOC observation indicators `FollowupExemption` and
`Followup14day` respectively. The ADOC Modifier Checker now flags
these legacy modifiers as Invalid when supplied on eligible D001/D004
claims. It validates the seven indicator codes, case-sensitive spelling,
`Type=Text`, permitted values and placement on ADOC Type 11 lines.
Need for a follow-up indicator cannot be inferred without earlier
claim/encounter history and is not automatically invalidated.

Ordinary FFS and Daman Enhanced modifiers retain their existing
eligibility, VOI and facility-factor logic. A standalone ADOC-only
Modifier check can run from XML without an eligibility workbook.

## Backend organization

The ADOC source modules now live together in `js/adoc/`: `tariff.js`, `scope.js`, `reference.js`, `events.js`, `pricing.js`, `modifiers.js`, and `claim_ids.js`. See `js/adoc/README.md` for responsibilities, import order and pricing decisions, and `docs/code-conventions.md` for repository-wide readability standards. The generic Schema, Authorization and Pricing checkers contain only integration adapters; do not duplicate ADOC tariff definitions there.

## Verification

`node scripts/test_adoc_v2_reference.cjs`

Automated checks cover the 2027/suffix activation, new/retired classes, all
115 price entries, 6,366 CPT / 119 specialty / 1,268 diagnosis records,
representative mappings, and the untouched event-level counting placeholder.

Reference data load failures do not remove existing schema validation or
generate false claim-level classification or price errors.

`node scripts/test_adoc_2027_tariff_pricing.cjs`

The 2027 pricing checks verify S24, D-Series zero prices, N/A classes, the ADOC series multiplier boundary and the non-ADOC/Enhanced fee-for-service routing.
