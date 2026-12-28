(function() {
  try {
    // === GLOBAL STATE ===
    let authRules = {};
    let authRulesPromise = null;
    let endoAuthCodes = new Set();
    let endoAuthCodesPromise = null;
    let insuranceApprovalLimits = null;
    let insuranceApprovalLimitsPromise = null;
    let xmlClaimCount = 0;
    let xlsxAuthCount = 0;

// === FILE HANDLING STATE ===
let currentXmlFile = null;
let currentXlsxFile = null;

// Enhanced file input change handlers for auto-run
let parsedXmlDoc = null;
let parsedXlsxData = null;
let parsedReceiverID = '';

// === UTILITIES ===

const MEDICAL_CODES_REQUIRING_AUTH = new Set([
  '70336', '70450', '70460', '70470', '70480', '70481', '70482', '70486', '70487', '70488',
  '70490', '70491', '70492', '70496', '70498', '70540', '70542', '70543', '70544', '70545',
  '70546', '70547', '70548', '70549', '70551', '70552', '70553', '70554', '70555', '70557',
  '70558', '70559', '71250', '71260', '71270', '71271', '71275', '71550', '71551', '71552',
  '71555', '72125', '72126', '72127', '72128', '72129', '72130', '72131', '72132', '72133',
  '72141', '72142', '72146', '72147', '72148', '72149', '72156', '72157', '72158', '72159',
  '72191', '72192', '72193', '72194', '72195', '72196', '72197', '72198', '73200', '73201',
  '73202', '73206', '73218', '73219', '73220', '73221', '73222', '73223', '73225', '73700',
  '73701', '73702', '73706', '73718', '73719', '73720', '73721', '73722', '73723', '73725',
  '74150', '74160', '74170', '74174', '74175', '74176', '74177', '74178', '74181', '74182',
  '74183', '74185', '74261', '74262', '74263', '74712', '74713', '75571', '75572', '75573',
  '75574', '75635', '76380', '76390', '76391', '77011', '77012', '77013', '77014', '77021',
  '77022', '77046', '77047', '77048', '77049', '77058', '77059', '77078', '77079', '77084'
]);

// === CHECKPOINT AUTH ADDITIONS 2026-08-14 (ADD-ONLY) ===
// Existing MEDICAL_CODES_REQUIRING_AUTH entries remain untouched.
const CHECKPOINT_MEDICAL_CODES_REQUIRING_AUTH_20260814 = Object.freeze([
  // Physiotherapy codes from CHECKPOINTS.docx.
  '97161', '97164', '97110', '97140', '97032', '97530', '97112', '97116',
  // Dietician / nutrition activities documented as requiring approval.
  '97802', '97803',
  // Follow-up obstetric ultrasound explicitly documented as requiring approval.
  '76816'
]);
CHECKPOINT_MEDICAL_CODES_REQUIRING_AUTH_20260814.forEach(code => {
  MEDICAL_CODES_REQUIRING_AUTH.add(code);
});

// The source checkpoint omitted the 97-series exception list. The rule is
// active with an editable empty exception set rather than being silently skipped.
const CHECKPOINT_97_AUTH_EXCEPTIONS = new Set([]);
const CHECKPOINT_PHYSIOTHERAPY_CODES = new Set([
  '97161', '97164', '97110', '97140', '97032', '97530', '97112', '97116'
]);
const CHECKPOINT_DIETICIAN_CODES = new Set(['97802', '97803']);
const CHECKPOINT_THIQA_RECEIVER_ID = 'D001';
const CHECKPOINT_NEXTCARE_RECEIVER_ID = 'C002';
const NAS_RECEIVER_ID = 'C001';
const NEURON_RECEIVER_ID = 'C005';
// === END CHECKPOINT AUTH ADDITIONS 2026-08-14 ===

const AUTH_PRESENCE_CLASSIFIED_CODES = new Set(['86301', '73521']);

// Consultation / office E&M codes do not require authorization for medical claims,
// regardless of insurance or claim-wide authorization rules.
const CONSULTATION_CODES_NO_AUTH = new Set([
  '99202', '99203', '99204', '99205',
  '99211', '99212', '99213', '99214', '99215',
  '99241', '99242', '99243', '99244', '99245',
  '99251', '99252', '99253', '99254', '99255'
]);

function normalizeProcedureCode(value) {
  return String(value || '').trim().replace(/^0+/, '');
}

function normalizeMemberId(value) {
  const raw = String(value || '').trim().replace(/\.0+$/, '');
  if (!raw) return '';
  const withoutLeadingZeroes = raw.replace(/^0+/, '');
  return withoutLeadingZeroes || '0';
}

function normalizeHeaderKey(value) {
  return String(value == null ? '' : value)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function parseDateKey(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
  }
  if (typeof value === 'number' && Number.isFinite(value) && typeof XLSX !== 'undefined' && XLSX.SSF?.parse_date_code) {
    const parsed = XLSX.SSF.parse_date_code(value);
    if (parsed) return `${parsed.y}-${String(parsed.m).padStart(2, '0')}-${String(parsed.d).padStart(2, '0')}`;
  }
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return '';
  const dateOnly = raw.split(/[ T]/)[0];
  let match = dateOnly.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
  if (match) return `${match[3]}-${String(Number(match[2])).padStart(2, '0')}-${String(Number(match[1])).padStart(2, '0')}`;
  match = dateOnly.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})$/);
  if (match) return `${match[1]}-${String(Number(match[2])).padStart(2, '0')}-${String(Number(match[3])).padStart(2, '0')}`;
  const fallback = new Date(raw);
  if (!Number.isNaN(fallback.getTime())) {
    return `${fallback.getFullYear()}-${String(fallback.getMonth() + 1).padStart(2, '0')}-${String(fallback.getDate()).padStart(2, '0')}`;
  }
  return '';
}

function dateKeyToUtc(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''));
  return match ? Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : NaN;
}

function findHeaderIndex(headers, aliases) {
  for (const alias of aliases) {
    const expected = normalizeHeaderKey(alias);
    const index = headers.findIndex(value => normalizeHeaderKey(value) === expected);
    if (index >= 0) return index;
  }
  return -1;
}

async function parseEligibilityIndexForAuth(file) {
  if (!file || typeof XLSX === 'undefined') return null;
  const buffer = typeof file.arrayBuffer === 'function'
    ? await file.arrayBuffer()
    : await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error || new Error('Failed to read Eligibility workbook.'));
        reader.readAsArrayBuffer(file);
      });
  const workbook = XLSX.read(buffer, { type: 'array', cellDates: true });
  const index = new Map();
  let identified = false;

  for (const sheetName of workbook.SheetNames || []) {
    const matrix = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], {
      header: 1,
      defval: '',
      raw: true,
      blankrows: false
    });
    for (let headerRow = 0; headerRow < Math.min(matrix.length, 25); headerRow += 1) {
      const headers = matrix[headerRow] || [];
      const memberIndex = findHeaderIndex(headers, ['Card Number / DHA Member ID', 'DHA Member ID', 'Member ID', 'MemberID', 'Card Number']);
      const dateIndex = findHeaderIndex(headers, ['Ordered On', 'Answered On', 'Requested On', 'Request Date']);
      const statusIndex = findHeaderIndex(headers, ['Status', 'Eligibility Status']);
      if (memberIndex < 0 || dateIndex < 0 || statusIndex < 0) continue;
      identified = true;
      for (let rowIndex = headerRow + 1; rowIndex < matrix.length; rowIndex += 1) {
        const row = matrix[rowIndex] || [];
        const memberID = normalizeMemberId(row[memberIndex]);
        const dateKey = parseDateKey(row[dateIndex]);
        const status = String(row[statusIndex] || '').trim();
        if (!memberID || !dateKey) continue;
        const key = `${memberID}|${dateKey}`;
        if (!index.has(key)) index.set(key, []);
        index.get(key).push({ status, sheetName, rowNumber: rowIndex + 1 });
      }
      break;
    }
  }

  if (!identified) {
    console.warn('[AUTHS] Eligibility workbook columns could not be identified for 768-series validation.');
    return null;
  }
  return index;
}

function getEligibilityState(eligibilityIndex, memberID, start) {
  if (!(eligibilityIndex instanceof Map)) return null;
  const dateKey = parseDateKey(start);
  if (!dateKey) return false;
  const rows = eligibilityIndex.get(`${normalizeMemberId(memberID)}|${dateKey}`) || [];
  return rows.some(row => /^eligible$/i.test(String(row.status || '').trim()));
}

function findRowField(row, predicate) {
  if (!row || typeof row !== 'object') return { known: false, key: '', value: '' };
  const keys = Object.keys(row);
  const key = keys.find(candidate => predicate(normalizeHeaderKey(candidate), candidate));
  return key
    ? { known: true, key, value: row[key] }
    : { known: false, key: '', value: '' };
}

function hasMeaningfulFieldValue(value) {
  const text = String(value == null ? '' : value).trim();
  return !!text && !/^(?:N\/?A|NONE|NO|FALSE|0|NOT\s+AVAILABLE)$/i.test(text);
}

function inspectAttachmentField(row) {
  return findRowField(row, normalized =>
    normalized.includes('attachment') ||
    normalized.includes('attachedfile') ||
    normalized.includes('approvaldocument') ||
    normalized.includes('supportingdocument')
  );
}

function inspectReferralField(row) {
  const direct = findRowField(row, normalized =>
    (normalized.includes('referral') || normalized.includes('referal')) &&
    !normalized.includes('date') &&
    !normalized.endsWith('on')
  );
  if (direct.known) return direct;
  const attachment = inspectAttachmentField(row);
  if (attachment.known && /referr?al/i.test(String(attachment.value || ''))) return attachment;
  return { known: false, key: '', value: '' };
}

