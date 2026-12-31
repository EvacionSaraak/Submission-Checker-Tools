'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const adoc=require('../js/adoc/scope.js');
const visuals=require('../js/adoc/claim_ids.js');

function node(tag,text='',children=[]) {
  const item={tagName:tag,localName:tag,nodeName:tag,textContent:text,children};
  item.querySelector = name => {
    const walk=n=>{
      for(const c of n.children||[]) {
        if(c.tagName===name)return c;
        const v=walk(c);if(v)return v;
      }
      return null;
    };
    return walk(item);
  };
  item.getElementsByTagName = name => {
    const matches=[];
    const walk=n=>{for(const c of n.children||[]) {
      if(c.tagName===name)matches.push(c);
      walk(c);
    }};
    walk(item);return matches;
  };
  return item;
}
function activity(code,type='3',net='75',auth='') {
  return node('Activity','',[
    node('ID','ACT-'+code),node('Type',type),node('Code',code),
    node('Net',net),node('Quantity','1'),
    node('PriorAuthorizationID',auth),
    node('Start','02/01/2027 10:00')
  ]);
}
function claim({id='IN-SCOPE-AD',date='02/01/2027 08:00',type='1',
  diagnostic='70551',adocClass='D03',payer='E001'}={}) {
  const activities=[];
  if(adocClass)activities.push(activity(adocClass,'11','0'));
  activities.push(activity(diagnostic,'3','75'));
  return node('Claim','',[
    node('ID',id),node('MemberID','000'),node('PayerID',payer),
    node('Net','75'),node('Encounter','',[node('Type',type),node('Start',date)]),
    ...activities
  ]);
}
function exemption(args,options={}) {
  const c=claim(args);
  const target=c.getElementsByTagName('Activity').at(-1);
  return adoc.isDSeriesDiagnosticAuthorizationExempt(c,target,{
    receiverID:'D001',claimTypeMode:'MEDICAL',...options
  });
}

assert.equal(exemption({}),true,'2027 Thiqa ADOC diagnostic billed under D03 should need no approval');
assert.equal(exemption({diagnostic:'86301'}, {receiverID:'D004'}),true,
  'Daman Basic lab code starting 8 is also exempt');
assert.equal(exemption({diagnostic:'76816'}),true,
  'Radiology/ultrasound code 76816 receives the same D-series exception');
assert.equal(exemption({diagnostic:'70336'}, {receiverID:'OTHER',programme:'ABM'}),false,
  'ABM is not enabled under the current D001/D004-only rollout');
for(const args of [
  {id:'NOT-ADOC'}, {date:'31/12/2026 10:00'},
  {date:'31/12/2026 23:59',id:'IN-SCOPE-AD'},
  {adocClass:null}, {adocClass:'C03'}, {diagnostic:'97803'},
  {type:'3'}, {type:'5'}, {adocClass:'D99'},
]) assert.equal(exemption(args),false,'Not eligible for ADOC D-Series exemption: '+JSON.stringify(args));
assert.equal(exemption({}, {receiverID:'A001'}),false,
  'Enhanced policies remain FFS and cannot receive the D-series exemption');
assert.equal(exemption({}, {receiverID:'C002'}),false,
  'Non-Daman non-ABM claims must preserve existing approval rules');
assert.equal(exemption({}, {claimTypeMode:'DENTAL'}),false,
  'Dental is outside ADOC scope');
assert.equal(exemption({}, {receiverID:'D004',payerID:'CASH'}),false,
  'Explicit cash payer excluded from ADOC scope');
assert.equal(exemption({type:'10'}),true);
assert.equal(exemption({type:'103'}),true);

// Integration: the authorization checker must actually honor the exemption,
// not merely expose a policy helper. Keep 76815 eligibility separate.
const source=fs.readFileSync(path.resolve(__dirname,'../js/checker_auths.js'),'utf8');
const context={
  window:{AdocValidationShared:adoc},
  document:{addEventListener(){}},
  console:{log(){},warn(){},error(){},group(){},groupEnd(){}},
  setTimeout,clearTimeout
};
vm.createContext(context);
vm.runInContext(source,context,{filename:'checker_auths.js'});
const validate=context.window._authTestApi?.validateActivity;
assert.equal(typeof validate,'function','Authorization checker test interface must be available');

