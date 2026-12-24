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

const manualParents={
  'M54.5':['M54.50','M54.51','M54.59'],
  'M51.36':['M51.360','M51.361','M51.362','M51.369'],
  'B37.3':['B37.31','B37.32'],
  'M72.2':['M72.20','M72.21','M72.22'],
  'E88.81':['E88.810','E88.811','E88.818','E88.819'],
  'R10.2':['R10.20','R10.21','R10.22','R10.23','R10.24']
};
for(const [parent,children] of Object.entries(manualParents)){
  const normalized=local.normalize(parent);
  assert(!data.reportableCodes.has(normalized),
    parent+' must never be added as a reportable FY2027 ICD');
  const status=local.getCodeStatus(parent,data);
  assert.equal(status.status,'nonreportable',parent+' should be recognized locally');
  assert.deepEqual(status.children,children);
  assert(status.note.length>10,'Provide meaningful coding review guidance');
  assert.equal(local.getCodeStatus(normalized,data),status,
    'Repeated lookups must use the same cached result');
}
assert.equal(local.getCodeStatus('M54.50',data).status,'reportable');
assert.equal(local.getCodeStatus('ZZZ.999',data).status,'unknown');

assert(data.reportableCodes.has('F458'));
assert(data.reportableCodes.has('Z0000'));
assert.equal(local.compareDiagnoses([{type:'Principal',code:'Z00.00'}],data).noLocalNotes.length,0,
  'Existing code with no relevant exclusion must not be sent to remote lookup');
assert.equal(data.counts.Excludes1,5411);
assert.equal(data.counts.Excludes2,2529);

assert.equal(data.counts.unparsedSources,0,
  'No source ICD categories or singleton blocks may be discarded');
assert(local.notesFor('T07',data).some(note=>note.source==='Block T07'),
  'Singleton T07 block exclusions must be inherited by T07');
assert(matchedT07(), 'Singleton T07 block must apply matching Excludes1');
function matchedT07() {
  const result=local.compareDiagnoses([
    {type:'Principal',code:'T07'},{type:'Secondary',code:'T63.4'}
  ],data);
  return result.findings.some(row=>row.ruleType==='Excludes1' && row.inheritedFrom==='Block T07');
}
assert.equal(data.counts.unparsedTokens,0,
  'All explicit ICD references in FY2027 Excludes1/Excludes2 must be understood');
assert(data.counts.nonCodedNotes>=240 && data.counts.nonCodedNotes<=260,
  'Preserve genuinely free-text headings instead of labeling them as failed mappings');
assert(data.counts.recoveredReferences>=13,
  'Recover explicitly stated ICD codes from omitted-code parentheticals');
console.log('FY2027 reference coverage:',JSON.stringify(data.counts));
function target(expression,code){
  const matcher=local.compileTarget(expression);
  assert(matcher,'Target expression should compile: '+expression);
  return matcher(code);
}
assert(target('A05.-','A05.9'),'Category suffix .- must match descendants');
assert(!target('A05.-','A06.0'),'Category prefix must not cross categories');
assert(target('T40.0-T40.2-','T40.29XA'),'Prefix range must include T40.2 descendants');
assert(!target('T40.0-T40.2-','T40.3X1A'),'Prefix range must stop before T40.3');
assert(target('F98.2.-F98.3','F98.3'),'Malformed doubled-dot range must work');
assert(target('I70.2--I70.7-','I70.71'),'Doubled-dash range must work');
assert(!target('I70.2--I70.7-','I70.8'),'Doubled-dash range upper bound');
assert(target('J60-J67.9','J67.9'),'Different-length category range');
assert(!target('J60-J67.9','J68.0'),'Different-length range must stop at upper bound');
assert(target('Q61.11-Q61.3','Q61.3'),'Mixed-length range should include upper category');
assert(!target('Q61.11-Q61.3','Q61.4'),'Mixed-length range should exclude next category');
assert(target('F10.--F19.-','F19.90'),'Malformed double-hyphen range');
assert(target('F45.8','F458'),'Exact ICD references match periodless codes');
assert(!target('F45.8','F45.89'),'Exact reference must NOT include descendants');
assert(!local.compileTarget('arbitrary prose'),'Do not infer codes from unrelated prose');
assert.deepEqual(local.recoverExplicitParentheticals(
  'nerve root compression (due to) (in) intervertebral disc disorders (M50.1.-, M51.1.-)'),
  ['M50.1.-','M51.1.-']);
