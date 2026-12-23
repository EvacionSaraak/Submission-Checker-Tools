'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const local=require('../js/icd_exclusion_local.js');

const root=path.resolve(__dirname,'..');
const ex1=fs.readFileSync(path.join(root,'data/icd10cm_fy2027_excludes1.csv'),'utf8');
const ex2=fs.readFileSync(path.join(root,'data/icd10cm_fy2027_excludes2.csv'),'utf8');
const data=local.compileRecords(ex1,ex2);
const index=fs.readFileSync(path.join(root,'data/icd10cm_fy2027_reportable_codes.txt'),'utf8');
data.reportableCodes=new Set(index.split(/\r?\n/).filter(row=>row&&!row.startsWith('#')));
assert.equal(data.reportableCodes.size,74879);
assert(data.reportableCodes.has('F458'));
assert(data.reportableCodes.has('Z0000'));
assert.equal(local.compareDiagnoses([{type:'Principal',code:'Z00.00'}],data).noLocalNotes.length,0,
  'Existing code with no relevant exclusion must not be sent to remote lookup');
assert.equal(data.counts.Excludes1,5411);
assert.equal(data.counts.Excludes2,2529);
assert.equal(local.RELEASE,'FY2027 (October 1, 2026)');
assert(local.parseCSV('A,B\n1,"a,b"\n2,"a ""quote"""\n').length===3);
assert.equal(local.parseCSV('A,B\n1,"a,b"\n2,"a ""quote"""\n')[2][1],'a "quote"');
function compare(a,b) {
  return local.compareDiagnoses([
    {type:'Principal',code:a},
    {type:'Secondary',code:b}
  ],data);
}
function matched(a,b,type) {
  return compare(a,b).findings.some(row=>row.ruleType===type);
}
assert(matched('F45.8','G47.63','Excludes1'),'Direct FY2027 Excludes1');
assert(matched('F458','G4763','Excludes1'),'Periodless ICD normalization');
assert(matched('N76.0','O03.9','Excludes1'),'Block N70-N77 -> O00-O07 inherited Excludes1');
assert(matched('N760','O039','Excludes1'),'Normalized O category range');
assert(matched('N76.0','O23.41','Excludes1'),'Inherited O23.- prefix');
assert(matched('N76.0','N95.2','Excludes2'),'Local Excludes2 must remain informational');
assert(!matched('F45.8','N76.0','Excludes1'),'Unrelated pair must not falsely match');
assert(!matched('N76.0','N95.2','Excludes1'),'Excludes2 must not be promoted to Excludes1');
const x=compare('N76.0','O03.9').findings.find(row=>row.ruleType==='Excludes1');
assert.equal(x.status,'Review');
assert.equal(x.inheritedFrom,'Block N70-N77');
assert(compare('ZZZ999','F45.8').noLocalNotes.includes('ZZZ999'),
  'No local notes should be explicitly distinguished from verified conflicts');
// A code with a free-text reference but no reliably parsed target is
// not silently cleared by the matcher.
const unusual=local.compareDiagnoses([
  {type:'Principal',code:'N76.82'}
],data);
assert(unusual.incompleteReferences.includes('N76.82'));

// The UI must not send XML or patient/claim data to a third party.
// A click opens the site's documented ICD tabular fragment and underlines the
// ICD for which the manual lookup page was opened.
const table={
  style:{},innerHTML:'',handlers:{},
  addEventListener(name,fn){this.handlers[name]=fn;},
  querySelectorAll(){return [this.testCell];},
  testCell:{style:{},getAttribute(name){return name==='data-icd-code'?'N760':'';}}
};
global.document={createElement(tag){assert.equal(tag,'table');return table;}};
const urls=[];
global.window={
  IcdExclusionLocal:local,
  open(...args){urls.push(args);}
};
Object.defineProperty(globalThis,'navigator',{configurable:true,value:{clipboard:{writeText(value){assert.equal(value,'N760');return Promise.resolve();}}}});
const renderer=require('../js/checker_exclusions.js');
const rendered=renderer.renderExclusionResultsTable([{
  claimId:'TEST1',status:'Unverified',diagnosis1:'N760',
  diagnosis2:'-',ruleType:'External review',remarks:'Requires manual check',
  externalCode:'N760'
}]);
assert.equal(rendered,table);
assert(table.innerHTML.includes('data-smart-lookup="N760"'));
assert(!table.innerHTML.includes('text-decoration:underline'));
const button={
  getAttribute(key){return key==='data-smart-lookup'?'N760':'';},
  set textContent(value){this._text=value;}
};
table.handlers.click({target:{closest(){return button;}}});
assert.equal(table.testCell.style.textDecoration,'underline');
assert.equal(urls.length,1);
assert.equal(urls[0][0],'https://smarticd10.health.belgium.be/default.php#!tabular/2025/N76.0');
assert(!urls[0][0].includes('TEST1') && urls[0][0].endsWith('/N76.0'),
  'External lookup must use exact ICD in fragment, never send claim data');
renderer.attachExclusionLookupButtons(table);
assert.equal(Object.keys(table.handlers).length,1,'Do not add duplicate lookup listeners');
console.log('PASS FY2027: full code index, inherited matching, manual lookup and cloned-table handler support.');
