// ADOC / reference.js — v2.0 class, procedure, specialty and diagnosis crosswalk.
// Source: user-provided official-format ADOC v2.0 spreadsheet (119 specialty,
// 6366 CPT and 1268 diagnosis rows). No event-level counting is inferred.
// Tables are gzip-compressed UTF-8 JSON to keep the deployed download small.
// Loaded only when a post-01-Jan-2027 claim with -AD suffix is checked.
(function(root) {
  'use strict';
  let state = null;
  let loading = null;
  // The mapping workbook contributes class/adjuster metadata. Prices come
  // exclusively from the effective 2027 Mandatory Tariff, not the older
  // base-price field embedded in the compressed mapping dataset.
  const tariff = root.AdocTariff2027 ||
    (typeof require === 'function' ? require('./tariff.js') : null);
  if (!tariff) throw new Error('Load ADOC tariff.js before reference.js');
  const DATA_DIR = '../data/';
  const FILES = Object.freeze({
    procedures: 'adoc_v2_procedures.gz.b64',
    specialties: 'adoc_v2_specialties.gz.b64',
    diagnoses: 'adoc_v2_diagnoses.gz.b64',
    classPrices: 'adoc_v2_class_prices.gz.b64'
  });
  const normalize = x => String(x == null ? '' : x).trim().toUpperCase();
  const normDiagnosis = x => normalize(x).replace(/[^A-Z0-9]/g, '');

  async function readGzipJson(key) {
    if (!FILES[key]) throw new Error('Unknown ADOC table');
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('Browser does not support gzip decompression');
    }
    const response = await fetch(DATA_DIR + FILES[key], {cache: 'force-cache'});
    if (!response.ok) throw new Error('ADOC ' + key + ' HTTP ' + response.status);
    const encoded = (await response.text()).trim();
    const binary = atob(encoded);
    const bytes = Uint8Array.from(binary, ch => ch.charCodeAt(0));
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    return JSON.parse(await new Response(stream).text());
  }

  function decodeProcedureRuns(payload) {
    if (!payload || !Array.isArray(payload.types) || typeof payload.runs !== 'string')
      throw new Error('Malformed ADOC procedure reference');
    const mappings = new Map();
    for (const record of payload.runs.split(';')) {
      const [range, physicianIndex, nonPhysicianIndex] = record.split(',');
      const physician = payload.types[Number(physicianIndex)];
      const nonPhysician = payload.types[Number(nonPhysicianIndex)];
      if (!range || !physician || !nonPhysician) throw new Error('Bad ADOC CPT mapping');
      const parts = range.split('-');
      if (parts.length === 1) {
        mappings.set(range, [physician,nonPhysician]);
      } else {
        const start = Number(parts[0]), end = Number(parts[1]);
        if (!Number.isInteger(start) || !Number.isInteger(end) || end < start || end - start > 10000)
          throw new Error('Bad ADOC CPT range');
        for (let i=start; i<=end; i++) mappings.set(String(i).padStart(parts[0].length,'0'), [physician,nonPhysician]);
      }
    }
    return mappings;
  }

  async function load() {
    if (state) return state;
    if (loading) return loading;
    loading = (async () => {
      const [procedures, specialties, diagnoses, classPrices] = await Promise.all(
        ['procedures','specialties','diagnoses','classPrices'].map(readGzipJson)
      );
      const data = {
        procedures: decodeProcedureRuns(procedures),
        specialties: Array.isArray(specialties) ? specialties : [],
        diagnoses: Array.isArray(diagnoses) ? diagnoses : [],
        classPrices: new Map(Object.entries(classPrices || {}))
      };
      if (data.procedures.size !== 6366 || data.specialties.length !== 119 ||
          data.diagnoses.length !== 1268 || data.classPrices.size !== 115) {
        throw new Error('Incomplete ADOC v2.0 mapping/price reference');
      }
      state = data;
      return state;
    })();
    try { return await loading; } finally { loading = null; }
  }

  // Metadata only: no contractual multipliers, event pricing or eligibility
  // decisions are calculated from these raw adjuster factors.
  function lookupClassPrice(code) {
    const row = state?.classPrices.get(normalize(code));
    if (!row || !tariff.lookup(code)) return null;
    const factor = value => value === 'N/A' || value === '' || value == null
      ? null : Number(value);
    return {
      description: row[0],
      // Mandatory Tariff 2027 is the authoritative base-price reference.
      basePriceAED: tariff.getBasePrice(code),
      paediatric: factor(row[2]), senior: factor(row[3]),
      newPatient: factor(row[4]), telemedicine: factor(row[5]),
      followup8to14Days: factor(row[6])
    };
  }

  function lookupCpt(code, isPhysicianLed) {
    const match = state?.procedures.get(normalize(code));
    if (!match) return null;
    return isPhysicianLed === true ? match[0] :
      isPhysicianLed === false ? match[1] :
      {physicianLed: match[0], nonPhysicianLed: match[1]};
  }

  // A specialty must match all three Shafafiya dimensions. Matching by only
  // specialty text can select the wrong clinician row.
  function lookupSpecialty(major, specialty, subspecialty) {
    if (!state) return null;
    const row = state.specialties.find(r =>
      normalize(r[0]) === normalize(major) &&
      normalize(r[1]) === normalize(specialty) &&
      normalize(r[2]) === normalize(subspecialty)
    );
    return row ? {baseClass:row[3],physicianLed:row[4]==='Y',multipleClasses:row[5]==='Y'} : null;
  }

  // Only the explicitly designated predominant diagnosis should be supplied.
  // Exact > second-decimal prefix > first-decimal prefix > category prefix.
  // Never infer the predominant diagnosis from an arbitrary XML diagnosis list.
  function lookupDiagnosis(baseClass, diagnosis) {
    if (!state) return null;
    const code = normDiagnosis(diagnosis);
    const rank = {'Exact code':4,'Second decimal (all subcodes)':3,
      'First decimal (all subcodes)':2,'Category (all subcodes)':1};
    let best=null, bestRank=0;
    for(const row of state.diagnoses) {
      if (normalize(row[0]) !== normalize(baseClass)) continue;
      const key=normDiagnosis(row[1]); const rule=row[2];
      if (!key || !rank[rule]) continue;
      const matched = rule==='Exact code' ? code===key : code.startsWith(key);
      if (matched && rank[rule]>bestRank) {best=row[3];bestRank=rank[rule];}
    }
    return best;
  }

  function suggestClass({cpt,major,specialty,subspecialty,predominantDiagnosis}={}) {
    const clinician=lookupSpecialty(major,specialty,subspecialty);
    if (!clinician) return null; // No reliable clinician-lead evidence.
    const procedure=lookupCpt(cpt,clinician.physicianLed);
    if (!procedure || procedure==='N/A' || procedure==='Supporting line') return {kind:procedure||'unmapped'};
    if (procedure!=='Refer to specialty') return {kind:'direct',code:procedure};
    if(!clinician.multipleClasses) return {kind:'specialty',code:clinician.baseClass};
    const refined=predominantDiagnosis ?
      lookupDiagnosis(clinician.baseClass,predominantDiagnosis) : null;
    return {kind:refined?'diagnosis':'specialty',code:refined||clinician.baseClass,
      provisional:!predominantDiagnosis};
  }

  root.AdocV2Reference = Object.freeze({
    load,lookupClassPrice,lookupCpt,lookupSpecialty,lookupDiagnosis,suggestClass,
    decodeProcedureRuns,get loaded() {return !!state;}
  });
  if (typeof module !== 'undefined' && module.exports) module.exports = root.AdocV2Reference;
})(typeof window !== 'undefined' ? window : globalThis);
