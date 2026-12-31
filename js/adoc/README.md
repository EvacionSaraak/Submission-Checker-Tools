# ADOC backend: ownership and execution order

This directory is the only home for ADOC-specific business logic. General checkers
call it through small adapters rather than maintaining separate ADOC tariff rules.

| File | Responsibility | Public browser API |
| --- | --- | --- |
| `tariff.js` | Readable 2027 base tariff, including zero vs N/A | `AdocTariff2027` |
| `scope.js` | `-AD` and 1-Jan-2027 gates, encounter/payer scope, class format, GP/Family Medicine | `AdocValidationShared` |
| `reference.js` | v2.0 CPT, clinician, diagnosis mappings and adjuster metadata | `AdocV2Reference` |
| `events.js` | Current-XML diagnostic linking, quantities, grouping and service-event rules | `AdocPreSubmission` |
| `pricing.js` | Decide ADOC vs FFS and return an ADOC pricing result | `AdocPricing2027` |
| `modifiers.js` | Replace legacy 24/52 with ADOC follow-up indicators; validate indicator observation structure | `AdocModifierRules` |
| `claim_ids.js` | Underline only displayed IDs ending `-AD` | `AdocClaimVisuals` |

Load in browser order: `tariff.js`, `reference.js` (where used),
`scope.js`, `events.js` (where used), `modifiers.js` (for Modifiers), `pricing.js` (for Pricing),
then the general checker. `claim_ids.js` is a display-only accessory.

## Current go-live scope — internal rollout

Only **Header.ReceiverID D001 (Thiqa) or D004 (Daman Basic)** triggers
our ADOC checks on post-2027 claims ending in `-AD`. Daman Enhanced
(`A001`), ABM, other payers and missing ReceiverID **must not** use ADOC
rules until explicitly enabled. The workshop lists ABM in official Wave 1,
but the internal checker intentionally defers ABM at the user's request.
Daman Basic and Enhanced may share `Claim.PayerID=A001`, so `PayerID`
cannot safely substitute for `Header.ReceiverID`.

## ADOC modifiers and indicator observations

Source: DoH *ADOC Go-Live — Technical Details*, workshop dated December
2026, slides 6, 16 and 18–19.

- Modifier 24 is replaced by `FollowupExemption`.
- Modifier 52 is replaced by `Followup14day`.
- These are **case-sensitive Observation.Code** values on the
  **Activity Type 11 ADOC** line, with Observation.Type=`Text`.
- Values 3750 (Yes) / 3751 (No) are allowed; only
  `MultipleClinicianIndicator` and `GroupSessionIndicator` also allow
  3752 (N/A) / 3753 (Not Stated).
- `NewPatient`, `Followup7day`, `Followup14day`,
  `FollowupExemption`, `ClinicianPrivilegingIndicator`,
  `MultipleClinicianIndicator`, `GroupSessionIndicator` are the
  seven recognized indicators.
- **Never infer a required follow-up indicator solely from the current
  XML**, since earlier encounters cannot be queried. Legacy modifier
  25/50 cost rules are not an ADOC price validator and return
  **Unknown** for an ADOC line rather than an incorrect tariff error.
- Daman Enhanced continues existing FFS modifier checking; we do not
  apply ADOC indicator rules to it even if a claim is suffixed `-AD`.

## Tariff source and rule boundaries

**Source**: user-supplied *Mandatory Tariff 2027*, sheet *Mandatory Tariff 2027*,
release v1.0, effective 1 January 2027. Its 115 `Type=ADOC` rows contain
17 P / 56 C / 31 S / 7 D / 4 M codes. The authoritative 2027 entry for
**S24 is AED 215.00**, replacing the older ADOC mapping reference's
AED 135.37. D01–D07 have a genuine zero base tariff; S30/S31 are **N/A**
and must never be converted to zero.

The tariff column is **Price (AED): gross amount including patient share**.
It is *not* the same as a claim's `Activity.Net`. Where all required inputs
are known, the DoH pricing relationship is:

```
ADOC expected gross = 2027 class base tariff
                   × applicable ADOC adjusters
                   × payer/provider's contracted ADOC SERIES multiplier
ADOC expected Net   = expected gross - applicable patient share
```

**Never apply** the legacy CPT/facility factor (`Factors.xlsx`, 1.3, 1.5, etc.)
to ADOC class pricing. DoH contracts one multiplier per payable P/C/S/M
series; that is **not a facility factor attached to a CPT code**. Do not
assume the negotiated multiplier, adjusters, discounts or patient share if
not documented. A payable ADOC class with missing terms is **Unknown** for
price verification, even if its Net numerically equals the base price.

`pricing.js` routes ADOC Type 11 lines before the ordinary tariff
and medical-business pricing. Its result includes `AdocBaseTariffAED` as
an informational **gross** reference. It deliberately leaves
`ReferenceNetPrice`, `AppliedFactor` and `FactoredReference` empty
unless a separate, fully evidenced ADOC calculation is added.

The Pricing Checker may conclusively validate D-Series Net=0 and
supporting CPT Net=0 when linked to a current-submission ADOC class.
Enhanced (A001) CPT claims retain their normal fee-for-service price route.

## No prior-claim access

Only the currently uploaded XML is available. A referenced parent Claim ID
that is not part of this upload is **not an error by itself**. The checker must
never guess a previous claim's status, authorization, resubmission count, or
the existence/absence of a historical service.

## Coding conventions for this directory

1. Use named functions and explicit statuses (`Valid`, `Invalid`,
   `Unknown`). Separate conclusive checks from missing-data warnings.
2. Keep price source data, payer scope, clinical classification, event
   grouping, tariff arithmetic and presentation in different modules.
3. Put literal source dates and version numbers beside the reference data.
4. Do not couple `tariff.js` to DOM state, Excel controls or facility overrides.
5. Business functions return a result; UI code renders it. No hidden
   network requests or external patient/claim data transfers.
6. Never reintroduce legacy CPT factors in an ADOC branch.
7. Make every new definite error short and code-specific.

Related general architecture guidance: `docs/code-conventions.md`.
