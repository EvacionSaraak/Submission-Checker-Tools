'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const reference = require('../js/adoc/reference.js');
const adoc = require('../js/adoc/scope.js');

function element(fields) {
  return {
    children: Object.entries(fields).map(([tagName, textContent]) =>
      ({ tagName, textContent: String(textContent) })),
    getElementsByTagName(tag) {
      return this.children.filter(node => node.tagName === tag);
    }
  };
}
function makeClaim({id='TEST-AD',start='01/01/2027 08:00',encounterType='1',
  payerID='E001', activityCode='P12', activityType='11', extraCpt=null}={}) {
  const claim=element({ID:id,PayerID:payerID});
  const encounter=element({Type:encounterType,Start:start});
  const activities=[element({ID:'A1',Code:activityCode,Type:activityType,Net:'50'})];
  if(extraCpt) activities.push(element({ID:'A2',Code:extraCpt,Type:'3',Net:'0'}));
  const original=claim.getElementsByTagName;
  claim.getElementsByTagName=function(tag) {
    if(tag==='Encounter')return [encounter];
    if(tag==='Activity')return activities;
    return original.call(this,tag);
  };
  return claim;
}
(async function main() {
  assert.equal(adoc.EFFECTIVE_DATE_KEY,'2027-01-01');
  assert.equal(adoc.VALID_CLASS_CODES.size,115);
  assert.equal(adoc.isAdocCode('M04'),true);
  for (const code of ['P12','P17','C52','C56','S30','S31','M01','M04']) {
    assert(adoc.VALID_CLASS_CODES.has(code),code+' must be a valid v2.0 class');
  }
  for (const code of ['S55','D08','P18','M05']) {
    assert(!adoc.VALID_CLASS_CODES.has(code),code+' must not be a v2.0 class');
  }
  for (const [code,amount] of Object.entries({P12:814.49,C52:293.05,C56:0,S24:215,D05:0,M01:261.31,M04:4554.58})) {
    assert.equal(adoc.getAdocBasePrice(code),amount,'Wrong v2.0 base price for '+code);
  }
  assert.equal(adoc.getAdocBasePrice('S30'),null,'N/A price must not become zero');
  assert.equal(adoc.getAdocBasePrice('S31'),null,'N/A price must not become zero');
  assert.equal(adoc.getAdocBasePrice('S55'),undefined,'Unknown class must not be priced');

  const valid=makeClaim();
  assert.equal(adoc.getScopeDecision(valid,{claimTypeMode:'MEDICAL',receiverID:'D001'}).active,true);
  assert.deepEqual(adoc.validateSchemaClaim(valid,{claimTypeMode:'MEDICAL',receiverID:'D001'}),[]);
  assert.deepEqual(adoc.getPricingFramework(valid,{claimTypeMode:'MEDICAL',receiverID:'D001'}).basePrices,{P12:814.49});

  const rejected=makeClaim({activityCode:'S55'});
  assert(adoc.validateSchemaClaim(rejected,{claimTypeMode:'MEDICAL',receiverID:'D001'}).some(f=>f.ruleId==='ADOC_UNKNOWN_CLASS'));
  const mclass=makeClaim({activityCode:'M04',activityType:'3'});
  assert(adoc.validateSchemaClaim(mclass,{claimTypeMode:'MEDICAL',receiverID:'D001'}).some(f=>f.ruleId==='ADOC_ACTIVITY_TYPE'));

  for (const claim of [
    makeClaim({id:'NOT-ADOC',activityCode:'S55'}),
    makeClaim({start:'31/12/2026 10:00',activityCode:'S55'}),
    makeClaim({id:'NOT-ADOC',activityCode:'M04',activityType:'3'}),
    makeClaim({start:'31/12/2026 10:00',activityCode:'M04',activityType:'3'})
  ]) {
    assert.deepEqual(adoc.validateSchemaClaim(claim,{claimTypeMode:'MEDICAL',receiverID:'D001'}),[],
      'Class and type rules cannot leak to non-ADOC or pre-2027 claims');
    assert.equal(adoc.getClassificationFramework(claim,{claimTypeMode:'MEDICAL',receiverID:'D001'}).active,false);
  }

  for(const start of ['', '31/12/2026 23:00']) {
    const endAfterGoLive=makeClaim({start,activityCode:'M04',activityType:'3'});
    endAfterGoLive.getElementsByTagName('Encounter')[0].children.push({
      tagName:'End',textContent:'02/01/2027 09:00'
    });
    assert.equal(adoc.getScopeDecision(endAfterGoLive,{claimTypeMode:'MEDICAL',receiverID:'D001'}).active,false,
      'An end date in 2027 cannot enable ADOC without a qualifying start date');
  }

  const oldFetch=globalThis.fetch;
  globalThis.fetch=async uri=>{
    const data=fs.readFileSync(path.resolve(__dirname,uri));
    return new Response(data,{status:200});
  };
  try {
    const loaded=await reference.load();
    assert.equal(loaded.procedures.size,6366,'All 6366 procedure entries must load');
    assert.equal(loaded.specialties.length,119,'All 119 specialty mappings must load');
    assert.equal(loaded.diagnoses.length,1268,'All 1268 diagnosis mappings must load');
    assert.equal(loaded.classPrices.size,115,'All 115 class price records must load');
    for (const code of adoc.VALID_CLASS_CODES) {
      const price=reference.lookupClassPrice(code);
      assert(price && typeof price.description==='string',
        'Missing price or description reference for '+code);
      assert.equal(price.basePriceAED,adoc.getAdocBasePrice(code),
        'Price reference must agree with class registry for '+code);
    }
    assert.equal(reference.lookupClassPrice('C03').newPatient,1.33);
    assert.equal(reference.lookupClassPrice('C03').basePriceAED,241.03);
    assert.equal(reference.lookupClassPrice('S30').basePriceAED,null);
    assert.equal(reference.lookupClassPrice('D05').basePriceAED,0);
    assert.equal(reference.lookupClassPrice('S55'),null);
    assert.equal(reference.lookupCpt('85025',true),'D05');
    assert.equal(reference.lookupCpt('85025',false),'D05');
    assert.equal(reference.lookupCpt('76830',true),'D01');
    assert.equal(reference.lookupCpt('10005',false),'N/A');
    assert.equal(reference.lookupCpt('10005',true),'P13');
    assert.equal(reference.lookupCpt('78815',true),'M04');
    assert.equal(reference.lookupCpt('99213',true),'Refer to specialty');
    assert.equal(reference.lookupCpt('10004',true),'Supporting line');
    assert.equal(reference.lookupCpt('UNKNOWN'),null);

    const allied=reference.lookupSpecialty('Allied Health Care','Audiology','Audiologist');
    assert.equal(allied.baseClass,'S15');
    assert.equal(allied.physicianLed,false);
    const physician=reference.lookupSpecialty('Physician (Consultant, Specialist or Fellow)','Anesthesia','Anesthesia');
    assert.equal(physician.baseClass,'C01');
    assert.equal(physician.physicianLed,true);
    assert.equal(physician.multipleClasses,true);
    assert.equal(reference.lookupDiagnosis('C01','G89.0'),'C02');
    assert.equal(reference.lookupDiagnosis('C01','G89.01'),'C02');
    assert.equal(reference.lookupDiagnosis('C01','Q99.9'),null);
    const suggestion=reference.suggestClass({
      cpt:'99213',major:'Physician (Consultant, Specialist or Fellow)',
      specialty:'Anesthesia',subspecialty:'Anesthesia',predominantDiagnosis:'G89.0'
    });
    assert.equal(suggestion.code,'C02');
    assert.equal(suggestion.kind,'diagnosis');
    assert.equal(reference.suggestClass({cpt:'85025',major:'',specialty:''}),null,
      'No event-leading clinician: no inferred definitive classification');

    const claimWithCpt=makeClaim({activityCode:'D05',extraCpt:'85025'});
    const framework=adoc.getClassificationFramework(claimWithCpt,{claimTypeMode:'MEDICAL',receiverID:'D001'});
    assert.equal(framework.loaded,true);
    assert.equal(framework.advisoryOnly,true);
    assert.equal(framework.mappings.length,1);
    assert.equal(framework.mappings[0].mapping.physicianLed,'D05');
    assert.deepEqual(adoc.validateCountingDocument(null),[],
      'Counting rules must remain disabled');
    // Checking base price must NEVER compare a raw Activity.Net or reject it.
    assert.deepEqual(adoc.validateSchemaClaim(makeClaim({activityCode:'M04'}),{claimTypeMode:'MEDICAL',receiverID:'D001'}),[]);
  } finally {
    globalThis.fetch=oldFetch;
  }
  console.log('PASS: ADOC v2.0 registry, base prices and 6366/119/1268 mappings and 115 pricing references; only post-2027 -AD claims are validated; event counting and contracted prices untouched.');
})().catch(error=>{console.error(error);process.exitCode=1;});
