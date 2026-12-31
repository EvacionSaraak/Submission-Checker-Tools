'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
const htmlFiles=fs.readdirSync(path.join(root,'html')).filter(name=>name.endsWith('.html'));
const legacy=/adoc_(?:validation_shared|pre_submission|v2_reference|claim_visuals)\.js/;
let checked=0;
for(const name of htmlFiles){
  const html=fs.readFileSync(path.join(root,'html',name),'utf8');
  assert(!legacy.test(html),name+' still references an obsolete ADOC script');
  const imports=[...html.matchAll(/src="\.\.\/js\/adoc\/([^"?]+\.js)(?:\?[^"]*)?"/g)]
    .map(match=>match[1]);
  if(!imports.length)continue;
  checked++;
  for(const file of imports)
    assert(fs.existsSync(path.join(root,'js','adoc',file)),
      name+' missing js/adoc/'+file);
  assert.equal(new Set(imports).size,imports.length,name+' duplicates an ADOC script');
  const before=(first,second)=>{
    if(imports.includes(second)){
      assert(imports.includes(first),name+' requires ADOC '+first+' before '+second);
      assert(imports.indexOf(first)<imports.indexOf(second),
        name+' must load '+first+' before '+second);
    }
  };
  before('tariff.js','scope.js');
  before('scope.js','events.js');
  before('scope.js','pricing.js');
  before('tariff.js','pricing.js');
  if(html.includes('checker_pricing.js'))
    assert(imports.includes('pricing.js'),name+' must load central ADOC pricing module');
}
assert(checked>=5,'Too few HTML checker pages load organized ADOC modules');
const pricing=fs.readFileSync(path.join(root,'js/checker_pricing.js'),'utf8');
assert(pricing.includes('window.AdocPricing2027.priceRecord'));
assert(pricing.includes('containsLegacyMedicalRows'));
assert(!pricing.includes('adocPricingActivities=new Set'),
  'ADOC activity selection belongs in js/adoc/pricing.js');
assert(!fs.existsSync(path.join(root,'js','adoc_validation_shared.js')));
console.log('PASS: '+checked+' HTML pages use centralized js/adoc scripts in dependency order.');
