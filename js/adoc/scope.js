/* ADOC / scope.js — effective-date, class and service-scope rules.
 * References: DoH ADOC v2.0 Definitions/Counting Rules and 2027 tariff.
 * Keep clinical scope decisions separate from tariff arithmetic and XML rendering.
 */
(function(root) {
  'use strict';

  const EFFECTIVE_DATE_KEY = '2027-01-01';
  const ADOC_ACTIVITY_TYPE = '11';
  const ADOC_CODE_PATTERN = /^[PCSDM]\d{2}$/i;

  // ADOC v2.0 Classification Mapping Tool / Price List supplied by the user.
  // Each series is consecutive in v2.0. Keep this registry version-specific;
  // it is never applied to claims without -AD or before 01-Jan-2027.
  const V2_CLASS_COUNTS = Object.freeze({ P: 17, C: 56, S: 31, D: 7, M: 4 });
  const VALID_CLASS_CODES = new Set(
    Object.entries(V2_CLASS_COUNTS).flatMap(([series, count]) =>
      Array.from({ length: count }, (_, index) =>
        series + String(index + 1).padStart(2, '0'))
    )
  );

  // All ADOC gross base prices live in tariff.js, sourced from the 2027
  // Mandatory Tariff. Legacy CPT facility factors never apply here.
  const tariff = root.AdocTariff2027 ||
    (typeof require === 'function' ? require('./tariff.js') : null);
  if (!tariff) throw new Error('Load ADOC tariff.js before scope.js');

  function getAdocBasePrice(code) {
    return tariff.getBasePrice(code);
  }

  const IN_SCOPE_ENCOUNTER_TYPES = new Set(['1', '10', '103']);
  const SELF_PAY_MARKERS = new Set(['CASH', 'SELF', 'SELFPAY', 'SELF PAY', 'SELF-PAY']);

  const DOH_PENDING = Object.freeze({
    schema: [
      'Final 2027 Claims & Adjudication Rules / production XML reporting specification.',
      'Authoritative rule defining when an otherwise outpatient encounter must carry an ADOC service event.',
      'Final exceptions for primary care, diagnostics ordered from out-of-scope settings, and other excluded services.'
    ],
    observations: [
      'Official ClinicianPrivileging observation Type/Code/Value representation.',
      'Any other mandatory ADOC observations and activity-level observation cardinality rules.',
      'Production examples for secondary/zero-value ADOC activities.'
    ],
    clinician: [
      'Authoritative machine-readable ADOC class-to-usual-provider mapping.',
      'Final clinician privileging rules and the source of truth for provider-granted/DoH privileges.',
      'Rules for specialties that legitimately span multiple ADOC classes.'
    ],
    pricing: [
      'The v2.0 base prices are available for lookup; full contracted prices still require external evidence.',
      'Evidence and rules for applying v2.0 adjusters, contractual multipliers, rounding and patient-share.',
      'Final Counting Rules governing highest-priced same-series selection and zero-value secondary classes.'
    ],
    counting: [
      'Full ADOC Counting Rules, including all general and supplementary counting rules.',
      'Rules for cross-claim same-patient/same-clinician/same-day grouping and diagnostic services.'
    ]
  });

  function directText(parent, tagName) {
    if (!parent) return '';
    const children = parent.children ? Array.from(parent.children) : [];
    const direct = children.find(child => child.tagName === tagName);
    if (direct) return String(direct.textContent || '').trim();
    const fallback = parent.getElementsByTagName?.(tagName)?.[0];
    return fallback ? String(fallback.textContent || '').trim() : '';
  }

  function normalize(value) {
    return String(value == null ? '' : value).trim();
  }

  function normalizeUpper(value) {
    return normalize(value).toUpperCase();
  }

  function parseDateKey(value) {
    const raw = normalize(value);
    if (!raw) return '';
    const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
    const dmy = raw.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})/);
    if (dmy) {
      const day = dmy[1].padStart(2, '0');
      const month = dmy[2].padStart(2, '0');
      return `${dmy[3]}-${month}-${day}`;
    }
    const parsed = new Date(raw);
    if (Number.isNaN(parsed.getTime())) return '';
    const y = parsed.getFullYear();
    const m = String(parsed.getMonth() + 1).padStart(2, '0');
    const d = String(parsed.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function getEncounter(claim) {
    return claim?.getElementsByTagName?.('Encounter')?.[0] || null;
  }

  // Claim ID suffix is the sole ADOC claim identifier. An ADOC-shaped
  // Activity.Code or Activity.Type 11 does not make another claim ADOC.
  function hasAdocClaimSuffix(claim) {
    return /-AD$/i.test(normalize(directText(claim, 'ID')));
  }

  function getEncounterDateKey(claim) {
    const encounter = getEncounter(claim);
    // Use the service's START date for the 01-Jan-2027 gate. An end date
    // after go-live does not make an encounter which started earlier eligible.
    // Do not activate ADOC on an unverified/missing start date.
    return parseDateKey(
      directText(encounter, 'Start') ||
      directText(claim, 'EncounterStart')
    );
  }

  function isEffectiveForClaim(claim) {
    const dateKey = getEncounterDateKey(claim);
    return !!dateKey && dateKey >= EFFECTIVE_DATE_KEY;
  }

  function getClaimPayerID(claim) {
    return normalizeUpper(directText(claim, 'PayerID'));
  }

  function isSelfPayClaim(claim, options = {}) {
    const explicit = normalizeUpper(options.payerID || getClaimPayerID(claim));
    if (!explicit) return false;
    return SELF_PAY_MARKERS.has(explicit) ||
      explicit.includes('CASH') ||
      explicit.includes('SELF PAY') ||
      explicit.includes('SELFPAY');
  }

  function getClaimMode(options = {}) {
    return normalizeUpper(options.claimTypeMode);
  }

  function getActivities(claim) {
    return Array.from(claim?.getElementsByTagName?.('Activity') || []);
  }

  function getActivityInfo(activity) {
    return {
      node: activity,
      id: directText(activity, 'ID'),
      type: normalize(directText(activity, 'Type')),
      code: normalizeUpper(directText(activity, 'Code')),
      net: Number.parseFloat(directText(activity, 'Net')),
      clinician: normalizeUpper(
        directText(activity, 'Clinician') ||
        directText(activity, 'OrderingClinician')
      )
    };
  }

  function isAdocCode(code) {
    return ADOC_CODE_PATTERN.test(normalizeUpper(code));
  }

  function isAdocActivity(activity) {
    const info = activity?.node ? activity : getActivityInfo(activity);
    return info.type === ADOC_ACTIVITY_TYPE || isAdocCode(info.code);
  }

  function getScopeDecision(claim, options = {}) {
    const adocClaim = hasAdocClaimSuffix(claim);
    const effective = isEffectiveForClaim(claim);
    const mode = getClaimMode(options);
    const selfPay = isSelfPayClaim(claim, options);
    const encounterType = normalize(directText(getEncounter(claim), 'Type'));

    if (!adocClaim) {
      return { active: false, applicable: false, reason: 'no-adoc-claim-suffix', encounterType };
    }

    // Preserve the existing 01-Jan-2027 ADOC validation effective date.
    if (!effective) {
      return { active: false, applicable: false, reason: 'before-effective-date', encounterType };
    }

    if (mode === 'DENTAL') {
      return { active: true, applicable: false, reason: 'dental-excluded', encounterType };
    }

    if (selfPay) {
      return { active: true, applicable: false, reason: 'self-pay-excluded', encounterType };
    }

    if (mode && mode !== 'MEDICAL') {
      return { active: true, applicable: false, reason: 'non-medical-mode', encounterType };
    }

    return {
      active: true,
      applicable: true,
      reason: 'medical-insured-candidate',
      encounterType,
      encounterTypeInScope: IN_SCOPE_ENCOUNTER_TYPES.has(encounterType)
    };
  }

  function finding(ruleId, remark, extra = {}) {
    return {
      ruleId,
      status: extra.status || 'Invalid',
      remark,
      activityID: extra.activityID || '',
      code: extra.code || '',
      source: 'ADOC v2.0 class registry (existing 2027 scope)'
    };
  }

  function validateSchemaClaim(claim, options = {}) {
    const findings = [];
    const scope = getScopeDecision(claim, options);
    if (!scope.active) return findings;

    const activities = getActivities(claim).map(getActivityInfo);
    const adocActivities = activities.filter(isAdocActivity);
    if (!adocActivities.length) return findings;

    // Dental and self-pay remain excluded under the existing ADOC scope.
    if (!scope.applicable) {
      const label = scope.reason === 'dental-excluded'
        ? 'Dental services'
        : scope.reason === 'self-pay-excluded'
          ? 'Self-pay activities'
          : 'This claim type';
      findings.push(finding(
        'ADOC_SCOPE_EXCLUDED',
        `${label} are outside ADOC scope and must not be reported as ADOC activities.`
      ));
      return findings;
    }

    if (!scope.encounterTypeInScope) {
      findings.push(finding(
        'ADOC_ENCOUNTER_SCOPE',
        `ADOC activity is not valid for Encounter Type ${scope.encounterType || '(blank)'}. Existing ADOC scope permits outpatient Encounter Types 1, 10 and 103.`
      ));
    }

    adocActivities.forEach(activity => {
      if (activity.type === ADOC_ACTIVITY_TYPE && !isAdocCode(activity.code)) {
        findings.push(finding(
          'ADOC_CODE_FORMAT',
          `Activity Type 11 requires an ADOC class code in the form Pxx, Cxx, Sxx, Dxx or Mxx; found "${activity.code || '(blank)'}".`,
          activity
        ));
      }

      if (isAdocCode(activity.code) && !VALID_CLASS_CODES.has(activity.code)) {
        findings.push(finding(
          'ADOC_UNKNOWN_CLASS',
          `ADOC class ${activity.code} is not listed in the uploaded ADOC v2.0 reference.`,
          activity
        ));
      }

      if (isAdocCode(activity.code) && activity.type !== ADOC_ACTIVITY_TYPE) {
        findings.push(finding(
          'ADOC_ACTIVITY_TYPE',
          `ADOC class ${activity.code} must be reported with Activity Type 11; found Type ${activity.type || '(blank)'}.`,
          activity
        ));
      }
    });

    return findings;
  }

  // ADOC D-Series diagnostic services do not need a new pre-authorization.
  // This is deliberately narrower than "all CPTs beginning with 7 or 8":
  // the diagnostic must be part of an in-scope -AD claim containing a D-Series
  // Activity Type 11 class. Pre-2027 FFS, Enhanced and unrelated claims retain
  // their existing authorization requirements.
  function isDSeriesDiagnosticAuthorizationExempt(claim, activity, options = {}) {
    const scope = getScopeDecision(claim, options);
    if (!scope.active || !scope.applicable || !scope.encounterTypeInScope) return false;

    const receiver = normalizeUpper(options.receiverID);
    const programme = normalizeUpper(options.programme || options.program || '');
    const payer = getClaimPayerID(claim);
    const explicitAbm = /\bABM\b/.test(programme) || /\bABM\b/.test(payer);
    // D001 = Thiqa; D004 = Daman Basic. ABM needs positive programme evidence.
    // Daman Enhanced (A001) is still reimbursed via FFS and is not exempt.
    if (receiver !== 'D001' && receiver !== 'D004' && !explicitAbm) return false;

    const info = getActivityInfo(activity);
    // Standard five-digit lab (8xxxx) / radiology (7xxxx) medical procedures.
    if (!/^[78]\d{4}$/.test(info.code) || info.type === ADOC_ACTIVITY_TYPE) return false;

    return getActivities(claim).some(item => {
      const entry = getActivityInfo(item);
      return entry.type === ADOC_ACTIVITY_TYPE && /^D0[1-7]$/.test(entry.code);
    });
  }

  // GP / Family Medicine primary care is outside ADOC. Check performing
  // clinicians on the actual ADOC service event, not a specialist's unrelated
  // ordering clinician. DoH v2.0 section 1.3 explicitly allows clinicians
  // privileged to practise under another specialty; the caller can supply
  // evidenced privileged license IDs to suppress those exceptional cases.
  function isPrimaryCareSpecialty(specialty) {
    const normalized=normalizeUpper(specialty).replace(/[._-]+/g,' ').replace(/\s+/g,' ').trim();
    return /\bGENERAL PRACTITIONER\b|\bGENERAL PRACTICE\b|\bFAMILY MEDICINE\b|\bFAMILY PRACTICE\b|\bFAMILY PHYSICIAN\b/.test(normalized)
      || normalized==='GP';
  }

  function validatePrimaryCareClinicians(claim, options = {}) {
    const scope=getScopeDecision(claim,options);
    if(!scope.active || !scope.applicable || !scope.encounterTypeInScope)return [];
    const specialties=options.clinicianSpecialtyMap;
    const names=options.clinicianNameMap;
    if(!specialties?.get)return [];
    const privileged=options.privilegedClinicianLicenses;
    const isPrivileged=license=>privileged?.has?.(license) || privileged?.includes?.(license);
    const findings=[];
    const seen=new Set();
    for(const act of getActivities(claim)){
      // An ADOC service is led by its Activity Type 11 clinician. Do not
      // invalidate the specialist event based only on a GP ordering a lab,
      // or on an unrelated performing clinician on a supporting CPT line.
      const type=directText(act,'Type');
      const code=normalizeUpper(directText(act,'Code'));
      if(type!==ADOC_ACTIVITY_TYPE || !isAdocCode(code))continue;
      const license=normalizeUpper(directText(act,'Clinician'));
      if(!license || seen.has(license) || isPrivileged(license))continue;
      const specialty=normalize(specialties.get(license));
      if(!isPrimaryCareSpecialty(specialty))continue;
      seen.add(license);
      const name=normalize(names?.get?.(license)) || license;
      findings.push(finding('ADOC_GP_FAMILY_MEDICINE',
        `ADOC cannot be under ${name} (${specialty})`,
        {activityID:directText(act,'ID'),code}));
    }
    return findings;
  }

  function getObservationFramework(claim, options = {}) {
    const scope = getScopeDecision(claim, options);
    if (!scope.active) return { active: false, activities: [], pending: DOH_PENDING.observations };
    return {
      active: true,
      applicable: scope.applicable,
      activities: getActivities(claim).map(getActivityInfo).filter(isAdocActivity),
      pending: DOH_PENDING.observations
    };
  }

  function getClinicianFramework(claim, options = {}) {
    const scope = getScopeDecision(claim, options);
    if (!scope.active) return { active: false, activities: [], pending: DOH_PENDING.clinician };
    return {
      active: true,
      applicable: scope.applicable,
      activities: getActivities(claim).map(getActivityInfo).filter(isAdocActivity),
      pending: DOH_PENDING.clinician
    };
  }

  // Mapping workbook classifies CPT activity lines, NOT complete billable
  // events. Expose the suggested physician/non-physician classes for review,
  // but never mark the reported ADOC class wrong without Counting Rules and
  // proof of the event-leading clinician and predominant diagnosis.
  function getClassificationFramework(claim, options = {}) {
    const scope = getScopeDecision(claim, options);
    if (!scope.active || !scope.applicable) {
      return { active: scope.active, applicable: false, loaded: false, mappings: [] };
    }
    const reference = root.AdocV2Reference;
    const loaded = Boolean(reference && reference.loaded);
    const mappings = loaded ? getActivities(claim).map(getActivityInfo)
      .filter(activity => !isAdocActivity(activity))
      .map(activity => ({
        activityID: activity.id,
        cpt: activity.code,
        mapping: reference.lookupCpt(activity.code)
      }))
      .filter(row => row.mapping !== null) : [];
    return {
      active: true, applicable: true, loaded, mappings,
      advisoryOnly: true, source: 'ADOC v2.0 Classification Mapping Tool'
    };
  }

  function getPricingFramework(claim, options = {}) {
    const scope = getScopeDecision(claim, options);
    if (!scope.active) return { active: false, activities: [], pending: DOH_PENDING.pricing };
    return {
      active: true,
      applicable: scope.applicable,
      activities: getActivities(claim).map(getActivityInfo).filter(isAdocActivity),
      pending: DOH_PENDING.pricing,
      basePrices: Object.fromEntries(getActivities(claim).map(getActivityInfo)
        .filter(isAdocActivity)
        .filter(activity => VALID_CLASS_CODES.has(activity.code))
        .map(activity => [activity.code, getAdocBasePrice(activity.code)]))
    };
  }

  // Placeholder for the final cross-claim counting implementation.
  // v1.4 references General Counting Rule #3, but the Definitions Manual itself
  // says to refer to the full Counting Rules. Do not convert this into a hard
  // validator until the authoritative Counting Rules are loaded.
  function validateCountingDocument(xmlDocument, options = {}) {
    void xmlDocument;
    void options;
    return [];
  }

  const api = Object.freeze({
    EFFECTIVE_DATE_KEY,
    ADOC_ACTIVITY_TYPE,
    ADOC_CODE_PATTERN,
    VALID_CLASS_CODES,
    V2_CLASS_COUNTS,
    getAdocBasePrice,
    IN_SCOPE_ENCOUNTER_TYPES,
    DOH_PENDING,
    parseDateKey,
    getEncounterDateKey,
    hasAdocClaimSuffix,
    isEffectiveForClaim,
    isSelfPayClaim,
    getActivityInfo,
    isAdocCode,
    isAdocActivity,
    getScopeDecision,
    validateSchemaClaim,
    getObservationFramework,
    getClinicianFramework,
    getPricingFramework,
    getClassificationFramework,
    isDSeriesDiagnosticAuthorizationExempt,
    isPrimaryCareSpecialty,
    validatePrimaryCareClinicians,
    validateCountingDocument
  });

  root.AdocValidationShared = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