function inspectReferralDateField(row) {
  const direct = findRowField(row, normalized =>
    (normalized.includes('referral') || normalized.includes('referal')) &&
    (normalized.includes('date') || normalized.endsWith('on'))
  );
  if (direct.known) return direct;
  const documentDate = findRowField(row, normalized => normalized.includes('documentdate') || normalized.includes('attachmentdate'));
  if (documentDate.known) return documentDate;
  if (Object.prototype.hasOwnProperty.call(row || {}, 'Ordered On')) {
    return { known: true, key: 'Ordered On', value: row['Ordered On'] };
  }
  return { known: false, key: '', value: '' };
}

function validateReferralForm(row, serviceStart) {
  const remarks = [];
  let unknown = false;
  const form = inspectReferralField(row);
  if (!form.known) {
    unknown = true;
    remarks.push('Referral-form field could not be identified in HCPRequests.');
    return { remarks, unknown };
  }
  if (!hasMeaningfulFieldValue(form.value)) {
    remarks.push(`Referral form is required but ${form.key} is blank.`);
    return { remarks, unknown };
  }

  const referralDate = inspectReferralDateField(row);
  if (!referralDate.known || !parseDateKey(referralDate.value)) {
    unknown = true;
    remarks.push('Referral form is present but its date could not be verified for 30-day validity.');
    return { remarks, unknown };
  }

  const referralTs = dateKeyToUtc(parseDateKey(referralDate.value));
  const serviceTs = dateKeyToUtc(parseDateKey(serviceStart));
  if (!Number.isFinite(referralTs) || !Number.isFinite(serviceTs)) {
    unknown = true;
    remarks.push('Referral form 30-day validity could not be calculated.');
    return { remarks, unknown };
  }
  const ageDays = Math.floor((serviceTs - referralTs) / 86400000);
  if (ageDays < 0) remarks.push('Referral form date is after the procedure date.');
  else if (ageDays > 30) remarks.push(`Referral form is ${ageDays} days old; maximum validity is 30 days.`);
  return { remarks, unknown };
}

function isRemarkFreePartiallyApproved(row) {
  const status = String(
    row?.xlsRow?.Status ||
    row?.xlsRow?.status ||
    ''
  ).trim().toLowerCase();

  const remarks = Array.isArray(row?.remarks)
    ? row.remarks.filter(remark => String(remark || '').trim())
    : [];

  return status === 'partially approved' && remarks.length === 0;
}

function codeRequiresAuthorization(code, rule = {}) {
  const normalizedCode = String(code || '').trim();
  const checkpoint97Required = normalizedCode.startsWith('97') && !CHECKPOINT_97_AUTH_EXCEPTIONS.has(normalizedCode);
  return MEDICAL_CODES_REQUIRING_AUTH.has(normalizedCode) ||
    checkpoint97Required ||
    (rule.approval_details !== undefined && !/NOT\s+REQUIRED/i.test(rule.approval_details));
}

function getText(parent, tag) {
  const el = parent.querySelector(tag);
  return el && el.textContent ? el.textContent.trim() : "";
}

function getDirectText(parent, tag) {
  if (!parent || !parent.children) return "";
  const expected = String(tag || "").trim().toUpperCase();
  const child = Array.from(parent.children).find(node => {
    const name = String(node.localName || node.nodeName || "").toUpperCase();
    return (name.includes(":") ? name.split(":").pop() : name) === expected;
  });
  return child && child.textContent ? child.textContent.trim() : "";
}

function updateStatus() {
  const resultsDiv = document.getElementById("results");
  let messages = [];

  if (xmlClaimCount === -1) messages.push("XML file selected, awaiting processing...");
  else if (xmlClaimCount > 0) messages.push(`${xmlClaimCount} Claims Loaded`);
  else if (xmlClaimCount === 0) messages.push("No claims loaded");

  if (xlsxAuthCount === -1) messages.push("XLSX file selected, awaiting processing...");
  else if (xlsxAuthCount > 0) messages.push(`${xlsxAuthCount} Auths Loaded`);
  else if (xlsxAuthCount === 0) messages.push("No auths loaded");

  if (resultsDiv) {
    resultsDiv.textContent = messages.join(" | ");
  }
  const processBtn = document.getElementById("processBtn");
  if (processBtn) processBtn.disabled = !(xmlClaimCount > 0 && xlsxAuthCount > 0);
}

// === LOADERS ===

function loadAuthRules(url = "../json/checker_auths.json") {
  if (!authRulesPromise) {
    authRulesPromise = fetch(url)
      .then(res => {
        if (!res.ok) throw new Error(`Failed to load ${url}`);
        return res.json();
      })
      .then(data => {
        authRules = data.reduce((map, entry) => {
          map[entry.code] = entry;
          return map;
        }, {});
      });
  }
  return authRulesPromise;
}

function loadEndoAuthCodes(url = "../json/endo_pricing.json") {
  if (!endoAuthCodesPromise) {
    const cacheBustedUrl = `${url}?v=${Date.now()}`;
    endoAuthCodesPromise = fetch(cacheBustedUrl, { cache: 'no-store' })
      .then(res => {
        if (!res.ok) throw new Error(`Failed to load ${url}`);
        return res.json();
      })
      .then(data => {
        const rows = Array.isArray(data) ? data : [];
        endoAuthCodes = new Set(
          rows
            .map(entry => normalizeProcedureCode(entry?.code))
            .filter(Boolean)
        );
        return endoAuthCodes;
      });
  }
  return endoAuthCodesPromise;
}

function loadInsuranceApprovalLimits(url = "../json/insurance_approval_limits.json") {
  if (!insuranceApprovalLimitsPromise) {
    insuranceApprovalLimitsPromise = fetch(url)
      .then(res => {
        if (!res.ok) throw new Error(`Failed to load ${url}`);
        return res.json();
      })
      .then(data => {
        insuranceApprovalLimits =
          data && Array.isArray(data.insurers)
            ? data
            : null;
        return insuranceApprovalLimits;
      })
      .catch(error => {
        console.warn('[AUTHS] Insurance approval-limit rules could not be loaded:', error);
        insuranceApprovalLimits = null;
        return null;
      });
  }
  return insuranceApprovalLimitsPromise;
}

function parseXMLFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = e => {
      // Preprocess XML to replace unescaped & with "and" for parseability
      const xmlContent = e.target.result.replace(/&(?!(amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-fA-F]+;))/g, "and");
      const doc = new DOMParser().parseFromString(xmlContent, "application/xml");
      const err = doc.querySelector("parsererror");
      if (err) {
        xmlClaimCount = 0;
        updateStatus();
        return reject("Invalid XML file");
      }
      
      // Extract ReceiverID from Header element
      const header = doc.querySelector("Header");
      const receiverID = header?.querySelector("ReceiverID")?.textContent.trim() || '';
      console.log(`[AUTHS] ReceiverID found: ${receiverID}`);
      
      const claims = doc.querySelectorAll("Claim");
      xmlClaimCount = claims.length;
      updateStatus();
      
      // Return both the document and the receiverID
      resolve({ doc, receiverID });
    };
    reader.onerror = () => {
      xmlClaimCount = 0;
      updateStatus();
      reject("Failed to read XML file");
    };
    reader.readAsText(file);
  });
}

function parseXLSXFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = e => {
      try {
        const wb = XLSX.read(new Uint8Array(e.target.result), { type: "array" });
        const sheetName = wb.SheetNames.includes("HCPRequests")
          ? "HCPRequests"
          : wb.SheetNames[1] || wb.SheetNames[0];
        const sheet = wb.Sheets[sheetName];
        const rows = XLSX.utils.sheet_to_json(sheet, { defval: "" });
        xlsxAuthCount = rows.length;
        updateStatus();
        resolve(rows);
      } catch (err) {
        xlsxAuthCount = 0;
        updateStatus();
        reject("Invalid XLSX file");
      }
    };
    reader.onerror = () => {
      xlsxAuthCount = 0;
      updateStatus();
      reject("Failed to read XLSX file");
    };
    reader.readAsArrayBuffer(file);
  });
}

function mapXLSXData(rows) {
  // Map rows by trimmed AuthorizationID for reliable lookups, but keep original raw value on each row
  return rows.reduce((map, row) => {
    const rawId = String(row.AuthorizationID || "");
    const id = rawId.trim();
    // keep the original raw value for detection of leading/trailing whitespace
    row._rawAuthorizationID = rawId;

    if (!id && !rawId) {
      // no auth ID present; still add under empty key to preserve behavior
      map[""] = map[""] || [];
      map[""].push(row);
      return map;
    }

    // Primary lookup key: trimmed ID
    map[id] = map[id] || [];
    map[id].push(row);

    // Also map the raw (untrimmed) key if different so we don't lose rows that may be looked up by raw values
    if (rawId && rawId !== id) {
      map[rawId] = map[rawId] || [];
      map[rawId].push(row);
    }

    return map;
  }, {});
}

// Never resolve an authorization to another member's approval row, even if
// its AuthorizationID and Item Code match. Match member ownership first,
// then procedure code, and classify missing data separately.
function resolveAuthorizationRows(xlsxMap, authID, memberId, code) {
  const rows = authID ? (xlsxMap[authID] || []) : [];
  const normalizedMember = normalizeMemberId(memberId);
  const memberRows = normalizedMember ? rows.filter(row => {
    const rowMember = normalizeMemberId(row["Card Number / DHA Member ID"]);
    return !!rowMember && rowMember === normalizedMember;
  }) : [];
  const matchedRow = memberRows.find(row =>
    normalizeProcedureCode(row["Item Code"]) === normalizeProcedureCode(code)
  ) || null;
  const hasOtherMember = rows.some(row =>
    !!normalizeMemberId(row["Card Number / DHA Member ID"])
  );
  const issue = !authID ? 'missing_auth_id'
    : !rows.length ? 'auth_not_found'
    : !memberRows.length ? (hasOtherMember ? 'wrong_member' : 'member_not_verifiable')
    : !matchedRow ? 'code_not_listed'
    : null;
  return { memberRows, matchedRow, issue };
}

