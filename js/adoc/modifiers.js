/* ADOC / modifiers.js — 2027 Wave 1 modifier and indicator checks.
 *
 * Source: DoH Abu Dhabi "ADOC Go-Live — Technical Details", December 2026,
 * workshop slides 6, 13–14, 16 and 18–19.
 *
 * Only ReceiverID D001 (Thiqa) and D004 (Daman Basic) are enabled.
 * This is an XML *pre-submission* checker, not an inference engine:
 * earlier visits and claim statuses cannot be inspected.
 *
 * In ADOC, the legacy Modifier 52 is replaced by Followup14day;
 * legacy Modifier 24 is replaced by FollowupExemption.
 * Each indicator is an Observation on the ADOC Activity Type 11 line:
 * Type=Text, Code=case-sensitive indicator name, Value=3750 (Yes) or
 * 3751 (No), with 3752/3753 only allowed for group/multi-clinician.
 */
(function(root) {
  'use strict';

  const FOLLOWUP_REPLACEMENTS = Object.freeze({
    '24': 'FollowupExemption',
    '52': 'Followup14day'
  });

  const INDICATOR_CODES = Object.freeze([
    'NewPatient',
    'Followup7day',
    'Followup14day',
    'FollowupExemption',
    'ClinicianPrivilegingIndicator',
    'MultipleClinicianIndicator',
    'GroupSessionIndicator'
  ]);

  const EXTENDED_VALUES = new Set(['MultipleClinicianIndicator','GroupSessionIndicator']);
  const YES_NO = new Set(['3750','3751']);
  const YES_NO_NA = new Set(['3750','3751','3752','3753']);
  const clean = value => String(value == null ? '' : value).trim();
  const direct = (node, name) => Array.from(node?.children || [])
    .find(child => String(child.localName || child.tagName || '') === name) || null;
  const text = (node,name) => clean(direct(node,name)?.textContent);
  const list = (node,name) => Array.from(node?.children || [])
    .filter(child => String(child.localName || child.tagName || '') === name);
  const findCanonical = code => INDICATOR_CODES.find(item =>
    item.toLowerCase() === code.toLowerCase()) || null;

  function legacyModifier(value) {
    const normalized = clean(value).toUpperCase().replace(/[^A-Z0-9]/g,'');
    if (normalized === '24' || normalized === 'VOID' || normalized === 'VOLD') return '24';
    if (normalized === '52' || normalized === 'VOIEF1') return '52';
    if (normalized === '25' || normalized === '50') return normalized;
    return '';
  }

  function validateClaim(claim, options={}) {
    const scope = root.AdocValidationShared?.getScopeDecision?.(claim,options);
    if (!scope?.active || !scope?.applicable || !scope?.encounterTypeInScope) {
      return {active:false,findings:[]};
    }

    const findings=[];
    const emit=(activity,observation,ruleId,status,remark,modifier='')=>findings.push({
      ruleId,status,remark,modifier,
      activityID:text(activity,'ID'),
      activityCode:text(activity,'Code'),
      observationCode:text(observation,'Code'),
      observationValue:text(observation,'Value'),
      observationType:text(observation,'Type')
    });

    for(const activity of list(claim,'Activity')) {
      const isAdocLine=text(activity,'Type')==='11';
      const indicatorsOnLine=new Set();
      for(const observation of list(activity,'Observation')) {
        const code=text(observation,'Code');
        const value=text(observation,'Value') || text(observation,'ValueText');
        const valueType=text(observation,'ValueType');
        const modifier=legacyModifier(value);
        const isModifier=valueType.toLowerCase()==='modifiers' ||
          code.toLowerCase()==='cpt modifier';

        if(isModifier && FOLLOWUP_REPLACEMENTS[modifier]) {
          const replacement=FOLLOWUP_REPLACEMENTS[modifier];
          emit(activity,observation,'ADOC_LEGACY_MODIFIER_'+modifier,'Invalid',
            'ADOC Modifier '+modifier+' must be replaced with '+replacement+'.',modifier);
          continue;
        }

        if(isModifier && (modifier==='25'||modifier==='50')) {
          // The workshop does not define how 25/50 interact with ADOC.
          // Never apply legacy E/M CPT tariff/facility-factor assumptions.
          emit(activity,observation,'ADOC_MODIFIER_REVIEW_'+modifier,'Unknown',
            'ADOC Modifier '+modifier+' requires coding review; legacy CPT modifier pricing does not apply.',modifier);
          continue;
        }

        const indicator=findCanonical(code);
        if(!indicator)continue;
        if(code!==indicator) {
          emit(activity,observation,'ADOC_INDICATOR_CASE','Invalid',
            'ADOC indicator '+code+' must use Code '+indicator+' (case-sensitive).');
          continue;
        }
        if(!isAdocLine) {
          emit(activity,observation,'ADOC_INDICATOR_ACTIVITY','Invalid',
            'ADOC indicator '+indicator+' must be on an Activity Type 11 line.');
          continue;
        }
        if(indicatorsOnLine.has(indicator)) {
          emit(activity,observation,'ADOC_INDICATOR_DUPLICATE','Invalid',
            'ADOC indicator '+indicator+' must not be repeated on the same activity.');
          continue;
        }
        indicatorsOnLine.add(indicator);
        if(text(observation,'Type')!=='Text') {
          emit(activity,observation,'ADOC_INDICATOR_TYPE','Invalid',
            'ADOC indicator '+indicator+' must have Type Text.');
        }
        const validValues=EXTENDED_VALUES.has(indicator)?YES_NO_NA:YES_NO;
        if(!validValues.has(value)) {
          emit(activity,observation,'ADOC_INDICATOR_VALUE','Invalid',
            'ADOC indicator '+indicator+' must use '+(
              EXTENDED_VALUES.has(indicator) ?
                '3750 (Yes), 3751 (No), 3752 (N/A) or 3753 (Not Stated).' :
                '3750 (Yes) or 3751 (No).'
            ));
        }
      }
    }

    // No missing follow-up indicator error: its necessity depends on previous
    // visits, whose existence/status this checker cannot access.
    return {active:true,findings};
  }

  const api=Object.freeze({
    FOLLOWUP_REPLACEMENTS,INDICATOR_CODES,legacyModifier,validateClaim
  });
  root.AdocModifierRules=api;
  if(typeof module!=='undefined' && module.exports) module.exports=api;
})(typeof window!=='undefined'?window:globalThis);
