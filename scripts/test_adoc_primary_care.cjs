'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const adoc=require('../js/adoc/scope.js');

function element(name,text='',children=[]) {
  const node={tagName:name,localName:name,textContent:String(text),children};
  node.getElementsByTagName=tag=>{
    const hits=[];
    const visit=n=>{
      for(const child of n.children) {
        if(child.tagName===tag)hits.push(child);
        visit(child);
      }
    };
    visit(node);return hits;
  };
  return node;
}
const val=(name,text)=>element(name,text);
function claim(id,date,activities,type='1'){
  return element('Claim','',[
    val('ID',id),val('PayerID','E001'),
    element('Encounter','',[val('Type',type),val('Start',date)]),
    ...activities
  ]);
}
const act=(id,type,code,clinician,ordering='')=>element('Activity','',[
  val('ID',id),val('Type',type),val('Code',code),
  val('Clinician',clinician),val('OrderingClinician',ordering)
]);
const specialtyMap=new Map([
  ['GD-GP','General Practitioner'],['GD-FM','Family Medicine'],
  ['GD-SPEC','Ophthalmology'],['GD-GEN','General Medicine']
]);
const nameMap=new Map([
  ['GD-GP','Dr Example GP'],['GD-FM','Dr Example Family'],
  ['GD-SPEC','Dr Example Specialist']
]);
const options={claimTypeMode:'MEDICAL',receiverID:'D001',clinicianSpecialtyMap:specialtyMap,
  clinicianNameMap:nameMap};
const findings=cl=>adoc.validatePrimaryCareClinicians(cl,options).map(f=>f.remark);

assert(adoc.isPrimaryCareSpecialty('General Practitioner'));
assert(adoc.isPrimaryCareSpecialty('Family Medicine'));
assert(adoc.isPrimaryCareSpecialty('GP'));
assert(adoc.isPrimaryCareSpecialty('Family Practice'));
assert(!adoc.isPrimaryCareSpecialty('Ophthalmology'));
assert(!adoc.isPrimaryCareSpecialty('General Medicine'));

const gp=claim('GP-AD','20/01/2027 11:00',[
  act('1','11','C03','GD-GP'),act('2','11','C04','GD-GP')
]);
assert.deepEqual(findings(gp),[
  'ADOC cannot be under Dr Example GP (General Practitioner)'
],'GP should be invalid exactly once per clinician and use actual name/specialty');

const family=claim('FAMILY-AD','20/01/2027 11:00',[
  act('1','11','C03','GD-FM')
]);
assert.deepEqual(findings(family),[
  'ADOC cannot be under Dr Example Family (Family Medicine)'
]);

const orderedByGP=claim('SPECIALIST-AD','20/01/2027 11:00',[
  act('1','11','C55','GD-SPEC','GD-GP'),
  act('2','3','92133','GD-GP','GD-GP')
]);
assert.deepEqual(findings(orderedByGP),[],
 'Ordering clinician or incidental supporting CPT must not invalidate a specialist-led ADOC event');

assert.deepEqual(findings(claim('NORMAL','20/01/2027 11:00',[
  act('1','11','C03','GD-GP')
])),[],'Non-AD claim unaffected');
assert.deepEqual(findings(claim('EARLY-AD','31/12/2026 11:00',[
  act('1','11','C03','GD-GP')
])),[],'Before effective date unaffected');
assert.deepEqual(findings(claim('INPATIENT-AD','20/01/2027 11:00',[
  act('1','11','C03','GD-GP')
],'3')),[],'Out-of-scope encounter unaffected');
assert.deepEqual(adoc.validatePrimaryCareClinicians(gp,{
  ...options,privilegedClinicianLicenses:new Set(['GD-GP'])
}),[],'Documented privileged GP may perform an ADOC event under another specialty');
assert.deepEqual(findings(claim('GENERAL-AD','20/01/2027 11:00',[
  act('1','11','C03','GD-GEN')
])),[],'General Medicine must not be confused with General Practitioner');

const schema=fs.readFileSync(path.join(__dirname,'../js/checker_schema.js'),'utf8');
assert(schema.includes("window.AdocValidationShared.validatePrimaryCareClinicians?.(claim"),
 'The actual Schema Checker must call this rule');
assert(schema.includes("clinicianNameMap.set(license, name)"),
 'Schema should resolve clinician names from its Clinician License reference');
console.log('PASS: GP/Family Medicine ADOC validation, exact remark, clinician names, scope and privileged-specialty exception.');
