'use strict';
const assert=require('node:assert/strict');
const smart=require('../js/icd_smart_fallback.js');
assert.equal(smart.VERSION,'2025');
assert.equal(smart.dotted('F458'),'F45.8');
assert.equal(smart.dotted('F45.8'),'F45.8');
assert.equal(smart.dotted('F82'),'F82');
assert(smart.targetMatches('G47.63','G4763'));
assert(!smart.targetMatches('G47.63','G47.62'));
assert(smart.targetMatches('R00-R99','R51.9'));
assert(smart.targetMatches('F44','F44.1',true));
assert(!smart.targetMatches('F44','F45.8',true));

// Minimal DOM interface mirrors the exclusions nested-table markup in the
// user-supplied tabular.php F45.8 response.
function noteTable(type,target,href,noteText){
  const row={textContent:noteText};
  const anchor={
    textContent:target,
    parentElement:{textContent:target},
    getAttribute(name){return name==='href'?href:'';},
    closest(){return row;}
  };
  return {
    querySelector(sel){
      return sel==='b,strong'?{textContent:type+':'}:null;
    },
    querySelectorAll(sel){return sel==='a[href]'?[anchor]:[];}
  };
}
global.DOMParser=class {
  parseFromString(html,kind){
    assert.equal(kind,'text/html');
    assert(html.includes('<table'));
    return {
      querySelectorAll(sel){
        assert.equal(sel,'table');
        return [
          noteTable('Excludes2','R00-R99',
            'default.php#!tabular/2025/R00-R99/0/excludes2',
            'symptoms, signs and abnormal findings (R00-R99)'),
          noteTable('Excludes1','G47.63',
            'default.php#!tabular/2025/G47.63/1/excludes1',
            'sleep related teeth grinding (G47.63)')
        ];
      }
    };
  }
};
const data=smart.parseTabular({
  title:'F45.8 Other somatoform disorders',
  data:'<table><tr><td>Excludes1: G47.63</td></tr></table>'
},'F45.8');
assert.equal(data.notes.length,2);
assert.equal(data.notes.find(n=>n.ruleType==='Excludes1').target,'G47.63');
assert.equal(data.notes.find(n=>n.ruleType==='Excludes2').target,'R00-R99');
assert(smart.targetMatches(data.notes[0].target,'R51.9',data.notes[0].prefix));
assert.throws(()=>smart.parseTabular({title:'N76.0 Not F45.8',data:'<table></table>'},'F45.8'),/different/);

const requests=[];
global.fetch=async(url,opts)=>{
  requests.push({url,opts});
  return {ok:true,json:async()=>({
    title:'F45.8 Other somatoform disorders',
    data:'<table><tr><td>Excludes1: G47.63</td></tr></table>'
  })};
};
(async()=>{
 const found=await smart.lookup('F45.8');
 assert.equal(found.notes.length,2);
 assert.equal(requests.length,1);
 assert.equal(requests[0].url,
   'https://smarticd10.health.belgium.be/tabular.php?Version=2025&Code=F45.8');
 assert.equal(requests[0].opts.mode,'cors');
 assert.equal(requests[0].opts.credentials,'omit');
 await smart.lookup('F45.8');
 assert.equal(requests.length,1,'Repeated diagnosis should use response cache');
 const fromXml=await smart.lookup('F458');
 assert.equal(fromXml.notes.length,2,'Periodless XML code must match dotted response title');
 assert.equal(requests[1].url,
   'https://smarticd10.health.belgium.be/tabular.php?Version=2025&Code=F45.8');
 console.log('PASS Smart ICD-10 PHP response format, note matching, safe ICD-only request and cache.');
})().catch(err=>{console.error(err);process.exitCode=1;});