// --- GROUPING LOGIC ---
function preprocessClaimCodeSums(results) {
  const claimCodeSums = {};
  results.forEach(r => {
    if (!claimCodeSums[r.claimId]) claimCodeSums[r.claimId] = {};
    if (!claimCodeSums[r.claimId][r.code])
      claimCodeSums[r.claimId][r.code] = { sumNet: 0, activities: [] };
    claimCodeSums[r.claimId][r.code].sumNet += parseFloat(r.netTotal || 0);
    claimCodeSums[r.claimId][r.code].activities.push(r);
  });
  return claimCodeSums;
}

// --- VALIDATIONS ---
function validateApprovalRequirement(code, authID) {
  const remarks = [];
  const rule = authRules[code] || {};
  const needsAuth = codeRequiresAuthorization(code, rule);
  if (needsAuth) {
    if (!authID) remarks.push(`Missing required AuthorizationID for ${code}`);
  } else {
    if (authID) remarks.push("AuthorizationID provided but not required");
  }
  return remarks;
}

// MODIFIED: returns clinicianMismatch flag and both clinician values
function validateXLSXMatch(row, { memberId, code, netTotal, ordering, authID }) {
  const remarks = [];
  let clinicianMismatch = false;
  let xmlClinician = ordering || "";
  let xlsClinician = (row["Ordering Clinician"] || "");
  if (normalizeMemberId(row["Card Number / DHA Member ID"]) !== normalizeMemberId(memberId))
    remarks.push(`Authorization ${authID || String(row.AuthorizationID || "").trim() || "UNKNOWN"} does not belong to ${memberId}, it belongs to ${String(row["Card Number / DHA Member ID"] || "").trim()}.`);
  if (normalizeProcedureCode(row["Item Code"]) !== normalizeProcedureCode(code))
    remarks.push(`Item Code mismatch: XLSX=${row["Item Code"]}`);
  const xOrdering = xlsClinician.trim().toUpperCase();
  if (xOrdering !== (xmlClinician || "").trim().toUpperCase())
    clinicianMismatch = true;
  if (String(row.AuthorizationID || "").trim() !== authID.trim())
    remarks.push(`AuthorizationID mismatch: XLSX=${row.AuthorizationID}`);
  return { remarks, clinicianMismatch, xmlClinician, xlsClinician };
}

function validateDateAndStatus(row, start) {
  const remarks = [];
  const xlsDateStr = (row["Ordered On"] || "").split(' ')[0];
  const xmlDateStr = (start || "").split(' ')[0];
  const [dx, mx, yx] = xlsDateStr.split('/').map(Number);
  const [di, mi, yi] = xmlDateStr.split('/').map(Number);
  const xlsDate = isNaN(dx) ? null : new Date(yx, mx - 1, dx);
  const xmlDate = isNaN(di) ? null : new Date(yi, mi - 1, di);
  if (!xlsDate) remarks.push("Invalid XLSX Ordered On date");
  if (!xmlDate) remarks.push("Invalid XML Start date");
  
  const status = (row.Status || row.status || "").toLowerCase().trim();
  const isTotallyApproved = status === "totally approved";
  const isPartiallyApproved = status === "partially approved";
  
  // If status is "Totally Approved", override the date validation (don't push the remark)
  if (xlsDate && xmlDate && xlsDate > xmlDate && !isTotallyApproved) {
    remarks.push("Approval must be on or before procedure date");
  }
  
  // Accept "approved", "totally approved", or "rejected" as valid statuses
  const validStatuses = ["approved", "totally approved", "rejected"];
  const isValidStatus = validStatuses.some(validStatus => status === validStatus);
  
  // If status is "Partially Approved", treat it as unknown (not invalid).
  // This is a special case where the row is uncertain rather than definitively invalid.
  if (!isValidStatus && !isPartiallyApproved) {
    if (status === "cancelled") {
      const authorizationID = String(row.AuthorizationID || "").trim() || "Authorization";
      remarks.push(`${authorizationID} is invalid (Cancelled status).`);
    } else {
      remarks.push("Invalid status (must be Approved, Totally Approved, or Rejected)");
    }
  }
  
  return { remarks, isPartiallyApproved };
}

function logInvalidRow(xlsRow, context, remarks) {
  if (remarks.length) {
    console.group(`Validation errors for AuthorizationID: ${context.authID}, Code: ${context.code}`);
    console.log("XLSX Row Data:", xlsRow);
    console.log("XML Context Data:", context);
    console.log("Remarks:", remarks);
    console.groupEnd();
  }
}


function normalizeApprovalLookupValue(value) {
  return String(value == null ? '' : value).trim().toUpperCase();
}

function formatApprovalAmount(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return String(value == null ? '' : value);
  return number.toLocaleString('en-US', {
    minimumFractionDigits: Number.isInteger(number) ? 0 : 2,
    maximumFractionDigits: 2
  });
}

function getApprovalScope(rule, insurer) {
  const ruleIncludes = Array.isArray(rule?.includes) ? rule.includes : [];
  const ruleExcludes = Array.isArray(rule?.excludes) ? rule.excludes : [];
  const insurerIncludes = Array.isArray(insurer?.includes) ? insurer.includes : [];
  const insurerExcludes = Array.isArray(insurer?.excludes) ? insurer.excludes : [];

  const includes = [...ruleIncludes, ...insurerIncludes]
    .map(value => String(value || '').trim().toLowerCase());
  const excludes = [...ruleExcludes, ...insurerExcludes]
    .map(value => String(value || '').trim().toLowerCase());

  if (excludes.includes('consultation')) {
    return {
      includesConsultation: false,
      excludesConsultation: true,
      label: ' (excludes consultation)'
    };
  }

  if (includes.includes('consultation')) {
    return {
      includesConsultation: true,
      excludesConsultation: false,
      label: ' (includes consultation)'
    };
  }

  return {
    includesConsultation: false,
    excludesConsultation: false,
    label: ''
  };
}

function findInsuranceApprovalConfig(receiverID) {
  if (!insuranceApprovalLimits || !Array.isArray(insuranceApprovalLimits.insurers)) return null;
  const normalizedReceiverID = normalizeApprovalLookupValue(receiverID);
  if (!normalizedReceiverID) return null;

  return insuranceApprovalLimits.insurers.find(insurer =>
    normalizeApprovalLookupValue(insurer?.receiver_id) === normalizedReceiverID
  ) || null;
}

function findPayerApprovalRule(insurer, payerID) {
  const normalizedPayerID = normalizeApprovalLookupValue(payerID);
  if (!normalizedPayerID || !Array.isArray(insurer?.payer_rules)) return null;

  return insurer.payer_rules.find(rule => {
    const payerIDs = rule?.payer_ids && typeof rule.payer_ids === 'object'
      ? Object.values(rule.payer_ids)
      : [];
    return payerIDs.some(value =>
      normalizeApprovalLookupValue(value) === normalizedPayerID
    );
  }) || null;
}

function isApprovalConsultationActivity(activityEl) {
  const code = String(getText(activityEl, 'Code') || '').trim();
  return CONSULTATION_CODES_NO_AUTH.has(code);
}

function getApplicableApprovalActivities(claimEl, scope) {
  const activities = Array.from(claimEl.getElementsByTagName('Activity'));

  if (scope?.excludesConsultation) {
    return activities.filter(activity => !isApprovalConsultationActivity(activity));
  }

  return activities;
}

function getApplicableApprovalNet(claimEl, scope) {
  if (!scope?.excludesConsultation) {
    const claimNetRaw = getDirectText(claimEl, 'Net').trim();
    const claimNet = Number(claimNetRaw);
    if (claimNetRaw !== '' && Number.isFinite(claimNet)) return claimNet;
  }

  return getApplicableApprovalActivities(claimEl, scope).reduce((sum, activity) => {
    const raw = getText(activity, 'Net') || getText(activity, 'NetTotal');
    const value = Number(raw);
    return sum + (Number.isFinite(value) ? value : 0);
  }, 0);
}

function hasApplicableApprovalAuthorization(claimEl, scope) {
  return getApplicableApprovalActivities(claimEl, scope).some(activity => {
    const authEl =
      activity.querySelector('PriorAuthorizationID') ||
      activity.querySelector('PriorAuthorization');
    return !!String(authEl?.textContent || '').trim();
  });
}

function getInsuranceDisplayName(insurer) {
  const raw = String(insurer?.insurance_company || '').trim();
  if (raw.toUpperCase() === 'NEURON') return 'Neuron';
  if (raw.toLowerCase() === 'adnic') return 'ADNIC';
  return raw || 'Insurance';
}