assert.deepEqual(local.recoverExplicitParentheticals(
  'diabetes mellitus (E08-E13 with .52)'),[],
  'Conditional final characters require clinical coding interpretation');
assert(matched('G72','M33.2','Excludes1'),
  'Recover explicit M33.2.- from a source note whose reference column is blank');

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

assert(matched('F45.8','F44.1','Excludes2'),
  'Match Smart ICD-10 2025 F45 category inheritance for FY2027');
assert(matched('F45.8','R51.9','Excludes2'),
  'Match Smart ICD-10 2025 chapter F01-F99 inherited Excludes2 rule');
const header='chapter,code,codeTitle,noteType,noteText,referencedCodes,referencedCategories';
const synthetic1=[
  header,
  '14,N76,Inflammation,excludes1,abortion related (O00-O07),O00-O07,O00',
  '14,Block N70-N77,Pelvic inflammatory diseases,excludes1,abortion condition (O00-O07),O00-O07,O00'
].join('\n');
const synthetic2=header+'\n';
const syntheticData=local.compileRecords(synthetic1,synthetic2);
const evidenceResult=local.compareDiagnoses([
  {type:'Principal',code:'N76.0'},{type:'Secondary',code:'O03.9'}
],syntheticData);
assert.equal(evidenceResult.findings.length,1,
  'Multiple inherited rules must not duplicate the same pair/type');
assert.equal(evidenceResult.findings[0].evidence.length,2,
  'Retain both direct and inherited evidence for the same exclusion pair');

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
// Context headings without coded targets are retained as explanatory notes,
// not mistaken for invalid/unsupported ICD references.
const unusual=local.compareDiagnoses([
  {type:'Principal',code:'N76.82'}
],data);
assert(!unusual.incompleteReferences.includes('N76.82'));
assert(unusual.requiresContextReview.includes('N76.82'),
  'Conditional diabetes suffix rule should remain visible for clinical review');
assert(local.notesFor('N76.82',data).some(note=>note.nonCoded),
  'Retain contextual headings in the local modal');
assert(compare('G72','M33.2').findings[0].evidence.length>=1,
  'Matched reference must include its exact source evidence');
assert(compare('G72','M33.2').findings.some(item=>
  item.evidence?.some(rule=>rule.referenceTokens.includes('M33.2.-'))),
  'Preserve recovered source evidence on matched diagnosis pairs');

// All results now open an internal modal, including local FY2027 results.
// The external iframe URL must include only a diagnosis, never claim data.
const elements=new Map(),body={appendChild(node){elements.set(node.id,node);}};
const opened=[];
function modalNode(tag){
  const el={tagName:tag,style:{},handlers:{},children:{},attributes:{},
    innerHTML:'',textContent:'',
    addEventListener(name,fn){this.handlers[name]=fn;},
    setAttribute(k,v){this.attributes[k]=v;},
    querySelector(selector){return this.children[selector]||null;},
    querySelectorAll(){return [];},
    showModal(){opened.push('shown');},
    close(){opened.push('closed');}
  };
  if(tag==='dialog'){
    el.id='icd-exclusion-lookup-modal';
    el.children['#icd-exclusion-modal-close']=modalNode('button');
    el.children['#icd-exclusion-lookup-title']=modalNode('strong');
    el.children['#icd-exclusion-lookup-body']=modalNode('div');
  }
  return el;
}
global.document={
  body,
  getElementById(id){return elements.get(id)||null;},
  querySelectorAll(){return [];},
  createElement(tag){return modalNode(tag);}
};
global.window={IcdExclusionLocal:local};
const renderer=require('../js/checker_exclusions.js');
const table=renderer.renderExclusionResultsTable([
  {claimId:'PRIVATE-CLAIM',status:'Valid',diagnosis1:'N760',
    diagnosis2:'-',ruleType:'ICD code',remarks:'Valid locally'},
  {claimId:'PRIVATE-CLAIM',status:'Unverified',diagnosis1:'ZZZ999',
    diagnosis2:'-',ruleType:'External review',externalCode:'ZZZ999'}
]);
assert(table.innerHTML.includes('data-icd-lookup-id="'));
assert.equal((table.innerHTML.match(/>View lookup</g)||[]).length,2);
assert(table.innerHTML.includes('<tr class="table-success">'),
  'Locally valid ICD rows must use the existing success/Valid styling');
