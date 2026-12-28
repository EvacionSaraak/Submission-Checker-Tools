'use strict';
const assert=require('node:assert/strict');
const shared=require('../js/adoc_validation_shared.js');
const pre=require('../js/adoc_pre_submission.js');

function el(name,text='',children=[]) {
  const n={localName:name,tagName:name,textContent:text,children};
  n.getElementsByTagName=name=>{
    const found=[];
    const scan=n=>{for(const child of n.children||[]){
      if(child.localName===name)found.push(child);
      scan(child);
    }};
    scan(n);return found;
  };
  return n;
}
const field=(name,text)=>el(name,String(text));
function activity(id,type,code,net,clinician='GD1',related=null,qty=1) {
  const observations=related?[
    el('Observation','',[field('Type','Text'),field('Code','RelatedClaimID'),field('Value',related[0]),field('ValueType','Text')]),
    el('Observation','',[field('Type','Text'),field('Code','RelatedActivityID'),field('Value',related[1]),field('ValueType','Text')])
  ]:[];
  return el('Activity','',[
    field('ID',id),field('Type',type),field('Code',code),field('Net',net),
    field('Quantity',qty),field('Start','20/01/2027 10:00'),
    field('Clinician',clinician),field('OrderingClinician',clinician),
    ...observations
  ]);
}
function claim(id,acts,member='MEMBER',date='20/01/2027 08:00'){
  return el('Claim','',[
    field('ID',id),field('MemberID',member),field('PayerID','E001'),
    el('Encounter','',[field('Type','1'),field('Start',date)]),...acts
  ]);
}
const validation=claims=>pre.validateSubmission(el('Claim.Submission','',claims),{
  claimTypeMode:'MEDICAL',receiverID:'D001'
});
const notes=(r,cl)=>r.get(cl)||[];
const error=(r,cl,rule)=>notes(r,cl).some(x=>x.ruleId===rule && x.status==='Invalid');
const uncertain=(r,cl,rule)=>notes(r,cl).some(x=>x.ruleId===rule && x.status==='Unknown');

const ophthalmology=claim('OP-AD',[
  activity('1','11','C55',150),
  activity('2','3','99499',0,'GD1',['OP-AD','1']),
  activity('3','3','92133',0,'GD1',['OP-AD','1']),
  activity('4','3','92083',0,'GD1',['OP-AD','1'])
]);
assert.equal(notes(validation([ophthalmology]),ophthalmology).length,0,
  'Standard same-claim ophthalmology supporting lines must be accepted');

const c=claim('C-AD',[activity('1','11','C18',100)]);
const d=claim('D-AD',[
  activity('2','11','D05',0,'GD1',['C-AD','1'],2),
  activity('3','3','85025',0,'GD1',['D-AD','2'])
]);
assert.equal(notes(validation([c,d]),d).length,0,
  'Diagnostic support may link across claims in the same submission');

const historic=claim('HISTORY-AD',[
  activity('5','11','D05',0,'GD1',['PREVIOUS-AD','1'],2)
]);
assert.equal(notes(validation([historic]),historic).length,0,
  'Parent claim missing from current XML is not an invalid link');

const missing=claim('MISSING-AD',[
  activity('1','11','D05',25,'GD1',null,0)
]);
let r=validation([missing]);
assert(error(r,missing,'ADOC_D_NET'));
assert(error(r,missing,'ADOC_D_QTY'));
assert(error(r,missing,'ADOC_INCOMPLETE_LINK'));
assert(notes(r,missing).every(x=>x.activityID==='1'));

const broken=claim('BROKEN-AD',[
  activity('1','11','C18',100),
  activity('2','11','D05',0,'GD1',['BROKEN-AD','NO-ACTIVITY'])
]);
assert(error(validation([broken]),broken,'ADOC_BAD_ACTIVITY_LINK'));

const money=claim('MONEY-AD',[
  activity('1','11','C55',100),
  activity('2','3','92133',25,'GD1',['MONEY-AD','1'])
]);
assert(error(validation([money]),money,'ADOC_SUPPORT_NET'));

const unchecked=claim('REVIEW-AD',[
  activity('1','11','C55',100),
  activity('2','3','92133',0)
]);
assert(uncertain(validation([unchecked]),unchecked,'ADOC_CPT_LINK_REVIEW'));

const first=claim('FIRST-AD',[activity('1','11','C27',110)]);
const second=claim('SECOND-AD',[activity('1','11','C41',180)]);
r=validation([first,second]);
assert(error(r,first,'ADOC_MULTIPLE_PRICED_SERIES'));
assert(error(r,second,'ADOC_MULTIPLE_PRICED_SERIES'));
const differentClinician=claim('OTHER-AD',[activity('1','11','C41',180,'GD2')]);
assert(!error(validation([first,differentClinician]),differentClinician,'ADOC_MULTIPLE_PRICED_SERIES'),
  'Different clinicians are not automatically the same counted event');

const dSame1=claim('LAB1-AD',[activity('1','11','D05',0,'GD1',['OLD-AD','PARENT'],1)]);
const dSame2=claim('LAB2-AD',[activity('1','11','D05',0,'GD1',['OLD-AD','PARENT'],2)]);
r=validation([dSame1,dSame2]);
assert(error(r,dSame1,'ADOC_D_CONSOLIDATE'));
assert(error(r,dSame2,'ADOC_D_CONSOLIDATE'));
const dOtherClinician=claim('LAB3-AD',[activity('1','11','D05',0,'GD2',['OLD-AD','PARENT'],1)]);
assert(!error(validation([dSame1,dOtherClinician]),dOtherClinician,'ADOC_D_CONSOLIDATE'),
  'Same D-class diagnostics ordered by different clinicians must remain separate');

const enhanced=claim('ENHANCED-AD',[
  activity('1','11','C55',125),
  activity('2','3','92133',75,'GD1',['ENHANCED-AD','1'])
]);
const enhancedFindings=pre.validateSubmission(el('Claim.Submission','',[enhanced]),{
  claimTypeMode:'MEDICAL',receiverID:'A001'
});
assert(!error(enhancedFindings,enhanced,'ADOC_SUPPORT_NET'),
  'Enhanced shadow-reporting CPTs must retain FFS prices');
const enhancedUnlinked=claim('ENHANCED-UNLINKED-AD',[
  activity('1','11','C55',125),activity('2','3','99499',75)
]);
assert(!uncertain(pre.validateSubmission(el('Claim.Submission','',[enhancedUnlinked]),{
  claimTypeMode:'MEDICAL',receiverID:'A001'
}),enhancedUnlinked,'ADOC_CPT_LINK_REVIEW'),
  'Enhanced FFS CPTs must not be misclassified as unpriced ADOC bundled lines');

const before=claim('DEC2026-AD',[activity('1','11','D05',30)],'MEMBER','31/12/2026 10:00');
assert.equal(notes(validation([before]),before).length,0);
const nonAD=claim('NORMAL',[activity('1','11','D05',30)]);
assert.equal(notes(validation([nonAD]),nonAD).length,0);

console.log('PASS: live ADOC checks accept normal and historical links, catch zero-value/linkage/counting violations, and preserve unknown cases.');