function evaluateInsuranceApprovalLimit(claimEl, receiverID, payerID) {
  const insurer = findInsuranceApprovalConfig(receiverID);
  if (!insurer) return null;

  const insurerName = getInsuranceDisplayName(insurer);
  const matchingBasis = String(insurer.matching_basis || '').trim().toLowerCase();

  // Network-based limits cannot currently be resolved from the XML/HCPRequests
  // because the member's GN/RN/SR/etc. network is not available to this checker.
  if (matchingBasis === 'network') {
    return {
      unknown: true,
      exceeded: false,
      hasApplicableAuthorization: false,
      receiverID: normalizeApprovalLookupValue(receiverID),
      insurerName,
      networks: Array.isArray(insurer.networks) ? insurer.networks : [],
      generalNote: insurer.general_note || '',
      remark: `${insurerName} approval limit is unknown. Manual review is required.`
    };
  }

  if (matchingBasis !== 'payer_id') return null;

  const payerRule = findPayerApprovalRule(insurer, payerID);

  // Some payer rules (for example EMARAT) require category/service information
  // that is not available here, so they remain manual-review items.
  if (payerRule && Array.isArray(payerRule.conditional_limits) && payerRule.conditional_limits.length) {
    const payerName = String(payerRule.payer_name || insurerName).trim();
    return {
      unknown: true,
      exceeded: false,
      hasApplicableAuthorization: false,
      remark: `${payerName} approval limit is unknown. Manual review is required.`
    };
  }

  let rule = payerRule;
  let limit = Number(rule?.limit_aed);
  let label = rule
    ? `${String(rule.payer_name || insurerName).trim()} (${normalizeApprovalLookupValue(payerID)})`
    : insurerName;

  if (!rule || rule.approval_basis !== 'amount_threshold' || !Number.isFinite(limit) || limit <= 0) {
    limit = Number(insurer.default_limit_aed);
    if (
      insurer.default_approval_basis !== 'amount_threshold' ||
      !Number.isFinite(limit) ||
      limit <= 0
    ) {
      return {
        unknown: true,
        exceeded: false,
        hasApplicableAuthorization: false,
        remark: `${insurerName} approval limit is unknown. Manual review is required.`
      };
    }
    rule = insurer;
    label = insurerName;
  }

  const operator = String(rule.operator || insurer.default_operator || '>=').trim();
  if (operator !== '>=') {
    return {
      unknown: true,
      exceeded: false,
      hasApplicableAuthorization: false,
      remark: `${insurerName} approval limit is unknown. Manual review is required.`
    };
  }

  const scope = getApprovalScope(rule, insurer);
  const currentNet = getApplicableApprovalNet(claimEl, scope);
  const exceeded = Number.isFinite(currentNet) && currentNet >= limit;
  const hasApplicableAuthorization = hasApplicableApprovalAuthorization(claimEl, scope);

  return {
    unknown: false,
    exceeded,
    hasApplicableAuthorization,
    currentNet,
    limit,
    label,
    scope,
    remark: exceeded
      ? `Limit of ${formatApprovalAmount(limit)}${scope.label} for ${label} was exceeded (currently ${formatApprovalAmount(currentNet)}).`
      : ''
  };
}

function addClaimLevelApprovalLimitRemark(claimRows, evaluation) {
  if (!evaluation || !Array.isArray(claimRows) || claimRows.length === 0) return;

  const target =
    claimRows.find(row => !row.remarks || row.remarks.length === 0) ||
    claimRows[0];

  if (evaluation.unknown) {
    target.remarks = Array.isArray(target.remarks) ? target.remarks : [];
    target.remarks.push(evaluation.remark);
    target.unknown = true;
    target.approvalLimitDetails = evaluation;
    return;
  }

  if (evaluation.exceeded && !evaluation.hasApplicableAuthorization) {
    target.remarks = Array.isArray(target.remarks) ? target.remarks : [];
    target.remarks.push(evaluation.remark);
  }
}

function validateActivity(activityEl, xlsxMap, claimId, memberId, claimType = '', options = {}) {
  const id       = getText(activityEl, "ID");
  const code     = getText(activityEl, "Code");
  const start    = getText(activityEl, "Start");
  const netTotal = getText(activityEl, "Net") || getText(activityEl, "NetTotal");
  const qty      = getText(activityEl, "Quantity") || "1";
  const ordering = getText(activityEl, "OrderingClinician");

  // Capture raw XML Authorization value (do not trim) so we can detect leading whitespace
  const rawAuthEl = activityEl.querySelector("PriorAuthorizationID") || activityEl.querySelector("PriorAuthorization");
  const rawAuthText = rawAuthEl && rawAuthEl.textContent ? rawAuthEl.textContent : "";
  const authID   = rawAuthText.trim();

  const isMedicalClaim = String(claimType || '').trim() === '3';
  const normalizedCode = String(code || '').trim();
  const isConsultationNoAuth =
    isMedicalClaim && CONSULTATION_CODES_NO_AUTH.has(normalizedCode);
  const normalizedReceiverID = String(options.receiverID || '').trim().toUpperCase();
  const rule     = authRules[code] || {};
  const isAuthPresenceClassifiedCode = AUTH_PRESENCE_CLASSIFIED_CODES.has(normalizedCode);
  const is97AuthorizationCode = normalizedCode.startsWith('97') && !CHECKPOINT_97_AUTH_EXCEPTIONS.has(normalizedCode);
  const is76815EligibilityOnly = isMedicalClaim &&
    normalizedCode === '76815' &&
    [CHECKPOINT_THIQA_RECEIVER_ID, CHECKPOINT_NEXTCARE_RECEIVER_ID].includes(normalizedReceiverID);
  const isMaternity768 = isMedicalClaim && options.isMaternity === true && normalizedCode.startsWith('768');
  const isMaternityEligibilityOrApproval =
    isMaternity768 &&
    normalizedCode !== '76816' &&
    !is76815EligibilityOnly;
  const eligibilityState = (is76815EligibilityOnly || isMaternityEligibilityOrApproval)
    ? getEligibilityState(options.eligibilityIndex, memberId, start)
    : null;

  const netRaw = String(netTotal == null ? '' : netTotal).trim();
  const netValue = Number(netRaw);
  const isExplicitZeroPriced = netRaw !== '' && Number.isFinite(netValue) && netValue === 0;
  const isPositivePriced = netRaw !== '' && Number.isFinite(netValue) && netValue > 0;

  if (is76815EligibilityOnly) {
    const eligibilityRemarks = [];
    let eligibilityUnknown = false;
    if (eligibilityState === true) {
      // Thiqa/Nextcare 76815 explicitly uses Eligibility rather than attached approval.
    } else if (eligibilityState === false) {
      eligibilityRemarks.push('76815 requires a matching Eligible eligibility row for Thiqa/Nextcare.');
    } else {
      eligibilityUnknown = true;
      eligibilityRemarks.push('76815 requires Eligibility for Thiqa/Nextcare, but no Eligibility workbook was available to verify it.');
    }
    return {
      claimId, memberId, id, code, description: rule.description || "", netTotal, qty,
      ordering, authID, start, xlsRow: {}, xlsAllAuthRows: [], denialCode: "",
      denialReason: "", remarks: eligibilityRemarks, unknown: eligibilityUnknown
    };
  }

  // On an eligible ADOC D-Series diagnostic, pre-authorization is not
  // required. This must precede the older CT/MRI, 76816, and 86301/73521
  // activity rules; it does not bypass 76815's separate eligibility check.
  if (options.adocDSeriesDiagnosticExempt === true) {
    return {
      claimId, memberId, id, code, start, description: rule.description || '',
      netTotal, qty, ordering, authID,
      xlsRow: {}, xlsAllAuthRows: [], denialCode: '', denialReason: '',
      remarks: [], unknown: false, adocDSeriesDiagnosticExempt: true
    };
  }

  // Zero-priced activities do not require authorization validation.
  // Keep 76815's Eligibility-only rule above intact because that is not an
  // authorization requirement.
  if (isExplicitZeroPriced) {
    return {
      claimId,
      memberId,
      id,
      code,
      description: rule.description || "",
      netTotal,
      qty,
      ordering,
      authID,
      start,
      xlsRow: {},
      xlsAllAuthRows: [],
      denialCode: "",
      denialReason: "",
      remarks: [],
      unknown: false
    };
  }

  // Consultation / office E&M services do not require authorization for medical claims,
  // regardless of payer, receiver, or claim-wide authorization rules.
  if (isConsultationNoAuth) {
    return {
      claimId,
      memberId,
      id,
      code,
      description: rule.description || "",
      netTotal,
      qty,
      ordering,
      authID,
      start,
      xlsRow: {},
      xlsAllAuthRows: [],
      denialCode: "",
      denialReason: "",
      remarks: [],
      unknown: false
    };
  }

  if (isMaternityEligibilityOrApproval && !authID) {
    const maternityRemarks = [];
    let maternityUnknown = false;
    if (eligibilityState === true) {
      // Eligibility satisfies the general maternity 768-series checkpoint.
    } else if (eligibilityState === false) {
      maternityRemarks.push(`${normalizedCode} in a maternity claim requires either matching Eligibility or Approval.`);
    } else {
      maternityUnknown = true;
      maternityRemarks.push(`${normalizedCode} in a maternity claim requires Eligibility or Approval; Eligibility data was not available.`);
    }
    return {
      claimId, memberId, id, code, description: rule.description || "", netTotal, qty,
      ordering, authID, start, xlsRow: {}, xlsAllAuthRows: [], denialCode: "",
      denialReason: "", remarks: maternityRemarks, unknown: maternityUnknown
    };
  }

  // For medical claims, explicit CT/MRI/therapy/76816 codes plus all 97-series
  // codes require authorization. The source checkpoint's 97 exception set is
  // intentionally editable above and currently empty.
  const isEndoAuthCode =
    !isMedicalClaim &&
    normalizedReceiverID !== CHECKPOINT_THIQA_RECEIVER_ID &&
    endoAuthCodes.has(normalizedCode);
  const needsAuth = isAuthPresenceClassifiedCode
    ? Boolean(authID)
    : (isMedicalClaim
      ? (MEDICAL_CODES_REQUIRING_AUTH.has(normalizedCode) || is97AuthorizationCode || isMaternity768)
      : (isEndoAuthCode || codeRequiresAuthorization(code, rule)));

  if (!needsAuth && !authID) {
    return {
      claimId,
      memberId,
      id,
      code,
      description: rule.description || "",
      netTotal,
      qty,
      ordering,
      authID,
      start,
      xlsRow: {},
      xlsAllAuthRows: [],
      denialCode: "",
      denialReason: "",
      remarks: [],
      unknown: false
    };
  }

  // Only member-owned authorization rows are eligible for display/validation.
  // In particular, an Item Code match for someone else is NOT a match.
  const authorizationLookup = resolveAuthorizationRows(xlsxMap, authID, memberId, code);
  const matchedRow = authorizationLookup.matchedRow || {};
  const xlsAllAuthRows = authorizationLookup.memberRows;

  const denialCode   = matchedRow["Denial Code (If any)"]   || "";
  const denialReason = matchedRow["Denial Reason (If any)"] || "";

  const remarks = [];

  // If XML contained leading whitespace before the auth, flag it but continue other checks
  if (rawAuthText && rawAuthText.trim() && /^\s+/.test(rawAuthText)) {
    remarks.push("Leading whitespace in AuthorizationID");
  }

  if (matchedRow.AuthorizationID && (matchedRow.Status || matchedRow.status || "").toLowerCase().includes("rejected")) {
    remarks.push(`Authorization (${authID}) has rejected status.`);
  }

  let unknown = false;
  let clinicianMismatchMsg = "";

  if (!authorizationLookup.matchedRow) {
    switch (authorizationLookup.issue) {
      case 'wrong_member': {
        // Preserve the original member-ownership error wording without using
        // a different member's authorization row for code/price validation.
        const authorizationRows = xlsxMap[authID] || [];
        const foreignRow = authorizationRows.find(row =>
          normalizeProcedureCode(row["Item Code"]) === normalizeProcedureCode(code) &&
          normalizeMemberId(row["Card Number / DHA Member ID"]) !== normalizeMemberId(memberId)
        ) || authorizationRows.find(row =>
          normalizeMemberId(row["Card Number / DHA Member ID"]) &&
          normalizeMemberId(row["Card Number / DHA Member ID"]) !== normalizeMemberId(memberId)
        );
        const otherMember = foreignRow && String(foreignRow["Card Number / DHA Member ID"] || "").trim();
        remarks.push(
          `Authorization ${authID} does not belong to ${memberId}, it belongs to ${otherMember || '(unknown)'}.`
        );
        break;
      }
      case 'member_not_verifiable':
        remarks.push(
          `Authorization ${authID} has no Member ID in the uploaded approval report; ` +
          `ownership cannot be verified for code ${code}.`
        );
        unknown = true;
        break;
      case 'code_not_listed':
        remarks.push(`${authID} has no authorization for ${code}.`);
        break;
      case 'auth_not_found':
        // Universal tooth numbers 1-32 mistakenly entered as authorization
        // IDs are identified only in Dental mode, and only when the approval
        // report contains no authorization with that ID.
        if (
          !isMedicalClaim &&
          String(options.claimTypeMode || '').trim().toUpperCase() !== 'MEDICAL' &&
          /^(?:[1-9]|[12][0-9]|3[0-2])$/.test(authID)
        ) {
          remarks.push('Tooth Number was used as Authorization Code');
        } else {
          remarks.push(`${authID} has no authorization for ${code}.`);
        }
        break;
      default:
        remarks.push(`Authorization required for ${code}.`);
    }
  } else {
    // Check for extra whitespace in common fields (including AuthorizationID on the XLSX row)
    ["Item Code", "Card Number / DHA Member ID", "Ordering Clinician", "Payer Share", "AuthorizationID"].forEach(field => {
      const v = String(matchedRow[field] || "");
      if (v !== v.trim()) {
        remarks.push(`Extra whitespace in field: "${field}"`);
      }
    });

    const context = { memberId, code, qty, netTotal, ordering, authID };
    const matchResult = validateXLSXMatch(matchedRow, context);
    remarks.push(...matchResult.remarks);
    if (matchResult.clinicianMismatch) {
      clinicianMismatchMsg = `Clinician mismatch: XML=[${matchResult.xmlClinician}], XLSX=[${matchResult.xlsClinician}]`;
      remarks.unshift(clinicianMismatchMsg);
      if (!isMedicalClaim) {
        unknown = true;
      }
    }
    const dateStatusResult = validateDateAndStatus(matchedRow, start);
    remarks.push(...dateStatusResult.remarks);
    if (dateStatusResult.isPartiallyApproved) {
      unknown = true;
    }

    if (isMedicalClaim && normalizedReceiverID === CHECKPOINT_NEXTCARE_RECEIVER_ID && CHECKPOINT_PHYSIOTHERAPY_CODES.has(normalizedCode)) {
      const attachment = inspectAttachmentField(matchedRow);
      if (!attachment.known) {
        unknown = true;
        remarks.push('Nextcare physiotherapy approval attachment field could not be identified in HCPRequests.');
      } else if (!hasMeaningfulFieldValue(attachment.value)) {
        remarks.push(`Nextcare physiotherapy approval attachment is required but ${attachment.key} is blank.`);
      }
    }

    if (isMedicalClaim && CHECKPOINT_DIETICIAN_CODES.has(normalizedCode)) {
      const referralResult = validateReferralForm(matchedRow, start);
      remarks.push(...referralResult.remarks);
      if (referralResult.unknown) unknown = true;
    }

    return {
      claimId,
      memberId,
      id,
      code,
      description: rule.description || "",
      netTotal,
      qty,
      ordering,
      authID,
      start,
      xlsRow: matchedRow,
      xlsAllAuthRows,
      denialCode,
      denialReason,
      remarks,
      unknown
    };
  }

  return {
    claimId,
    memberId,
    id,
    code,
    description: rule.description || "",
    netTotal,
    qty,
    ordering,
    authID,
    start,
    xlsRow: matchedRow,
    xlsAllAuthRows,
    denialCode,
    denialReason,
    remarks,
    unknown
  };
}