assert(table.innerHTML.includes('<tr class="table-warning">'),
  'Unverified ICD rows must retain warning/Unknown styling');
const ids=[...table.innerHTML.matchAll(/data-icd-lookup-id="(\d+)"/g)].map(x=>x[1]);
assert.equal(ids.length,2);
renderer.openLookupModal(ids[0]);
let modal=elements.get('icd-exclusion-lookup-modal');
assert(modal,'Lookup modal should be created');
const modalBody=modal.querySelector('#icd-exclusion-lookup-body');
assert(modalBody.innerHTML.includes('>Valid</div>'),
  'Modal must lead with plain-language Valid verdict');
assert(modalBody.innerHTML.includes('valid, reportable FY2027 ICD-10-CM code'),
  'Valid modal must explain why the ICD is accepted');
assert(!modalBody.innerHTML.includes('iframe'),'Local result uses a table/HTML, not external iframe');
renderer.openLookupModal(ids[1]);
assert(modalBody.innerHTML.includes('>Unknown</div>'),
  'External lookup modal cannot claim FY2027 validity');
assert(modalBody.innerHTML.includes('<iframe'));
assert(modalBody.innerHTML.includes('#!tabular/2025/ZZZ.999'));
assert(!modalBody.innerHTML.includes('PRIVATE-CLAIM'),'Never transmit claim IDs to embedded website');
assert(modalBody.innerHTML.includes('open this ICD lookup directly'),
  'If external iframe is blocked, manual link must remain available');
// Invalid parent code must show the reason first and hide the long raw
// inherited exclusion table until the user requests technical details.
const parentTable=renderer.renderExclusionResultsTable([
  {claimId:'PARENT',status:'Invalid',diagnosis1:'M54.5',diagnosis2:'-',
    ruleType:'Recognized nonreportable ICD',
    remarks:'Cannot report parent category M54.5'}
]);
assert(parentTable.innerHTML.includes('<tr class="table-danger">'));
const parentID=[...parentTable.innerHTML.matchAll(/data-icd-lookup-id="(\d+)"/g)][0][1];
// The synthetic unit renderer has no loaded FY2027 dataset; the integration
// suite checks status against the real reportable code index.
const conflictTable=renderer.renderExclusionResultsTable([
  {claimId:'REVIEW',status:'Unknown',diagnosis1:'F45.8',diagnosis2:'G47.63',
    ruleType:'Excludes1',remarks:'Excludes1 pair requires coding review'}
]);
assert(conflictTable.innerHTML.includes('<tr class="table-warning">'));
const conflictID=[...conflictTable.innerHTML.matchAll(/data-icd-lookup-id="(\d+)"/g)][0][1];
renderer.openLookupModal(conflictID);
assert(modalBody.innerHTML.includes('Diagnosis F45.8 conflicts with diagnosis G47.63'),
  'Conflict modal must name both diagnoses, not display all inherited exclusions');
assert(!modalBody.innerHTML.includes('<table'),
  'Do not render verbose exclusion tables in the local lookup modal');

renderer.attachExclusionLookupButtons(table);
assert.equal(Object.keys(table.handlers).length,1,'Do not register duplicate table handlers');
console.log('PASS FY2027: full code index, inherited matching, local modal, remote iframe and safe fallback.');
