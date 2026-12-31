'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const scope=require('../js/adoc/scope.js');
const policy=require('../js/adoc/modifiers.js');

const field=(name,value)=>node(name,String(value));
function node(name,value='',children=[]) {
  return {
    localName:name,tagName:name,textContent:String(value),children,
    getElementsByTagName(tag) {
      const result=[];
      function search(entry) {
        for(const child of entry.children || []) {
          if(child.localName===tag)result.push(child);
          search(child);
        }
      }
      search(this);return result;
    }
  };
}
const observation=(code,value,type='Text',valueType='')=>node('Observation','',[
  field('Type',type),field('Code',code),field('Value',value),
  field('ValueType',valueType)
]);
const activity=(code='C35',observations=[],type='11')=>node('Activity','',[
  field('ID','1'),field('Type',type),field('Code',code),
  field('Quantity','1'),field('Net','0'),...observations
]);
const claim=(id='WAVE1-AD',start='10/01/2027 09:30',lines=[])=>node('Claim','',[
  field('ID',id),field('PayerID','A001'),
  node('Encounter','',[field('Type','1'),field('Start',start)]),...lines
]);
const check=(c,receiverID)=>policy.validateClaim(c,{claimTypeMode:'MEDICAL',receiverID});

assert.deepEqual([...scope.SUPPORTED_RECEIVER_IDS].sort(),['D001','D004'],
  '2027 ADOC rule activation is limited to Thiqa and Daman Basic');
const legacy=claim('WAVE1-AD','10/01/2027 09:30',[
  activity('C35',[
    observation('CPT modifier','24','Text','Modifiers'),
    observation('CPT modifier','52','Text','Modifiers')
  ])
]);
for (const receiverID of ['D001','D004']) {
  const result=check(legacy,receiverID);
  assert(result.active,receiverID+' should apply ADOC');
  assert.deepEqual(result.findings.map(f=>f.remark),[
    'ADOC Modifier 24 must be replaced with FollowupExemption.',
    'ADOC Modifier 52 must be replaced with Followup14day.'
  ]);
  assert(result.findings.every(f=>f.status==='Invalid'));
}
for (const receiverID of ['A001','HAAD','C002','A025','']) {
  const result=check(legacy,receiverID);
  assert.equal(result.active,false,receiverID+' must not use ADOC rules');
  assert.equal(result.findings.length,0);
  assert.equal(scope.getScopeDecision(legacy,{
    receiverID,claimTypeMode:'MEDICAL'
  }).active,false);
}
assert(!check(claim('WAVE1-NORMAL','10/01/2027 09:30',[activity('C35',[
  observation('CPT modifier','52','Text','Modifiers')
])]),'D001').active);
assert(!check(claim('EARLY-AD','31/12/2026 23:00',[activity('C35',[
  observation('CPT modifier','52','Text','Modifiers')
])]),'D001').active);

const valid=claim('VALID-AD','10/01/2027 09:30',[
  activity('C35',[
    observation('Followup14day','3750'),
    observation('FollowupExemption','3751'),
    observation('NewPatient','3750'),
    observation('ClinicianPrivilegingIndicator','3751'),
    observation('MultipleClinicianIndicator','3752'),
    observation('GroupSessionIndicator','3753'),
    observation('Followup7day','3751')
  ])
]);
assert.deepEqual(check(valid,'D001').findings,[],
  'Seven properly formatted indicators should not generate errors');

const wrong=claim('BAD-AD','10/01/2027 09:30',[
  activity('C35',[
    observation('followup14day','3750'),
    observation('FollowupExemption','Y'),
    observation('NewPatient','3750','TEXT'),
    observation('ClinicianPrivilegingIndicator','3752'),
    observation('Followup14day','3750'),
    observation('Followup14day','3751')
  ]),
  activity('99213',[observation('Followup7day','3750')],'3')
]);
const result=check(wrong,'D004');
assert.deepEqual(result.findings.map(f=>f.ruleId),[
  'ADOC_INDICATOR_CASE',
  'ADOC_INDICATOR_VALUE',
  'ADOC_INDICATOR_TYPE',
  'ADOC_INDICATOR_VALUE',
  'ADOC_INDICATOR_DUPLICATE',
  'ADOC_INDICATOR_ACTIVITY'
]);

// A LOINC observation with value '52' is not a CPT modifier.
const loinc=claim('LOINC-AD','10/01/2027 09:30',[
  activity('C35',[observation('SomeLOINC','52','Numeric','Numeric')])
]);
assert.equal(check(loinc,'D001').findings.length,0);

const other=claim('REVIEW-AD','10/01/2027 09:30',[
  activity('C35',[observation('CPT modifier','50','Text','Modifiers')])
]);
assert.deepEqual(check(other,'D001').findings.map(f=>f.status),['Unknown'],
  'Legacy Modifier 50 price/factor checks must not be applied as ADOC invalidities');

const modifierSource=fs.readFileSync(
  path.join(__dirname,'../js/checker_modifiers.js'),'utf8');
assert(modifierSource.includes('root.AdocModifierRules?.validateClaim'),
  'The operational Modifier Checker must call ADOC rules');
assert(modifierSource.includes('createAdocResultRows(xmlData)'));
assert(modifierSource.includes('xmlData.adocClaimIDs?.has(claimID)'),
  'ADOC must not be given inferred mandatory 25/50 modifiers');
assert(modifierSource.includes('standardRecords=xmlData.records.filter'),
  'ADOC 24/52 must not undergo old VOI and factor rules');
console.log('PASS: ADOC modifier 24/52 replacements, seven indicator formats, dates and D001/D004-only scope.');
