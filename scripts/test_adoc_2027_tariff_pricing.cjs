'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const tariff=require('../js/adoc/tariff.js');
const shared=require('../js/adoc/scope.js');
const events=require('../js/adoc/events.js');
const pricing=require('../js/adoc/pricing.js');

const counted=Object.values(tariff.SERIES).reduce((n,codes)=>n+Object.keys(codes).length,0);
assert.equal(counted,115,'All 115 ADOC classes must be in the 2027 tariff');
assert.equal(tariff.VERSION,'Mandatory Tariff 2027 v1.0');
assert.equal(tariff.getBasePrice('S24'),215,'2027 workbook revises S24 to AED 215');
assert.equal(shared.getAdocBasePrice('S24'),215,'Legacy shared ADOC API must use central 2027 tariff');
for(const code of ['D01','D02','D03','D04','D05','D06','D07'])
  assert.equal(tariff.getBasePrice(code),0,code+' must have zero base price');
assert.equal(tariff.getBasePrice('S30'),null,'N/A cannot be converted to zero');
assert.equal(tariff.getBasePrice('S31'),null);
assert.equal(tariff.getBasePrice('S99'),undefined,'Unknown code is not a zero base tariff');

function element(name,text='',children=[]) {
  const item={localName:name,tagName:name,textContent:String(text),children};
  item.getElementsByTagName=tag=>{
    const hits=[];const scan=e=>{for(const ch of e.children){
      if(ch.localName===tag)hits.push(ch);scan(ch);
    }};
    scan(item);return hits;
  };
  return item;
}
const field=(k,v)=>element(k,v);
function activity(id,code,type,net,link=null){
  const obs=link?[
    element('Observation','',[field('Code','RelatedClaimID'),field('Value',link[0])]),
    element('Observation','',[field('Code','RelatedActivityID'),field('Value',link[1])])
  ]:[];
  return element('Activity','',[
    field('ID',id),field('Code',code),field('Type',type),
    field('Net',net),field('Quantity',1),...obs
  ]);
}
function claim(id,acts){
  return element('Claim','',[
    field('ID',id),field('PayerID','E001'),
    element('Encounter','',[field('Type','1'),field('Start','05/01/2027 10:00')]),
    ...acts
  ]);
}
const xml=element('Claim.Submission','',[
  claim('CURRENT-AD',[
    activity('1','S24','11',215),
    activity('2','D05','11',0,['CURRENT-AD','1']),
    activity('3','85025','3',0,['CURRENT-AD','2']),
    activity('4','S30','11',0)
  ]),
  claim('OLD-CLAIM',[activity('5','99213','3',90)])
]);
const getText=(parent,name)=>{
  const ch=parent.children.find(c=>c.localName===name);
  return ch?ch.textContent:'';
};
const government=pricing.buildContext(xml,{claimTypeMode:'MEDICAL',receiverID:'D001',getText});
const rec=(claimID,id,code,type,net)=>({
  ClaimID:claimID,ActivityID:id,CPT:code,ActivityType:type,
  Net:net,PatientShare:'0',Quantity:'1'
});
const S24=pricing.priceRecord(rec('CURRENT-AD','1','S24','11',215),government,{receiverID:'D001'});
assert.equal(S24.AdocBaseTariffAED,215);
assert.equal(S24.ReferenceNetPrice,'','Gross base price must not be labeled Net reference');
assert.equal(S24.AppliedFactor,'','CPT facility factor must never apply to ADOC');
assert.equal(S24.status,'Unknown','Base tariff alone cannot validate final claim Net');
assert(/series multiplier/.test(S24.Remarks));
assert(!/facility factor \d/.test(S24.PricingContext));
const D=pricing.priceRecord(rec('CURRENT-AD','2','D05','11',0),government,{receiverID:'D001'});
assert.equal(D.status,'Valid');
assert.equal(pricing.priceRecord(rec('CURRENT-AD','2','D05','11',20),government,{receiverID:'D001'}).status,'Invalid');
assert.equal(pricing.priceRecord(rec('CURRENT-AD','3','85025','3',0),government,{receiverID:'D001'}).status,'Valid');
assert.equal(pricing.priceRecord(rec('CURRENT-AD','3','85025','3',2),government,{receiverID:'D001'}).status,'Invalid');
assert.equal(pricing.priceRecord(rec('CURRENT-AD','4','S30','11',0),government,{receiverID:'D001'}).status,'Unknown','N/A cannot be priced automatically');
assert.equal(pricing.priceRecord(rec('OLD-CLAIM','5','99213','3',90),government,{receiverID:'D001'}),null,
  'Ordinary FFS claims must continue through existing pricing code');
const enhanced=pricing.buildContext(xml,{claimTypeMode:'MEDICAL',receiverID:'A001',getText});
assert.equal(pricing.priceRecord(rec('CURRENT-AD','3','85025','3',9),enhanced,{receiverID:'A001'}),null,
  'Enhanced CPTs must remain on the existing fee-for-service pricing path');
const oldChecker=fs.readFileSync(path.join(__dirname,'../js/checker_pricing.js'),'utf8');
assert(oldChecker.includes('window.AdocPricing2027.priceRecord'),'Pricing Checker must use the ADOC module');
assert(oldChecker.includes('containsLegacyMedicalRows'),'ADOC-only submissions must not require legacy factors');
console.log('PASS: 2027 ADOC tariffs, S24 update, zero/N/A classes, pricing isolation, Enhanced FFS and factor bypass.');
