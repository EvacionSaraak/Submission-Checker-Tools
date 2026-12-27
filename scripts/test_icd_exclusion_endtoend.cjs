'use strict';
const assert=require('node:assert/strict');
const local=require('../js/icd_exclusion_local.js');

function element(tagName,textContent,children=[]) {
  return {tagName,localName:tagName,nodeName:tagName,textContent:textContent||'',children};
}
function makeDx(type,code) {
  return element('Diagnosis','',[
    element('Type',type),element('Code',code)
  ]);
}
function claim(id,secondary) {
  return element('Claim','',[
    element('ID',id),
    makeDx('Principal','ZZZ999'),
    makeDx('Secondary',secondary)
  ]);
}
const claims=[claim('DUPLICATE-TEST','G47.63'),claim('DUPLICATE-TEST','F45.8'),
  element('Claim','',[element('ID','KNOWN-ICD'),makeDx('Principal','N760'),makeDx('Secondary','G47.63')]),
  element('Claim','',[element('ID','REVIEWED-PARENT'),makeDx('Principal','M54.5')])];
const documentXml={
  getElementsByTagName(name){
    if(name==='Claim')return claims;
    return [];
  }
};
const status={textContent:''};
let html='',lookupCount=0,createCount=0;
global.document={
  createElement(tag) {
    assert.equal(tag,'table');
    createCount++;
    return {
      className:'',style:{},
      set innerHTML(value){html=value;},
      get innerHTML(){return html;},
      addEventListener() {},
      querySelectorAll(){return [];}
    };
  },
  getElementById(id){
    if(id==='uploadStatus')return status;
    if(id==='xmlFile')return {files:[{name:'test.xml'}]};
    return null;
  }
};
global.DOMParser=class {
  parseFromString(raw,kind){
    assert.equal(kind,'application/xml');
    return documentXml;
  }
};
global.FileReader=class {
  readAsText() {
    this.onload({target:{result:'<Claim/>'}});
  }
};
global.window={
  IcdExclusionLocal:{
    RELEASE:'FY2027 (October 1, 2026)',
    normalize(code){return String(code||'').replace(/\./g,'').toUpperCase();},
    async load(){return {reportableCodes:new Set(['N760','G4763','F458','M5450','M5451','M5459'])};},
    getCodeStatus:local.getCodeStatus,
    compareDiagnoses(diagnoses){
      const infoOnly=diagnoses.some(d=>d.code==='N760') &&
        diagnoses.some(d=>d.code==='G47.63');
      return {findings:infoOnly?[{
          ruleType:'Excludes2',status:'Info',diagnosis1:'N760',
          diagnosis2:'G47.63',inheritedFrom:'Test',
          remarks:'EXCLUDES2_INFO_ONLY_MARKER',evidence:[]
        }]:[],noLocalNotes:diagnoses.some(d=>d.code==='ZZZ999')?['ZZZ999']:[],
        incompleteReferences:diagnoses.some(d=>d.code==='N760')?['N760']:[]};
    },
    SMART_URL:'https://smarticd10.health.belgium.be/default.php'
  },
  IcdSmartFallback:{
    async lookup(code) {
      lookupCount++;
      assert.equal(code,'ZZZ999');
      return {notes:[{
        ruleType:'Excludes1',
        target:'G47.63',prefix:false,noteText:'Test diagnosis restriction'
      }]};
    },
    targetMatches(target,code){return target===code;}
  }
};
const checker=require('../js/checker_exclusions.js');
(async()=>{
  const table=await window.runExclusionCheck();
  assert(table,'An exclusion table must be rendered');
  assert.equal(createCount,1);
  assert.equal(lookupCount,1,'Same unresolved ICD in multiple claims should be queried once');
  assert.equal((html.match(/Test diagnosis restriction/g)||[]).length,1,
    'Identical claim IDs must not leak exclusion findings across claims');
  assert(html.includes('style="text-decoration:underline'),
    'Every diagnosis submitted to the external lookup must be underlined');
  assert(!html.includes('class="table-danger"'),
    'Recognized parent ICD must not be declared Invalid by the exclusion checker');
  assert(html.includes('ICD M54.5: no Excludes1 conflict detected'),
    'Recognized parent must be evaluated for exclusion pairs, not reportability');
  assert(!html.includes('A more specific ICD is required'),
    'Do not impose specificity requirements unrelated to exclusions');
  assert(!html.includes('EXCLUDES2_INFO_ONLY_MARKER'),
    'Excludes2 informational findings should not produce result rows');
  assert(!html.includes('<td>Info</td>'),
    'No Info status should appear in the main ICD results');
  assert(html.includes('ICD N760: no Excludes1 conflict detected'),
    'Locally recognized ICDs without exclusion conflicts should be Valid');
  assert(!html.includes('data-smart-lookup="N760"'),
    'Known ICD must not trigger PHP lookup simply because a note has unparsed prose');
  assert(html.includes('ICD ZZZ.999: Smart ICD-10 2025 returned'),
    'Returned PHP remarks must name the ICD for copying and review');
  assert(html.includes('Unverified'),
    'A 2025 external response must not convert a code into FY2027 Valid');
  assert(!html.includes('Externally checked (2025)'),
    'External-year response is not a FY2027 verdict');
  const samplePair=checker.renderExclusionResultsTable([{
    claimId:'PAIR',status:'Invalid',diagnosis1:'R73.02',diagnosis2:'E10.65',
    ruleType:'Excludes1',source:'Local FY2027',
    remarks:'Invalid diagnosis combination: R73.02 and E10.65 (Excludes1).'
  }]);
  assert(samplePair.innerHTML.includes('Invalid diagnosis combination: R73.02 and E10.65 (Excludes1).'),
    'Exact concise remark must survive rendering');
  assert(!samplePair.innerHTML.includes('Review whether the conditions are unrelated.'),
    'Excludes1 copied remark must not include appended review commentary');
  assert(status.textContent.includes('Remote advisory matches: 1'));
  const parentLookup=checker.localLookupHTML('M545',{
    status:'Valid',ruleType:'ICD exclusion',diagnosis2:'-'
  });
  assert(parentLookup.includes('>Valid</div>'));
  assert(parentLookup.includes('No Excludes1 conflict'));
  assert(!parentLookup.includes('specific code'));
  assert(!parentLookup.includes('reportable'));
  const validLookup=checker.localLookupHTML('N760',{
    status:'Valid',ruleType:'ICD exclusion',diagnosis2:'-'
  });
  assert(validLookup.includes('>Valid</div>'));
  const conflictLookup=checker.localLookupHTML('F458',{
    status:'Invalid',ruleType:'Excludes1',diagnosis2:'G4763'
  });
  assert(conflictLookup.includes('>Invalid</div>'));
  assert(conflictLookup.includes('Excludes1 conflict with diagnosis G47.63'));
  console.log('PASS exclusion end-to-end: duplicate IDs, remote dedupe, underlining, advisory-only classification.');
})().catch(err=>{console.error(err);process.exitCode=1;});