function validateClaims(xmlDoc, xlsxData, receiverID = '', options = {}) {
  // If ReceiverID is HAAD, skip validation and treat all activities as valid (cash file with no authorization required)
  if (receiverID.toUpperCase() === 'HAAD') {
    console.log('[AUTHS] ReceiverID is HAAD - treating all activities as valid (cash file, no authorization required)');
    const results = [];
    const claims = Array.from(xmlDoc.getElementsByTagName("Claim"));
    claims.forEach(claimEl => {
      const cid = getText(claimEl, "ID");
      const mid = getText(claimEl, "MemberID");
      const acts = Array.from(claimEl.getElementsByTagName("Activity"));
      acts.forEach(a => {
        const id = getText(a, "ID");
        const code = getText(a, "Code");
        const start = getText(a, "Start");
        const netTotal = getText(a, "Net") || getText(a, "NetTotal");
        const qty = getText(a, "Quantity") || "1";
        const ordering = getText(a, "OrderingClinician");
        
        results.push({
          claimId: cid,
          memberId: mid,
          id: id,
          code: code,
          start: start,
          authID: '',
          netTotal: netTotal,
          qty: qty,
          ordering: ordering,
          description: '',
          xlsRow: {},
          denialCode: '',
          denialReason: '',
          status: 'valid',
          remarks: [],
          unknown: false
        });
      });
    });
    return results;
  }
  
  const xlsxMap = mapXLSXData(xlsxData);
  const results = [];
  const claims = Array.from(xmlDoc.getElementsByTagName("Claim"));
  claims.forEach(claimEl => {
    const cid = getText(claimEl, "ID");
    const mid = getText(claimEl, "MemberID");
    const payerID = getDirectText(claimEl, "PayerID").trim().toUpperCase();
    const claimNetRaw = getDirectText(claimEl, "Net").trim();
    const claimNet = Number(claimNetRaw);
    const approvalLimitEvaluation =
      evaluateInsuranceApprovalLimit(claimEl, receiverID, payerID);
    const acts = Array.from(claimEl.getElementsByTagName("Activity"));
    const encounter = claimEl.getElementsByTagName("Encounter")[0];
    const claimType = getText(encounter || claimEl, "Type");
    const isMedicalClaim = String(claimType || '').trim() === '3';
    // ADNIC dental claims below AED 500 do not require prior authorization.
    // Apply this before activity validation and network-level manual-review checks.
    const isADNICDentalExempt = String(receiverID || '').trim().toUpperCase() === 'A002' &&
      String(options.claimTypeMode || '').trim().toUpperCase() === 'DENTAL' &&
      claimNetRaw !== '' && Number.isFinite(claimNet) && claimNet < 500;
    // Nextcare (C002) Dental claims with a claim-level Net of AED 500 or
    // less do not require approval, regardless of network. This exemption
    // is exclusively for Dental checker mode and non-Medical encounters.
    // Only use an explicitly recorded, non-negative claim Net.
    const isNextcareDentalExempt =
      String(receiverID || '').trim().toUpperCase() === CHECKPOINT_NEXTCARE_RECEIVER_ID &&
      String(options.claimTypeMode || '').trim().toUpperCase() === 'DENTAL' &&
      !isMedicalClaim &&
      !acts.some(a => Boolean((getText(a, 'PriorAuthorizationID') || getText(a, 'PriorAuthorization')).trim())) &&
      claimNetRaw !== '' && Number.isFinite(claimNet) &&
      claimNet >= 0 && claimNet <= 500;
    if (isNextcareDentalExempt) {
      acts.forEach(a => results.push({
        claimId: cid, memberId: mid, id: getText(a, "ID"), code: getText(a, "Code"),
        start: getText(a, "Start"), authID: (getText(a, "PriorAuthorizationID") || getText(a, "PriorAuthorization")).trim(),
        netTotal: getText(a, "Net") || getText(a, "NetTotal"), qty: getText(a, "Quantity") || "1",
        ordering: getText(a, "OrderingClinician"), description: authRules[getText(a, "Code")]?.description || "",
        xlsRow: {}, xlsAllAuthRows: [], denialCode: "", denialReason: "",
        status: "valid", remarks: [], unknown: false
      }));
      return;
    }
    if (isADNICDentalExempt) {
      acts.forEach(a => results.push({
        claimId: cid, memberId: mid, id: getText(a, "ID"), code: getText(a, "Code"),
        start: getText(a, "Start"), authID: (getText(a, "PriorAuthorizationID") || getText(a, "PriorAuthorization")).trim(),
        netTotal: getText(a, "Net") || getText(a, "NetTotal"), qty: getText(a, "Quantity") || "1",
        ordering: getText(a, "OrderingClinician"), description: authRules[getText(a, "Code")]?.description || "",
        xlsRow: {}, xlsAllAuthRows: [], denialCode: "", denialReason: "",
        status: (getText(a, "PriorAuthorizationID") || getText(a, "PriorAuthorization")).trim() ? "unknown" : "valid",
        remarks: [], unknown: Boolean((getText(a, "PriorAuthorizationID") || getText(a, "PriorAuthorization")).trim())
      }));
      return;
    }
    const isMaternity = Array.from(claimEl.getElementsByTagName('Diagnosis')).some(
      diagnosis => String(getText(diagnosis, 'Code') || '').trim().toUpperCase().startsWith('O')
    );

    const orderingClinicians = acts
      .map(a => getText(a, "OrderingClinician").trim().toUpperCase())
      .filter(Boolean);
    const uniqueOrderingClinicians = new Set(orderingClinicians);

    const claimResultStart = results.length;

    const adocPolicy = typeof window !== 'undefined' && window.AdocValidationShared;
    const adocOptions = {
      receiverID, payerID,
      claimTypeMode: options.claimTypeMode || '',
      programme: options.programme || ''
    };
    const adocScope = adocPolicy?.getScopeDecision?.(claimEl, adocOptions);
    const inScopeDSeries = Boolean(
      adocScope?.active && adocScope?.applicable &&
      adocScope?.encounterTypeInScope &&
      (['D001','D004'].includes(String(receiverID || '').trim().toUpperCase()) ||
        /\bABM\b/i.test(String(adocOptions.programme || payerID || '')))
    );

    acts.forEach(a => {
      const diagnosticExempt = Boolean(
        adocPolicy?.isDSeriesDiagnosticAuthorizationExempt?.(claimEl, a, adocOptions)
      );
      const row = validateActivity(a, xlsxMap, cid, mid, claimType, {
        receiverID, payerID, claimNet, isMaternity,
        claimTypeMode: options.claimTypeMode || '',
        eligibilityIndex: options.eligibilityIndex || null,
        adocDSeriesDiagnosticExempt: diagnosticExempt
      });
      if (diagnosticExempt) row.adocDSeriesDiagnosticExempt = true;
      if (inScopeDSeries &&
          getText(a, 'Type').trim() === '11' &&
          /^D0[1-7]$/i.test(getText(a, 'Code').trim())) {
        row.adocDSeriesClass = true;
      }
      results.push(row);
    });

    const claimRows = results.slice(claimResultStart);
    // A claim-wide approval-limit message cannot be attached to an
    // authorization-exempt D-Series row. Preserve checks on other services.
    const approvalApplicableRows = claimRows.filter(row =>
      !row.adocDSeriesDiagnosticExempt && !row.adocDSeriesClass);
    addClaimLevelApprovalLimitRemark(approvalApplicableRows, approvalLimitEvaluation);

    if (isMedicalClaim && uniqueOrderingClinicians.size > 1) {
      if (claimRows.length > 0) {
        claimRows[0].remarks.push(`Claim ${cid} has multiple Ordering Clinicians: ${Array.from(uniqueOrderingClinicians).join(', ')}.`);
      }
    }
  });
  return results;
}

