/* ADOC mandatory tariff — 2027 v1.0 (effective 2027-01-01).
 * Source: user-provided "Mandatory Tariff 2027" workbook, Type = ADOC.
 *
 * These are GROSS BASE PRICES in AED, NOT expected claim Net values.
 * Do NOT apply legacy CPT/facility tariff factors to these classes.
 * Payable P/C/S/M classes require applicable adjusters and a contracted
 * multiplier for the ADOC SERIES before an expected amount can be calculated.
 * D01–D07 are expressly zero priced. null = N/A, not 0.
 */
(function(root) {
  'use strict';

  const SERIES = Object.freeze({
    P: {
      P01: 400,
      P02: 1688.39,
      P03: 592.39,
      P04: 1971.54,
      P05: 791.56,
      P06: 428.41,
      P07: 268.98,
      P08: 737.82,
      P09: 932.28,
      P10: 3669.06,
      P11: 5313.38,
      P12: 814.49,
      P13: 444.08,
      P14: 523.89,
      P15: 800.92,
      P16: 3415.64,
      P17: 853.11
    },
    C: {
      C01: 188.78,
      C02: 182.92,
      C03: 241.03,
      C04: 195.35,
      C05: 152.53,
      C06: 138.85,
      C07: 340.5,
      C08: 302.52,
      C09: 316.98,
      C10: 388.98,
      C11: 215,
      C12: 274.5,
      C13: 523.06,
      C14: 221.19,
      C15: 277.56,
      C16: 416.12,
      C17: 132.23,
      C18: 271.22,
      C19: 296.31,
      C20: 221.48,
      C21: 188.88,
      C22: 387.54,
      C23: 160.71,
      C24: 234.37,
      C25: 265.1,
      C26: 294.27,
      C27: 424.07,
      C28: 679.81,
      C29: 604.66,
      C30: 221.87,
      C31: 279.31,
      C32: 274.38,
      C33: 290.41,
      C34: 196.09,
      C35: 233.95,
      C36: 309.08,
      C37: 272.48,
      C38: 336.62,
      C39: 302.67,
      C40: 302.36,
      C41: 151.12,
      C42: 129.77,
      C43: 190.61,
      C44: 345.1,
      C45: 352.33,
      C46: 253.09,
      C47: 281.03,
      C48: 318.32,
      C49: 107.35,
      C50: 242.94,
      C51: 366.06,
      C52: 293.05,
      C53: 481.37,
      C54: 416.89,
      C55: 123.94,
      C56: 0
    },
    S: {
      S01: 178.17,
      S02: 257.32,
      S03: 212.43,
      S04: 267.04,
      S05: 289.96,
      S06: 382.78,
      S07: 159.06,
      S08: 390.67,
      S09: 911.55,
      S10: 23.14,
      S11: 182.6,
      S12: 224.26,
      S13: 89,
      S14: 225.69,
      S15: 252.58,
      S16: 215.68,
      S17: 23.81,
      S18: 123.6,
      S19: 87.72,
      S20: 33.65,
      S21: 44.31,
      S22: 204.78,
      S23: 259.95,
      S24: 215,
      S25: 171.75,
      S26: 160.9,
      S27: 212.74,
      S28: 104.95,
      S29: 1755.88,
      S30: null,
      S31: null
    },
    D: {
      D01: 0,
      D02: 0,
      D03: 0,
      D04: 0,
      D05: 0,
      D06: 0,
      D07: 0
    },
    M: {
      M01: 261.31,
      M02: 187.04,
      M03: 219.44,
      M04: 4554.58
    }
  });

  const entries = Object.entries(SERIES).flatMap(([series, records]) =>
    Object.entries(records).map(([code, basePriceAED]) => [code, Object.freeze({
      code, series, basePriceAED, effectiveDate: '2027-01-01',
      hasTariff: basePriceAED !== null,
      isZeroTariff: basePriceAED === 0
    })])
  );
  const byCode = new Map(entries);
  if (byCode.size !== 115) throw new Error('Incomplete ADOC 2027 tariff');

  function lookup(code) {
    return byCode.get(String(code || '').trim().toUpperCase()) || null;
  }

  function getBasePrice(code) {
    const record = lookup(code);
    return record ? record.basePriceAED : undefined;
  }

  const api = Object.freeze({
    VERSION: 'Mandatory Tariff 2027 v1.0',
    EFFECTIVE_DATE: '2027-01-01',
    SERIES,
    byCode,
    lookup,
    getBasePrice
  });
  root.AdocTariff2027 = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
