# ADOC v2.0 reference integration (2027 gate)

Source inputs supplied by the user:
- **ADOC v2.0 - Classification Mapping Tool.xlsx**
- **ADOC v2.0 - Price List.xlsx**

The source workbooks are not bundled with the public website. Only compact reference
tables are committed, without patient information.

## Activation (unchanged)

ADOC validation applies only when all of these are true:
1. The **claim ID ends in `-AD`** (case-insensitive).
2. **Encounter.Start is 1 January 2027 or later.** Date is based on the
   encounter, not XML upload date.
3. The existing ADOC claim scope permits the relevant medical/insured claim.
   The existing dental/self-pay exclusion and Encounter Type rules are unchanged.

Ordinary claims, older encounters, and claim IDs without `-AD` do not receive
v2.0 ADOC checks. Do **not** infer ADOC status from a CPT, activity type or a
class-shaped code on a non-`-AD` claim.

## Implemented now

- **115 v2.0 class codes:** 17 P, 56 C, 31 S, 7 D and 4 M. Stored as the
  version-specific registry in `js/adoc_validation_shared.js`. P12, C52 and
  M01–M04 now exist. Stale codes such as S55 and D08 are no longer accepted.
- **Activity Type 11** and **class-code format** checks run within the existing
  post-2027 `-AD` scope.
- **115 base-price references in AED** in `getAdocBasePrice(code)`. N/A is
  represented by `null`, not zero; zero-valued classes are explicitly zero.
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

The operational Schema Checker now uses `js/adoc_pre_submission.js` for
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
- ADOC event counting, multiple events in one claim, same-day/grouping and
  event-level classification.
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

## Regression

`node scripts/test_adoc_v2_reference.cjs`

The regression checks the 2027/suffix activation, new/retired classes, all
115 price entries, 6,366 CPT / 119 specialty / 1,268 diagnosis records,
representative mappings, and the untouched event-level counting placeholder.

Reference data load failures do not remove existing schema validation or
generate false claim-level classification or price errors.