// === RENDERERS ===
function buildResultsTable(results) {
  // Validate results is an array
  if (!Array.isArray(results)) {
    console.error('buildResultsTable: results is not an array:', results);
    const errorDiv = document.createElement('div');
    errorDiv.className = 'alert alert-danger';
    errorDiv.textContent = 'Error: Invalid results data structure';
    return errorDiv;
  }

  // Create container div
  const container = document.createElement('div');

  // Show "X loaded" count at the top
  const loadedMsg = document.createElement("div");
  loadedMsg.id = "loaded-count";
  loadedMsg.style.marginBottom = "10px";
  loadedMsg.style.fontWeight = "bold";
  loadedMsg.textContent = `${results.length} authorization activities loaded`;
  container.appendChild(loadedMsg);

  if (!results.length) {
    const noResultsMsg = document.createElement("div");
    noResultsMsg.className = "alert alert-info";
    noResultsMsg.style.marginTop = "10px";
    noResultsMsg.innerHTML = `
      <strong>No authorization activities found.</strong><br>
      This could mean:<br>
      • The XML file contains no claims with activities requiring authorization checks<br>
      • All activities in the XML are for codes that don't require authorization<br>
      <br>
      Claims loaded from XML: ${xmlClaimCount}<br>
      Authorization rows loaded from XLSX: ${xlsxAuthCount}
    `;
    container.appendChild(noResultsMsg);
    return container;
  }

  // Preprocess grouped claim/code sums
  const claimCodeSums = preprocessClaimCodeSums(results);

  const table = document.createElement("table");
  table.className = "table table-striped table-bordered";
  table.style.borderCollapse = "collapse";
  table.style.width = "100%";
  table.innerHTML = `
  <thead>
    <tr>
      <th style="padding:8px;border:1px solid #ccc">Claim ID</th>
      <th style="padding:8px;border:1px solid #ccc">Member ID</th>
      <th style="padding:8px;border:1px solid #ccc">Activity ID</th>
      <th style="padding:8px;border:1px solid #ccc">Code</th>
      <th style="padding:8px;border:1px solid #ccc">Qty</th>
      <th style="padding:8px;border:1px solid #ccc">Auth ID</th>
      <th class="description-col" style="padding:8px;border:1px solid #ccc">Description</th>
      <th style="padding:8px;border:1px solid #ccc">Net Total</th>
      <th style="padding:8px;border:1px solid #ccc">Payer Share</th>
      <th style="padding:8px;border:1px solid #ccc">Status</th>
      <th style="padding:8px;border:1px solid #ccc">Remarks</th>
      <th style="padding:8px;border:1px solid #ccc">Details</th>
    </tr>
  </thead>`;

  const tbody = document.createElement("tbody");
  let lastClaim = null;

  results.forEach((result, idx) => {
    const codeGroup = claimCodeSums[result.claimId][result.code];
    const row = renderRow(result, lastClaim, idx, codeGroup);
    lastClaim = result.claimId;
    tbody.appendChild(row);
  });

  table.appendChild(tbody);
  container.appendChild(table);

  setTimeout(() => setupDetailsModal(results, claimCodeSums), 0);
  
  // Add MutationObserver to detect when filter hides/shows rows
  const observer = new MutationObserver(() => {
    fillMissingClaimIds();
  });
  
  if (tbody) {
    observer.observe(tbody, { 
      attributes: true, 
      attributeFilter: ['style'],
      subtree: true 
    });
  }
  
  // Fill immediately if filter is already active
  setTimeout(() => fillMissingClaimIds(), 0);
  
  return container;
}

// Helper function to fill missing Claim IDs when rows are filtered
function fillMissingClaimIds() {
  const table = document.querySelector('#results table');
  if (!table) return;
  
  const rows = Array.from(table.querySelectorAll('tbody tr'));
  
  rows.forEach(row => {
    const isHidden = row.style.display === 'none';
    const claimIdCell = row.querySelector('.claim-id-cell');
    const claimId = row.getAttribute('data-claim-id');
    
    if (!isHidden && claimIdCell && claimId) {
      if (claimIdCell.textContent.trim() === '') {
        // Empty cell - fill it in for visibility
        claimIdCell.textContent = claimId;
        claimIdCell.style.color = '#666';  // Gray color
        claimIdCell.style.fontStyle = 'italic';  // Italic style
      } else {
        // Has claim ID - original first row
        claimIdCell.style.color = '';  // Black color
        claimIdCell.style.fontStyle = '';  // Normal style
      }
    }
  });
}

