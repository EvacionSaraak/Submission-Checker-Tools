'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const src=fs.readFileSync(path.join(__dirname,'../js/unified_checker.js'),'utf8');
function section(begin,end) {
  const a=src.indexOf(begin), b=src.indexOf(end,a+begin.length);
  assert(a>=0 && b>a,'Could not extract '+begin);
  return src.slice(a,b);
}
const helpers=section('  function ensureSoloCopyButtons(', '  async function runChecker(');
const copier=section('  function mergeRepeatedObservationMissingRemarks(', '  // Bug #7 fix:');
const run=section('  async function runChecker(', '  function hideAllCheckerContainers(');
assert(run.includes('ensureSoloCopyButtons(checkerName, container)'),
  'Standalone runner must install the copy controls after successful table rendering');

let copied='',feedback=[],clicks={};
const cells=(values)=>values.map(text=>({textContent:text,
  querySelectorAll(){return [];}}));
const makeRow=(claim,remarks,kind)=>({
  classList:{contains(name){return name===kind;}},
  getAttribute(name){return name==='data-claim-id'?claim:null;},
  matches(selector){return selector.includes('tr.'+kind);},
  querySelectorAll(selector){return selector==='td'?cells([claim,'Unverified','ICD','-',remarks]):[];}
});
const rows=[
  makeRow('CLAIM-UNKNOWN','ICD N76.0 needs review','table-warning'),
  makeRow('CLAIM-INVALID','Conflicting diagnosis','table-danger'),
  makeRow('CLAIM-VALID','All clear','table-success')
];
const table={
  querySelectorAll(selector){
    if(selector==='thead th') return cells(['Claim ID','Status','Diagnosis 1','Diagnosis 2','Remarks']);
    if(selector==='tbody tr')return rows;
    return [];
  }
};
const results={
  parentNode:{insertBefore(node){results.inserted=node;}},
  querySelector(selector){return selector==='table'?table:null;}
};
let bar=null;
function makeButton(){
  return {style:{},className:'',title:'',textContent:'',listeners:{},
    setAttribute(name,value){this[name]=value;},
    addEventListener(name,callback){this.listeners[name]=callback;}};
}
const container={
  querySelector(selector){
    if(selector==='#results, [data-role="schema-results"]')return results;
    if(selector==='.checker-solo-copy-bar')return bar;
    if(selector.startsWith('.checker-copy-')) return bar?.buttons?.find(btn=>
      selector.includes(btn.className.includes('checker-copy-unknown-button')?
        'checker-copy-unknown-button':'checker-copy-invalid-button'))||null;
    return null;
  }
};
const checkAllSection={querySelector(){throw Error('Should not access Check All when copying solo results');}};
const document={
  createElement(tag){
    if(tag==='div')return {
      style:{},buttons:[],
      append(...buttons){this.buttons.push(...buttons);}
    };
    if(tag==='button')return makeButton();
    throw Error('Unexpected element '+tag);
  },
  getElementById(id) {
    if(id==='checker-container-exclusion')return container;
    if(id==='exclusion-results')return checkAllSection;
    if(id==='exclusion-section')return checkAllSection;
    return null;
  }
};
const ctx={
  document,
  activeChecker:'exclusion',
  UNKNOWN_ROW_CLASSES:'tbody tr.table-warning, tbody tr.unknown',
  INVALID_ROW_CLASSES:'tbody tr.table-danger, tbody tr.invalid',
  CLIPBOARD_FEEDBACK_DURATION_MS:2000,
  ERROR_FEEDBACK_DURATION_EXTENSION_FACTOR:1.5,
  navigator:{clipboard:{writeText(value){copied=value;return Promise.resolve();}}},
  setTimeout(fn){feedback.push(fn);},
  console
};
const vm=require('node:vm');
vm.createContext(ctx);
vm.runInContext(helpers+'\n'+copier+'\n'+
  'this.test={install:ensureSoloCopyButtons,copyUnknown:copyCheckerUnknownResults,copyInvalid:copyCheckerInvalidResults};',ctx);
ctx.test.install('exclusion',container);
bar=results.inserted;
assert.equal(bar.buttons.length,2,'Both standalone copy controls should be mounted');
assert(bar.buttons[0].className.includes('checker-copy-unknown-button'));
assert(bar.buttons[1].className.includes('checker-copy-invalid-button'));
ctx.test.install('exclusion',container);
assert.equal(results.inserted.buttons.length,2,'Re-running standalone must not duplicate controls');
(async()=>{
  bar.buttons[0].listeners.click();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(copied,'CLAIM-UNKNOWN\t\tICD N76.0 needs review');
  bar.buttons[1].listeners.click();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(copied,'CLAIM-INVALID\t\tConflicting diagnosis');
  assert(feedback.length>=2,'Copy buttons should provide copy-success feedback');
  console.log('PASS standalone checker: copy controls mounted once and clipboard separates Unknown vs Invalid, without using Check All.');
})().catch(err=>{console.error(err);process.exitCode=1;});