const mri=activity('70551','3','125');
const checked=validate(mri,{},'EXAMPLE-AD','MEMBER','3',{
  receiverID:'D001',adocDSeriesDiagnosticExempt:true
});
assert.equal(checked.remarks.length,0,'D-series MRI must not require preauth');
assert.equal(checked.adocDSeriesDiagnosticExempt,true);
const nonExempt=validate(mri,{},'EXAMPLE','MEMBER','3',{receiverID:'D001'});
assert(nonExempt.remarks.some(r=>/uthoriz|approval/i.test(r)),
  'Same MRI outside ADOC D-series retains authorization checks');

// Integration across validateClaims: a real -AD claim with D03 must pass
// the D-Series flag to its 7xxxx activity, with no approval XLSX rows needed.
const documentOf = c => node('Root','',[c]);
const validateClaims=context.window._authTestApi?.validateClaims;
assert.equal(typeof validateClaims,'function');
const adocRows=validateClaims(documentOf(claim({})),[], 'D001',
  {claimTypeMode:'MEDICAL'});
const adocMriRow=adocRows.find(row=>row.code==='70551');
assert(adocMriRow,'ADOC MRI row should be present');
assert.equal(adocMriRow.adocDSeriesDiagnosticExempt,true);
assert.deepEqual([...adocMriRow.remarks],[],
  'No authorization requirement must be raised for the D-Series MRI');
const enhancedRows=validateClaims(documentOf(claim({})),[], 'A001',
  {claimTypeMode:'MEDICAL'});
assert(!enhancedRows.find(row=>row.code==='70551').adocDSeriesDiagnosticExempt,
  'Enhanced must not inherit Thiqa/Basic D-Series exemption');
const pre2027Rows=validateClaims(documentOf(claim({date:'31/12/2026 08:00'})),[], 'D001',
  {claimTypeMode:'MEDICAL'});
assert(!pre2027Rows.find(row=>row.code==='70551').adocDSeriesDiagnosticExempt,
  'Pre-2027 diagnostics retain fee-for-service approval rules');

// A missing 76815 eligibility remains a separate review despite no preauth.
const obstetric=validate(activity('76815','3','75'),{},'EXAMPLE-AD','MEMBER','3',{
  receiverID:'D001',adocDSeriesDiagnosticExempt:true,
  eligibilityIndex:null
});
assert(obstetric.unknown || obstetric.remarks.length>0,
  'ADOC preauth waiver must not bypass separate 76815 eligibility validation');

// Underline only displayed IDs ending in "-AD", irrespective of row color.
function cell(text) {return {textContent:text,style:{}};}
function row(text) {
  const value=cell(text);
  return {value,querySelector(sel){return sel==='.claim-id-cell'?value:null;}};
}
const rows=[row('NLY999-AD'),row('NLY999'),row(''),row('AD-NLY999'),row('nly992-ad')];
const table={
  matches(selector){return selector==='table';},
  querySelectorAll(selector) {
    if(selector==='thead th')return [cell('Claim ID'),cell('Status')];
    if(selector==='tbody tr')return rows;
    return [];
  }
};
assert.equal(visuals.underlineClaimIds(table),2);
assert.equal(rows[0].value.style.textDecoration,'underline');
assert.equal(rows[4].value.style.textDecoration,'underline');
assert.equal(rows[1].value.style.textDecoration,undefined);
assert.equal(rows[2].value.style.textDecoration,undefined);
assert.equal(rows[3].value.style.textDecoration,undefined);
assert.equal(visuals.underlineClaimIds(table),0,
  'A repeated scan must not restyle the same table unnecessarily');
const clonedRows=rows.map(original=>row(original.value.textContent));
const clone={...table,querySelectorAll(selector) {
  if(selector==='thead th')return [cell('Claim ID'),cell('Status')];
  if(selector==='tbody tr')return clonedRows;
  return [];
}};
assert.equal(visuals.underlineClaimIds(clone),2,
  'Cloned/check-all tables must underline their own new Claim ID cells');
assert.equal(visuals.isAdocClaimID(' TEST-AD '),true);
assert.equal(visuals.isAdocClaimID('TEST-AD-1'),false);

console.log('PASS: ADOC D-series auth exception, FFS/Enhanced gates, eligibility preserved, and -AD visual underlining.');