// MODIFIED: set class to unknown if r.unknown
function renderRow(r, lastClaimId, idx, codeGroup) {
  const tr = document.createElement("tr");
  const remarkFreePartiallyApproved = isRemarkFreePartiallyApproved(r);
  // Use Bootstrap classes for row coloring
  if (r.unknown) {
    tr.classList.add('table-warning'); // Yellow for unknown
  } else if (r.remarks && r.remarks.length > 0) {
    tr.classList.add('table-danger'); // Red for invalid
  } else {
    tr.classList.add('table-success'); // Green for valid
  }
  
  // Add data attribute for claim ID
  tr.setAttribute('data-claim-id', r.claimId || '');
  tr.setAttribute('data-hide-invalid-only', remarkFreePartiallyApproved ? 'true' : 'false');

  const xls = r.xlsRow || {};

  // Claim ID (hide repeats)
  const cid = document.createElement("td");
  cid.textContent = (r.claimId === lastClaimId) ? "" : r.claimId;
  cid.className = "nowrap-col claim-id-cell";
  cid.style.padding = "6px";
  cid.style.border = "1px solid #ccc";
  tr.appendChild(cid);

  // XML fields (memberId, id, code)
  [r.memberId, r.id, r.code].forEach(val => {
    const td = document.createElement("td");
    td.textContent = val || "";
    td.className = "nowrap-col";
    td.style.padding = "6px";
    td.style.border = "1px solid #ccc";
    tr.appendChild(td);
  });

  // Qty
  const qtyTd = document.createElement("td");
  qtyTd.textContent = r.qty || "";
  qtyTd.className = "nowrap-col";
  qtyTd.style.padding = "6px";
  qtyTd.style.border = "1px solid #ccc";
  tr.appendChild(qtyTd);

  // Auth ID (always visible)
  const authTd = document.createElement("td");
  authTd.textContent = r.authID || "";
  authTd.className = "nowrap-col";
  authTd.style.padding = "6px";
  authTd.style.border = "1px solid #ccc";
  tr.appendChild(authTd);

  // Description (wrap allowed, class='description-col')
  const descTd = document.createElement("td");
  descTd.textContent = r.description || "";
  descTd.className = "description-col";
  descTd.style.padding = "6px";
  descTd.style.border = "1px solid #ccc";
  tr.appendChild(descTd);

  // Net Total (2 decimals, with source)
  const netTd = document.createElement("td");
  netTd.textContent = (parseFloat(r.netTotal || 0)).toFixed(2) + " (xml)";
  netTd.className = "nowrap-col";
  netTd.style.padding = "6px";
  netTd.style.border = "1px solid #ccc";
  tr.appendChild(netTd);

  // Payer Share (2 decimals, with source)
  const payerTd = document.createElement("td");
  payerTd.textContent = (parseFloat(xls["Payer Share"] || 0)).toFixed(2) + " (xlsx)";
  payerTd.className = "nowrap-col";
  payerTd.style.padding = "6px";
  payerTd.style.border = "1px solid #ccc";
  tr.appendChild(payerTd);

  // Status
  const statusTd = document.createElement("td");
  statusTd.textContent = xls["Status"] || xls.status || "";
  statusTd.className = "nowrap-col";
  statusTd.style.padding = "6px";
  statusTd.style.border = "1px solid #ccc";
  tr.appendChild(statusTd);

  // Remarks (summary only)
  const remarksTd = document.createElement("td");
  if (r.unknown && r.remarks && r.remarks.length) {
    remarksTd.textContent = r.remarks[0];
  } else if (r.remarks && r.remarks.length) {
    remarksTd.innerHTML = `<div>${r.remarks[0]}${r.remarks.length > 1 ? " (+)" : ""}</div>`;
    remarksTd.title = r.remarks.map(s => s && !s.endsWith('.') ? s + '.' : s).join('\n');
  } else {
    remarksTd.textContent = "";
  }
  remarksTd.className = "wrap-col description-col";
  remarksTd.style.padding = "6px";
  remarksTd.style.border = "1px solid #ccc";
  tr.appendChild(remarksTd);

  // Details button (opens modal)
  const detailsTd = document.createElement("td");
  detailsTd.style.padding = "6px";
  detailsTd.style.border = "1px solid #ccc";
  const detailsBtn = document.createElement("button");
  detailsBtn.textContent = "View";
  detailsBtn.className = "details-btn";
  detailsBtn.setAttribute("data-result-idx", idx);
  detailsBtn.setAttribute("data-claim-id", r.claimId);
  detailsBtn.setAttribute("data-code", r.code);
  detailsBtn.style.padding = "2px 10px";
  detailsBtn.style.fontSize = "13px";
  detailsBtn.style.borderRadius = "4px";
  detailsBtn.style.border = "1px solid #bbb";
  detailsBtn.style.background = "#f6f8fa";
  detailsBtn.style.cursor = "pointer";
  detailsBtn.onmouseover = function() {
    this.style.background = "#eaeaea";
  };
  detailsBtn.onmouseout = function() {
    this.style.background = "#f6f8fa";
  };
  detailsTd.appendChild(detailsBtn);
  tr.appendChild(detailsTd);

  // Optionally, add a badge if this code is grouped in this claim
  if (codeGroup && codeGroup.activities.length > 1) {
    tr.setAttribute("data-grouped", "true");
    tr.style.fontWeight = "bold";
    tr.title = `Grouped: ${codeGroup.activities.length} activities for code ${r.code} in claim ${r.claimId}`;
  }

  return tr;
}

function setupDetailsModal(results, claimCodeSums) {
  let modal = document.getElementById("details-modal");
  if (!modal) {
    modal = document.createElement("div");
    modal.id = "details-modal";
    modal.className = "modal";
    modal.innerHTML = `
      <div class="modal-content" id="modalContent">
        <span class="close" tabindex="0" role="button" aria-label="Close">&times;</span>
        <div id="modal-body"></div>
      </div>
    `;
    document.body.appendChild(modal);
  }
  const modalBody = modal.querySelector("#modal-body");
  const closeBtn = modal.querySelector(".close");
  const modalContent = modal.querySelector(".modal-content");

  // Draggable modal
  let isDragging = false, startX, startY, initialLeft, initialTop;
  modalContent.onmousedown = function(e) {
    if (!e.target.classList.contains('close')) {
      isDragging = true;
      modalContent.classList.add('draggable');
      startX = e.clientX;
      startY = e.clientY;
      const rect = modalContent.getBoundingClientRect();
      initialLeft = rect.left;
      initialTop = rect.top;
      document.body.style.userSelect = 'none';
      e.preventDefault();
    }
  };
  document.onmousemove = function(e) {
    if (isDragging) {
      let dx = e.clientX - startX, dy = e.clientY - startY;
      modalContent.style.position = 'fixed';
      modalContent.style.left = (initialLeft + dx) + 'px';
      modalContent.style.top = (initialTop + dy) + 'px';
      modalContent.style.margin = 0;
    }
  };
  document.onmouseup = function() {
    if (isDragging) {
      isDragging = false;
      modalContent.classList.remove('draggable');
      document.body.style.userSelect = '';
    }
  };

  closeBtn.onclick = () => {
    modal.style.display = "none";
    modalBody.innerHTML = "";
  };
  closeBtn.onkeydown = (e) => {
    if (["Escape", " ", "Enter"].includes(e.key)) {
      modal.style.display = "none";
      modalBody.innerHTML = "";
    }
  };
  window.addEventListener("keydown", (event) => {
    if (modal.style.display === "block" && event.key === "Escape") {
      modal.style.display = "none";
      modalBody.innerHTML = "";
    }
  });
  window.onclick = event => {
    if (event.target === modal) {
      modal.style.display = "none";
      modalBody.innerHTML = "";
    }
  };

  document.querySelectorAll(".details-btn").forEach(btn => {
    btn.onclick = function() {
      const idx = +this.dataset.resultIdx,
        claimId = this.dataset.claimId,
        code = this.dataset.code,
        r = results[idx],
        xls = r.xlsRow || {};
      const codeGroup = claimCodeSums[claimId][code];

      modalBody.innerHTML = `
        <h3 style="margin-top:0;">Details for Claim ID: ${r.claimId}, Activity ID: ${r.id}</h3>
        <table class="modal-license-table">
          <tr><th>Ordering Clinician</th><td>${r.ordering || ""}</td></tr>
          <tr><th>Auth ID</th><td>${r.authID || ""}</td></tr>
          <tr><th>Start Date</th><td>${r.start ? r.start.split(' ')[0] : ""} <span class="source-note">(xml)</span></td></tr>
          <tr><th>Ordered On</th><td>${(xls["Ordered On"] || "").split(' ')[0]} <span class="source-note">(xlsx)</span></td></tr>
          <tr><th>Denial Code</th><td>${r.denialCode || ""}</td></tr>
          <tr><th>Denial Reason</th><td>${r.denialReason || ""}</td></tr>
          <tr><th>All Remarks</th><td>${(r.remarks || []).map(m => `<div>${m}</div>`).join("") || ""}</td></tr>
        </table>
        ${r.unknown && Array.isArray(r.approvalLimitDetails?.networks) && r.approvalLimitDetails.networks.length > 0 ? `
          <h4 style="margin-top:1.5em;">${r.approvalLimitDetails.insurerName || "Insurance"} Networks — Receiver ID ${r.approvalLimitDetails.receiverID || ""}</h4>
          ${r.approvalLimitDetails.generalNote ? `<div style="margin-bottom:0.75em;"><b>Note:</b> ${r.approvalLimitDetails.generalNote}</div>` : ""}
          <table class="modal-license-table">
            <tr>
              <th>Network</th>
              <th>Approval Limit</th>
              <th>Approval Rule</th>
              <th>Basis</th>
            </tr>
            ${r.approvalLimitDetails.networks.map(network => `
              <tr>
                <td>${network.network || ""}</td>
                <td>${Number.isFinite(Number(network.limit_aed)) && Number(network.limit_aed) > 0 ? "AED " + formatApprovalAmount(network.limit_aed) : "N/A"}</td>
                <td>${network.approval_rule || (Number.isFinite(Number(network.limit_aed)) && Number(network.limit_aed) > 0 ? "Approval required at or above limit" : "")}</td>
                <td>${network.approval_basis || ""}</td>
              </tr>
            `).join("")}
          </table>
        ` : ""}
        ${r.xlsAllAuthRows && r.xlsAllAuthRows.length > 0 ? `
          <h4 style="margin-top:1.5em;">All Codes Listed in Approval${r.authID ? " — " + r.authID : ""}</h4>
          <table class="modal-license-table">
            <tr>
              <th>Item Code</th>
              <th>Member ID</th>
              <th>Status</th>
              <th>Payer Share</th>
              <th>Ordered On</th>
            </tr>
            ${r.xlsAllAuthRows.map(row => `
              <tr>
                <td>${row["Item Code"] || ""}</td>
                <td>${row["Card Number / DHA Member ID"] || ""}</td>
                <td>${row["Status"] || row["status"] || ""}</td>
                <td>${row["Payer Share"] || ""}</td>
                <td>${(row["Ordered On"] || "").split(' ')[0]}</td>
              </tr>
            `).join("")}
          </table>
        ` : ""}
        ${codeGroup && codeGroup.activities.length > 1 ? `
          <h4 style="margin-top:2em;">Grouped Calculation for Code <b>${codeGroup.activities[0].code}</b> (this claim)</h4>
          <table class="modal-license-table">
            <tr>
              <th>Activity ID</th>
              <th>Net Total</th>
              <th>Payer Share</th>
            </tr>
            ${codeGroup.activities.map(act => `
              <tr>
                <td>${act.id}</td>
                <td>${parseFloat(act.netTotal || 0).toFixed(2)} <span class="source-note">(xml)</span></td>
                <td>${parseFloat(act.xlsRow?.["Payer Share"] || 0).toFixed(2)} <span class="source-note">(xlsx)</span></td>
              </tr>
            `).join("")}
            <tr>
              <th>Total</th>
              <th>${codeGroup.sumNet.toFixed(2)} <span class="source-note">(xml)</span></th>
              <th></th>
            </tr>
          </table>
        ` : ""}
        <details>
          <summary>Full Row Data</summary>
          <pre id="licenseHistoryText">${JSON.stringify(r, null, 2)}</pre>
        </details>
      `;
      modal.style.display = "block";
      // Center modal if not dragged yet
      modalContent.style.position = '';
      modalContent.style.left = '';
      modalContent.style.top = '';
      modalContent.style.margin = '';
      setTimeout(() => { closeBtn.focus(); }, 0);
    };
  });
}

