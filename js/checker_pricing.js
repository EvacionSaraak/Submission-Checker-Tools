// Public entry point required by unified_checker.js.
// Keep this binding in the global script scope: unified_checker references
// `runPricingCheck` directly rather than resolving window.runPricingCheck.
async function runPricingCheck(options = {}) {
  if (typeof window !== 'undefined' && typeof window.__pricingRunImpl === 'function') {
    return window.__pricingRunImpl(options);
  }
  throw new Error('Pricing Checker failed to initialize its run handler.');
}
if (typeof window !== 'undefined') window.runPricingCheck = runPricingCheck;

(function () { try { // checker_pricing.js
// Factor audit Patient Share toggle live recalculation fix: 2026-08-07
// A001_MULTI_ACTIVITY_PATIENT_SHARE_FIX_20260806
let lastResults = [];
let lastWorkbook = null;
function getDrugShared(required = true) {
  const shared = window.DrugAnalysisShared || null;
  if (!shared && required) {
    throw new Error('Drug analysis shared module is unavailable.');
  }
  return shared;
}

// Receiver IDs that are valid for Medical Mandatory Tariff pricing.
const MEDICAL_CONFIGURED_PAYERS = new Set(['D001', 'A001', 'D004', 'A025', 'A024', 'C002', 'C004']);

// NAS (C001) is intentionally outside checker_pricing.
// Submissions for these receivers are skipped before pricing resources are loaded.
const PRICING_EXCLUDED_RECEIVERS = new Set(['C001']);

// True Life (MF7003): venipuncture CPT 36415 must be submitted at
// activity Net 0, for every receiver, including zero-Net claims.
// Keep this separate from the existing receiver-specific 36415 rule.
function isTrueLifeZeroPriceVenipuncture(record) {
  return String(record?.FacilityID || '').trim().toUpperCase() === 'MF7003'
    && normalizeCode(record?.CPT || '') === '36415';
}

function buildTrueLifeZeroPriceVenipunctureRow(record, receiverID = '') {
  if (!isTrueLifeZeroPriceVenipuncture(record)) return null;
  const rawNet = String(record.Net == null ? '' : record.Net).trim();
  const amount = rawNet === '' ? NaN : Number(rawNet);
  const validZeroNet = Number.isFinite(amount) && amount === 0;
  const quantity = Number(record.Quantity);
  const validQuantity = Number.isFinite(quantity) && quantity > 0;
  const remarks = [
    ...(validZeroNet ? [] : [
      'MF7003: Code 36415 must always have activity Net 0. Claimed Net: ' +
        (rawNet || '(missing)') + '.'
    ]),
    ...(validQuantity ? [] : [
      'Code 36415 requires a positive quantity; claimed quantity: ' +
        (String(record.Quantity == null ? '' : record.Quantity).trim() || '(missing)') + '.'
    ])
  ].join(' ');
  return {
    ClaimID: record.ClaimID || '',
    ActivityID: record.ActivityID || '',
    ActivityType: record.ActivityType || '',
    CPT: record.CPT || '',
    ClaimedNet: record.Net == null ? '' : record.Net,
    ClaimedQty: record.Quantity || '',
    ReferenceNetPrice: '0',
    AppliedFactor: '',
    FactoredReference: '0',
    PricingContext: 'MF7003 - CPT 36415 mandatory activity Net 0',
    PricingRow: null,
    XmlRow: record,
    isValid: validZeroNet && validQuantity,
    status: validZeroNet && validQuantity ? 'Valid' : 'Invalid',
    Remarks: remarks,
    ComputedRef: 0,
    xmlNetNum: Number.isFinite(amount) ? amount : NaN,
    PatientShare: record.PatientShare || '0',
    ClaimGross: record.ClaimGross || '',
    ClaimNet: record.ClaimNet || '',
    ReceiverID: String(receiverID || '').trim().toUpperCase(),
    ClaimPayerID: String(record.PayerID || '').trim().toUpperCase(),
    PayerID: String(receiverID || '').trim().toUpperCase(),
    _matchedFactorRule: null,
    _drugPricingMeta: null,
    _drugExpectedNet: null,
    _zeroPricePassesPricing: validZeroNet,
    _isZeroBilled: validZeroNet,
    _requiresMedicalPrice: false,
    _trueLife36415ZeroPriceRule: true
  };
}

function isPricingExcludedReceiver(receiverID) {
  return PRICING_EXCLUDED_RECEIVERS.has(
    String(receiverID || '').trim().toUpperCase()
  );
}
const DAMAN_RECEIVER_IDS = new Set(['D004', 'A001']);
const DRUG_FORMULARY_RECEIVER_IDS = new Set(['D004', 'D001']);
const DRUG_MANUAL_QUANTITY_RECEIVER_IDS = new Set(['D004', 'A001', 'D001']);
// Drug codes explicitly reported as de-activated for submission.
// Applies even if a supplied/bundled Drugs.xlsx omits the code or marks it Active.
const DEACTIVATED_DRUG_CODES = new Set([
  'I66-3614-05482-01',
  'I61-3220-01086-01',
  'B97-4882-05179-02'
]);

function getDeactivatedDrugCodeFinding(code) {
  const normalized = String(code || '').trim().toUpperCase();
  if (!DEACTIVATED_DRUG_CODES.has(normalized)) return null;
  return {
    ruleId: 'DRUG_DEACTIVATED_AUDITOR_CHANGE',
    status: 'Invalid',
    remark: `Drug code ${normalized} is de-activated. Kindly inform the Auditor to change this drug code.`
  };
}

const THIQA_RECEIVER_ID = 'D001';
// Khabisi (MF5020) services that always use factor 1.3.
// Established Al Khabisi 1.3 factor for these Thiqa infusion/ENT services.
const KHABISI_FACTOR_13_CODES = new Set([
  '92504',
  '92567',
  '94640',
  '96360',
  '96361',
  '96365',
  '96367',
  '96372',
  '96374',
  '96375',
  '69210'
]);
// Al Khabisi Thiqa CPTs with a specific 1.3 factor (not other payers/facilities).
// 95018: 68 × 1.3 = 88.40; 93005: 33 × 1.3 = 42.90.
const KHABISI_THIQA_FACTOR_13_CODES = new Set(['95018', '93005']);
// Khabisi nutrition services use factor 1.3 only when the specific activity
// contains a non-empty PriorAuthorizationID; otherwise they remain factor 1.
const KHABISI_AUTH_FACTOR_13_CODES = new Set(['97802', '97803']);
// New Look Al Khabisi (MF5020): Thiqa ECG 93000 uses a 1.5 tariff factor.
const KHABISI_THIQA_FACTOR_15_CODES = new Set(['93000']);
// Activity Type → Mandatory Tariff Type mapping
const ACTIVITY_TYPE_TO_TARIFF_TYPE = {
  '3': 'CPT',
  '6': 'USCLS',
  '8': 'SERVICE'
};

// ---- Monetary helpers ----
function moneyToCents(value) {
  const number = Number(value);
  return Number.isFinite(number)
    ? Math.round((number + Number.EPSILON) * 100)
    : null;
}

function moneyEqual(a, b) {
  const centsA = moneyToCents(a);
  const centsB = moneyToCents(b);
  return centsA !== null && centsB !== null && centsA === centsB;
}
function compareMoney(a, b) {
  const centsA = moneyToCents(a);
  const centsB = moneyToCents(b);
  if (centsA === null || centsB === null) return null;
  if (centsA < centsB) return -1;
  if (centsA > centsB) return 1;
  return 0;
}

function roundMoney(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.round((number + Number.EPSILON) * 100) / 100 : null;
}

function formatMoney(value) {
  const n = Number(value);
  return Number.isFinite(n) ? String(n) : String(value);
}

// Medical Mandatory Tariff is a maximum: factored unit tariff multiplied by
// activity quantity. Keep the comparison in cents to avoid decimal drift.
function getMedicalTariffMaximum(factoredUnitPrice, quantity) {
  const unitPrice = Number(factoredUnitPrice);
  const qty = Number(quantity);
  return Number.isFinite(unitPrice) && unitPrice > 0 && Number.isFinite(qty) && qty > 0
    ? roundMoney(unitPrice * qty)
    : null;
}

function isWithinMedicalTariffMaximum(claimedNet, factoredUnitPrice, quantity) {
  const net = Number(claimedNet);
  const maximum = getMedicalTariffMaximum(factoredUnitPrice, quantity);
  return maximum !== null && Number.isFinite(net) && net > 0 && compareMoney(net, maximum) <= 0;
}

function getConcisePricingContextLabel(pricingContext) {
  const context = String(pricingContext || '').trim();
  if (/mandatory tariff/i.test(context)) return 'Mandatory Tariff';
  if (/endodontist/i.test(context)) return 'Endodontist Pricing';
  if (/endo\s+gd/i.test(context)) return 'Endo GD Pricing';
  if (/daman/i.test(context)) return 'Daman Pricing';
  if (/thiqa/i.test(context)) return 'Thiqa Pricing';
  return context.replace(/\s+Pricing$/i, '').trim() || 'reference pricing';
}

function buildConcisePriceMismatchRemark({ claimedNet, code, pricingContext, expectedNet, isMaximum = false, factoredUnitPrice = null, quantity = null }) {
  const calculation = isMaximum && factoredUnitPrice !== null && quantity !== null
    ? `; unit ${formatMoney(factoredUnitPrice)} × qty ${formatMoney(quantity)}`
    : '';
  const expectedText = Number.isFinite(Number(expectedNet))
    ? (isMaximum
      ? ` (maximum ${formatMoney(expectedNet)}${calculation})`
      : ` (should be ${formatMoney(expectedNet)})`)
    : '';

  return (
    `Claimed Net ${formatMoney(claimedNet)} ` +
    `(for ${code}) is invalid under ` +
    `${getConcisePricingContextLabel(pricingContext)}${expectedText}.`
  );
}

function buildNegativeClaimedNetRemark({ claimedNet, code }) {
  return `Claimed Net ${formatMoney(claimedNet)} (for ${code}) cannot be negative.`;
}

function parseOptionalMoney(value) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeDrugCode(value) {
  const shared = getDrugShared(false);
  if (shared && typeof shared.normalizeDrugCode === 'function') {
    return shared.normalizeDrugCode(value);
  }
  return String(value || '').trim().toUpperCase();
}
function isDrugActivityType(activityType) {
  return String(activityType || '').trim() === '5';
}

function isZeroPricedActivityForPricing(activityType, net) {
  return !isDrugActivityType(activityType) && moneyEqual(net, 0);
}

function getPricingRowActivityType(row) {
  return row && (row.ActivityType || (row.XmlRow && row.XmlRow.ActivityType) || row.type || '');
}

function getPricingRowCode(row) {
  return normalizeCode(row && (row.CPT || row.code || row.Code || ''));
}

// Patient Share is required only for the specified Medical code families.
// 97-series activities are explicitly excluded, even for Daman (A001).
function isPatientShareRequiredForPricingRow(row, options = {}) {
  const receiverID = String(
    options.receiverID || (row && (row.ReceiverID || row.PayerID)) || ''
  ).trim().toUpperCase();

  // HAAD/self-pay and D001 (Thiqa) submissions remain exempt from this
  // Patient Share requirement. The original rule was for non-Thiqa claims.
  if (receiverID === 'HAAD' || receiverID === 'D001') return false;

  const code = getPricingRowCode(row);
  if (!code || code.startsWith('97')) return false;

  // Patient Share is not mandatory for an individually zero-priced
  // activity, irrespective of its CPT family. This is activity-level Net,
  // not the total Net of the claim or a different activity.
  if (moneyEqual(getPricingRowNet(row), 0)) return false;

  // Positively priced 99-series codes require Patient Share for applicable non-HAAD payers.
  if (code.startsWith('99')) return true;

  // In Medical mode, codes beginning with 1 through 6 also require it.
  return options.isMedicalMode === true && /^[1-6]/.test(code);
}


// For receivers without configured Medical factor/reference pricing, Patient
// Share exists only as a claim-level cumulative value. A small cumulative
// share (0 through 10) cannot be reliably assigned to one activity when the
// claim contains multiple activities, so the missing-Patient-Share error must
// not be raised in that situation. Pricing remains Unknown because there is no
// reference against which to validate the activities.
function shouldSuppressUnconfiguredCumulativePatientShareError({
  receiverID,
  actualPatientShare,
  activityRows,
  isMedicalMode
} = {}) {
  const normalizedReceiver = String(receiverID || '').trim().toUpperCase();
  const patientShare = Number(actualPatientShare);
  const rows = Array.isArray(activityRows) ? activityRows : [];
  const isUnconfiguredReceiver = !!normalizedReceiver
    && normalizedReceiver !== 'HAAD'
    && !MEDICAL_CONFIGURED_PAYERS.has(normalizedReceiver);

  return isMedicalMode === true
    && isUnconfiguredReceiver
    && rows.length > 1
    && Number.isFinite(patientShare)
    && patientShare >= 0
    && patientShare <= 10;
}

// Some D004 rows participate in Patient Share arithmetic without requiring
// a non-zero Patient Share. In particular, 7/8-series Laboratory/Radiology
// activities may have Patient Share, but their cumulative share is capped.
function isPatientShareComparableForPricingRow(row, options = {}) {
  const claimedNet = getPricingRowNet(row);

  // A zero-priced Medical activity is a valid zero-price line, not evidence
  // that the entire tariff amount was paid as Patient Share. Negative Net is
  // validated separately and must not distort Patient Share arithmetic.
  if (!Number.isFinite(claimedNet) || claimedNet <= 0) return false;

  const expectedNet = getComparisonExpectedTotal(row);

  // Patient Share can only cover a shortfall. It must never be used to offset
  // an activity that is already above its tariff reference.
  if (Number.isFinite(expectedNet) && compareMoney(claimedNet, expectedNet) > 0) {
    return false;
  }

  if (isPatientShareRequiredForPricingRow(row, options)) return true;

  const receiverID = String(
    options.receiverID || (row && (row.ReceiverID || row.PayerID)) || ''
  ).trim().toUpperCase();
  const code = getPricingRowCode(row);
  const isMedicalNonDrug = options.isMedicalMode === true
    && !isDrugActivityType(getPricingRowActivityType(row));

  // A001 Patient Share is stored at claim level and may be distributed across
  // every positively priced, under-tariff Medical activity in the claim. This
  // includes Laboratory/Radiology codes such as 81000. The code-family rules
  // above still determine whether Patient Share is mandatory when it is zero.
  if (
    receiverID === 'A001'
    && isMedicalNonDrug
    && !code.startsWith('97')
    && Number.isFinite(expectedNet)
    && compareMoney(claimedNet, expectedNet) < 0
  ) {
    return true;
  }

  return receiverID === 'D004'
    && isMedicalNonDrug
    && /^[78]/.test(code);
}

const D004_CONSULTATION_PATIENT_SHARE_CAPS = Object.freeze({
  '99202': 20,
  '99212': 20,
  '99203': 10,
  '99213': 10
});

function getD004ConsultationPatientShareMinimum(row) {
  const specialty = String(row?._clinicianSpecialty || '').trim();
  if (!specialty) return null;
  return /general\s+practitioner/i.test(specialty) ? 20 : 10;
}

// Consultation Patient Share is allocated before Laboratory/Radiology Patient
// Share so consultation is excluded from the cumulative Lab/Radiology cap.
const DAMAN_CONSULTATION_CODES = new Set([
  '99202', '99203', '99204', '99205',
  '99211', '99212', '99213', '99214', '99215',
  '99241', '99242', '99243', '99244', '99245',
  '99251', '99252', '99253', '99254', '99255'
]);

const DAMAN_LAB_RAD_PATIENT_SHARE_CAP = 50;
const DAMAN_LAB_RAD_COPAY_PERCENT_CAP = 20;

function getInferredPatientShareForPricingRow(row) {
  const claimedNet = getPricingRowNet(row);
  const expectedNet = getComparisonExpectedTotal(row);

  if (!Number.isFinite(claimedNet) || !Number.isFinite(expectedNet)) {
    return {
      claimedNet,
      expectedNet,
      rawPatientShare: null,
      patientShare: null,
      negativeNet: false,
      zeroPriced: false,
      evaluable: false
    };
  }

  if (claimedNet < 0) {
    return {
      claimedNet,
      expectedNet,
      rawPatientShare: null,
      patientShare: null,
      negativeNet: true,
      zeroPriced: false,
      evaluable: false
    };
  }

  // Net 0 is permitted for Medical activities unless a separate rule requires
  // a price. It must not be converted into Patient Share by subtracting it
  // from the Mandatory Tariff reference.
  if (moneyEqual(claimedNet, 0)) {
    return {
      claimedNet,
      expectedNet,
      rawPatientShare: 0,
      patientShare: 0,
      negativeNet: false,
      zeroPriced: true,
      evaluable: true
    };
  }

  const rawPatientShare = Math.max(
    0,
    roundMoney(expectedNet - claimedNet) || 0
  );

  return {
    claimedNet,
    expectedNet,
    rawPatientShare,
    patientShare: rawPatientShare,
    negativeNet: false,
    zeroPriced: false,
    evaluable: true
  };
}

function addPricingFindingToRow(row, finding, options = {}) {
  if (!row || !finding) return;

  const normalizedFinding = asMedicalFinding({
    ruleId: finding.ruleId,
    status: finding.status || 'Invalid',
    remark: finding.remark || '',
    claimID: row.ClaimID,
    activityID: row.ActivityID,
    code: row.CPT
  });

  if (options.isMedicalMode && options.medicalShared && options.medicalRules) {
    row.findings = options.medicalShared.mergeFindingsBySeverity(
      row.findings,
      [normalizedFinding]
    );
    options.medicalShared.applyFinalStatus(row);
    return;
  }

  row.findings = dedupeFindingsByRuleAndSeverity([
    ...(Array.isArray(row.findings) ? row.findings : []),
    normalizedFinding
  ]);
  row.status = 'Invalid';
  row.isValid = false;
  if (normalizedFinding.remark) {
    row.Remarks = row.Remarks
      ? `${row.Remarks} ${normalizedFinding.remark}`
      : normalizedFinding.remark;
  }
}

function applyDamanPatientShareCapValidation(actRows, options = {}) {
  const receiverID = String(options.receiverID || '').trim().toUpperCase();
  if (!DAMAN_RECEIVER_IDS.has(receiverID) || options.isMedicalMode !== true) return null;

  const rows = Array.isArray(actRows) ? actRows : [];
  const actualClaimPatientShareRaw = Number(
    rows[0] && (rows[0].PatientShare || rows[0].ClaimPatientShare) || 0
  );
  const actualClaimPatientShare = Number.isFinite(actualClaimPatientShareRaw)
    ? Math.max(0, roundMoney(actualClaimPatientShareRaw) || 0)
    : 0;

  const consultationDetails = [];
  const labRadiologyDetails = [];

  rows.forEach((row, rowIndex) => {
    const code = getPricingRowCode(row);
    const inference = getInferredPatientShareForPricingRow(row);

    // Consultation is excluded from the cumulative Laboratory/Radiology cap.
    // D004 keeps its existing consultation caps; A001 does not inherit them.
    if (DAMAN_CONSULTATION_CODES.has(code)) {
      consultationDetails.push({
        rowIndex,
        activityID: String(row.ActivityID || ''),
        code,
        claimedNet: inference.claimedNet,
        expectedNet: inference.expectedNet,
        rawPatientShare: inference.rawPatientShare,
        patientShare: 0,
        maximum: receiverID === 'D004'
          ? (D004_CONSULTATION_PATIENT_SHARE_CAPS[code] ?? null)
          : null,
        minimum: receiverID === 'D004'
          ? getD004ConsultationPatientShareMinimum(row)
          : null,
        clinicianSpecialty: String(row._clinicianSpecialty || '').trim(),
        negativeNet: inference.negativeNet,
        zeroPriced: inference.zeroPriced,
        evaluable: inference.evaluable,
        withinCap: null
      });
      return;
    }

    if (
      /^[78]/.test(code)
      && !isDrugActivityType(getPricingRowActivityType(row))
    ) {
      const expectedNet = Number(inference.expectedNet);
      const rawPatientShare = Number(inference.rawPatientShare);
      const copayAmountMaximum =
        Number.isFinite(expectedNet) && expectedNet > 0
          ? roundMoney(expectedNet * (DAMAN_LAB_RAD_COPAY_PERCENT_CAP / 100))
          : null;
      const impliedCopayPercent =
        Number.isFinite(expectedNet) &&
        expectedNet > 0 &&
        Number.isFinite(rawPatientShare)
          ? roundMoney((rawPatientShare / expectedNet) * 100)
          : null;
      const withinCopayPercent =
        Number.isFinite(copayAmountMaximum) &&
        Number.isFinite(rawPatientShare)
          ? compareMoney(rawPatientShare, copayAmountMaximum) <= 0
          : null;

      labRadiologyDetails.push({
        rowIndex,
        activityID: String(row.ActivityID || ''),
        code,
        claimedNet: inference.claimedNet,
        expectedNet: inference.expectedNet,
        rawPatientShare: inference.rawPatientShare,
        patientShare: 0,
        maximum: DAMAN_LAB_RAD_PATIENT_SHARE_CAP,
        copayPercentMaximum: DAMAN_LAB_RAD_COPAY_PERCENT_CAP,
        copayAmountMaximum,
        impliedCopayPercent,
        withinCopayPercent,
        negativeNet: inference.negativeNet,
        zeroPriced: inference.zeroPriced,
        evaluable: inference.evaluable,
        withinCap: null
      });
    }
  });

  // Patient Share exists only at claim level in the XML. Allocate consultation
  // first so it is excluded from the AED 50 Laboratory/Radiology cumulative cap.
  let remainingPatientShare = actualClaimPatientShare;

  const allocateSupportedShare = detail => {
    if (!detail.evaluable || detail.negativeNet || detail.zeroPriced) {
      detail.patientShare = 0;
      return;
    }

    const supportedDifference = Number.isFinite(detail.rawPatientShare)
      ? Math.max(0, detail.rawPatientShare)
      : 0;
    const allocated = Math.min(supportedDifference, remainingPatientShare);
    detail.patientShare = roundMoney(allocated) || 0;
    remainingPatientShare = Math.max(
      0,
      roundMoney(remainingPatientShare - detail.patientShare) || 0
    );
  };

  consultationDetails.forEach(allocateSupportedShare);
  labRadiologyDetails.forEach(allocateSupportedShare);

  consultationDetails.forEach(detail => {
    const hasConfiguredCap =
      detail.maximum !== null &&
      detail.maximum !== undefined &&
      String(detail.maximum).trim() !== '' &&
      Number.isFinite(Number(detail.maximum));
    const hasConfiguredMinimum =
      detail.minimum !== null &&
      detail.minimum !== undefined &&
      String(detail.minimum).trim() !== '' &&
      Number.isFinite(Number(detail.minimum));

    detail.withinCap =
      hasConfiguredCap && detail.evaluable && !detail.negativeNet
        ? compareMoney(detail.patientShare, Number(detail.maximum)) <= 0
        : null;
    detail.meetsMinimum =
      hasConfiguredMinimum && detail.evaluable && !detail.negativeNet
        ? compareMoney(detail.patientShare, Number(detail.minimum)) >= 0
        : null;

    const row = rows[detail.rowIndex];
    if (row) {
      row._damanPatientShareLine = {
        type: 'consultation',
        ...detail
      };
    }

    if (detail.meetsMinimum === false && row) {
      const clinicianType = /general\s+practitioner/i.test(detail.clinicianSpecialty)
        ? 'General Practitioner'
        : 'Specialist';
      addPricingFindingToRow(row, {
        ruleId: 'MED_D004_CONSULTATION_PT_SHARE_MINIMUM',
        status: 'Invalid',
        remark:
          `Daman Basic consultation ${detail.code} under ${clinicianType} requires at least ` +
          `${formatMoney(detail.minimum)} AED Patient Share (currently ${formatMoney(detail.patientShare)}).`
      }, options);
    }

    if (detail.withinCap === false && row) {
      addPricingFindingToRow(row, {
        ruleId: 'MED_D004_CONSULTATION_PT_SHARE_CAP',
        status: 'Invalid',
        remark:
          `Patient Share for ${detail.code} exceeds the maximum of ` +
          `${formatMoney(detail.maximum)}.`
      }, options);
    }
  });

  const labRadiologyPatientShare = roundMoney(
    labRadiologyDetails.reduce(
      (sum, detail) => sum + (
        detail.evaluable && Number.isFinite(detail.patientShare)
          ? detail.patientShare
          : 0
      ),
      0
    )
  ) || 0;

  const labRadiologyWithinCap = compareMoney(
    labRadiologyPatientShare,
    DAMAN_LAB_RAD_PATIENT_SHARE_CAP
  ) <= 0;

  labRadiologyDetails.forEach(detail => {
    detail.cumulativePatientShare = labRadiologyPatientShare;
    detail.withinCap = detail.evaluable && !detail.negativeNet
      ? labRadiologyWithinCap
      : null;

    const row = rows[detail.rowIndex];
    if (row) {
      row._damanPatientShareLine = {
        type: 'lab-radiology',
        ...detail
      };
    }

    // Validate the line's own tariff/reference shortfall against the 20% cap.
    if (detail.withinCopayPercent === false && row) {
      const currentPercent = Number.isFinite(detail.impliedCopayPercent)
        ? formatMoney(detail.impliedCopayPercent)
        : 'unknown';
      addPricingFindingToRow(row, {
        ruleId: 'MED_DAMAN_LAB_RAD_COPAY_PERCENT_CAP',
        status: 'Invalid',
        remark:
          `Copay for ${detail.code} exceeds the ${DAMAN_LAB_RAD_COPAY_PERCENT_CAP}% maximum ` +
          `(currently ${currentPercent}%).`
      }, options);
    }
  });

  if (!labRadiologyWithinCap && labRadiologyDetails.length) {
    const firstLabRow = rows[labRadiologyDetails[0].rowIndex] || rows[0];
    addPricingFindingToRow(firstLabRow, {
      ruleId: 'MED_DAMAN_LAB_RAD_PT_SHARE_CAP',
      status: 'Invalid',
      remark:
        'Cumulative Patient Share for laboratory/radiology codes ' +
        `exceeds the maximum of ${formatMoney(DAMAN_LAB_RAD_PATIENT_SHARE_CAP)}.`
    }, options);
  }

  const details = {
    receiverID,
    actualClaimPatientShare,
    allocatedPatientShare: roundMoney(
      actualClaimPatientShare - remainingPatientShare
    ) || 0,
    unallocatedPatientShare: remainingPatientShare,
    consultationMaximums:
      receiverID === 'D004'
        ? { ...D004_CONSULTATION_PATIENT_SHARE_CAPS }
        : {},
    consultations: consultationDetails.map(detail => ({ ...detail })),
    laboratoryRadiology: labRadiologyDetails.map(detail => ({ ...detail })),
    laboratoryRadiologyPatientShare: labRadiologyPatientShare,
    laboratoryRadiologyMaximum: DAMAN_LAB_RAD_PATIENT_SHARE_CAP,
    laboratoryRadiologyCopayPercentMaximum: DAMAN_LAB_RAD_COPAY_PERCENT_CAP,
    laboratoryRadiologyWithinCap: labRadiologyWithinCap
  };

  rows.forEach(row => {
    row._damanPatientShareCaps = details;
  });

  return details;
}

function getPricingRowNet(row) {
  if (row && row.xmlNetNum != null) return Number(row.xmlNetNum || 0);
  return Number(row && (row.Net || row.net || 0));
}

function getPricingRowClaimGross(row) {
  return parseOptionalMoney(row && (row.ClaimGross || (row.XmlRow && row.XmlRow.ClaimGross) || ''));
}

function getPricingRowClaimNet(row) {
  return parseOptionalMoney(row && (row.ClaimNet || (row.XmlRow && row.XmlRow.ClaimNet) || ''));
}
function buildConfiguredZeroPriceCodeSet(receiverID, medicalRules) {
  const normalizedReceiver = String(receiverID || '').trim().toUpperCase();
  const zeroPriceRules = (medicalRules && medicalRules.zeroPriceCodes) || {};
  const allowed = new Set([
    ...((zeroPriceRules.always) || []),
    ...(((zeroPriceRules.byReceiver || {})[normalizedReceiver]) || [])
  ].map(normalizeCode));
  if (allowed.size === 0) {
    allowed.add('99173');
    if (['A001', 'D001', 'D004', 'A025'].includes(normalizedReceiver)) {
      allowed.add('36415');
    }
  }

  return allowed;
}

function isValidZeroPricedConsultationCompanion(row, claimRows) {
  if (!moneyEqual(getPricingRowNet(row), 0)) {
    return false;
  }

  const code = getPricingRowCode(row);
  const pairedCode = {
    '99203': '99202',
    '99213': '99212'
  }[code];

  if (!pairedCode) {
    return false;
  }
  return (claimRows || []).some(other =>
    getPricingRowCode(other) === pairedCode
    && Number(getPricingRowNet(other)) > 0
  );
}

function isAllowedZeroPricedActivityForPricing(row, claimRows, options = {}) {
  if (!isZeroPricedActivityForPricing(getPricingRowActivityType(row), getPricingRowNet(row))) {
    return false;
  }

  const allowedCodes = buildConfiguredZeroPriceCodeSet(
    options.receiverID || (row && (row.ReceiverID || row.PayerID)) || '',
    options.medicalRules || null
  );
  return allowedCodes.has(getPricingRowCode(row))
    || isValidZeroPricedConsultationCompanion(row, claimRows);
}

function requiresNonZeroMedicalPrice({ facilityID, receiverID, code, rules }) {
  const normalizedFacility = String(facilityID || '').trim().toUpperCase();
  const normalizedReceiver = String(receiverID || '').trim().toUpperCase();
  const normalizedCode = normalizeCode(code);
  return ((rules && rules.requiredPricedActivities) || []).some(rule => {
    const ruleCodes = Array.isArray(rule.codes)
      ? rule.codes
      : [rule.code];

    return String(rule.facilityID || '').trim().toUpperCase() === normalizedFacility
      && String(rule.receiverID || '').trim().toUpperCase() === normalizedReceiver
      && ruleCodes.map(normalizeCode).includes(normalizedCode);
  });
}
function getZeroPricePricingDecision({
  isMedicalMode,
  isDrugActivity,
  xmlNet,
  requiresMedicalPrice,
  isConfiguredZeroPricedActivity
}) {
  const isZeroBilled = moneyEqual(xmlNet, 0);
  const isZeroPricedDentalActivity = !isMedicalMode && !isDrugActivity && isZeroBilled;
  const mayUseMedicalZeroPrice = isMedicalMode && isZeroBilled && !requiresMedicalPrice;
  return {
    isZeroBilled,
    isZeroPricedDentalActivity,
    mayUseMedicalZeroPrice,
    zeroPricePassesPricing: isConfiguredZeroPricedActivity || isZeroPricedDentalActivity || mayUseMedicalZeroPrice
  };
}
function shouldDeferA001PricingToClaimLevel({ receiverID, xmlNet, effectiveRef, xmlQty, isAllowedZeroPricedActivity, claimPatientShare }) {
  if (isAllowedZeroPricedActivity) return false;
  // D001 (Thiqa) uses 0 patient share — no deferral
  if (receiverID === 'D001') return false;
  // For A001: always defer when net < reference (claim-level PS check handles it)
  // For other payers: defer only when patient share is applied
  const hasPatientShare = Number(claimPatientShare || 0) > 0;
  if (receiverID !== 'A001' && !hasPatientShare) return false;
  const referenceTotal = Number(effectiveRef) * Number(xmlQty || 0);
  return Number.isFinite(referenceTotal)
    && referenceTotal > 0
    && Number(xmlNet) > 0
    && Number(xmlNet) < referenceTotal;
}
function getPatientShareReferenceRows(actRows, options = {}) {
  return (actRows || []).filter(row =>
    isPatientShareComparableForPricingRow(row, options)
    && !isAllowedZeroPricedActivityForPricing(row, actRows, {
      receiverID: options.receiverID || (row && row.ReceiverID) || '',
      medicalRules: options.medicalRules || null
    })
  );
}
function getPatientShareCodeLabel(patientShareRows) {
  const codes = [];
  const seen = new Set();
  (patientShareRows || []).forEach(row => {
    const code = getPricingRowCode(row);
    if (!code || seen.has(code)) return;
    seen.add(code);
    codes.push(code);
  });
  if (!codes.length) return '';
  return codes.length === 1
    ? `Code ${codes[0]}: `
    : `Codes ${codes.join(', ')}: `;
}
function calculatePatientShareSummary(actRows, options = {}) {
  const patientShareRows = getPatientShareReferenceRows(actRows, options);
  const totalRef = roundMoney(patientShareRows.reduce((sum, row) => {
    const quantity = Number(row.ClaimedQty || row.Quantity || 1);
    const reference = row.ComputedRef !== null && row.ComputedRef !== undefined
      ? Number(row.ComputedRef)
      : getPricingRowNet(row);
    return sum + (reference * quantity);
  }, 0)) || 0;
  // Compare rows that can legitimately receive claim-level Patient Share.
  // For A001 this includes positive under-tariff activities outside the
  // mandatory code families, while 97-series and valid zero-priced rows stay excluded.
  const totalXmlNet = roundMoney(patientShareRows.reduce(
    (sum, row) => sum + getPricingRowNet(row),
    0
  )) || 0;
  const expectedPatientShare = roundMoney(totalRef - totalXmlNet) || 0;
  const claimGross = (actRows || []).map(getPricingRowClaimGross).find(value => value !== null) ?? null;
  const claimNet = (actRows || []).map(getPricingRowClaimNet).find(value => value !== null) ?? null;
  const actualPatientShare = Number(((actRows || [])[0] && (actRows[0].PatientShare || actRows[0].ClaimPatientShare)) || 0);
  return {
    patientShareRows,
    totalRef,
    totalXmlNet,
    expectedPatientShare,
    claimGross,
    claimNet,
    claimTotalsConsistent: claimGross !== null && claimNet !== null
      ? moneyEqual(claimGross, claimNet + actualPatientShare)
      : null
  };
}

function allocateClaimPatientShareToPricingRows(patientShareRows, actualPatientShare) {
  const rows = Array.isArray(patientShareRows) ? patientShareRows : [];
  const actualRaw = Number(actualPatientShare || 0);
  const actual = Number.isFinite(actualRaw)
    ? Math.max(0, roundMoney(actualRaw) || 0)
    : 0;
  let remaining = actual;
  const allocations = [];

  rows.forEach(row => {
    const claimedNet = getPricingRowNet(row);
    const expectedNet = getComparisonExpectedTotal(row);
    const shortfall = (
      Number.isFinite(claimedNet)
      && Number.isFinite(expectedNet)
      && claimedNet > 0
      && compareMoney(claimedNet, expectedNet) < 0
    )
      ? Math.max(0, roundMoney(expectedNet - claimedNet) || 0)
      : 0;
    const allocatedPatientShare = Math.min(shortfall, remaining);
    const allocated = roundMoney(allocatedPatientShare) || 0;
    remaining = Math.max(0, roundMoney(remaining - allocated) || 0);

    const detail = {
      code: getPricingRowCode(row),
      activityID: String(row && row.ActivityID || ''),
      claimedNet,
      expectedNet,
      shortfall,
      allocatedPatientShare: allocated,
      fullyCovered: moneyEqual(allocated, shortfall),
      resultingPrice: Number.isFinite(claimedNet)
        ? (roundMoney(claimedNet + allocated) || 0)
        : null
    };
    row._patientShareAllocation = detail;
    allocations.push(detail);
  });

  return {
    actualPatientShare: actual,
    allocatedPatientShare: roundMoney(actual - remaining) || 0,
    unallocatedPatientShare: remaining,
    allocations
  };
}
// Apply the 3-way patient share comparison (below=Invalid, equal=Valid, above=Unknown) to the
// primary row of a claim group. Uses severity merging so existing findings are never erased.
function applyClaimLevelPatientShare(actRows, options) {
  const { receiverID, medicalRules, isMedicalMode, medicalShared } = options || {};
  const normalizedReceiver = String(receiverID || '').trim().toUpperCase();
  if (isMedicalMode === true && !MEDICAL_CONFIGURED_PAYERS.has(normalizedReceiver)) {
    return;
  }
  const primaryRow = actRows[0];
  const actualPS = Number(primaryRow.PatientShare || 0);
  const summary = calculatePatientShareSummary(actRows, {
    receiverID,
    medicalRules,
    isMedicalMode
  });
  if (!summary.patientShareRows.length) return;

  const totalClaimedNet = summary.totalXmlNet;
  const totalRef = summary.totalRef;
  const allocationSummary = allocateClaimPatientShareToPricingRows(
    summary.patientShareRows,
    actualPS
  );
  const combinedTotal = roundMoney(totalClaimedNet + actualPS);
  const comparison = compareMoney(combinedTotal, totalRef);
  if (comparison === null) return;

  const codes = [];
  const seenCodes = new Set();
  summary.patientShareRows.forEach(row => {
    const code = getPricingRowCode(row);
    if (!code || seenCodes.has(code)) return;
    seenCodes.add(code);
    codes.push(code);
  });

  let psStatus;
  let psRuleId;
  let modalResult;
  let modalExplanation;

  if (comparison < 0) {
    psStatus = 'Invalid';
    psRuleId = 'MED_PATIENT_SHARE_BELOW';
    modalResult = 'Below reference';
    modalExplanation =
      `Total Net ${formatMoney(totalClaimedNet)} + Patient Share ${formatMoney(actualPS)} ` +
      `= ${formatMoney(combinedTotal)}, which is below the reference total of ${formatMoney(totalRef)}.`;
  } else if (comparison === 0) {
    psStatus = 'Valid';
    psRuleId = 'MED_PATIENT_SHARE_MATCH';
    modalResult = 'Matches';
    modalExplanation =
      `Total Net ${formatMoney(totalClaimedNet)} + Patient Share ${formatMoney(actualPS)} ` +
      `= ${formatMoney(totalRef)}, which matches the reference total.`;
  } else {
    psStatus = 'Unknown';
    psRuleId = 'MED_PATIENT_SHARE_ABOVE';
    modalResult = 'Above reference';
    modalExplanation =
      `Total Net ${formatMoney(totalClaimedNet)} + Patient Share ${formatMoney(actualPS)} ` +
      `= ${formatMoney(combinedTotal)}, which exceeds the reference total of ${formatMoney(totalRef)}. ` +
      'Manual review is required.';
  }

  allocationSummary.allocations.forEach(detail => {
    detail.claimStatus = psStatus;
    detail.claimResult = modalResult;
  });

  const comparisonDetails = {
    status: psStatus,
    result: modalResult,
    explanation: modalExplanation,
    codes,
    totalClaimedNet,
    patientShare: actualPS,
    combinedTotal,
    totalReference: totalRef,
    allocatedPatientShare: allocationSummary.allocatedPatientShare,
    unallocatedPatientShare: allocationSummary.unallocatedPatientShare,
    allocations: allocationSummary.allocations
  };
  actRows.forEach(row => {
    row._patientShareComparison = comparisonDetails;
  });

  // Do not repeat claim-level arithmetic in the Remarks column when an
  // activity-level pricing error already identifies the problem. The full
  // calculation remains available in the Compare modal.
  const hasActivityPricingError = actRows.some(row =>
    (Array.isArray(row.findings) && row.findings.some(finding =>
      finding &&
      finding.ruleId === 'PRICING' &&
      String(finding.status || '').toLowerCase() === 'invalid' &&
      String(finding.remark || '').trim()
    )) || (
      String(row.status || '').toLowerCase() === 'invalid' &&
      String(row.Remarks || '').trim()
    )
  );

  let psRemark = '';
  if (!hasActivityPricingError) {
    if (psStatus === 'Invalid') psRemark = 'Patient Share is invalid for this claim.';
    else if (psStatus === 'Unknown') psRemark = 'Patient Share requires manual review.';
  }

  if (isMedicalMode && medicalShared && medicalRules) {
    primaryRow.findings = medicalShared.mergeFindingsBySeverity(
      primaryRow.findings,
      [asMedicalFinding({
        ruleId: psRuleId,
        status: psStatus,
        remark: psRemark,
        claimID: primaryRow.ClaimID,
        activityID: primaryRow.ActivityID,
        code: primaryRow.CPT
      })]
    );
    medicalShared.applyFinalStatus(primaryRow);
  } else {
    const sev = { 'Invalid': 3, 'Unknown': 2, 'Valid': 1 };
    const existingSev = sev[primaryRow.status] || 0;
    const psSev = sev[psStatus] || 0;
    if (psSev > existingSev) {
      primaryRow.status = psStatus;
      primaryRow.isValid = psStatus === 'Valid';
    }
    if (psRemark) {
      primaryRow.Remarks = primaryRow.Remarks ? `${primaryRow.Remarks} ${psRemark}` : psRemark;
    }
  }
}
function shouldAddNoPricingMatchRemark({ match, endoEntry, isZeroPricedActivity }) {
  return !match && !endoEntry && !isZeroPricedActivity;
}

function shouldAddMissingEndoPriceRemark({ endoEntry, refPrice, isZeroPricedActivity }) {
  return !!endoEntry && refPrice === null && !isZeroPricedActivity;
}

function shouldAddInvalidReferenceRemark({ match, endoEntry, refPrice, ref, isZeroPricedActivity }) {
  return (match || endoEntry) && refPrice !== null && Number.isNaN(ref) && !isZeroPricedActivity;
}
// Return the Bootstrap row-class for a pricing result row.
function getPricingRowClass(row) {
  const status = String(row.status || '').trim().toLowerCase();
  if (status === 'valid' || status === 'ok') return 'table-success';
  if (status === 'unknown') return 'table-warning';
  return 'table-danger';
}
function asMedicalFinding({ ruleId, status, remark, claimID, activityID, code }) {
  return {
    ruleId: ruleId || 'PRICING',
    status: status || 'Invalid',
    remark: remark || '',
    claimID: claimID || '',
    activityID: activityID || '',
    code: code || ''
  };
}

function findingKey(claimID, activityID) {
  return `${String(claimID || '')}|${String(activityID || '')}`;
}
function dedupeFindingsByRuleAndSeverity(findings) {
  const list = Array.isArray(findings) ? findings : [];
  const deduped = [];
  const seen = new Set();
  list.forEach(f => {
    if (!f || !f.ruleId) return;
    const key = `${f.ruleId}|${f.status || ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    deduped.push(f);
  });
  return deduped;
}
function getKnownCptTypeResult(rec, drugsMap, knownCptCodeSet, drugListSource) {
  const codeRaw = String(rec.CPT || '').trim();
  const code = normalizeCode(codeRaw);
  const hasDrugMatch = !!(drugsMap && drugsMap.has(normalizeDrugCode(codeRaw)));
  if (!hasDrugMatch && code && knownCptCodeSet && knownCptCodeSet.has(code)) {
    return {
      status: 'Invalid',
      findings: [{
        ruleId: 'DRUG_CPT_TYPE',
        status: 'Invalid',
        remark: `Invalid CPT Type for ${codeRaw} (should be 3).`
      }]
    };
  }

  return {
    status: 'Unknown',
    findings: [{
      ruleId: 'DRUG_CODE_UNKNOWN',
      status: 'Unknown',
      remark: `Drug code ${codeRaw} was not found in ${drugListSource}.`
    }]
  };
}
function getDrugUnitPackageQuantity(drug) {
  if (!drug) return null;

  // Unit QTY means physical units contained in one full package.
  // XML Quantity still uses package quantity, where 1 = one full package.
  const matchingKey = Object.keys(drug).find(key => {
    const normalized = String(key || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '');

    return normalized === 'unitqty' || normalized === 'unitquantity';
  });

  if (!matchingKey) return null;

  const raw = drug[matchingKey];
  if (raw === '' || raw === undefined || raw === null) return null;

  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : null;
}

function getDrugPricingProfile(drug, receiverID) {
  const receiver = String(receiverID || '').trim().toUpperCase();
  const isDaman = DAMAN_RECEIVER_IDS.has(receiver);
  const usesPublicPrice = receiver === 'A001';

  // Normal pricing behavior is unchanged:
  //   Daman Enhanced (A001): public-price columns.
  //   Daman Basic (D004):    markup columns.
  //   Thiqa (D001):          markup columns.
  //
  // Edge case for Thiqa only:
  // If the drug is included in the Thiqa formulary but its Thiqa markup price
  // is blank, fall back to the corresponding public-price ("Daman side")
  // column from the same Drugs.xlsx row. Formulary eligibility remains a
  // separate rule, so this fallback does NOT make a Daman Basic formulary "No"
  // drug chargeable under D004.
  let packageColumn = usesPublicPrice ? 'Package Price to Public' : 'Package Markup';
  let unitColumn = usesPublicPrice ? 'Unit Price to Public' : 'Unit Markup';
  let packagePrice = parseOptionalMoney(drug && drug[packageColumn]);
  let unitPrice = parseOptionalMoney(drug && drug[unitColumn]);

  if (receiver === THIQA_RECEIVER_ID) {
    if (packagePrice === null) {
      const publicPackagePrice = parseOptionalMoney(drug && drug['Package Price to Public']);
      if (publicPackagePrice !== null) {
        packagePrice = publicPackagePrice;
        packageColumn = 'Package Price to Public (Thiqa fallback)';
      }
    }

    if (unitPrice === null) {
      const publicUnitPrice = parseOptionalMoney(drug && drug['Unit Price to Public']);
      if (publicUnitPrice !== null) {
        unitPrice = publicUnitPrice;
        unitColumn = 'Unit Price to Public (Thiqa fallback)';
      }
    }
  }

  return {
    receiverID: receiver,
    payerName: isDaman ? 'Daman' : (receiver === THIQA_RECEIVER_ID ? 'Thiqa' : 'Reference'),
    packageColumn,
    unitColumn,
    packagePrice,
    unitPrice,
    isDaman
  };
}

function resolveDrugUnitPackageQuantity(drug, sharedFallback = null, receiverID = '') {
  const configuredUnitsPerPackage = getDrugUnitPackageQuantity(drug);

  if (configuredUnitsPerPackage !== null) {
    const packageQuantityPerPhysicalUnit = 1 / configuredUnitsPerPackage;

    if (Number.isFinite(packageQuantityPerPhysicalUnit) && packageQuantityPerPhysicalUnit > 0) {
      return {
        value: packageQuantityPerPhysicalUnit,
        unitsPerPackage: configuredUnitsPerPackage,
        source: 'Unit QTY'
      };
    }
  }

  // If Unit QTY is absent, infer the package fraction represented by one
  // physical unit from the price columns used by this payer:
  //   Daman Enhanced (A001): Unit Price to Public / Package Price to Public
  //   Daman Basic (D004):    Unit Markup / Package Markup
  //   Thiqa (D001):          Unit Markup / Package Markup
  const profile = getDrugPricingProfile(drug, receiverID);

  if (
    profile.packagePrice !== null &&
    profile.unitPrice !== null &&
    profile.packagePrice > 0 &&
    profile.unitPrice > 0
  ) {
    const ratio = profile.unitPrice / profile.packagePrice;

    if (Number.isFinite(ratio) && ratio > 0) {
      return {
        value: ratio,
        unitsPerPackage: ratio > 0 ? 1 / ratio : null,
        source: `${profile.unitColumn} / ${profile.packageColumn}`
      };
    }
  }

  const fallback = Number(sharedFallback);
  if (Number.isFinite(fallback) && fallback > 0) {
    return {
      value: fallback,
      unitsPerPackage: fallback > 0 ? 1 / fallback : null,
      source: 'Public-price fallback'
    };
  }

  return { value: null, unitsPerPackage: null, source: '' };
}

function calculateDrugMarkupPricing(drug, quantity, unitPackageQuantity = null, receiverID = '') {
  const qty = Number(quantity);

  if (!drug || !Number.isFinite(qty) || qty <= 0) {
    return {
      value: null,
      expectedNet: null,
      source: '',
      basis: '',
      breakdown: null
    };
  }

  const profile = getDrugPricingProfile(drug, receiverID);
  const packagePrice = profile.packagePrice;
  const unitPrice = profile.unitPrice;

  // XML Quantity is package quantity:
  //   1   = one full package
  //   0.1 = one tenth of a package
  //
  // Whole-number portions therefore use the payer's package price.
  // The decimal remainder is converted into physical units and priced using
  // the payer's unit price.
  let quantityPerPhysicalUnit = Number(unitPackageQuantity);

  if (!Number.isFinite(quantityPerPhysicalUnit) || quantityPerPhysicalUnit <= 0) {
    if (
      packagePrice !== null &&
      unitPrice !== null &&
      packagePrice > 0 &&
      unitPrice > 0
    ) {
      quantityPerPhysicalUnit = unitPrice / packagePrice;
    } else {
      quantityPerPhysicalUnit = NaN;
    }
  }

  const wholePackages = Math.floor(qty + 1e-9);
  let fractionalPackages = qty - wholePackages;

  if (Math.abs(fractionalPackages) < 1e-9) fractionalPackages = 0;
  fractionalPackages = Math.max(
    0,
    Math.round(fractionalPackages * 1e8) / 1e8
  );

  const needsPackagePrice = wholePackages > 0;
  const needsUnitPrice = fractionalPackages > 0;

  if (
    (needsPackagePrice && packagePrice === null) ||
    (
      needsUnitPrice &&
      (
        unitPrice === null ||
        !Number.isFinite(quantityPerPhysicalUnit) ||
        quantityPerPhysicalUnit <= 0
      )
    )
  ) {
    return {
      value: null,
      expectedNet: null,
      source: needsUnitPrice
        ? `${profile.packageColumn} / ${profile.unitColumn}`
        : profile.packageColumn,
      basis: needsUnitPrice
        ? `Mixed package/unit ${profile.payerName} drug pricing`
        : `${profile.payerName} package drug pricing`,
      breakdown: {
        wholePackages,
        fractionalPackages,
        packagePrice,
        unitPrice,
        packagePriceLabel: profile.packageColumn,
        unitPriceLabel: profile.unitColumn,
        payerName: profile.payerName,
        quantityPerUnit: Number.isFinite(quantityPerPhysicalUnit)
          ? quantityPerPhysicalUnit
          : null,
        unitsPerPackage: Number.isFinite(quantityPerPhysicalUnit) && quantityPerPhysicalUnit > 0
          ? 1 / quantityPerPhysicalUnit
          : null,
        fractionalUnits: null,
        packageTotal: null,
        unitTotal: null,

        // Backward-compatible aliases used by older modal/result code.
        packageMarkup: packagePrice,
        unitMarkup: unitPrice
      }
    };
  }

  const fractionalUnitsRaw = needsUnitPrice
    ? fractionalPackages / quantityPerPhysicalUnit
    : 0;

  const fractionalUnits =
    Math.abs(fractionalUnitsRaw - Math.round(fractionalUnitsRaw)) < 1e-8
      ? Math.round(fractionalUnitsRaw)
      : Math.round(fractionalUnitsRaw * 1e8) / 1e8;

  const packageTotal = needsPackagePrice
    ? roundMoney(wholePackages * packagePrice)
    : 0;

  const unitTotal = needsUnitPrice
    ? roundMoney(fractionalUnits * unitPrice)
    : 0;

  const expectedNet = roundMoney((packageTotal || 0) + (unitTotal || 0));
  const effectivePerPackageQuantity =
    expectedNet === null
      ? null
      : roundMoney(expectedNet / qty);

  let basis = `${profile.payerName} ${profile.packageColumn}`;
  let source = profile.packageColumn;

  if (needsPackagePrice && needsUnitPrice) {
    basis = `${profile.payerName} ${profile.packageColumn} + ${profile.unitColumn}`;
    source = `${profile.packageColumn} + ${profile.unitColumn}`;
  } else if (needsUnitPrice) {
    basis = `${profile.payerName} ${profile.unitColumn}`;
    source = profile.unitColumn;
  }

  return {
    value: effectivePerPackageQuantity,
    expectedNet,
    source,
    basis,
    breakdown: {
      wholePackages,
      fractionalPackages,
      packagePrice,
      unitPrice,
      packagePriceLabel: profile.packageColumn,
      unitPriceLabel: profile.unitColumn,
      payerName: profile.payerName,
      quantityPerUnit: Number.isFinite(quantityPerPhysicalUnit)
        ? quantityPerPhysicalUnit
        : null,
      unitsPerPackage: Number.isFinite(quantityPerPhysicalUnit) && quantityPerPhysicalUnit > 0
        ? 1 / quantityPerPhysicalUnit
        : null,
      fractionalUnits,
      packageTotal,
      unitTotal,

      // Backward-compatible aliases used by older modal/result code.
      packageMarkup: packagePrice,
      unitMarkup: unitPrice
    }
  };
}

function analyzeDrugActivity(rec, options = {}) {
  const shared = getDrugShared();
  const receiverID = String(options.receiverID || '').trim().toUpperCase();
  const codeRaw = String(rec.CPT || '').trim();
  const quantity = Number(rec.Quantity || 0);
  const claimedNet = Number(rec.Net || 0);
  const activityType = String(rec.ActivityType || '').trim();
  const drugListSource = options.drugListSource || 'resources/Drugs.xlsx';
  const drugsMap = options.drugsMap && typeof options.drugsMap.get === 'function' ? options.drugsMap : null;
  const knownCptCodeSet = options.knownCptCodeSet || new Set();
  const quantityAuditorReceivers = options.quantityAuditorReceivers || shared.DEFAULT_QUANTITY_AUDITOR_RECEIVERS;
  const isZeroPriced = moneyEqual(claimedNet, 0);
  let findings = [];
  let drug = null;
  const normalizedDrugCode = normalizeDrugCode(codeRaw);
  if (drugsMap) {
    drug = drugsMap.get(normalizedDrugCode) || null;
  }
  if (!codeRaw) {
    findings.push({
      ruleId: 'DRUG_CODE_MISSING',
      status: 'Invalid',
      remark: 'Type 5 activity has a missing drug code.'
    });
  } else if (!drug) {
    const unknownCodeResult = getKnownCptTypeResult(rec, drugsMap, knownCptCodeSet, drugListSource);
    findings = findings.concat(unknownCodeResult.findings);
  }
  const statusInfo = drug ? shared.validateDrugStatus(drug, codeRaw) : null;
  if (statusInfo && statusInfo.remark) {
    findings.push({
      ruleId: statusInfo.ruleId,
      status: statusInfo.status,
      remark: statusInfo.remark
    });
  }

  const formularyInfo = drug && DRUG_FORMULARY_RECEIVER_IDS.has(receiverID)
    ? shared.validateDrugFormulary(drug, receiverID, codeRaw)
    : { formularyName: '', valueRaw: '', applies: false, included: null };
  if (!isZeroPriced && formularyInfo && formularyInfo.remark) {
    findings.push({
      ruleId: formularyInfo.ruleId,
      status: formularyInfo.status,
      remark: formularyInfo.remark
    });
  }

  const inferredUnitQuantity = drug ? shared.calculateRequiredDrugQuantity(drug) : null;
  const resolvedUnitQuantity = drug
    ? resolveDrugUnitPackageQuantity(drug, inferredUnitQuantity, receiverID)
    : { value: null, unitsPerPackage: null, source: '' };
  const unitPackageQuantity = resolvedUnitQuantity.value;

  if (drug) {
    findings = findings.concat(shared.validateDrugQuantity({
      code: codeRaw,
      quantity,
      requiredQuantity: unitPackageQuantity,
      receiverID,
      quantityAuditorReceivers
    }));
  }
  const selectedPricing = drug
    ? calculateDrugMarkupPricing(drug, quantity, unitPackageQuantity, receiverID)
    : { value: null, expectedNet: null, source: '', basis: '', breakdown: null };
  const expectedNet = selectedPricing.expectedNet;
  let priceResult = 'Unknown';
  if (isZeroPriced) {
    priceResult = 'Valid';
  } else if (!formularyInfo.applies || formularyInfo.included === true) {
    if (drug) {
      if (selectedPricing.value === null || expectedNet === null) {
        findings.push({
          ruleId: 'DRUG_PRICE_SOURCE',
          status: 'Unknown',
          remark: `Unable to determine a pricing source for drug ${codeRaw}.`
        });
      } else if (shared.moneyEqual(claimedNet, expectedNet)) {
        priceResult = 'Valid';
      } else {
        priceResult = 'Invalid';
        findings.push({
          ruleId: 'DRUG_PRICING',
          status: 'Invalid',
          remark: (() => {
            const b = selectedPricing.breakdown || {};
            const parts = [];
            if (Number(b.wholePackages) > 0) {
              const packageLabel = b.packagePriceLabel || 'Package Price';
              parts.push(`${formatMoney(b.wholePackages)} package(s) × ${packageLabel} ${formatMoney(b.packagePrice)} = ${formatMoney(b.packageTotal)}`);
            }
            if (Number(b.fractionalUnits) > 0) {
              const qtyPerUnitText = Number(b.quantityPerUnit) > 0
                ? ` (${formatMoney(b.fractionalPackages)} package qty ÷ ${formatMoney(b.quantityPerUnit)} package qty/unit)`
                : '';
              const unitLabel = b.unitPriceLabel || 'Unit Price';
              parts.push(`${formatMoney(b.fractionalUnits)} unit(s)${qtyPerUnitText} × ${unitLabel} ${formatMoney(b.unitPrice)} = ${formatMoney(b.unitTotal)}`);
            }
            const calculation = parts.length ? parts.join(' + ') : 'unable to build markup calculation';
            return `Claimed Net ${formatMoney(claimedNet)} (for ${codeRaw}) does not match expected drug price ${formatMoney(expectedNet)} (${calculation}).`;
          })()
        });
      }
    }
  }
  if (!isZeroPriced && normalizedDrugCode === 'L88-5151-05757-02' && receiverID !== THIQA_RECEIVER_ID) {
    findings.push({ ruleId: 'DRUG_THIQA_ONLY', status: 'Invalid', remark: 'Drug L88-5151-05757-02 can only be charged for Thiqa.' });
  }
  if (!isZeroPriced && normalizedDrugCode.startsWith('O') && receiverID !== THIQA_RECEIVER_ID) {
    findings.push({ ruleId: 'DRUG_O_SERIES_THIQA_ONLY', status: 'Invalid', remark: `O-series drug ${codeRaw} can only be charged for Thiqa.` });
  }
  if (!isZeroPriced && claimedNet > 500) {
    findings.push({ ruleId: 'DRUG_AMOUNT_MANUAL_REVIEW', status: 'Unknown', remark: `Drug ${codeRaw} amount is above 500. Manual auditor review is required.` });
  }
  if (quantity > 1 && DRUG_MANUAL_QUANTITY_RECEIVER_IDS.has(receiverID)) {
    findings.push({ ruleId: 'DRUG_QUANTITY_MANUAL_REVIEW', status: 'Unknown', remark: `Drug ${codeRaw} quantity is above 1. Manual auditor review is required.` });
  }
  findings = dedupeFindingsByRuleAndSeverity(shared.mergeDrugFindings(findings));
  const finalStatus = shared.getFinalStatusFromFindings(findings);
  const nonValidRemarks = findings.filter(f => f.status !== 'Valid').map(f => f.remark).filter(Boolean);
  return {
    ClaimID: rec.ClaimID || '',
    ActivityID: rec.ActivityID || '',
    ActivityType: activityType || '5',
    CPT: rec.CPT || '',
    DrugCode: codeRaw,
    ClaimedNet: rec.Net || '',
    ClaimedQty: rec.Quantity || '',
    ReferenceNetPrice: selectedPricing.value == null ? '' : String(selectedPricing.value),
    AppliedFactor: '',
    FactoredReference: expectedNet == null ? '' : String(expectedNet),
    PricingRow: drug,
    XmlRow: rec,
    isValid: finalStatus === 'Valid',
    status: finalStatus,
    Remarks: nonValidRemarks.join(' '),
    ComputedRef: expectedNet,
    xmlNetNum: claimedNet,
    PatientShare: rec.PatientShare || '0',
    ClaimGross: rec.ClaimGross || '',
    ClaimNet: rec.ClaimNet || '',
    ReceiverID: receiverID,
    ClaimPayerID: String(rec.PayerID || '').trim().toUpperCase(),
    PayerID: receiverID,
    _matchedFactorRule: null,
    _drugPricingMeta: drug ? {
      drug,
      basis: selectedPricing.basis,
      source: selectedPricing.source,
      pricePerBasis: selectedPricing.value,
      expectedNet,
      breakdown: selectedPricing.breakdown,
      unitQuantitySource: resolvedUnitQuantity.source,
      unitsPerPackage: resolvedUnitQuantity.unitsPerPackage
    } : null,
    _drugExpectedNet: expectedNet,
    _drugRequiredQuantity: unitPackageQuantity,
    _drugUnitQuantitySource: resolvedUnitQuantity.source,
    _drugQuantityResult: findings.find(f => f.ruleId === 'DRUG_QUANTITY')?.status || '',
    _drugPriceResult: priceResult,
    _drugStatus: statusInfo ? statusInfo.value : '',
    _drugFormularyName: formularyInfo.formularyName || '',
    _drugFormularyValue: formularyInfo.valueRaw || '',
    findings: findings.map(f => asMedicalFinding({
      ruleId: f.ruleId,
      status: f.status,
      remark: f.remark,
      claimID: rec.ClaimID,
      activityID: rec.ActivityID,
      code: codeRaw
    }))
  };
}
document.addEventListener('DOMContentLoaded', () => {
  try {
    const runBtn = el('run-button');
    const dlBtn = el('export-invalids-button');
    const dlAllBtn = el('export-all-button');
    if (runBtn) runBtn.addEventListener('click', handleRun);
    if (dlBtn) dlBtn.addEventListener('click', handleDownload);
    if (dlAllBtn) dlAllBtn.addEventListener('click', handleDownloadAll);
    resetUI();
  } catch (error) { console.error('[PRICING] DOMContentLoaded initialization error:', error); }
});
// ----------------- Main run handler -----------------
function normalizeClaimTypeMode(value) {
  const normalized = String(value || '').trim().toUpperCase();
  return normalized === 'MEDICAL' || normalized === 'DENTAL' ? normalized : null;
}

async function loadBundledPricingJson(label, paths) {
  const failures = [];

  for (const path of paths) {
    try {
      const response = await fetch(path, { cache: 'no-store' });
      if (!response.ok) {
        failures.push(`${path}: HTTP ${response.status}`);
        continue;
      }

      const data = await response.json();
      if (!Array.isArray(data)) {
        failures.push(`${path}: response is not a JSON array`);
        continue;
      }
      if (!data.length) {
        failures.push(`${path}: pricing array is empty`);
        continue;
      }

      console.log(`[PRICING] ${label} loaded from ${path}; rows: ${data.length}`);
      return data;
    } catch (error) {
      failures.push(`${path}: ${error?.message || String(error)}`);
    }
  }

  throw new Error(
    `${label} could not be loaded. ` +
    `${failures.join(' | ')}`
  );
}
async function handleRun(options = {}) {
  resetUI();
  try {
    const explicitMode = String(options.claimTypeMode || '').trim().toUpperCase();
    const selectedMode = explicitMode || String(getSelectedClaimTypeMode() || '').trim().toUpperCase();
    const isMedicalMode = selectedMode === 'MEDICAL';

    console.log(`[PRICING] Claim type mode: ${selectedMode || '(missing)'}`);
    if (!['MEDICAL', 'DENTAL'].includes(selectedMode)) {
      throw new Error('Pricing Checker could not determine the selected claim type.');
    }

    let xmlFile =
      options.xmlFile ||
      fileEl('xml-file') ||
      window.unifiedCheckerFiles?.xml;

    let xlsxFile =
      options.xlsxFile ||
      fileEl('xlsx-file') ||
      window.unifiedCheckerFiles?.pricing ||
      null;
    let drugsFile =
      options.drugsFile ||
      fileEl('drugs-file') ||
      window.unifiedCheckerFiles?.drugs ||
      null;

    if (!xmlFile) throw new Error('Please select an XML file.');
    showProgress(5, 'Reading XML');

    // Read the submission first so excluded receivers can leave checker_pricing
    // without loading tariff, factor, clinician, Endo, or drug pricing resources.
    const xmlText = await readFileText(xmlFile);
    const xmlDoc = parseXml(xmlText);
    const headerNode = xmlDoc.querySelector('Header');
    const receiverID = headerNode?.querySelector('ReceiverID')?.textContent.trim() || '';
    const pricingReceiverID = receiverID.toUpperCase();

    console.log(`[PRICING] ReceiverID: ${pricingReceiverID || '(MISSING)'}`);

    // -------------------------------------------------------------------------
    // ADOC 2027 PRICING FRAMEWORK
    // This detects post-01-Jan-2027 ADOC activities and records their scope, but
    // DOES NOT invent a price or override the current tariff engine.
    //
    // DOH INPUT STILL REQUIRED TO FINISH ADOC PRICING:
    //   1. Final ADOC Price List with base price for every class.
    //   2. All adjusters, factors, payer rules, rounding and patient-share rules.
    //   3. Final ADOC Counting Rules, especially same-patient / same-clinician /
    //      same-day same-series highest-price and zero-value secondary handling.
    //   4. Final Claims & Adjudication Rules describing how ADOC replaces or
    //      coexists with CPT/service-level billing in production.
    //
    // The hook is intentionally non-blocking until those sources are supplied.
    // Dental and self-pay remain outside ADOC under Definitions Manual v1.4.
    // -------------------------------------------------------------------------
    if (window.AdocValidationShared) {
      const adocPricingClaims = Array.from(xmlDoc.getElementsByTagName('Claim'))
        .map(claim => ({
          claim,
          framework: window.AdocValidationShared.getPricingFramework(claim, {
            claimTypeMode: selectedMode
          })
        }))
        .filter(entry => entry.framework.active && entry.framework.activities.length > 0);

      window._lastAdocPricingFramework = adocPricingClaims.map(entry => ({
        claimID: textValue(entry.claim, 'ID') || '',
        applicable: entry.framework.applicable,
        activities: entry.framework.activities.map(activity => ({
          id: activity.id,
          code: activity.code,
          type: activity.type,
          net: activity.net
        })),
        pendingDoH: entry.framework.pending
      }));

      if (adocPricingClaims.length) {
        console.info('[PRICING][ADOC] 2027 framework active; price validation pending final DoH price/counting rules.', window._lastAdocPricingFramework);
      }
    }

    if (isPricingExcludedReceiver(pricingReceiverID)) {
      // All other NAS activities remain excluded; the facility's mandatory
      // zero-Net 36415 rule is the sole pricing check performed for NAS.
      const restrictedRows = extractPricingRecords(xmlDoc)
        .map(rec => buildTrueLifeZeroPriceVenipunctureRow(rec, pricingReceiverID))
        .filter(Boolean);
      if (restrictedRows.length) {
        lastResults = restrictedRows;
        lastWorkbook = makeWorkbookFromJson(restrictedRows, 'checker_pricing_results');
        toggleDownload(true);
        showProgress(100, 'MF7003 CPT 36415 checked; other NAS pricing excluded');
        message('NAS pricing skipped except MF7003 CPT 36415 (mandatory Net 0).', 'green');
        return buildResultsTable(restrictedRows);
      }
      console.log(`[PRICING] ReceiverID "${pricingReceiverID}" is excluded from checker_pricing.`);
      lastResults = [];
      lastWorkbook = null;
      toggleDownload(false);
      showProgress(100, 'Pricing Checker not applicable');
      const tableElement = buildResultsTable([]);
      message(`Skipped — NAS (${pricingReceiverID}) is excluded from Pricing Checker.`, 'green');
      return tableElement;
    }

    showProgress(10, 'Loading pricing resources');
    const [dentalPricingRaw, clinicianData, endoPricingRaw, medicalPricingRaw, medicalPricingAdditions] = await Promise.all([
      isMedicalMode
        ? Promise.resolve([])
        : loadBundledPricingJson('Dental pricing data', [
            '../json/dental_pricing.json',
            'json/dental_pricing.json',
            './json/dental_pricing.json'
          ]),
      fetch('../json/clinician_licenses.json', { cache: 'no-store' }).then(r => r.ok ? r.json() : []).catch(() => []),
      fetch('../json/endo_pricing.json', { cache: 'no-store' }).then(r => r.ok ? r.json() : []).catch(() => []),
      isMedicalMode
        ? loadBundledPricingJson('Medical pricing data', [
            '../json/medical_pricing.json',
            'json/medical_pricing.json',
            './json/medical_pricing.json'
          ])
        : Promise.resolve([]),
      isMedicalMode
        ? loadBundledPricingJson('Supplemental medical pricing', [
            '../json/medical_pricing_additions.json',
            'json/medical_pricing_additions.json',
            './json/medical_pricing_additions.json'
          ])
        : Promise.resolve([])
    ]);

    if (!isMedicalMode && (!Array.isArray(dentalPricingRaw) || dentalPricingRaw.length === 0)) {
      throw new Error('Dental pricing data could not be loaded.\nEnsure dental_pricing.json is present in the json/ folder.');
    }
    if (isMedicalMode && (!Array.isArray(medicalPricingRaw) || medicalPricingRaw.length === 0)) {
      throw new Error('Medical pricing data could not be loaded.\nEnsure medical_pricing.json is present in the json/ folder.');
    }
    let xlsxMatcher = null;
    if (xlsxFile) {
      const xlsxObj = await readXlsx(xlsxFile);
      xlsxMatcher = buildPricingMatcher(xlsxObj.rows);
      console.log('[PRICING] Using uploaded XLSX for pricing override');
    }
    // Load drug pricing from Drugs XLSX ("Drugs" sheet), then fallback to bundled resources/Drugs.xlsx
    let drugsMap = null;
    let usingBundledDrugs = false;
    if (drugsFile) {
      const loaded = await loadDrugsMap(drugsFile);
      drugsMap = loaded.map;
      console.log('[PRICING] Drugs map loaded, entries:', drugsMap ? drugsMap.size : 0);
    } else {
      const loaded = await loadBundledDrugsMap();
      drugsMap = loaded.map;
      usingBundledDrugs = !!drugsMap;
      console.log('[PRICING] Bundled drugs map loaded, entries:', drugsMap ? drugsMap.size : 0);
    }
    // Load factor rules from bundled resources/Factors.xlsx (Medical mode only; throws user-facing error if unavailable in medical mode)
    const factorRules = await loadBundledFactorRules(isMedicalMode);
    console.log('[PRICING] Factor rules loaded, count:', factorRules ? factorRules.length : 0);

    showProgress(25, 'Parsing pricing data');
    if (pricingReceiverID !== 'D001' && pricingReceiverID !== 'A001') {
      console.log(`[PRICING] ReceiverID "${pricingReceiverID}" is non-Thiqa/non-Daman — configured pricing rules will determine applicability.`);
    }
    const extracted = extractPricingRecords(xmlDoc);
    // Preserve ADOC event pricing semantics instead of incorrectly applying
    // legacy fee-for-service CPT/mandatory-tariff rules to ADOC-classified
    // claims. Pricing that depends on an absent contract/adjuster remains
    // Unknown, not Invalid or a fabricated Valid result.
    const adocPricingClaimIDs=new Set();
    const adocPricingActivities=new Set();
    const adocLinkedCptActivities=new Set();
    const adocClassLines=new Map();
    const adocPricingClaimNodes=[];
    if (window.AdocValidationShared?.getScopeDecision) {
      for(const claim of Array.from(xmlDoc.getElementsByTagName('Claim'))) {
        const scope=window.AdocValidationShared.getScopeDecision(claim,{
          claimTypeMode:selectedMode
        });
        if(!scope.active || !scope.applicable || !scope.encounterTypeInScope)continue;
        const claimID=textValue(claim,'ID');
        const acts=Array.from(claim.getElementsByTagName('Activity'));
        if(!acts.some(a=>textValue(a,'Type')==='11'))continue;
        // Enhanced (A001) remains fee-for-service for actual CPT
        // reimbursement; ADOC classes are shadow-reporting only. Preserve
        // its normal CPT tariff and Patient Share checks.
        const reimbursedUnderADOC=['D001','D004'].includes(pricingReceiverID) ||
          /\bABM\b/i.test(textValue(claim,'PayerID')||'');
        if(reimbursedUnderADOC)adocPricingClaimIDs.add(claimID);
        adocPricingClaimNodes.push(claim);
        for(const act of acts){
          const type=textValue(act,'Type');
          const key=claimID+'|'+textValue(act,'ID');
          if(type==='11' || (reimbursedUnderADOC && type==='3'))
            adocPricingActivities.add(key);
          if(type==='11')adocClassLines.set(key,act);
        }
      }
    }

    for(const claim of adocPricingClaimNodes){
      const claimID=textValue(claim,'ID');
      for(const act of Array.from(claim.getElementsByTagName('Activity'))){
        if(textValue(act,'Type')!=='3')continue;
        const link=window.AdocPreSubmission?.adocLink?.(act);
        if(link?.claimID && link?.activityID &&
           adocClassLines.has(link.claimID+'|'+link.activityID))
          adocLinkedCptActivities.add(claimID+'|'+textValue(act,'ID'));
      }
    }
    const jsonMatcher = buildJsonPricingMatcher(dentalPricingRaw);
    // Preserve all existing Mandatory Tariff entries; supplements only fill
    // absent code/type combinations, never replace authoritative base prices.
    const completeMedicalPricingRaw = mergeMedicalPricingAdditions(medicalPricingRaw, medicalPricingAdditions);
    const medicalMatcher = buildMedicalPricingMatcher(completeMedicalPricingRaw);
    const knownCptCodeSet = buildKnownCptCodeSet({
      jsonMatcher,
      xlsxMatcher,
      medicalPricingRaw: completeMedicalPricingRaw
    });
    const clinicianSpecialtyMap = new Map();
    const clinicianNameMap = new Map();
    (Array.isArray(clinicianData) ? clinicianData : []).forEach(e => {
      const lic = String(e['Phy Lic'] || '').trim();
      if (!lic) return;
      clinicianSpecialtyMap.set(lic, String(e['Specialty'] || '').trim());
      clinicianNameMap.set(lic, String(e['Clinician Name'] || e['Name'] || '').trim());
    });
    const claimRecordsByID = new Map();
    extracted.forEach(rec => {
      if (!claimRecordsByID.has(rec.ClaimID)) claimRecordsByID.set(rec.ClaimID, []);
      claimRecordsByID.get(rec.ClaimID).push(rec);
    });
    const endoPricingMap = new Map();
    (Array.isArray(endoPricingRaw) ? endoPricingRaw : []).forEach(e => {
      if (e.code) endoPricingMap.set(normalizeCode(e.code), e);
    });

    const medicalShared = window.MedicalValidationShared || null;
    let medicalRules = null;
    const businessFindingsByRowKey = new Map();
    const claimLevelBusinessFindings = new Map();
    if (isMedicalMode) {
      if (!medicalShared) {
        throw new Error('Medical validation shared module is unavailable.');
      }
      medicalRules = await medicalShared.loadMedicalValidationRules();
      if (!medicalRules || typeof medicalRules !== 'object') {
        throw new Error('Unable to load Medical validation rules.');
      }      const historicalIndex = null;
      const contexts = medicalShared.parseMedicalClaimContexts(xmlDoc, {
        requiredEncounterType: '3',
        clinicianSpecialtyMap
      });
      contexts.forEach(ctx => {
        const sharedFindings = medicalShared.mergeFindingsBySeverity(
          medicalShared.validateClaimPayerAndPlan(ctx, medicalRules),
          medicalShared.validateSingleOrderingClinician(ctx),
          medicalShared.validateDuplicateCodeOrdering(ctx, medicalRules),
          medicalShared.validate97SeriesQuantityBands(ctx, medicalRules),
          medicalShared.validateSpecialtyRules(ctx, medicalRules),
          medicalShared.validateFixedQuantityRules(ctx, medicalRules),
          medicalShared.validateCodeCombinationRules(ctx, medicalRules),
          medicalShared.validateActivityCoverageRules(ctx, medicalRules),
          medicalShared.validateDiagnosisRules(ctx, medicalRules),
          medicalShared.validateAuthorizationRules(ctx, medicalRules, { approvalIndex: null }),
          medicalShared.validateDrugRules(ctx, medicalRules, { drugsMap }),
          medicalShared.validateHistoricalFrequencyRules(ctx, medicalRules, { historicalIndex }),
          medicalShared.validateMaternityRules(ctx, medicalRules),
          medicalShared.validateTherapyRules(ctx, medicalRules)
        );
        sharedFindings.forEach(finding => {
          const key = findingKey(finding.claimID || ctx.claimID, finding.activityID || '');
          if (!finding.activityID) {
            if (!claimLevelBusinessFindings.has(ctx.claimID)) claimLevelBusinessFindings.set(ctx.claimID, []);
            claimLevelBusinessFindings.get(ctx.claimID).push(finding);
            return;
          }
          if (!businessFindingsByRowKey.has(key)) businessFindingsByRowKey.set(key, []);
          businessFindingsByRowKey.get(key).push(finding);
        });
      });
    }
    showProgress(50, 'Comparing records');
    const output = extracted.map(rec => {
      const adocKey=String(rec.ClaimID||'')+'|'+String(rec.ActivityID||'');
      if(adocPricingActivities.has(adocKey) &&
          (String(rec.ActivityType)==='11'||String(rec.ActivityType)==='3')) {
        const code=String(rec.CPT||'').trim().toUpperCase();
        const type=String(rec.ActivityType);
        const netRaw=String(rec.Net??'').trim();
        const net=netRaw!==''&&Number.isFinite(Number(netRaw))?Number(netRaw):null;
        const diagnostic=type==='11'&&/^D0[1-7]$/.test(code);
        const isZero=net!==null&&Math.abs(net)<=0.005;
        let status='Unknown',remark='';
        if(diagnostic) {
          status=isZero?'Valid':'Invalid';
          remark=isZero?'':'ADOC '+code+' must have Net 0.';
        } else if(type==='11') {
          remark='ADOC '+code+
            ' pricing cannot be verified without the contracted series multiplier and applicable adjusters.';
        } else if(adocLinkedCptActivities.has(adocKey)) {
          status=isZero?'Valid':'Invalid';
          remark=isZero?'':'Supporting CPT '+code+' linked to an ADOC class must have Net 0.';
        } else {
          // Do not apply legacy FFS tariff prices when ADOC event linkage
          // is absent or the parent belongs to an earlier unavailable claim.
          status='Unknown';
          remark='CPT '+code+' on an ADOC claim requires event-level pricing/linkage review.';
        }
        return {
          ClaimID:rec.ClaimID,ActivityID:rec.ActivityID,
          ActivityType:type,CPT:code,ClaimedNet:rec.Net,
          ClaimedQty:rec.Quantity,ReferenceNetPrice:'',
          AppliedFactor:'',FactoredReference:'',
          PricingContext:'ADOC v2.0 event pricing (FFS tariff not applied)',
          PricingRow:null,XmlRow:rec,
          isValid:status==='Valid',status,Remarks:remark,
          ComputedRef:null,xmlNetNum:net,
          PatientShare:rec.PatientShare||'0',
          ClaimGross:rec.ClaimGross||'',ClaimNet:rec.ClaimNet||'',
          ReceiverID:pricingReceiverID,
          ClaimPayerID:rec.PayerID||'',PayerID:pricingReceiverID,
          _adocPricingRow:true
        };
      }
      // Facility-specific mandatory price overrides must run BEFORE the
      // claim-Net-zero bypass and tariff/payer matching.
      const trueLifeZeroPriceRow = buildTrueLifeZeroPriceVenipunctureRow(rec, pricingReceiverID);
      if (trueLifeZeroPriceRow) return trueLifeZeroPriceRow;

      const remarks = [];
      let status = 'Invalid';
      const facility = rec.FacilityID || '';
      const xmlNet = Number(rec.Net || 0);
      const xmlQty = Number(rec.Quantity || 0);
      const claimNetValue = parseOptionalMoney(rec.ClaimNet);
      const isZeroClaimNet = claimNetValue !== null && moneyEqual(claimNetValue, 0);
      const isDrugActivity = isDrugActivityType(rec.ActivityType);
      const claimRows = claimRecordsByID.get(rec.ClaimID) || [];
      const isConfiguredZeroPricedActivity = isAllowedZeroPricedActivityForPricing(rec, claimRows, {
        receiverID: pricingReceiverID,
        medicalRules
      });
      const claimPayerID = String(rec.PayerID || '').trim().toUpperCase();

      // Claim-level zero-Net bypass: if the submitted Claim.Net is exactly 0,
      // pricing validation considers every activity in that claim Valid. Later
      // medical-business and Patient Share passes also respect this marker so
      // they cannot reclassify the pricing result.
      if (isZeroClaimNet) {
        return {
          ClaimID: rec.ClaimID || '',
          ActivityID: rec.ActivityID || '',
          ActivityType: rec.ActivityType || '',
          CPT: rec.CPT || '',
          ClaimedNet: rec.Net || '',
          ClaimedQty: rec.Quantity || '',
          ReferenceNetPrice: '',
          AppliedFactor: '',
          FactoredReference: '',
          PricingContext: 'Claim Net is 0; pricing validation bypassed.',
          PricingRow: null,
          XmlRow: rec,
          isValid: true,
          status: 'Valid',
          Remarks: '',
          ComputedRef: null,
          xmlNetNum: xmlNet,
          PatientShare: rec.PatientShare || '0',
          ClaimGross: rec.ClaimGross || '',
          ClaimNet: rec.ClaimNet || '',
          ReceiverID: pricingReceiverID,
          ClaimPayerID: claimPayerID,
          PayerID: pricingReceiverID,
          _matchedFactorRule: null,
          _drugPricingMeta: null,
          _drugExpectedNet: null,
          _zeroPricePassesPricing: true,
          _isZeroBilled: xmlNet === 0,
          _requiresMedicalPrice: false,
          _claimNetZeroBypass: true
        };
      }

      if (!isDrugActivity && pricingReceiverID !== 'D001' && pricingReceiverID !== 'A001') {
        if (isMedicalMode && MEDICAL_CONFIGURED_PAYERS.has(pricingReceiverID)) {
          // Configured medical payer — fall through to medical pricing
        } else if (isMedicalMode) {
          // Unconfigured payer in Medical mode
          const missingReceiver = !pricingReceiverID;
          return {
            ClaimID: rec.ClaimID || '',
            ActivityID: rec.ActivityID || '',
            ActivityType: rec.ActivityType || '',
            CPT: rec.CPT || '',
            ClaimedNet: rec.Net || '',
            ClaimedQty: rec.Quantity || '',
              ReferenceNetPrice: '',
            AppliedFactor: '',
            FactoredReference: '',
            PricingContext: missingReceiver
              ? 'Medical pricing reference is unavailable because Header ReceiverID is missing.'
              : `No configured medical pricing reference for receiver ${pricingReceiverID}`,
            PricingRow: null,
            XmlRow: rec,
            isValid: false,
            status: 'Unknown',
            Remarks: missingReceiver
              ? 'Header ReceiverID is missing. Medical factor pricing requires ReceiverID from the submission header.'
              : `No medical pricing factor configuration is available for receiver ${pricingReceiverID}.`,
            ComputedRef: null,
            xmlNetNum: xmlNet,
            PatientShare: rec.PatientShare || '0',
            ClaimGross: rec.ClaimGross || '',
            ClaimNet: rec.ClaimNet || '',
            ReceiverID: pricingReceiverID,
            ClaimPayerID: claimPayerID,
            PayerID: pricingReceiverID,
            _matchedFactorRule: null,
              _pricingReferenceUnavailable: true
          };
        } else {
          return {
            ClaimID: rec.ClaimID || '',
            ActivityID: rec.ActivityID || '',
            CPT: rec.CPT || '',
            ClaimedNet: rec.Net || '',
            ClaimedQty: rec.Quantity || '',
              ReferenceNetPrice: '',
            AppliedFactor: '',
            FactoredReference: '',
            PricingRow: null,
            XmlRow: rec,
            isValid: false,
            status: 'Unknown',
            Remarks: '',
            ComputedRef: null,
            xmlNetNum: xmlNet,
            PatientShare: rec.PatientShare || '0',
            ClaimGross: rec.ClaimGross || '',
            ClaimNet: rec.ClaimNet || '',
            ReceiverID: pricingReceiverID,
            ClaimPayerID: claimPayerID,
            PayerID: pricingReceiverID,
            _matchedFactorRule: null,
          };
        }
      }
      if (isDrugActivity) {
        const drugListSource = usingBundledDrugs ? 'resources/Drugs.xlsx' : 'the uploaded Drugs sheet';
        return analyzeDrugActivity(rec, {
          receiverID: pricingReceiverID,
          drugsMap,
          knownCptCodeSet,
          drugListSource,
          quantityAuditorReceivers: (medicalRules && medicalRules.drugRules && Array.isArray(medicalRules.drugRules.quantityAuditorReceivers))
            ? new Set(medicalRules.drugRules.quantityAuditorReceivers.map(v => String(v || '').trim().toUpperCase()))
            : getDrugShared().DEFAULT_QUANTITY_AUDITOR_RECEIVERS
        });
      }
      if (normalizeCode(rec.CPT) === '2111' && (pricingReceiverID === 'D001' || pricingReceiverID === 'A001')) {
        const insurerLabel = pricingReceiverID === 'D001' ? 'Thiqa' : 'Daman';
        if (xmlNet === 0) {
          status = 'Valid';
          remarks.push(`Code 02111 is correctly priced at 0 for ${insurerLabel}.`);
        } else {
          status = 'Invalid';
          remarks.push(`Code 02111 must always have a net price of 0 for ${insurerLabel}.\nClaimed Net: ${xmlNet}.`);
        }
        return {
          ClaimID: rec.ClaimID || '',
          ActivityID: rec.ActivityID || '',
          CPT: rec.CPT || '',
          ClaimedNet: rec.Net || '',
          ClaimedQty: rec.Quantity || '',
          ReferenceNetPrice: '0',
          AppliedFactor: '',
          FactoredReference: '0',
          PricingRow: null,
          XmlRow: rec,
          isValid: status === 'Valid',
          status,
          Remarks: remarks.map(s => s && !s.endsWith('.') ? s + '.' : s).join(' '),
          ComputedRef: 0,
          xmlNetNum: xmlNet,
          PatientShare: rec.PatientShare || '0',
          ClaimGross: rec.ClaimGross || '',
          ClaimNet: rec.ClaimNet || '',
          ReceiverID: pricingReceiverID,
          ClaimPayerID: claimPayerID,
          PayerID: pricingReceiverID,
          _matchedFactorRule: null,
        };
      }
      let refPrice = '';
      let matchRow = null;
      let pricingContext;
      let isMedicalPricingMatch = false;
      if (!isMedicalMode && xlsxMatcher) {
        const isAlyaharGroup = facility === 'MF5357' || facility === 'MF7231' || facility === 'MF232';
        pricingContext = isAlyaharGroup ? 'Alyahar/Emirates/Al Wagan Thiqa Pricing' : 'Standard Thiqa Pricing';
      } else if (!isMedicalMode && pricingReceiverID === 'A001') {
        const isDamanKhabisiAlyahar = facility === 'MF5020' || facility === 'MF5357';
        pricingContext = isDamanKhabisiAlyahar ? 'Daman – Khabisi/Al Yahar pricing' : 'Daman – Standard pricing';
      } else if (!isMedicalMode) {
        const isThiqaAlyaharGroup = facility === 'MF5357' || facility === 'MF7231' || facility === 'MF232';
        pricingContext = isThiqaAlyaharGroup ? 'Alyahar/Emirates/Al Wagan Thiqa Pricing' : 'Standard Thiqa Pricing';
      }
      // Medical mode: pricingContext will be set after medicalMatch is found below
      if (!isMedicalMode && xlsxMatcher) {
        const xlsxMatch = xlsxMatcher.find(rec.CPT);
        if (xlsxMatch) {
          const isAlyaharGroup = facility === 'MF5357' || facility === 'MF7231' || facility === 'MF232';
          refPrice = isAlyaharGroup ? xlsxMatch._secondaryPrice : xlsxMatch._primaryPrice;
          matchRow = xlsxMatch;
        }
      } else if (!isMedicalMode) {
        // Bundled Dental pricing
        const jsonMatch = jsonMatcher.find(rec.CPT);
        if (jsonMatch) {
          if (pricingReceiverID === 'A001') {
            const isDamanKhabisiAlyahar = facility === 'MF5020' || facility === 'MF5357';
            refPrice = isDamanKhabisiAlyahar ? jsonMatch.daman_khabisi_alyahar : jsonMatch.daman_default;
          } else {
            const isThiqaAlyaharGroup = facility === 'MF5357' || facility === 'MF7231' || facility === 'MF232';
            refPrice = isThiqaAlyaharGroup ? jsonMatch.thiqa_alyahar : jsonMatch.thiqa_other;
          }
          matchRow = jsonMatch;
        }
      } else {
        // Medical mandatory-tariff pricing
        const medicalMatch = medicalMatcher.find(rec.ActivityType, rec.CPT);
        if (medicalMatch) {
          refPrice = medicalMatch.price;
          matchRow = medicalMatch;
          pricingContext = 'Mandatory Tariff Standard Pricing';
          isMedicalPricingMatch = true;
        }
      }
      let drugPricingMeta = null;

      let endoEntry = null;
      let nonEndoUsedEndoPrice = false;
      let nonEndoClinicianSpec = '';
      let clinicianSpec = clinicianSpecialtyMap.get(rec.ClinicianLic || '') || '';
      let endoPricingRate = '';

      if (pricingReceiverID === 'D001') {
        const encounterDate = parseEncounterDate(rec.EncounterDate);
        const isAfterCutoff = encounterDate !== null && encounterDate >= ENDO_PRICING_CUTOFF;
        const isEndo = clinicianSpec === 'Endodontics';

        if (isAfterCutoff) {
          const pricingEntry = endoPricingMap.get(normalizeCode(rec.CPT)) || null;
          if (pricingEntry) {
            const endoRef = Number(pricingEntry.endo_price);
            const gpRef = pricingEntry.gp_price;
            const xmlUnit = xmlQty > 0 ? xmlNet / xmlQty : NaN;

            if (isEndo) {
              endoEntry = pricingEntry;
              refPrice = pricingEntry.endo_price;
              pricingContext = 'Endodontist Pricing';
              endoPricingRate = 'ENDO';
            } else {
              // For D001, applicable Endo codes use the dedicated GP/GD
              // rate after the cutoff regardless of facility, including Khabisi.
              nonEndoClinicianSpec = clinicianSpec || 'General Dentist';
              nonEndoUsedEndoPrice =
                Number.isFinite(endoRef) &&
                (
                  moneyEqual(xmlNet, endoRef) ||
                  moneyEqual(xmlUnit, endoRef) ||
                  moneyEqual(xmlNet * 2, endoRef)
                );

              if (gpRef !== undefined && gpRef !== null && gpRef !== '') {
                endoEntry = pricingEntry;
                refPrice = gpRef;
                pricingContext = 'Endo GD Pricing';
                endoPricingRate = 'GD';
              }
            }
          }
        }
      }
      const match = matchRow;
      let ref = Number(refPrice ?? NaN);
      let effectiveRef = ref;
      let basePricingFactor = 1;
      let modifierPriceFactor = 1;
      let appliedFactor = 1;
      let matchedFactorRule = null;
      if (isMedicalMode && isMedicalPricingMatch) {
        const factorResult = findFactorFromRules(factorRules || [], rec.FacilityID, rec.CPT, pricingReceiverID, rec.PriorAuthorizationID);
        // Override the prior base factor, including 90792's 1.3, only for
        // MF7003 Thiqa encounters on/after the date cutoff.
        const trueLifeThiqaFactor2 = isTrueLifeThiqaFactor2({
          facilityID: rec.FacilityID,
          receiverID: pricingReceiverID,
          encounterDate: rec.EncounterDate
        });
        basePricingFactor = trueLifeThiqaFactor2 ? 2 : factorResult.factor;
        modifierPriceFactor = getCptModifierPriceFactor(rec.CPTModifiers);
        appliedFactor = combinePricingFactors(basePricingFactor, modifierPriceFactor);
        matchedFactorRule = trueLifeThiqaFactor2 ? {
          facility: 'True Life',
          facilityId: 'MF7003',
          serviceType: 'Thiqa factor 2 from 30-Nov-2026',
          matchType: 'Encounter date from 30-Nov-2026',
          factors: { D001: 2 },
          isOverride: true
        } : factorResult.rule;

        if (!Number.isNaN(ref) && ref > 0) {
          effectiveRef = Math.round(ref * appliedFactor * 100) / 100;
        }

        if (matchedFactorRule) {
          pricingContext = `Mandatory Tariff [${matchedFactorRule.serviceType || matchedFactorRule.matchType}; Factor ${basePricingFactor} for ${pricingReceiverID}]`;
        }
        if (modifierPriceFactor !== 1) {
          pricingContext += `${pricingContext ? '; ' : ''}Modifier 50 ×1.5`;
        }
      }
      // Ensure pricingContext has a fallback for Medical mode when no tariff match was found
      if (!pricingContext) {
        pricingContext = isMedicalMode ? 'Mandatory Tariff Pricing' : 'Standard Thiqa Pricing';
      }

      const computedRef = (match || endoEntry) && refPrice !== null && !Number.isNaN(ref) ? effectiveRef : null;
      const hasNegativeClaimedNet = Number.isFinite(xmlNet) && xmlNet < 0;
      if (xmlQty <= 0) remarks.push(xmlQty === 0 ? 'Quantity is 0 (invalid)' : 'Quantity is less than 0 (invalid)');
      const requiresMedicalPrice = isMedicalMode
        ? requiresNonZeroMedicalPrice({
            facilityID: rec.FacilityID,
            receiverID: pricingReceiverID,
            code: rec.CPT,
            rules: medicalRules
          })
        : false;
      const zeroPriceDecision = getZeroPricePricingDecision({
        isMedicalMode,
        isDrugActivity,
        xmlNet,
        requiresMedicalPrice,
        isConfiguredZeroPricedActivity
      });
      const {
        isZeroBilled,
        isZeroPricedDentalActivity,
        mayUseMedicalZeroPrice,
        zeroPricePassesPricing: isZeroPricedActivity
      } = zeroPriceDecision;
      if (shouldAddNoPricingMatchRemark({ match, endoEntry, isZeroPricedActivity })) {
        if (isDrugActivity) {
          status = 'Unknown';
          if (drugsMap) {
            const drugListSource = usingBundledDrugs ? 'resources/Drugs.xlsx' : 'the uploaded Drugs sheet';
            remarks.push(`Drug code ${rec.CPT} was not found in ${drugListSource}.`);
          } else {
            remarks.push('Drug list could not be loaded; pricing status is Unknown for this drug code.');
          }
        } else {
          remarks.push(`No pricing match was found under ${pricingContext}.`);
        }
      }
      if (shouldAddMissingEndoPriceRemark({ endoEntry, refPrice, isZeroPricedActivity })) remarks.push(`Code ${rec.CPT} has no available price under ${pricingContext}.`);
      if (shouldAddInvalidReferenceRemark({ match, endoEntry, refPrice, ref, isZeroPricedActivity })) remarks.push(`The reference price is not a valid number under ${pricingContext}.`);
      const hasValidRef = (match || endoEntry) && refPrice !== null && !Number.isNaN(ref);
      if (hasNegativeClaimedNet) {
        status = 'Invalid';
        remarks.push(buildNegativeClaimedNetRemark({
          claimedNet: xmlNet,
          code: rec.CPT
        }));
      } else if (isZeroPricedDentalActivity) {
        status = 'Valid';
      } else if (isMedicalMode && isZeroBilled && requiresMedicalPrice) {
        status = 'Invalid';
        remarks.push(
          `Code ${rec.CPT} must have a price for Khabisi under Thiqa ` +
          `(should be ${formatMoney(effectiveRef)}).`
        );
      } else if (isConfiguredZeroPricedActivity || mayUseMedicalZeroPrice) {
        status = 'Valid';
      } else if (hasValidRef && effectiveRef === 0) {
        status = 'Unknown';
        remarks.push(`The reference price is 0 under ${pricingContext} (status Unknown).`);
      } else if (hasValidRef && xmlQty > 0) {
        if (isMedicalMode && isMedicalPricingMatch && !nonEndoUsedEndoPrice && isWithinMedicalTariffMaximum(xmlNet, effectiveRef, xmlQty)) {
          status = 'Valid';
        } else if (moneyEqual(xmlNet, effectiveRef)) {
          status = 'Valid';
        } else if (moneyEqual(xmlNet / xmlQty, effectiveRef)) {
          status = 'Valid';
        } else if (moneyEqual(xmlNet * 2, effectiveRef)) {
          status = 'Valid';
        } else if (normalizeCode(rec.CPT) === '42702' && moneyEqual(xmlNet, effectiveRef * 2)) {
          status = 'Valid';
        } else if (nonEndoUsedEndoPrice) {
          remarks.push(`Pricing for ${rec.CPT} is ${effectiveRef} following ${pricingContext}.\nEndo Pricing cannot be used for ${nonEndoClinicianSpec}.`);
        } else if (shouldDeferA001PricingToClaimLevel({
          receiverID: pricingReceiverID,
          xmlNet,
          effectiveRef,
          xmlQty,
          isAllowedZeroPricedActivity: isZeroPricedActivity,
          claimPatientShare: rec.PatientShare
        })) {
          status = 'Valid';
        } else if (pricingReceiverID === 'A001') {
          const copayPct = Math.round((effectiveRef * xmlQty - xmlNet) / (effectiveRef * xmlQty) * 10000) / 100;
          remarks.push(`Copay: ${copayPct}%.`);
        } else {
          remarks.push(buildConcisePriceMismatchRemark({
            claimedNet: xmlNet,
            code: rec.CPT,
            pricingContext,
            expectedNet: isMedicalMode && isMedicalPricingMatch
              ? getMedicalTariffMaximum(effectiveRef, xmlQty)
              : effectiveRef,
            isMaximum: isMedicalMode && isMedicalPricingMatch,
            factoredUnitPrice: isMedicalMode && isMedicalPricingMatch ? effectiveRef : null,
            quantity: isMedicalMode && isMedicalPricingMatch ? xmlQty : null
          }));
        }
      }
      const normalizedCode = normalizeCode(rec.CPT);
      const normalizedClaimPayerID = String(rec.PayerID || '')
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '');
      const isCashClaim =
        pricingReceiverID === 'HAAD' ||
        ['CASH', 'SELF', 'SELFPAY'].includes(normalizedClaimPayerID);
      if (
        (normalizedCode === '87400' || normalizedCode === '87804') &&
        xmlQty !== 2 &&
        !(normalizedCode === '87400' && isCashClaim)
      ) {
        status = 'Invalid';
        remarks.push(`Code ${rec.CPT} must always have quantity 2.`);
      }
      if ((normalizedCode === '82307' || normalizedCode === '82652') && !['A001', 'D001'].includes(pricingReceiverID) && xmlNet !== 0) {
        status = 'Invalid';
        remarks.push(`Code ${rec.CPT} must have net price 0 for payer ${pricingReceiverID || '(missing)'}.`);
      }

      // Insurance rule: non-Thiqa insured claims must submit 92015 at Net 0.
      // HAAD/self-pay is exempt and may carry a price.
      if (
        normalizedCode === '92015' &&
        pricingReceiverID !== 'D001' &&
        !isCashClaim &&
        xmlNet !== 0
      ) {
        status = 'Invalid';
        remarks.push(`Code 92015 must have net price 0 for non-Thiqa insurance payer ${pricingReceiverID || '(missing)'}. Thiqa and HAAD/self-pay may have a price.`);
      }
      if (normalizedCode === '99173' && xmlNet !== 0) {
        status = 'Invalid';
        remarks.push('Code 99173 cannot have price.');
      }

      if (normalizedCode === '36415' && ['A001', 'D001', 'D004', 'A025'].includes(pricingReceiverID) && xmlNet !== 0) {
        status = 'Invalid';
        remarks.push(`Code 36415 must have net price 0 for payer ${pricingReceiverID}.`);
      }

      const normalizedClaimRows = claimRows.map(row => ({
        code: normalizeCode(row.CPT),
        net: Number(row.Net || 0)
      }));
      const claimHasCode = code => normalizedClaimRows.some(row => row.code === code);
      const claimHasPricedCode = code => normalizedClaimRows.some(row => row.code === code && Number(row.net) > 0);
      const claimHasConsultation = normalizedClaimRows.some(row => /^(92|992)/.test(row.code));
      const claimPatientShare = Number(rec.PatientShare || 0);

      if (/^920(?:0[2-9]|1[0-4])$/.test(normalizedCode) && pricingReceiverID !== THIQA_RECEIVER_ID && pricingReceiverID !== 'HAAD' && !(claimPatientShare > 0)) {
        status = 'Invalid';
        remarks.push(`Code ${rec.CPT} requires Patient Share for non-Thiqa insurance.`);
      }
      if ((normalizedCode === '82947' || normalizedCode === '82948') && claimHasCode('82947') && claimHasCode('82948') && !claimHasPricedCode('82947') && !claimHasPricedCode('82948')) {
        status = 'Invalid';
        remarks.push('When 82947 and 82948 are both present, at least one must have a price.');
      } else if (normalizedCode === '82948' && !claimHasCode('82947') && xmlNet === 0) {
        status = 'Invalid';
        remarks.push('Code 82948 must have a price.');
      }
      if ((normalizedCode === '82150' || normalizedCode === '83690') && claimHasCode('82150') && claimHasCode('83690') && claimHasPricedCode('82150') && claimHasPricedCode('83690')) {
        status = 'Invalid';
        remarks.push('When 82150 and 83690 are both present, one of them must have net price 0.');
      }
      if ((normalizedCode === '51-01' || /^(92|992)/.test(normalizedCode)) && claimHasCode('51-01') && claimHasConsultation) {
        const relevantRows = normalizedClaimRows.filter(row => row.code === '51-01' || /^(92|992)/.test(row.code));
        if (relevantRows.length && relevantRows.every(row => Number(row.net) > 0)) {
          status = 'Invalid';
          remarks.push('When 51-01 is coded with E/M, one of the services must have net price 0.');
        }
      }
      return {
        ClaimID: rec.ClaimID || '',
        ActivityID: rec.ActivityID || '',
        CPT: rec.CPT || '',
        ClaimedNet: rec.Net || '',
        ClaimedQty: rec.Quantity || '',
        ReferenceNetPrice: Number.isNaN(ref) ? (refPrice || '') : String(ref),
        AppliedFactor: (isMedicalMode && isMedicalPricingMatch) ? String(appliedFactor) : '',
        FactoredReference: Number.isNaN(effectiveRef) ? '' : String(effectiveRef),
        PricingContext: pricingContext,
        PricingRow: endoEntry || matchRow || null,
        XmlRow: rec,
        isValid: status === 'Valid',
        status,
        Remarks: remarks.map(s => s && !s.endsWith('.') ? s + '.' : s).join(' '),
        ComputedRef: computedRef,
        xmlNetNum: xmlNet,
        PatientShare: rec.PatientShare || '0',
        ClaimGross: rec.ClaimGross || '',
        ClaimNet: rec.ClaimNet || '',
        ReceiverID: pricingReceiverID,
        ClaimPayerID: claimPayerID,
        PayerID: pricingReceiverID,
        _matchedFactorRule: matchedFactorRule,
        _isMedicalPricingMatch: Boolean(isMedicalMode && isMedicalPricingMatch),
        _basePricingFactor: basePricingFactor,
        _modifierPriceFactor: modifierPriceFactor,
        _cptModifiers: Array.isArray(rec.CPTModifiers) ? rec.CPTModifiers.slice() : [],
        _clinicianSpecialty: clinicianSpec,
        _endoPricingRate: endoPricingRate,
        _nonEndoUsedEndoPrice: nonEndoUsedEndoPrice,
        _drugPricingMeta: drugPricingMeta,
        _drugExpectedNet: null,
        _zeroPricePassesPricing: Boolean(isZeroPricedActivity),
        _isZeroBilled: Boolean(isZeroBilled),
        _requiresMedicalPrice: Boolean(requiresMedicalPrice)
      };
    });
    output.forEach(row => {
      if(row._adocPricingRow)return;
      const xmlRow = row.XmlRow || {};
      const clinicianLicense = String(
        row._clinicianLicense ||
        xmlRow.PerformingClinicianLic ||
        xmlRow.ClinicianLic ||
        xmlRow.OrderingClinicianLic ||
        ''
      ).trim();
      row._clinicianLicense = clinicianLicense;
      row._clinicianName = String(row._clinicianName || clinicianNameMap.get(clinicianLicense) || '').trim();
      row._clinicianSpecialty = String(row._clinicianSpecialty || clinicianSpecialtyMap.get(clinicianLicense) || '').trim();

      if (row._claimNetZeroBypass) {
        // Cash-only CPT exclusions remain invalid even if Claim Net is zero.
        // Leave all other zero-Net pricing exemptions unchanged.
        const datedCashOnlyFindings = isMedicalMode && medicalShared && medicalRules
          ? (businessFindingsByRowKey.get(findingKey(row.ClaimID, row.ActivityID)) || [])
              .filter(finding => finding.ruleId === 'MED_ACTIVITY_DEC2026_CASH_ONLY')
          : [];
        if (datedCashOnlyFindings.length) {
          row.findings = medicalShared.mergeFindingsBySeverity(datedCashOnlyFindings);
          medicalShared.applyFinalStatus(row);
        } else {
          row.findings = [];
          row.status = 'Valid';
          row.isValid = true;
          row.Remarks = '';
        }
        return;
      }

      const pricingRemark = String(row.Remarks || '').trim();
      const pricingStatus = String(row.status || '').trim() || 'Invalid';
      row.findings = Array.isArray(row.findings) ? row.findings.slice() : [];
      if (row._drugPricingMeta == null && (pricingStatus !== 'Valid' || pricingRemark)) {
        row.findings.push(asMedicalFinding({
          ruleId: 'PRICING',
          status: pricingStatus,
          remark: pricingRemark || (pricingStatus === 'Unknown' ? 'Pricing result is Unknown.' : 'Pricing result is Invalid.'),
          claimID: row.ClaimID,
          activityID: row.ActivityID,
          code: row.CPT
        }));
      }
      if (isMedicalMode && medicalShared && medicalRules) {
        const rowKey = findingKey(row.ClaimID, row.ActivityID);
        const activityFindings = businessFindingsByRowKey.get(rowKey) || [];
        const claimFindings = claimLevelBusinessFindings.get(row.ClaimID) || [];
        row.findings = medicalShared.mergeFindingsBySeverity(row.findings, activityFindings, claimFindings);
        medicalShared.applyFinalStatus(row);
      } else if (row._drugPricingMeta != null) {
        row.findings = dedupeFindingsByRuleAndSeverity(row.findings);
        row.status = getDrugShared().getFinalStatusFromFindings(row.findings);
        row.isValid = row.status === 'Valid';
        row.Remarks = row.findings.filter(f => f.status !== 'Valid').map(f => f.remark).filter(Boolean).join(' ');
      }
    });
    // Claim-level Patient Share validation
    const claimGroups = new Map();
    output.forEach(r => {
      // Legacy claim-level Patient Share rules cannot calculate ADOC copays.
      // Leave this to the dedicated ADOC patient-share validator.
      if(adocPricingClaimIDs.has(r.ClaimID))return;
      if (!claimGroups.has(r.ClaimID)) claimGroups.set(r.ClaimID, []);
      claimGroups.get(r.ClaimID).push(r);
    });

    for (const [, actRows] of claimGroups) {
      const primaryRow = actRows[0];
      if (primaryRow && primaryRow._claimNetZeroBypass) continue;
      const actualPS = Number(primaryRow.PatientShare || 0);
      const isHaadClaim = pricingReceiverID === 'HAAD';
      const patientShareOptions = {
        receiverID: pricingReceiverID,
        medicalRules,
        isMedicalMode,
        medicalShared
      };
      const requiredPatientShareRows = actRows.filter(row =>
        isPatientShareRequiredForPricingRow(row, patientShareOptions)
      );
      const comparisonPatientShareRows = getPatientShareReferenceRows(
        actRows,
        patientShareOptions
      );
      const requiredPatientShareCodes = getPatientShareCodeLabel(requiredPatientShareRows)
        .replace(/:\s*$/, '');
      const hasRequiredPatientShareCode = requiredPatientShareRows.length > 0;
      const hasPatientShareComparisonCode = comparisonPatientShareRows.length > 0;
      const suppressUnconfiguredCumulativePatientShareError =
        shouldSuppressUnconfiguredCumulativePatientShareError({
          receiverID: pricingReceiverID,
          actualPatientShare: actualPS,
          activityRows: actRows,
          isMedicalMode
        });

      actRows.forEach(row => {
        row._patientShareRequirementSuppressed = suppressUnconfiguredCumulativePatientShareError;
      });

      // Daman Basic/Enhanced apply Laboratory/Radiology Patient Share rules:
      // cumulative Lab/Radiology share <= AED 50 (consultation excluded) and
      // each Lab/Radiology line <= 20% copay. D004 consultation caps remain.
      // This runs before general claim-level arithmetic so failures stay distinct.
      applyDamanPatientShareCapValidation(actRows, patientShareOptions);

      const hasMedicalHighPtShare =
        isMedicalMode &&
        !isHaadClaim &&
        Number.isFinite(actualPS) &&
        actualPS > 100;

      // Medical-only manual-review warning for every non-HAAD receiver.
      if (hasMedicalHighPtShare) {
        const msg = 'PT Share above 100. Manual Review is advised.';
        if (medicalShared && medicalRules) {
          primaryRow.findings = medicalShared.mergeFindingsBySeverity(
            primaryRow.findings,
            [asMedicalFinding({
              ruleId: 'MED_PATIENT_SHARE_ABOVE_100',
              status: 'Unknown',
              remark: msg,
              claimID: primaryRow.ClaimID,
              activityID: primaryRow.ActivityID,
              code: primaryRow.CPT
            })]
          );
          medicalShared.applyFinalStatus(primaryRow);
        } else {
          const sev = { 'Invalid': 3, 'Unknown': 2, 'Valid': 1 };
          if ((sev['Unknown'] || 0) > (sev[primaryRow.status] || 0)) {
            primaryRow.status = 'Unknown';
            primaryRow.isValid = false;
          }
          primaryRow.Remarks = primaryRow.Remarks ? `${primaryRow.Remarks} ${msg}` : msg;
        }
      }

      // HAAD/self-pay claims do not require Patient Share under this rule.
      if (isHaadClaim) continue;

      // A zero Patient Share is invalid only when the claim contains a code
      // that requires it: any 99-series code, or (in Medical mode) a code
      // beginning with 1 through 6. 97-series codes never trigger this rule.
      if (
        actualPS === 0
        && hasRequiredPatientShareCode
        && !suppressUnconfiguredCumulativePatientShareError
      ) {
        const codeText = requiredPatientShareCodes || 'Applicable code';
        const requirementVerb = codeText.startsWith('Code ') ? 'requires' : 'require';
        const msg = `${codeText} ${requirementVerb} Patient Share for non-HAAD claims.`;
        if (isMedicalMode && medicalShared && medicalRules) {
          primaryRow.findings = medicalShared.mergeFindingsBySeverity(
            primaryRow.findings,
            [asMedicalFinding({
              ruleId: 'MED_PATIENT_SHARE_ZERO',
              status: 'Invalid',
              remark: msg,
              claimID: primaryRow.ClaimID,
              activityID: primaryRow.ActivityID,
              code: primaryRow.CPT
            })]
          );
          medicalShared.applyFinalStatus(primaryRow);
        } else {
          primaryRow.status = 'Invalid';
          primaryRow.isValid = false;
          primaryRow.Remarks = primaryRow.Remarks ? `${primaryRow.Remarks} ${msg}` : msg;
        }
        continue;
      }

      // Preserve the existing Thiqa rule: D001 does not require Patient Share
      // and does not use the standard claim-level Patient Share comparison.
      if (pricingReceiverID === 'D001') continue;

      // Compare Patient Share only against activities in the required code
      // families. Excluded 97-series rows do not contribute Net or reference.
      if (!hasMedicalHighPtShare && hasPatientShareComparisonCode) {
        applyClaimLevelPatientShare(actRows, patientShareOptions);
      }

      // A001: also validate whole-claim Gross/Net/Patient Share arithmetic.
      if (pricingReceiverID === 'A001') {
        const summary = calculatePatientShareSummary(actRows, {
          receiverID: pricingReceiverID,
          medicalRules,
          isMedicalMode
        });
        if (summary.claimTotalsConsistent === false) {
          const consistencyMsg = `Claim totals are inconsistent.\nGross: ${summary.claimGross}.\nNet: ${summary.claimNet}.\nPatient Share: ${actualPS}.`;
          if (isMedicalMode && medicalShared && medicalRules) {
            primaryRow.findings = medicalShared.mergeFindingsBySeverity(
              primaryRow.findings,
              [asMedicalFinding({
                ruleId: 'MED_PATIENT_SHARE_CLAIM_TOTALS',
                status: 'Invalid',
                remark: consistencyMsg,
                claimID: primaryRow.ClaimID,
                activityID: primaryRow.ActivityID,
                code: primaryRow.CPT
              })]
            );
            medicalShared.applyFinalStatus(primaryRow);
          } else {
            primaryRow.status = 'Invalid';
            primaryRow.isValid = false;
            primaryRow.Remarks = primaryRow.Remarks ? `${primaryRow.Remarks} ${consistencyMsg}` : consistencyMsg;
          }
        }
      }
    }
    // Run after claim-level adjustments to ensure these codes cannot pass
    // due to zero-Net bypass, missing Drugs.xlsx entries, or other pricing rules.
    output.forEach(row => {
      const finding = getDeactivatedDrugCodeFinding(row.CPT || row.DrugCode);
      if (!finding) return;

      const priorFindings = Array.isArray(row.findings) ? row.findings : [];
      if (!priorFindings.some(item => item.ruleId === finding.ruleId)) {
        priorFindings.push(asMedicalFinding({
          ...finding,
          claimID: row.ClaimID,
          activityID: row.ActivityID,
          code: row.CPT
        }));
      }
      row.findings = priorFindings;
      row.status = 'Invalid';
      row.isValid = false;
      if (!String(row.Remarks || '').includes(finding.remark)) {
        row.Remarks = [String(row.Remarks || '').trim(), finding.remark]
          .filter(Boolean).join(' ');
      }
    });

    const mergedOutput = output;
    lastResults = mergedOutput;
    const tableElement = buildResultsTable(mergedOutput);
    lastWorkbook = makeWorkbookFromJson(mergedOutput, 'checker_pricing_results');
    toggleDownload(mergedOutput.length > 0);
    const validCount = mergedOutput.filter(r => r.isValid).length;
    const totalCount = mergedOutput.length;
    const numericPercent = totalCount ? (validCount / totalCount) * 100 : 0;
    const percentText = totalCount ? numericPercent.toFixed(2) : '0.00';
    const color = numericPercent === 100 ? 'green' : 'orange';
    message(`Completed — ${validCount}/${totalCount} rows correct (${percentText}%)`, color);
    return tableElement;
  } catch (err) {
    showError(err);
    return null;
  }
}
// ----------------- Download -----------------
function handleDownload() {
  if (!lastResults.length) {
    showError(new Error('Nothing to download'));
    return;
  }

  const invalids = lastResults.filter(r => !r.isValid);
  if (!invalids.length) {
    showError(new Error('No invalid rows to export'));
    return;
  }

  try {
    XLSX.writeFile(makeWorkbookFromJson(invalids, 'checker_pricing_invalids'), 'checker_pricing_invalids.xlsx');
  } catch (err) { showError(err); }
}
function handleDownloadAll() {
  if (!lastWorkbook || !lastResults.length) {
    showError(new Error('Nothing to download'));
    return;
  }

  try {
    XLSX.writeFile(lastWorkbook, 'checker_pricing_results.xlsx');
  } catch (err) {
    try {
      XLSX.writeFile(makeWorkbookFromJson(lastResults, 'checker_pricing_results'), 'checker_pricing_results.xlsx');
    } catch (e) { showError(e); }
  }
}
// ----------------- File helpers -----------------
function readFileText(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result || ''));
    fr.onerror = () => reject(fr.error || new Error('Failed to read file'));
    fr.readAsText(file);
  });
}
async function readXlsx(file) {
  const arrayBuffer = await file.arrayBuffer();
  const wb = XLSX.read(arrayBuffer, { type: 'array' });
  const sheetName = wb.SheetNames[0];
  const ws = wb.Sheets[sheetName];
  const rows = XLSX.utils.sheet_to_json(ws, { defval: '' });
  return { rows, sheetName };
}
// Load drug pricing from a Drugs XLSX file (expects a "Drugs" sheet)
async function loadDrugsMap(file) {
  try {
    const arrayBuffer = await file.arrayBuffer();
    const wb = XLSX.read(arrayBuffer, { type: 'array' });
    return buildDrugsMapFromWorkbook(wb, file && file.name ? file.name : 'uploaded Drugs.xlsx');
  } catch (e) {
    console.warn('[PRICING] Failed to load drugs file:', e);
    throw new Error(`Unable to load uploaded Drugs.xlsx: ${e && e.message ? e.message : e}`);
  }
}
async function loadBundledDrugsMap() {
  try {
    // Drugs.xlsx is replaced periodically in GitHub. Never allow the browser
    // or an intermediary cache to keep an older drug price list after a repo update.
    const drugResourceUrl = `../resources/Drugs.xlsx?v=${Date.now()}`;
    const response = await fetch(drugResourceUrl, { cache: 'no-store' });
    if (!response.ok) {
      throw new Error(`Unable to load bundled resources/Drugs.xlsx (HTTP ${response.status}).`);
    }
    const arrayBuffer = await response.arrayBuffer();
    const wb = XLSX.read(arrayBuffer, { type: 'array' });
    return buildDrugsMapFromWorkbook(wb, 'resources/Drugs.xlsx');
  } catch (e) {
    console.warn('[PRICING] Failed to load bundled Drugs.xlsx:', e);
    throw new Error(`Unable to load resources/Drugs.xlsx: ${e && e.message ? e.message : e}`);
  }
}
function buildDrugsMapFromWorkbook(wb, sourceLabel) {
  const parsed = getDrugShared().parseDrugWorkbook(wb, XLSX);
  if (parsed.error) {
    throw new Error(`Unable to load drugs from ${sourceLabel}: ${parsed.error}`);
  }
  return {
    map: parsed.map,
    rows: parsed.rows
  };
}
async function loadBundledFactorRules(isMedicalMode) {
  try {
    const response = await fetch('../resources/Factors.xlsx');
    if (!response.ok) {
      if (isMedicalMode) throw new Error(`Factors.xlsx could not be loaded (HTTP ${response.status}). Medical factor pricing is unavailable.`);
      console.warn('[PRICING] Failed to load Factors.xlsx:', response.status);
      return null;
    }
    const arrayBuffer = await response.arrayBuffer();
    const wb = XLSX.read(arrayBuffer, { type: 'array' });
    return buildFactorRulesFromWorkbook(wb);
  } catch (e) {
    if (isMedicalMode) throw e;
    console.warn('[PRICING] Failed to load bundled Factors.xlsx:', e);
    return null;
  }
}
function buildFactorRulesFromWorkbook(wb) {
  const ws = wb.Sheets[wb.SheetNames[0]];
  if (!ws) return [];
  const rows = XLSX.utils.sheet_to_json(ws, { defval: '' });
  // Discover payer columns by extracting IDs from parentheses in column headers (e.g. "Thiqa (D001)" → D001)
  const payerColumns = [];
  if (rows.length > 0) {
    Object.keys(rows[0]).forEach(colKey => {
      const m = colKey.match(/\(([^)]+)\)/);
      if (m) {
        const payerId = m[1].trim().toUpperCase();
        if (/^[A-Z]\d{3,4}$/.test(payerId)) payerColumns.push({ colKey, payerId });
      }
    });
  }
  const rules = [];
  rows.forEach(row => {
    const facilityId = String(row['Facility ID'] || '').trim();
    const matchType = String(row['Code Match Type'] || '').trim();
    const matchValueRaw = String(row['Code Match Value'] || '').trim();

    if (!facilityId || !matchType || !matchValueRaw) return;

    const facility = String(row['Facility'] || '').trim();
    const serviceType = String(row['Service Type'] || '').trim();
    let matchValues = [];
    if (matchType === 'Exact List') {
      matchValues = matchValueRaw.split(',').map(v => normalizeCode(v.trim())).filter(Boolean);
    } else if (matchType === 'Starts With') {
      // Support values like "8", "97", or "1, 2, 3, 4, 5, or 6"
      matchValues = matchValueRaw.split(/[\s,]+/).map(v => v.replace(/^or$/i, '').trim()).filter(v => /^\d+$/.test(v));
    }

    if (!matchValues.length) return;
    const factors = {};
    payerColumns.forEach(({ colKey, payerId }) => {
      const val = row[colKey];
      if (val !== '' && val !== undefined) {
        const num = Number(val);
        if (!isNaN(num)) factors[payerId] = num;
      }
    });

    rules.push({ facility, facilityId, serviceType, matchType, matchValues, factors });
  });

  return rules;
}

function normalizeMedicalFactorForPayer(factor, payerId) {
  const normPayer = String(payerId || '').trim().toUpperCase();
  const numericFactor = Number(factor);

  if (!Number.isFinite(numericFactor)) return 1;

  // Daman Enhanced (A001) and Daman Basic (D004) use a binary pricing factor:
  // 0 = zero-priced / not chargeable under the factor table
  // 1 = standard tariff price
  // Never allow Thiqa-style 1.3 factors to leak into Daman pricing.
  if (DAMAN_RECEIVER_IDS.has(normPayer)) return numericFactor === 0 ? 0 : 1;

  return numericFactor;
}

function findFactorFromRules(rules, facilityId, code, payerId, priorAuthorizationId = '') {
  const normCode = normalizeCode(code);
  const normFacility = String(facilityId || '').trim().toUpperCase();
  const normPayer = String(payerId || '').trim().toUpperCase();
  const priorAuthorization = String(priorAuthorizationId || '').trim();

  // Al Khabisi Thiqa ECG 93000 uses factor 1.5. Do not extend this
  // exception to other facilities, payers, or unrelated 9-series CPTs.
  if (
    normPayer === THIQA_RECEIVER_ID &&
    normFacility === 'MF5020' &&
    KHABISI_THIQA_FACTOR_15_CODES.has(normCode)
  ) {
    return {
      factor: 1.5,
      rule: {
        facility: 'Khabisi',
        facilityId: 'MF5020',
        serviceType: 'Khabisi ECG factor 1.5 override',
        matchType: 'Exact List',
        matchValues: Array.from(KHABISI_THIQA_FACTOR_15_CODES),
        factors: { D001: 1.5 },
        isOverride: true
      }
    };
  }

  // Al Khabisi 95018 and 93005 need 1.3 under Thiqa, irrespective of the
  // broader Factors.xlsx match. Other payers and facilities retain their rules.
  if (
    normPayer === THIQA_RECEIVER_ID &&
    normFacility === 'MF5020' &&
    KHABISI_THIQA_FACTOR_13_CODES.has(normCode)
  ) {
    return {
      factor: 1.3,
      rule: {
        facility: 'Khabisi',
        facilityId: 'MF5020',
        serviceType: 'Khabisi specific Thiqa factor 1.3 override',
        matchType: 'Exact List',
        matchValues: Array.from(KHABISI_THIQA_FACTOR_13_CODES),
        factors: { D001: 1.3 },
        isOverride: true
      }
    };
  }

  // Khabisi 1.3 overrides are Thiqa-only. Daman (A001/D004) must remain
  // binary factor 0/1 and therefore falls through to its normal factor rules.
  if (
    normPayer === THIQA_RECEIVER_ID &&
    normFacility === 'MF5020' &&
    KHABISI_FACTOR_13_CODES.has(normCode)
  ) {
    return {
      factor: 1.3,
      rule: {
        facility: 'Khabisi',
        facilityId: 'MF5020',
        serviceType: 'Khabisi factor 1.3 override',
        matchType: 'Exact List',
        matchValues: Array.from(KHABISI_FACTOR_13_CODES),
        factors: { D001: 1.3 },
        isOverride: true
      }
    };
  }

  if (
    normPayer === THIQA_RECEIVER_ID &&
    normFacility === 'MF5020' &&
    KHABISI_AUTH_FACTOR_13_CODES.has(normCode)
  ) {
    if (priorAuthorization) {
      return {
        factor: 1.3,
        rule: {
          facility: 'Khabisi',
          facilityId: 'MF5020',
          serviceType: 'Khabisi authorized nutrition factor 1.3 override',
          matchType: 'Exact List + PriorAuthorizationID',
          matchValues: Array.from(KHABISI_AUTH_FACTOR_13_CODES),
          factors: { D001: 1.3 },
          isOverride: true
        }
      };
    }

    return { factor: 1, rule: {
      facility: 'Khabisi',
      facilityId: 'MF5020',
      serviceType: 'Khabisi nutrition without authorization',
      matchType: 'Exact List + PriorAuthorizationID',
      matchValues: Array.from(KHABISI_AUTH_FACTOR_13_CODES),
      factors: { D001: 1 },
      isOverride: true
    } };
  }

  // Explicit medical pricing override:
  // True Life (MF7003), Thiqa (D001), CPT 90792 uses factor 1.3.
  if (normFacility === 'MF7003' && normPayer === 'D001' && normCode === '90792') {
    return {
      factor: 1.3,
      rule: {
        facility: 'True Life',
        facilityId: 'MF7003',
        serviceType: 'CPT 90792 override',
        matchType: 'Exact List',
        matchValues: ['90792'],
        factors: { D001: 1.3 },
        isOverride: true
      }
    };
  }

  if (!rules || !rules.length) return { factor: 1, rule: null };

  const facilityRules = rules.filter(r => r.facilityId.trim().toUpperCase() === normFacility);
  if (!facilityRules.length) return { factor: 1, rule: null };

  let matchedRule = null;
  for (const rule of facilityRules) {
    if (rule.matchType === 'Exact List' && rule.matchValues.includes(normCode)) {
      matchedRule = rule;
      break;
    }
  }

  if (!matchedRule) {
    for (const rule of facilityRules) {
      if (rule.matchType === 'Starts With' && rule.matchValues.some(prefix => normCode.startsWith(prefix))) {
        matchedRule = rule;
        break;
      }
    }
  }

  if (!matchedRule) return { factor: 1, rule: null };

  const factorVal = matchedRule.factors[normPayer];
  if (factorVal === undefined || factorVal === null || isNaN(factorVal)) {
    console.warn(`[PRICING] Factor rule matched (facility=${facilityId}, code=${code}, payer=${payerId}) but factor cell is empty/invalid — defaulting to 1.`);
    return { factor: 1, rule: matchedRule };
  }

  return {
    factor: normalizeMedicalFactorForPayer(factorVal, normPayer),
    rule: matchedRule
  };
}
function getSelectedClaimTypeMode() {
  const claimTypeDental = document.getElementById('claimTypeDental');
  const claimTypeMedical = document.getElementById('claimTypeMedical');
  if (claimTypeMedical && claimTypeMedical.checked) return 'MEDICAL';
  if (claimTypeDental && claimTypeDental.checked) return 'DENTAL';
  return null;
}
// ----------------- XML parsing & extraction -----------------
function parseXml(text) {
  const xmlContent = text.replace(/&(?!(amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-fA-F]+;))/g, 'and');
  const doc = new DOMParser().parseFromString(xmlContent, 'text/xml');
  const pe = doc.getElementsByTagName('parsererror')[0];
  if (pe) throw new Error('Invalid XML: ' + (pe.textContent || 'parse error').trim());
  return doc;
}
function extractPricingRecords(xmlDoc) {
  const records = [];
  const claims = Array.from(xmlDoc.getElementsByTagName('Claim'));
  for (const claim of claims) {
    const claimId = textValue(claim, 'ID') || '';
    const payerId = textValue(claim, 'PayerID') || '';
    const activities = Array.from(claim.getElementsByTagName('Activity'));
    const encounterNode = claim.getElementsByTagName('Encounter')[0];
    const facilityId = textValue(encounterNode, 'FacilityID') || '';
    const encounterDateStr = textValue(encounterNode, 'Start') || textValue(encounterNode, 'Date') || textValue(encounterNode, 'EncounterDate') || '';
    const claimPatientShare = textValue(claim, 'PatientShare').trim() || '0';
    const claimGross = textValue(claim, 'Gross').trim() || '';
    const claimNet = textValue(claim, 'Net').trim() || '';
    for (const act of activities) {
      const activityId = textValue(act, 'ID') || '';
      const cpt = firstNonEmpty([
        textValue(act, 'ActivityCode'),
        textValue(act, 'CPTCode'),
        textValue(act, 'Code')
      ]).trim();

      const net = firstNonEmpty([
        textValue(act, 'Net'),
        textValue(act, 'GrossAmount'),
        textValue(act, 'Price')
      ]).trim();
      const qty = firstNonEmpty([
        textValue(act, 'Quantity'),
        textValue(act, 'Qty')
      ]).trim() || '0';

      const performingClinicianLic = String(textValue(act, 'Clinician') || '').trim();
      const orderingClinicianLic = String(textValue(act, 'OrderingClinician') || '').trim();
      const clinicianLic = firstNonEmpty([
        performingClinicianLic,
        orderingClinicianLic
      ]).trim();
      const cptModifiers = extractCptModifiersFromActivity(act);
      records.push({
        ClaimID: claimId,
        ActivityID: activityId,
        ActivityType: (textValue(act, 'Type') || '').trim(),
        CPT: cpt,
        Net: net,
        Quantity: qty,
        FacilityID: facilityId,
        ClinicianLic: clinicianLic,
        PerformingClinicianLic: performingClinicianLic,
        OrderingClinicianLic: orderingClinicianLic,
        EncounterDate: encounterDateStr,
        PatientShare: claimPatientShare,
        ClaimGross: claimGross,
        ClaimNet: claimNet,
        PayerID: payerId,
        PriorAuthorizationID: String(textValue(act, 'PriorAuthorizationID') || '').trim(),
        CPTModifiers: cptModifiers
      });
    }
  }
  return records;
}

function parseEncounterDate(dateStr) {
  if (!dateStr) return null;
  const datePart = String(dateStr).split(' ')[0];
  const [d, m, y] = datePart.split('/').map(Number);
  if (isNaN(d) || isNaN(m) || isNaN(y)) return null;
  return new Date(y, m - 1, d);
}

const ENDO_PRICING_CUTOFF = new Date(2026, 1, 20);

// True Life (MF7003) Thiqa Medical Mandatory Tariff factor: 2 from
// 30-Nov-2026 (inclusive). Use encounter date, never the upload date.
const TRUE_LIFE_THIQA_FACTOR_CUTOFF = new Date(2026, 10, 30);
function isTrueLifeThiqaFactor2({ facilityID, receiverID, encounterDate } = {}) {
  if (String(facilityID || '').trim().toUpperCase() !== 'MF7003'
      || String(receiverID || '').trim().toUpperCase() !== THIQA_RECEIVER_ID) return false;
  const date = parseEncounterDate(encounterDate);
  return date !== null && !Number.isNaN(date.getTime()) &&
    date >= TRUE_LIFE_THIQA_FACTOR_CUTOFF;
}



// ----------------- Normalization / Matcher -----------------
function normalizeCode(c) {
  return String(c || '').trim().replace(/^0+/, '');
}
function buildPricingMatcher(rows) {
  const index = new Map();

  rows.forEach(r => {
    const code = normalizeCode(r['Code'] || '');
    if (!code) return;

    const keys = Object.keys(r).reduce((map, k) => {
      const norm = k.replace(/\s+/g, ' ').trim().toLowerCase();
      map[norm] = k;
      return map;
    }, {});

    const primaryKey = keys['other facilities'];
    const secondaryKey = keys['alyahar, emirates, al wagan'];
    r._primaryPrice = primaryKey ? Number(String(r[primaryKey]).replace(/[^0-9.\-]/g, '')) : null;
    r._secondaryPrice = secondaryKey ? Number(String(r[secondaryKey]).replace(/[^0-9.\-]/g, '')) : null;

    if (!index.has(code)) index.set(code, []);
    index.get(code).push(r);
  });

  return {
    find(code) {
      const key = normalizeCode(code);
      const arr = index.get(key);
      return arr && arr.length ? arr[0] : null;
    },
    _index: index
  };
}
function buildJsonPricingMatcher(data) {
  const index = new Map();

  (Array.isArray(data) ? data : []).forEach(entry => {
    const code = normalizeCode(entry.code);
    if (code) index.set(code, entry);
  });

  return {
    find(code) {
      return index.get(normalizeCode(code)) || null;
    },
    _index: index
  };
}

function normalizeTariffType(value) {
  return String(value || '').trim().toUpperCase();
}

// Large baseline medical_pricing.json is retained verbatim. Supplemental
// entries are merged only when a matching CPT/tariff type is absent.
function mergeMedicalPricingAdditions(base, additions) {
  const original = Array.isArray(base) ? base : [];
  const result = original.slice();
  const keys = new Set(original.map(entry =>
    normalizeTariffType(entry.type || 'CPT') + '|' + normalizeCode(entry.code)
  ));
  (Array.isArray(additions) ? additions : []).forEach(entry => {
    const code = normalizeCode(entry?.code);
    const price = Number(entry?.price);
    if (!code || !Number.isFinite(price)) return;
    const key = normalizeTariffType(entry.type || 'CPT') + '|' + code;
    if (keys.has(key)) return;
    keys.add(key);
    result.push(entry);
  });
  return result;
}
function buildMedicalPricingMatcher(data) {
  const index = new Map();
  (Array.isArray(data) ? data : []).forEach(entry => {
    const code = normalizeCode(entry.code);
    if (!code) return;
    const type = normalizeTariffType(entry.type || 'CPT');
    const key = `${type}|${code}`;
    if (!index.has(key)) index.set(key, entry);
  });
  return {
    find(activityType, code) {
      const tariffType = ACTIVITY_TYPE_TO_TARIFF_TYPE[String(activityType || '').trim()] || 'CPT';
      const key = `${tariffType}|${normalizeCode(code)}`;
      return index.get(key) || null;
    }
  };
}

function buildKnownCptCodeSet({ jsonMatcher, xlsxMatcher, medicalPricingRaw }) {
  const set = new Set();

  if (xlsxMatcher && xlsxMatcher._index instanceof Map) {
    xlsxMatcher._index.forEach((_, code) => {
      if (code) set.add(code);
    });
  }
  if (jsonMatcher && jsonMatcher._index instanceof Map) {
    jsonMatcher._index.forEach((_, code) => {
      if (code) set.add(code);
    });
  }

  (Array.isArray(medicalPricingRaw) ? medicalPricingRaw : []).forEach(entry => {
    const type = normalizeTariffType(entry.type || 'CPT');
    if (type !== 'CPT') return;
    const code = normalizeCode(entry.code);
    if (code) set.add(code);
  });

  return set;
}
// ----------------- Results table -----------------
function buildResultsTable(rows) {
  if (!rows || !rows.length) {
    const emptyDiv = document.createElement('div');
    emptyDiv.textContent = 'No results';
    return emptyDiv;
  }

  rows.forEach((r, i) => r._originalIndex = i);
  lastResults = rows.slice();

  const table = document.createElement('table');
  table.className = 'table table-striped table-bordered';
  table.style.width = '100%';
  table.style.borderCollapse = 'collapse';
  const thead = document.createElement('thead');
  const tbody = document.createElement('tbody');
  table.appendChild(thead);
  table.appendChild(tbody);
  // Header row
  const headerRow = document.createElement('tr');
  const HEADERS = [
    'Claim ID', 'Activity ID', 'Code', 'Claimed Net', 'Quantity',
    'Reference Net Price', 'Applied Factor', 'Factored Reference', 'Status', 'Remarks', 'Compare'
  ];
  HEADERS.forEach(h => {
    const th = document.createElement('th');
    th.textContent = h;
    th.style.padding = '6px';
    th.style.border = '1px solid #ccc';
    headerRow.appendChild(th);
  });
  thead.appendChild(headerRow);
  // Helper: create a nowrap cell with standard padding/border
  function makeCell(text, wrap) {
    const td = document.createElement('td');
    if (!wrap) td.className = 'nowrap-col';
    td.style.padding = '6px';
    td.style.border = '1px solid #ccc';
    td.textContent = text == null ? '' : String(text);
    return td;
  }

  let prevClaimId = null;
  for (const r of rows) {
    const tr = document.createElement('tr');
    tr.className = getPricingRowClass(r);
    tr.dataset.claimId = r.ClaimID || '';

    const showClaim = r.ClaimID !== prevClaimId;

    // Claim ID
    const claimIdCell = makeCell(showClaim ? (r.ClaimID || '') : '');
    claimIdCell.className = 'nowrap-col claim-id-cell';
    tr.appendChild(claimIdCell);

    // Activity ID
    tr.appendChild(makeCell(r.ActivityID || ''));

    // Code
    tr.appendChild(makeCell(r.CPT || ''));
    // Claimed Net
    tr.appendChild(makeCell(r.ClaimedNet || ''));

    // Quantity
    tr.appendChild(makeCell(r.ClaimedQty || ''));


    // Reference Net Price
    const refText = r._estimatedTotal != null
      ? String(r._estimatedTotal) + ' (estimate)'
      : (r.ReferenceNetPrice || '');
    tr.appendChild(makeCell(refText));

    // Applied Factor
    tr.appendChild(makeCell(r.AppliedFactor || ''));
    // Factored Reference
    tr.appendChild(makeCell(r.FactoredReference || ''));

    // Status
    tr.appendChild(makeCell(r.status || ''));
    // Remarks (wrapping, may contain newlines)
    const remarksCell = document.createElement('td');
    remarksCell.style.padding = '6px';
    remarksCell.style.border = '1px solid #ccc';
    if (r.Remarks) {
      r.Remarks.split('\n').forEach((line, idx) => {
        if (idx > 0) remarksCell.appendChild(document.createElement('br'));
        remarksCell.appendChild(document.createTextNode(line));
      });
    } else {
      remarksCell.textContent = 'OK';
    }
    tr.appendChild(remarksCell);
    // Compare button
    const compareCell = makeCell('');
    if (r.ClaimID) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = 'Compare';
      btn.dataset.pricingIndex = String(r._originalIndex);
      // Use attribute so the handler survives table cloning during Check All
      btn.setAttribute('onclick', `window.showPricingComparison(${r._originalIndex})`);
      compareCell.appendChild(btn);
    }
    tr.appendChild(compareCell);
    tbody.appendChild(tr);
    prevClaimId = r.ClaimID;
  }
  // Hidden placeholder shown by applyFilter when no invalid rows are visible
  const noInvalidsRow = document.createElement('tr');
  noInvalidsRow.className = 'no-invalids-placeholder';
  noInvalidsRow.style.display = 'none';
  const noInvalidsCell = document.createElement('td');
  noInvalidsCell.colSpan = HEADERS.length;
  noInvalidsCell.className = 'text-center';
  noInvalidsCell.textContent = 'No invalid pricing records found.';
  noInvalidsRow.appendChild(noInvalidsCell);
  tbody.appendChild(noInvalidsRow);
  return table;
}

// ----------------- Modal comparison -----------------
// Factor audit helpers used by the comparison modal.
// "Current Factor" is inferred strictly from the submitted activity price:
//   Claimed Net / (Pre-Factor Price * Quantity)
// This intentionally does not add Patient Share, because the purpose of the
// column is to show the factor implied by the price actually submitted.
function roundFactor(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 10000) / 10000 : null;
}

function getComparisonPreFactorUnit(row) {
  if (row && row._drugPricingMeta) {
    // Drug rows display the actual package source used for the payer:
    // Daman Enhanced (A001) => Package Price to Public
    // Daman Basic (D004)    => Package Markup
    // Thiqa (D001)          => Package Markup
    const packagePrice = Number(
      row._drugPricingMeta?.breakdown?.packagePrice
    );
    if (Number.isFinite(packagePrice)) return packagePrice;

    // Backward-compatible fallback for older result objects.
    const legacyPackagePrice = Number(
      row._drugPricingMeta?.breakdown?.packageMarkup
    );
    if (Number.isFinite(legacyPackagePrice)) return legacyPackagePrice;

    const effectiveBase = Number(row._drugPricingMeta.pricePerBasis);
    return Number.isFinite(effectiveBase) ? effectiveBase : null;
  }
  return parseOptionalMoney(row && row.ReferenceNetPrice);
}

function getComparisonExpectedFactor(row) {
  if (!row || row._drugPricingMeta) return null;
  const raw = String(row.AppliedFactor == null ? '' : row.AppliedFactor).trim();
  if (!raw) return null;
  const factor = Number(raw);
  return Number.isFinite(factor) ? factor : null;
}

function getComparisonPostFactorUnit(row) {
  const base = getComparisonPreFactorUnit(row);
  const factor = getComparisonExpectedFactor(row);
  if (!Number.isFinite(base) || !Number.isFinite(factor)) return null;
  return roundMoney(base * factor);
}

function getComparisonAllocatedPatientShare(row) {
  const generic = row && row._patientShareAllocation;
  if (generic && Number.isFinite(Number(generic.allocatedPatientShare))) {
    return Math.max(0, Number(generic.allocatedPatientShare));
  }

  const daman = row && row._damanPatientShareLine;
  if (daman && Number.isFinite(Number(daman.patientShare))) {
    return Math.max(0, Number(daman.patientShare));
  }

  return 0;
}

function getComparisonCurrentFactor(row, includePatientShare = false) {
  const claimed = parseOptionalMoney(row && (row.ClaimedNet ?? (row.XmlRow && row.XmlRow.Net)));
  const base = getComparisonPreFactorUnit(row);
  const qtyRaw = Number(row && (row.ClaimedQty || (row.XmlRow && row.XmlRow.Quantity) || 1));
  const qty = Number.isFinite(qtyRaw) && qtyRaw > 0 ? qtyRaw : 1;
  const preFactorTotal = Number(base) * qty;
  if (!Number.isFinite(claimed) || !Number.isFinite(preFactorTotal) || preFactorTotal === 0) return null;

  const allocatedPatientShare = includePatientShare
    ? getComparisonAllocatedPatientShare(row)
    : 0;
  return roundFactor((claimed + allocatedPatientShare) / preFactorTotal);
}

// Build a modal-only allocation map so the factor toggle never depends solely
// on validation metadata having been attached earlier. Existing validated
// allocations are used first; any remaining claim Patient Share is allocated
// only to positive under-reference activities, up to each activity shortfall.
function buildModalPatientShareAllocationMap(rows, claimPatientShare) {
  const allocationMap = new Map();
  const sourceRows = Array.isArray(rows) ? rows : [];
  const psRaw = Number(claimPatientShare || 0);
  let remaining = Number.isFinite(psRaw) ? Math.max(0, roundMoney(psRaw) || 0) : 0;

  // Preserve explicit allocations produced by the pricing validation rules.
  sourceRows.forEach(row => {
    if (remaining <= 0) {
      allocationMap.set(row, 0);
      return;
    }
    const explicit = getComparisonAllocatedPatientShare(row);
    const claimed = parseOptionalMoney(row && (row.ClaimedNet ?? (row.XmlRow && row.XmlRow.Net)));
    const expected = getComparisonExpectedTotal(row);
    const shortfall = (
      Number.isFinite(claimed) && claimed > 0 &&
      Number.isFinite(expected) && compareMoney(claimed, expected) < 0
    ) ? Math.max(0, roundMoney(expected - claimed) || 0) : 0;
    const usable = Math.min(Math.max(0, Number(explicit) || 0), shortfall, remaining);
    const allocated = roundMoney(usable) || 0;
    allocationMap.set(row, allocated);
    remaining = Math.max(0, roundMoney(remaining - allocated) || 0);
  });

  // Fall back to shortfall-based allocation for rows that did not receive
  // explicit metadata. This is display-only and does not change validation.
  sourceRows.forEach(row => {
    if (remaining <= 0) return;
    if ((allocationMap.get(row) || 0) > 0) return;

    const claimed = parseOptionalMoney(row && (row.ClaimedNet ?? (row.XmlRow && row.XmlRow.Net)));
    const expected = getComparisonExpectedTotal(row);
    if (!Number.isFinite(claimed) || claimed <= 0 || !Number.isFinite(expected)) return;
    if (compareMoney(claimed, expected) >= 0) return;

    const shortfall = Math.max(0, roundMoney(expected - claimed) || 0);
    const allocated = roundMoney(Math.min(shortfall, remaining)) || 0;
    allocationMap.set(row, allocated);
    remaining = Math.max(0, roundMoney(remaining - allocated) || 0);
  });

  sourceRows.forEach(row => {
    if (!allocationMap.has(row)) allocationMap.set(row, 0);
  });

  return allocationMap;
}

function calculateModalCurrentFactor(claimedNet, preFactorUnit, quantity, patientShareAmount = 0) {
  const claimed = Number(claimedNet);
  const base = Number(preFactorUnit);
  const qtyRaw = Number(quantity);
  const qty = Number.isFinite(qtyRaw) && qtyRaw > 0 ? qtyRaw : 1;
  const denominator = base * qty;
  const ps = Number(patientShareAmount || 0);
  if (!Number.isFinite(claimed) || !Number.isFinite(denominator) || denominator === 0) return null;
  return roundFactor((claimed + (Number.isFinite(ps) ? ps : 0)) / denominator);
}
function getComparisonExpectedUnit(row) {
  if (row && row._drugPricingMeta && row._drugPricingMeta.pricePerBasis != null) {
    const drugUnit = Number(row._drugPricingMeta.pricePerBasis);
    return Number.isFinite(drugUnit) ? drugUnit : null;
  }
  const computed = parseOptionalMoney(row && row.ComputedRef);
  if (computed !== null) return computed;
  const factored = parseOptionalMoney(row && row.FactoredReference);
  if (factored !== null) return factored;
  return parseOptionalMoney(row && row.ReferenceNetPrice);
}

function getComparisonExpectedTotal(row) {
  if (row && row._drugExpectedNet != null) {
    const drugExpected = Number(row._drugExpectedNet);
    return Number.isFinite(drugExpected) ? drugExpected : null;
  }
  const unit = getComparisonExpectedUnit(row);
  if (!Number.isFinite(unit)) return null;
  const qtyRaw = Number(row && (row.ClaimedQty || (row.XmlRow && row.XmlRow.Quantity) || 1));
  const qty = Number.isFinite(qtyRaw) && qtyRaw > 0 ? qtyRaw : 1;
  return roundMoney(unit * qty);
}

function getComparisonPricingBasis(row) {
  if (row && row._pricingReferenceUnavailable) {
    const receiver = String(row.ReceiverID || row.PayerID || '').trim().toUpperCase();
    return receiver
      ? `No configured medical pricing reference for receiver ${receiver}`
      : 'Medical pricing reference unavailable';
  }

  if (row && row._drugPricingMeta) {
    const basis = String(row._drugPricingMeta.basis || 'Drug pricing').trim();
    const source = String(row._drugPricingMeta.source || '').trim();
    return source ? `${basis} — ${source}` : basis;
  }

  let basis = String((row && row.PricingContext) || 'Reference pricing').trim();
  if (row && row._endoPricingRate === 'ENDO') basis = 'Endodontist Pricing';
  if (row && row._endoPricingRate === 'GD') basis = 'Endo GD Pricing';

  const adjustments = [];
  const factorRaw = String(row && row.AppliedFactor != null ? row.AppliedFactor : '').trim();
  const factor = factorRaw === '' ? null : Number(factorRaw);
  const modifierPriceFactor = Number(row && row._modifierPriceFactor);
  if (Number.isFinite(factor) && !moneyEqual(factor, 1)) adjustments.push(`combined factor ×${formatMoney(factor)}`);
  if (Number.isFinite(modifierPriceFactor) && moneyEqual(modifierPriceFactor, 1.5)) {
    adjustments.push('Modifier 50 ×1.5');
  }
  return adjustments.length ? `${basis}; ${adjustments.join(', ')}` : basis;
}

function getComparisonPriceResult(row, claimRows) {
  const specialty = String((row && row._clinicianSpecialty) || '').trim();
  const endoRate = String((row && row._endoPricingRate) || '').trim();

  if (row && row._nonEndoUsedEndoPrice) {
    return { correct: false, reason: 'Endodontist price was used by a non-Endodontist.' };
  }
  if (endoRate === 'ENDO' && specialty !== 'Endodontics') {
    return { correct: false, reason: 'Endodontist rate does not match the clinician specialty.' };
  }
  if (endoRate === 'GD' && specialty === 'Endodontics') {
    return { correct: false, reason: 'GD endodontic rate does not match the clinician specialty.' };
  }

  if (row && row._drugPricingMeta) {
    const result = String(row._drugPriceResult || '').trim().toLowerCase();
    if (result === 'valid') return { correct: true, reason: 'Correct' };
    if (result === 'invalid') return { correct: false, reason: 'Incorrect' };
    return { correct: null, reason: 'Unknown' };
  }

  const claimed = parseOptionalMoney(row && (row.ClaimedNet ?? (row.XmlRow && row.XmlRow.Net)));
  const expectedUnit = getComparisonExpectedUnit(row);
  const expectedTotal = getComparisonExpectedTotal(row);
  const qtyRaw = Number(row && (row.ClaimedQty || (row.XmlRow && row.XmlRow.Quantity) || 1));
  const qty = Number.isFinite(qtyRaw) && qtyRaw > 0 ? qtyRaw : 1;
  const code = normalizeCode(row && row.CPT);

  if (Number.isFinite(claimed) && claimed < 0) {
    return { correct: false, reason: 'Claimed Net is negative.' };
  }

  if (!Number.isFinite(claimed) || !Number.isFinite(expectedUnit) || !Number.isFinite(expectedTotal)) {
    return { correct: null, reason: 'Unknown' };
  }

  // A Medical activity that passed the zero-price rule is valid even when the
  // Mandatory Tariff contains a positive reference. The reference remains
  // visible for audit purposes but is not treated as unpaid Patient Share.
  if (moneyEqual(claimed, 0) && row && row._zeroPricePassesPricing === true) {
    return { correct: true, reason: 'Correct zero-priced medical activity.' };
  }

  if (row && row._isMedicalPricingMatch === true && isWithinMedicalTariffMaximum(claimed, expectedUnit, qty)) {
    return { correct: true, reason: 'Within factored Mandatory Tariff maximum' };
  }

  if (
    moneyEqual(claimed, expectedTotal) ||
    moneyEqual(claimed, expectedUnit) ||
    moneyEqual(claimed / qty, expectedUnit) ||
    moneyEqual(claimed * 2, expectedUnit) ||
    (code === '42702' && moneyEqual(claimed, expectedUnit * 2))
  ) {
    return { correct: true, reason: 'Correct' };
  }

  const genericPatientShareAllocation = row && row._patientShareAllocation;
  const comparisonReceiverID = String(row && (row.ReceiverID || row.PayerID) || '').trim().toUpperCase();
  if (
    comparisonReceiverID !== 'D004'
    && genericPatientShareAllocation
    && Number.isFinite(genericPatientShareAllocation.shortfall)
    && genericPatientShareAllocation.shortfall > 0
  ) {
    if (
      genericPatientShareAllocation.claimStatus === 'Valid'
      && genericPatientShareAllocation.fullyCovered
      && moneyEqual(
        genericPatientShareAllocation.resultingPrice,
        genericPatientShareAllocation.expectedNet
      )
    ) {
      return {
        correct: true,
        reason:
          `Correct with Patient Share ` +
          `${formatMoney(genericPatientShareAllocation.allocatedPatientShare)}.`
      };
    }

    if (genericPatientShareAllocation.allocatedPatientShare > 0) {
      return {
        correct: false,
        reason:
          `Patient Share ${formatMoney(genericPatientShareAllocation.allocatedPatientShare)} ` +
          `was applied, but the tariff shortfall is ` +
          `${formatMoney(genericPatientShareAllocation.shortfall)}.`
      };
    }
  }

  const damanPatientShareLine = row && row._damanPatientShareLine;
  if (
    damanPatientShareLine &&
    damanPatientShareLine.evaluable &&
    Number.isFinite(damanPatientShareLine.patientShare) &&
    damanPatientShareLine.patientShare > 0
  ) {
    if (damanPatientShareLine.withinCap === false) {
      if (damanPatientShareLine.type === 'lab-radiology') {
        return {
          correct: false,
          reason:
            `Patient Share contribution ${formatMoney(damanPatientShareLine.patientShare)}; ` +
            `cumulative Laboratory/Radiology Patient Share ` +
            `${formatMoney(damanPatientShareLine.cumulativePatientShare)} exceeds ` +
            `${formatMoney(damanPatientShareLine.maximum)}.`
        };
      }
      return {
        correct: false,
        reason:
          `Patient Share ${formatMoney(damanPatientShareLine.patientShare)} exceeds ` +
          `the maximum of ${formatMoney(damanPatientShareLine.maximum)}.`
      };
    }

    return {
      correct: true,
      reason:
        `Correct with Patient Share ${formatMoney(damanPatientShareLine.patientShare)} ` +
        `(maximum ${formatMoney(damanPatientShareLine.maximum)}).`
    };
  }

  const positiveReferenceRows = (claimRows || []).filter(candidate => {
    if (candidate && candidate._zeroPricePassesPricing === true) return false;
    const total = getComparisonExpectedTotal(candidate);
    return Number.isFinite(total) && total > 0;
  });
  const patientShare = Number(row && row.PatientShare || 0);
  if (positiveReferenceRows.length === 1 && patientShare > 0 && moneyEqual(claimed + patientShare, expectedTotal)) {
    return { correct: true, reason: 'Correct with Patient Share' };
  }

  const pricingBasis = getComparisonPricingBasis(row);
  return {
    correct: false,
    reason: row && row._isMedicalPricingMatch === true
      ? `Claimed ${formatMoney(claimed)} exceeds the factored Mandatory Tariff maximum ${formatMoney(expectedTotal)} under ${pricingBasis}.`
      : `Claimed ${formatMoney(claimed)} does not match expected ${formatMoney(expectedTotal)} under ${pricingBasis}.`
  };
}

function getComparisonClinicianResult(row) {
  const license = String((row && row._clinicianLicense) || '').trim();
  const name = String((row && row._clinicianName) || '').trim();
  const specialty = String((row && row._clinicianSpecialty) || '').trim();
  const resolved = Boolean(license && (name || specialty));
  return { license, name, specialty, resolved };
}

function comparisonCellClass(value) {
  if (value === true) return 'pricing-compare-good';
  if (value === false) return 'pricing-compare-bad';
  return 'pricing-compare-neutral';
}

function showComparisonModal(index) {
  const selectedRow = lastResults[index];
  if (!selectedRow) {
    alert('Row not found');
    return;
  }

  const claimRows = lastResults.filter(row => String(row.ClaimID || '') === String(selectedRow.ClaimID || ''));
  const rows = claimRows.length ? claimRows : [selectedRow];
  const patientShareDetails = rows
    .map(row => row && row._patientShareComparison)
    .find(details => details && typeof details === 'object') || null;
  const damanPatientShareCaps = rows
    .map(row => row && row._damanPatientShareCaps)
    .find(details => details && typeof details === 'object') || null;
  const referenceRows = rows.filter(row => Number.isFinite(getComparisonExpectedTotal(row)));
  const hasConfiguredReference = !!patientShareDetails || referenceRows.length > 0;
  const referenceUnavailableReceiver = String(
    rows.find(row => row && row._pricingReferenceUnavailable)?.ReceiverID || ''
  ).trim().toUpperCase();

  const totalNet = patientShareDetails
    ? Number(patientShareDetails.totalClaimedNet || 0)
    : (roundMoney(rows.reduce((sum, row) => sum + Number(row.xmlNetNum ?? row.ClaimedNet ?? 0), 0)) || 0);
  const patientShare = patientShareDetails
    ? Number(patientShareDetails.patientShare || 0)
    : Number(rows[0] && rows[0].PatientShare || 0);
  const modalPatientShareAllocation = buildModalPatientShareAllocationMap(rows, patientShare);
  const totalReference = patientShareDetails
    ? Number(patientShareDetails.totalReference || 0)
    : hasConfiguredReference
      ? (roundMoney(referenceRows.reduce((sum, row) => {
          const expected = getComparisonExpectedTotal(row);
          return sum + (Number.isFinite(expected) ? expected : 0);
        }, 0)) || 0)
      : null;
  const combinedTotal = patientShareDetails
    ? Number(patientShareDetails.combinedTotal || 0)
    : (roundMoney(totalNet + patientShare) || 0);
  const claimComparison = hasConfiguredReference
    ? compareMoney(combinedTotal, totalReference)
    : null;
  const claimResultText = patientShareDetails
    ? String(patientShareDetails.result || 'Unknown')
    : !hasConfiguredReference
      ? 'Not evaluated'
      : (claimComparison === null ? 'Unknown' : claimComparison === 0 ? 'Matches' : claimComparison < 0 ? 'Below reference' : 'Above reference');
  const claimResultClass = comparisonCellClass(claimComparison === null ? null : claimComparison === 0);
  const claimExplanation = patientShareDetails
    ? String(patientShareDetails.explanation || '')
    : !hasConfiguredReference
      ? (
          referenceUnavailableReceiver
            ? `Claim-level tariff comparison was not performed because receiver ${referenceUnavailableReceiver} has no configured medical pricing factor or reference.`
            : 'Claim-level tariff comparison was not performed because no configured medical pricing reference is available.'
        )
      : (
        claimComparison === null
          ? 'The claim-level comparison could not be calculated.'
          : claimComparison === 0
            ? `Total Net ${formatMoney(totalNet)} + Patient Share ${formatMoney(patientShare)} matches the total reference of ${formatMoney(totalReference)}.`
            : claimComparison < 0
              ? `Total Net ${formatMoney(totalNet)} + Patient Share ${formatMoney(patientShare)} = ${formatMoney(combinedTotal)}, which is below the total reference of ${formatMoney(totalReference)}.`
              : `Total Net ${formatMoney(totalNet)} + Patient Share ${formatMoney(patientShare)} = ${formatMoney(combinedTotal)}, which exceeds the total reference of ${formatMoney(totalReference)}.`
      );
  const patientShareCodeText = patientShareDetails && Array.isArray(patientShareDetails.codes) && patientShareDetails.codes.length
    ? patientShareDetails.codes.join(', ')
    : '';

  const damanPatientShareCapsHtml = (() => {
    if (!damanPatientShareCaps) return '';

    const consultationRows = Array.isArray(damanPatientShareCaps.consultations)
      ? damanPatientShareCaps.consultations
      : [];
    const labRows = Array.isArray(damanPatientShareCaps.laboratoryRadiology)
      ? damanPatientShareCaps.laboratoryRadiology
      : [];
    if (!consultationRows.length && !labRows.length) return '';

    const formatCapResult = detail => {
      if (detail.negativeNet) {
        return {
          className: 'pricing-compare-bad',
          text: 'Not evaluated — Claimed Net is negative'
        };
      }
      if (detail.zeroPriced) {
        return {
          className: 'pricing-compare-good',
          text: 'Zero-priced; no Patient Share inferred'
        };
      }
      if (!detail.evaluable) {
        return {
          className: 'pricing-compare-neutral',
          text: 'Could not calculate'
        };
      }
      return detail.withinCap
        ? { className: 'pricing-compare-good', text: 'Within maximum' }
        : { className: 'pricing-compare-bad', text: 'Exceeds maximum' };
    };

    const consultationHtml = consultationRows.map(detail => {
      const result = formatCapResult(detail);
      return `
        <tr>
          <td>Consultation</td>
          <td>${escapeHtml(String(detail.code || ''))}<small>${escapeHtml(String(detail.activityID || ''))}</small></td>
          <td>${escapeHtml(Number.isFinite(detail.claimedNet) ? formatMoney(detail.claimedNet) : 'N/A')}</td>
          <td>${escapeHtml(Number.isFinite(detail.expectedNet) ? formatMoney(detail.expectedNet) : 'N/A')}</td>
          <td>${escapeHtml(Number.isFinite(detail.patientShare) ? formatMoney(detail.patientShare) : 'N/A')}</td>
          <td>${escapeHtml(
            detail.maximum !== null &&
            detail.maximum !== undefined &&
            String(detail.maximum).trim() !== '' &&
            Number.isFinite(Number(detail.maximum))
              ? formatMoney(detail.maximum)
              : 'N/A'
          )}</td>
          <td class="${result.className}">${escapeHtml(result.text)}</td>
        </tr>`;
    }).join('');

    const labHtml = labRows.map(detail => {
      const result = formatCapResult(detail);
      return `
        <tr>
          <td>Laboratory/Radiology</td>
          <td>${escapeHtml(String(detail.code || ''))}<small>${escapeHtml(String(detail.activityID || ''))}</small></td>
          <td>${escapeHtml(Number.isFinite(detail.claimedNet) ? formatMoney(detail.claimedNet) : 'N/A')}</td>
          <td>${escapeHtml(Number.isFinite(detail.expectedNet) ? formatMoney(detail.expectedNet) : 'N/A')}</td>
          <td>${escapeHtml(Number.isFinite(detail.patientShare) ? formatMoney(detail.patientShare) : 'N/A')}</td>
          <td>Cumulative ${escapeHtml(formatMoney(damanPatientShareCaps.laboratoryRadiologyMaximum))}</td>
          <td class="${result.className}">${escapeHtml(result.text)}</td>
        </tr>`;
    }).join('');

    const labSummaryHtml = labRows.length
      ? `
        <tr>
          <th colspan="4">Laboratory/Radiology cumulative Patient Share</th>
          <th>${escapeHtml(formatMoney(damanPatientShareCaps.laboratoryRadiologyPatientShare))}</th>
          <th>${escapeHtml(formatMoney(damanPatientShareCaps.laboratoryRadiologyMaximum))}</th>
          <th class="${damanPatientShareCaps.laboratoryRadiologyWithinCap ? 'pricing-compare-good' : 'pricing-compare-bad'}">
            ${damanPatientShareCaps.laboratoryRadiologyWithinCap ? 'Within maximum' : 'Exceeds maximum'}
          </th>
        </tr>`
      : '';

    return `
      <h4>Daman Patient Share Maximums</h4>
      <div class="pricing-compare-explanation">
        <strong>Actual claim Patient Share:</strong>
        ${escapeHtml(formatMoney(damanPatientShareCaps.actualClaimPatientShare || 0))}.
        Zero-priced activities do not generate inferred Patient Share.
      </div>
      <table class="pricing-compare-table">
        <thead>
          <tr>
            <th>Category</th>
            <th>Code</th>
            <th>Claimed Net</th>
            <th>Expected Net</th>
            <th>Applied Patient Share</th>
            <th>Maximum</th>
            <th>Result</th>
          </tr>
        </thead>
        <tbody>
          ${consultationHtml}
          ${labHtml}
          ${labSummaryHtml}
        </tbody>
      </table>`;
  })();

  const activityRowsHtml = rows.map(row => {
    const expectedUnit = getComparisonExpectedUnit(row);
    const expectedTotal = getComparisonExpectedTotal(row);
    const preFactorUnit = getComparisonPreFactorUnit(row);
    const expectedFactor = getComparisonExpectedFactor(row);
    const postFactorUnit = getComparisonPostFactorUnit(row);
    const claimedNetForFactor = parseOptionalMoney(row && (row.ClaimedNet ?? (row.XmlRow && row.XmlRow.Net)));
    const qtyForFactorRaw = Number(row && (row.ClaimedQty || (row.XmlRow && row.XmlRow.Quantity) || 1));
    const qtyForFactor = Number.isFinite(qtyForFactorRaw) && qtyForFactorRaw > 0 ? qtyForFactorRaw : 1;
    const allocatedPatientShare = Number(modalPatientShareAllocation.get(row) || 0);
    const currentFactor = calculateModalCurrentFactor(claimedNetForFactor, preFactorUnit, qtyForFactor, 0);
    const currentFactorWithPatientShare = calculateModalCurrentFactor(
      claimedNetForFactor,
      preFactorUnit,
      qtyForFactor,
      allocatedPatientShare
    );
    const priceResult = getComparisonPriceResult(row, rows);
    const clinician = getComparisonClinicianResult(row);
    const priceClass = comparisonCellClass(priceResult.correct);
    const clinicianClass = comparisonCellClass(clinician.resolved);
    const basisClass = comparisonCellClass(priceResult.correct);
    const qty = String(row.ClaimedQty || (row.XmlRow && row.XmlRow.Quantity) || '');
    const expectedDisplay = Number.isFinite(expectedTotal)
      ? `${formatMoney(expectedTotal)}${Number.isFinite(expectedUnit) && !moneyEqual(expectedUnit, expectedTotal) ? `<small>unit ${escapeHtml(formatMoney(expectedUnit))}</small>` : ''}`
      : 'N/A';
    const factorClass = Number.isFinite(expectedFactor) && Number.isFinite(currentFactor)
      ? comparisonCellClass(moneyEqual(expectedFactor, currentFactor))
      : 'pricing-compare-neutral';

    return `
      <tr>
        <td>${escapeHtml(String(row.CPT || ''))}<small>${escapeHtml(String(row.ActivityID || ''))}</small></td>
        <td class="${priceClass}">${escapeHtml(parseOptionalMoney(row.ClaimedNet) === null ? 'N/A' : formatMoney(row.ClaimedNet))}</td>
        <td>${escapeHtml(qty)}</td>
        <td class="${basisClass}">${escapeHtml(Number.isFinite(preFactorUnit) ? formatMoney(preFactorUnit) : 'N/A')}</td>
        <td class="${factorClass}">${escapeHtml(Number.isFinite(expectedFactor) ? formatMoney(expectedFactor) : 'N/A')}</td>
        <td class="${basisClass}">${escapeHtml(Number.isFinite(postFactorUnit) ? formatMoney(postFactorUnit) : 'N/A')}</td>
        <td class="${factorClass} pricing-current-factor"
            data-claimed-net="${escapeHtml(Number.isFinite(claimedNetForFactor) ? String(claimedNetForFactor) : '')}"
            data-pre-factor-unit="${escapeHtml(Number.isFinite(preFactorUnit) ? String(preFactorUnit) : '')}"
            data-quantity="${escapeHtml(String(qtyForFactor))}"
            data-expected-factor="${escapeHtml(Number.isFinite(expectedFactor) ? String(expectedFactor) : '')}"
            data-allocated-patient-share="${escapeHtml(String(allocatedPatientShare))}">${escapeHtml(Number.isFinite(currentFactor) ? formatMoney(currentFactor) : 'N/A')}</td>
        <td class="pricing-patient-share-used" data-allocated-patient-share="${escapeHtml(String(allocatedPatientShare))}">0</td>
        <td class="${basisClass}">${expectedDisplay}</td>
        <td class="${basisClass}">${escapeHtml(getComparisonPricingBasis(row))}</td>
        <td class="${priceClass}">${escapeHtml(priceResult.reason)}</td>
        <td class="${clinicianClass}">${escapeHtml(clinician.name || '(not found)')}</td>
        <td class="${clinicianClass}">${escapeHtml(clinician.license || '(missing)')}</td>
        <td class="${clinicianClass}">${escapeHtml(clinician.specialty || '(not found)')}</td>
      </tr>`;
  }).join('');

  const modalHtml = `
    <style>
      #comparisonModal .modal-content {
        width: min(1500px, 97vw);
        max-height: 92vh;
        overflow-y: auto;
        overflow-x: hidden;
        padding: 18px;
      }
      #comparisonModal .pricing-compare-summary,
      #comparisonModal .pricing-compare-table {
        width: 100%;
        border-collapse: collapse;
        table-layout: fixed;
        margin-bottom: 14px;
        font-size: 12px;
      }
      #comparisonModal th,
      #comparisonModal td {
        border: 1px solid #cfd4da;
        padding: 7px;
        vertical-align: top;
        overflow-wrap: anywhere;
        word-break: break-word;
      }
      #comparisonModal th { background: #f3f4f6; text-align: left; }
      #comparisonModal .pricing-compare-good { background: #d1e7dd; color: #0f5132; }
      #comparisonModal .pricing-compare-bad { background: #f8d7da; color: #842029; }
      #comparisonModal .pricing-compare-neutral { background: #fff3cd; color: #664d03; }
      #comparisonModal small { display: block; margin-top: 2px; opacity: .75; }
      #comparisonModal .pricing-factor-controls {
        margin: 12px 0;
        padding: 10px 12px;
        border: 1px solid #ced4da;
        border-radius: 6px;
        background: #f8f9fa;
      }
      #comparisonModal .pricing-factor-controls label {
        display: flex;
        align-items: center;
        gap: 8px;
        font-weight: 600;
        margin: 0;
      }
      #comparisonModal .pricing-factor-controls small {
        display: block;
        margin-top: 4px;
        color: #666;
      }
      #comparisonModal .pricing-compare-explanation {
        border: 1px solid #cfd4da;
        background: #f8f9fa;
        padding: 10px;
        margin: -2px 0 14px;
        font-size: 12px;
        line-height: 1.45;
      }
      #comparisonModal .pricing-compare-table { min-width: 1500px; }
      #comparisonModal .pricing-compare-table th:nth-child(1) { width: 7%; }
      #comparisonModal .pricing-compare-table th:nth-child(2) { width: 7%; }
      #comparisonModal .pricing-compare-table th:nth-child(3) { width: 4%; }
      #comparisonModal .pricing-compare-table th:nth-child(4) { width: 8%; }
      #comparisonModal .pricing-compare-table th:nth-child(5) { width: 7%; }
      #comparisonModal .pricing-compare-table th:nth-child(6) { width: 8%; }
      #comparisonModal .pricing-compare-table th:nth-child(7) { width: 7%; }
      #comparisonModal .pricing-compare-table th:nth-child(8) { width: 8%; }
      #comparisonModal .pricing-compare-table th:nth-child(9) { width: 13%; }
      #comparisonModal .pricing-compare-table th:nth-child(10) { width: 10%; }
      #comparisonModal .pricing-compare-table th:nth-child(11) { width: 9%; }
      #comparisonModal .pricing-compare-table th:nth-child(12) { width: 7%; }
      #comparisonModal .pricing-compare-table th:nth-child(13) { width: 10%; }
      @media (max-width: 900px) {
        #comparisonModal .pricing-compare-table { font-size: 11px; }
        #comparisonModal th, #comparisonModal td { padding: 5px; }
      }
    </style>
    <div class="modal-content">
      <button type="button" class="close" onclick="window.closePricingComparison()">×</button>
      <h3>Price Comparison — ${escapeHtml(String(selectedRow.ClaimID || ''))}</h3>
      <table class="pricing-compare-summary">
        <thead>
          <tr><th>Total Net</th><th>Patient Share</th><th>Net + Patient Share</th><th>Total Reference</th><th>Claim Result</th></tr>
        </thead>
        <tbody>
          <tr>
            <td>${escapeHtml(formatMoney(totalNet))}</td>
            <td>${escapeHtml(formatMoney(patientShare))}</td>
            <td class="${claimResultClass}">${escapeHtml(formatMoney(combinedTotal))}</td>
            <td class="${claimResultClass}">${escapeHtml(Number.isFinite(totalReference) ? formatMoney(totalReference) : 'N/A')}</td>
            <td class="${claimResultClass}">${escapeHtml(claimResultText)}</td>
          </tr>
        </tbody>
      </table>
      <div class="pricing-compare-explanation">
        <strong>Claim comparison:</strong> ${escapeHtml(claimExplanation)}
        ${patientShareCodeText ? `<small>Patient Share comparison codes: ${escapeHtml(patientShareCodeText)}</small>` : ''}
      </div>
      ${damanPatientShareCapsHtml}
      <div class="pricing-factor-controls">
        <label>
          <input type="checkbox" id="pricingIncludePatientShareFactor" checked>
          Include Patient Share in Current Factor calculation
        </label>
        <strong id="pricingFactorModeLabel">Patient Share included by default.</strong>
        <small>When enabled, the modal allocates claim Patient Share to positive under-reference activities up to their shortfalls, then recalculates Current Factor live.</small>
      </div>
      <table class="pricing-compare-table">
        <thead>
          <tr>
            <th>Code</th>
            <th>Claimed Net</th>
            <th>Qty</th>
            <th>Pre-Factor Price</th>
            <th>Expected Factor</th>
            <th>Post-Factor Price</th>
            <th id="pricingCurrentFactorHeader">Current Factor (+ PT Share)</th>
            <th>PT Share Used</th>
            <th>Expected Net</th>
            <th>Pricing Basis</th>
            <th>Price Result</th>
            <th>Clinician Name</th>
            <th>License</th>
            <th>Specialty</th>
          </tr>
        </thead>
        <tbody>${activityRowsHtml}</tbody>
      </table>
      <div class="pricing-compare-explanation">
        <strong>Factor audit:</strong>
        Post-Factor Price = Pre-Factor Price × Expected Factor.
        Current Factor = (Claimed Net + optional allocated Patient Share) ÷ (Pre-Factor Price × Quantity).
        Use the checkbox above to include or exclude Patient Share without reopening the modal.
      </div>
      <button type="button" onclick="window.closePricingComparison()">Close</button>
    </div>`;

  closeComparisonModal();
  const modal = document.createElement('div');
  modal.id = 'comparisonModal';
  modal.className = 'modal';
  modal.innerHTML = modalHtml;
  modal.addEventListener('click', event => {
    if (event.target === modal) closeComparisonModal();
  });
  document.body.appendChild(modal);

  const refreshModalCurrentFactors = () => {
    const checkbox = modal.querySelector('#pricingIncludePatientShareFactor');
    const includePatientShare = Boolean(checkbox && checkbox.checked);
    const header = modal.querySelector('#pricingCurrentFactorHeader');
    const modeLabel = modal.querySelector('#pricingFactorModeLabel');
    let totalPatientShareUsed = 0;
    let changedFactorCount = 0;

    modal.querySelectorAll('.pricing-current-factor').forEach(cell => {
      const claimed = Number(cell.getAttribute('data-claimed-net'));
      const base = Number(cell.getAttribute('data-pre-factor-unit'));
      const qty = Number(cell.getAttribute('data-quantity'));
      const expectedFactorRaw = cell.getAttribute('data-expected-factor');
      const expectedFactorValue = expectedFactorRaw !== null && expectedFactorRaw !== ''
        ? Number(expectedFactorRaw)
        : null;
      const allocated = Number(cell.getAttribute('data-allocated-patient-share') || 0);
      const psUsed = includePatientShare && Number.isFinite(allocated) ? Math.max(0, allocated) : 0;
      const factor = calculateModalCurrentFactor(claimed, base, qty, psUsed);
      const factorWithout = calculateModalCurrentFactor(claimed, base, qty, 0);

      totalPatientShareUsed += psUsed;
      if (Number.isFinite(factor) && Number.isFinite(factorWithout) && factor !== factorWithout) {
        changedFactorCount += 1;
      }

      cell.textContent = Number.isFinite(factor) ? formatMoney(factor) : 'N/A';
      cell.title = includePatientShare
        ? `Current Factor includes Patient Share ${formatMoney(psUsed)}.`
        : 'Current Factor excludes Patient Share.';

      cell.classList.remove('pricing-compare-good', 'pricing-compare-bad', 'pricing-compare-neutral');
      if (Number.isFinite(factor) && Number.isFinite(expectedFactorValue)) {
        cell.classList.add(Math.abs(factor - expectedFactorValue) <= 0.0001
          ? 'pricing-compare-good'
          : 'pricing-compare-bad');
      } else {
        cell.classList.add('pricing-compare-neutral');
      }
    });

    modal.querySelectorAll('.pricing-patient-share-used').forEach(cell => {
      const allocated = Number(cell.getAttribute('data-allocated-patient-share') || 0);
      const used = includePatientShare && Number.isFinite(allocated) ? Math.max(0, allocated) : 0;
      cell.textContent = formatMoney(used);
      cell.classList.remove('pricing-compare-good', 'pricing-compare-neutral');
      cell.classList.add(used > 0 ? 'pricing-compare-good' : 'pricing-compare-neutral');
    });

    if (header) {
      header.textContent = includePatientShare
        ? 'Current Factor (+ PT Share)'
        : 'Current Factor';
    }
    if (modeLabel) {
      modeLabel.textContent = includePatientShare
        ? (totalPatientShareUsed > 0
            ? `Patient Share included: ${formatMoney(roundMoney(totalPatientShareUsed) || 0)} allocated across ${changedFactorCount} factor row(s).`
            : 'Patient Share enabled, but none is allocatable to the displayed pricing rows.')
        : 'Patient Share excluded.';
    }
  };

  modal.addEventListener('change', event => {
    if (event.target && event.target.id === 'pricingIncludePatientShareFactor') {
      refreshModalCurrentFactors();
    }
  });
  refreshModalCurrentFactors();

  modal.style.display = 'flex';
}

function closeComparisonModal() {
  const modal = el('comparisonModal');
  if (modal) modal.remove();
}
// ----------------- Utilities -----------------
function textValue(node, tag) {
  if (!node) return '';
  const eln = node.getElementsByTagName(tag)[0];
  return eln ? String(eln.textContent || '').trim() : '';
}

function firstNonEmpty(arr) {
  for (const s of arr) {
    if (s !== undefined && s !== null && String(s).trim() !== '') return String(s).trim();
  }
  return '';
}

function getDirectChildren(node, tagName) {
  if (!node) return [];
  return Array.from(node.children || []).filter(child =>
    String(child.localName || child.nodeName || '').trim() === tagName
  );
}

function getDirectChildText(node, tagName) {
  const child = getDirectChildren(node, tagName)[0] || null;
  return child ? String(child.textContent || '').trim() : '';
}

function extractCptModifiersFromActivity(activity) {
  const modifiers = new Set();

  getDirectChildren(activity, 'Observation').forEach(observation => {
    const valueType = getDirectChildText(observation, 'ValueType').trim().toLowerCase();

    // This must be checked before Value. Non-modifier observations can
    // legitimately contain values such as 24, 25, 50, or 52.
    if (valueType !== 'modifiers') return;

    const rawValue = firstNonEmpty([
      getDirectChildText(observation, 'Value'),
      getDirectChildText(observation, 'ValueText')
    ]).trim();

    if (['24', '25', '50', '52'].includes(rawValue)) modifiers.add(rawValue);
  });

  return Array.from(modifiers);
}

function getCptModifierPriceFactor(modifiers) {
  const values = new Set((Array.isArray(modifiers) ? modifiers : []).map(value => String(value || '').trim()));
  return values.has('50') ? 1.5 : 1;
}

function combinePricingFactors(baseFactor, modifierFactor) {
  const base = Number(baseFactor);
  const modifier = Number(modifierFactor);
  if (!Number.isFinite(base) || !Number.isFinite(modifier)) return 1;
  return Math.round(base * modifier * 10000) / 10000;
}
function firstNonEmptyKey(obj, keys) {
  for (const k of keys) {
    if (Object.prototype.hasOwnProperty.call(obj, k) && String(obj[k]).trim() !== '') return obj[k];
  }
  return null;
}

function makeWorkbookFromJson(json, sheetName) {
  const ws = XLSX.utils.json_to_sheet(json);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, sheetName || 'Results');
  return wb;
}

// ----------------- UI helpers -----------------
function el(id) {
  return document.getElementById(id);
}
function fileEl(id) {
  const f = el(id);
  return f && f.files && f.files[0] ? f.files[0] : null;
}

function resetUI() {
  const container = el('outputTableContainer');
  if (container) container.innerHTML = '';
  toggleDownload(false);
  message('', '');
  showProgress(0, '');
  lastResults = [];
  lastWorkbook = null;
}

function toggleDownload(enabled) {
  const dl = el('export-invalids-button');
  if (dl) dl.disabled = !enabled;
  const dlAll = el('export-all-button');
  if (dlAll) dlAll.disabled = !enabled;
}

function showProgress(percent, text) {
  const barContainer = el('progress-bar-container');
  const bar = el('progress-bar');
  const pText = el('progress-text');

  if (barContainer) barContainer.style.display = percent > 0 ? 'block' : 'none';
  if (bar) bar.style.width = (percent || 0) + '%';
  if (pText) pText.textContent = text ? `${percent}% — ${text}` : `${percent}%`;
}
function message(text, color) {
  const m = el('messageBox');
  if (!m) return;
  m.textContent = text || '';
  m.style.color = color || '';
}

function showError(err) {
  message(err && err.message ? err.message : String(err), 'red');
  showProgress(0, '');
  toggleDownload(false);
}

function escapeHtml(str) {
  return String(str == null ? '' : str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}
// Register the internal implementation behind the public global entry point.
window.__pricingRunImpl = handleRun;
window.runPricingCheck = runPricingCheck;
window._pricingTestApi = {
  mergeMedicalPricingAdditions,
  buildMedicalPricingMatcher,
  isTrueLifeThiqaFactor2,
  isTrueLifeZeroPriceVenipuncture,
  buildTrueLifeZeroPriceVenipunctureRow,
  buildConcisePriceMismatchRemark,
  getConcisePricingContextLabel,
  getMedicalTariffMaximum,
  isWithinMedicalTariffMaximum,
  analyzeDrugActivity,
  isPricingExcludedReceiver,
  getDrugUnitPackageQuantity,
  getDrugPricingProfile,
  resolveDrugUnitPackageQuantity,
  calculateDrugMarkupPricing,
  isDrugActivityType,
  isZeroPricedActivityForPricing,
  isAllowedZeroPricedActivityForPricing,
  isValidZeroPricedConsultationCompanion,
  isPatientShareRequiredForPricingRow,
  shouldSuppressUnconfiguredCumulativePatientShareError,
  isPatientShareComparableForPricingRow,
  getInferredPatientShareForPricingRow,
  applyDamanPatientShareCapValidation,
  shouldDeferA001PricingToClaimLevel,
  getPatientShareReferenceRows,
  getPatientShareCodeLabel,
  calculatePatientShareSummary,
  allocateClaimPatientShareToPricingRows,
  applyClaimLevelPatientShare,
  getComparisonExpectedUnit,
  getComparisonExpectedTotal,
  getComparisonPriceResult,
  compareMoney,
  shouldAddNoPricingMatchRemark,
  shouldAddMissingEndoPriceRemark,
  shouldAddInvalidReferenceRemark,
  buildKnownCptCodeSet,
  normalizeDrugCode,
  buildMedicalPricingMatcher,
  buildJsonPricingMatcher,
  buildPricingMatcher,
  normalizeClaimTypeMode,
  buildFactorRulesFromWorkbook,
  normalizeMedicalFactorForPayer,
  findFactorFromRules,
  extractCptModifiersFromActivity,
  getCptModifierPriceFactor,
  combinePricingFactors,
  requiresNonZeroMedicalPrice,
  getZeroPricePricingDecision
};
window.showPricingComparison = showComparisonModal;
window.closePricingComparison = closeComparisonModal;

} catch (error) {
  console.error('[CHECKER-ERROR] Failed to load checker:', error);
  console.error(error.stack);
}
})();