// === MAIN PROCESSING ===
function postProcessResults(results) {
  const container = document.getElementById("results");
  // DON'T clear container - table is already rendered by renderResults()

  const total = results.length;
  const invalidEntries = results.filter(r => !r.unknown && r.remarks.length > 0);
  const invalidCount = invalidEntries.length;
  const validCount   = total - invalidCount;
  const pctValid     = total ? ((validCount / total) * 100).toFixed(1) : "0.0";

  // 1) Show summary at the top (prepend before table)
  const summary = document.createElement("div");
  summary.className = "alert alert-info mb-3";
  summary.innerHTML = `<strong>Validation Summary:</strong> ${validCount} valid / ${total} total (${pctValid}% valid)`;
  container.insertBefore(summary, container.firstChild);

  // 2) If any invalid, show export button (add to summary)
  if (invalidCount > 0) {
    const btn = document.createElement("button");
    btn.textContent = `Export ${invalidCount} Invalid Entries`;
    btn.id = "exportInvalidBtn";
    btn.className = "btn btn-sm btn-danger ms-3";
    summary.appendChild(btn);

    btn.addEventListener("click", () => {
      // Build array of objects matching your table headers
      const headers = [
        "Claim ID","Member ID","Activity ID","Code","Qty","Description","Net Total",
        "Payer Share","Ordering Clinician","Auth ID","Start Date",
        "Ordered On","Status","Denial Code","Denial Reason","Remarks"
      ];

      const data = invalidEntries.map(r => {
        const x = r.xlsRow || {};
        return {
          "Claim ID": r.claimId,
          "Member ID": r.memberId,
          "Activity ID": r.id,
          "Code": r.code,
          "Qty": r.qty || "",
          "Description": r.description,
          "Net Total": r.netTotal,
          "Payer Share": x["Payer Share"] || "",
          "Ordering Clinician": r.ordering,
          "Auth ID": r.authID,
          "Start Date": r.start,
          "Ordered On": x["Ordered On"] || "",
          "Status": x["Status"] || x.status || "",
          "Denial Code": x["Denial Code (if any)"] || "",
          "Denial Reason": x["Denial Reason (if any)"] || "",
          "Remarks": r.remarks.map(s => s && !s.endsWith('.') ? s + '.' : s).join("; ")
        };
      });

      // Use SheetJS to export
      const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.json_to_sheet(data, { header: headers });
      XLSX.utils.book_append_sheet(wb, ws, "InvalidEntries");
      XLSX.writeFile(wb, `invalid_entries_${Date.now()}.xlsx`);
    });
  }
}

/********************
 * UNIFIED ENTRY POINT *
 ********************/
// Simplified entry point for unified checker - reads files, validates, renders
async function runAuthsCheck() {
  const xmlFileInput = document.getElementById('xmlInput');
  const xlsxFileInput = document.getElementById('xlsxInput');
  const statusDiv = document.getElementById('uploadStatus');
  
  // Clear status
  if (statusDiv) statusDiv.textContent = '';
  
  // Get XML file - try input element first, then fall back to unified cache
  let xmlFile = xmlFileInput?.files?.[0];
  if (!xmlFile && window.unifiedCheckerFiles && window.unifiedCheckerFiles.xml) {
    xmlFile = window.unifiedCheckerFiles.xml;
    console.log('[AUTHS] Using XML file from unified cache:', xmlFile.name);
  }
  
  // Get XLSX file - try input element first, then fall back to unified cache
  let xlsxFile = xlsxFileInput?.files?.[0];
  if (!xlsxFile && window.unifiedCheckerFiles && window.unifiedCheckerFiles.auth) {
    xlsxFile = window.unifiedCheckerFiles.auth;
    console.log('[AUTHS] Using Auth file from unified cache:', xlsxFile.name);
  }
  
  // Eligibility is optional for most authorization checks, but it is used for
  // 76815 Thiqa/Nextcare and maternity 768-series eligibility-or-approval.
  const eligibilityFile =
    document.getElementById('eligibilityInput')?.files?.[0] ||
    window.unifiedCheckerFiles?.eligibility ||
    null;

  // Validate files are uploaded
  if (!xmlFile) {
    if (statusDiv) statusDiv.textContent = 'Please select an XML file first.';
    return null;
  }
  if (!xlsxFile) {
    if (statusDiv) statusDiv.textContent = 'Please select an authorization XLSX file first.';
    return null;
  }
  
  try {
    if (statusDiv) statusDiv.textContent = 'Processing...';
    
    // Load authorization rules and insurance approval-limit configuration.
    await Promise.all([
      loadAuthRules(),
      loadEndoAuthCodes(),
      loadInsuranceApprovalLimits()
    ]);
    
    // Parse XML file (returns { doc, receiverID })
    const xmlResult = await parseXMLFile(xmlFile);
    if (!xmlResult || !xmlResult.doc) {
      throw new Error('Failed to parse XML file');
    }
    
    // Parse XLSX file
    const xlsxData = await parseXLSXFile(xlsxFile);
    if (!Array.isArray(xlsxData)) {
      throw new Error('Invalid authorization file structure - expected array of rows');
    }
    
    const eligibilityIndex = eligibilityFile
      ? await parseEligibilityIndexForAuth(eligibilityFile)
      : null;

    // Validate claims against authorizations (pass receiverID to skip validation for HAAD)
    const results = validateClaims(xmlResult.doc, xlsxData, xmlResult.receiverID, {
      eligibilityIndex,
      claimTypeMode: document.querySelector('input[name="claimTypeGlobal"]:checked')?.value || ''
    });
    console.log('[DEBUG] Auth validation complete:', {
      resultsCount: results.length,
      xmlClaimCount,
      xlsxAuthCount,
      hasAuthRules: Object.keys(authRules).length > 0,
      receiverID: xmlResult.receiverID
    });
    
    // Build and return table
    const tableElement = buildResultsTable(results);
    postProcessResults(results);
    
    if (statusDiv) statusDiv.textContent = `Processed ${results.length} authorization activities`;
    
    return tableElement;
  } catch (error) {
    console.error('Authorization check error:', error);
    if (statusDiv) statusDiv.textContent = 'Processing failed: ' + error.message;
    const errorDiv = document.createElement('div');
    errorDiv.className = 'error';
    errorDiv.style.cssText = 'color: red; padding: 20px; border: 1px solid red; margin: 10px;';
    errorDiv.innerHTML = `<strong>Authorization Checker Error:</strong><br>${error.message}`;
    return errorDiv;
  }
}

// Finally, modify your handleRun() to call postProcessResults after renderResults:
async function handleRun() {
  try {
    await Promise.all([
      loadAuthRules(),
      loadEndoAuthCodes(),
      loadInsuranceApprovalLimits()
    ]);
    const results = validateClaims(parsedXmlDoc, parsedXlsxData, parsedReceiverID, {
      claimTypeMode: document.querySelector('input[name="claimTypeGlobal"]:checked')?.value || ''
    });
    renderResults(results);
    postProcessResults(results);
  } catch (err) {
    console.error("Processing error:", err);
  }
}

document.addEventListener('DOMContentLoaded', function() {
  try {
    const processBtn = document.getElementById('processBtn');
    if (processBtn) {
      processBtn.addEventListener('click', handleRun);
    }
    ["xmlInput", "xlsxInput"].forEach(id => {
      const el = document.getElementById(id);
      if (el) {
        el.addEventListener("change", async (event) => {
          const file = event.target.files[0];
          if (!file) return;
          if (id === "xmlInput") {
            currentXmlFile = file;
            xmlClaimCount = -1;
            try {
              const xmlResult = await parseXMLFile(currentXmlFile);
              parsedXmlDoc = xmlResult.doc;
              parsedReceiverID = xmlResult.receiverID;
            } catch (e) { 
              parsedXmlDoc = null;
              parsedReceiverID = '';
            }
          } else if (id === "xlsxInput") {
            currentXlsxFile = file;
            xlsxAuthCount = -1;
            try {
              parsedXlsxData = await parseXLSXFile(currentXlsxFile);
            } catch (e) { parsedXlsxData = null; }
          }
          updateStatus();
        });
      }
    });
  } catch (error) {
    console.error('[AUTHS] DOMContentLoaded initialization error:', error);
  }
});

    // Expose function globally for unified checker
    window._authTestApi = { normalizeMemberId, normalizeProcedureCode, mapXLSXData, resolveAuthorizationRows, validateActivity, validateClaims };
    window.runAuthsCheck = runAuthsCheck;

  } catch (error) {
    console.error('[CHECKER-ERROR] Failed to load checker:', error);
    console.error(error.stack);
  }
})();
