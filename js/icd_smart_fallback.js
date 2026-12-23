// Advisory lookup of Smart ICD-10's public 2025 tabular JSON endpoint.
// No XML, claim identifier or patient information is sent.
// The remote version is older than the FY2027 local primary reference.
// Requests depend on the third-party site's browser CORS policy; failure
// must never produce an incorrect "clean" or "invalid" claim result.
(function(root) {
  'use strict';
  const BASE='https://smarticd10.health.belgium.be/';
  const VERSION='2025';
  const norm=value=>String(value||'').trim().toUpperCase().replace(/\./g,'');
  const safe=value=>/^[A-Z][A-Z0-9]{2,7}$/.test(norm(value));
  const cache=new Map();
  const dotted=value=>{
    const code=norm(value);
    return code.length>3 ? code.slice(0,3)+'.'+code.slice(3) : code;
  };

  // Returns the tabular HTML's exclusion hyperlinks, preserving whether
  // the note came from the code itself or an inherited parent grouping.
  // We do not infer exclusions from prose lacking a usable linked ICD.
  function parseTabular(payload, sourceCode) {
    if (!payload || typeof payload.title!=='string' ||
        typeof payload.data!=='string' || !payload.data.includes('<table'))
      throw new Error('Unrecognized Smart ICD-10 tabular payload');
    if (norm(payload.title.split(/\s+/)[0])!==norm(sourceCode))
      throw new Error('Smart ICD-10 returned a different diagnosis');
    if (typeof DOMParser==='undefined')
      throw new Error('HTML parser unavailable');
    const doc=new DOMParser().parseFromString(payload.data,'text/html');
    const found=[],seen=new Set();
    for(const table of doc.querySelectorAll('table')) {
      const first=table.querySelector('b,strong');
      const name=first?.textContent?.trim().replace(/:$/,'');
      if(name!=='Excludes1' && name!=='Excludes2')continue;
      // Exclusion note cells contain target hyperlinks with a suffix
      // /excludes1 or /excludes2 in the client-side tabular route.
      for(const anchor of table.querySelectorAll('a[href]')) {
        const href=anchor.getAttribute('href')||'';
        const match=/#\!tabular\/20\d{2}\/([^/]+)\/[^/]*\/(excludes1|excludes2)(?:\/|$)/i.exec(href);
        if(!match || match[2].toLowerCase()!==name.toLowerCase())continue;
        const target=decodeURIComponent(match[1]).toUpperCase();
        const display=anchor.textContent.trim();
        const container=anchor.closest('tr');
        const noteText=container?.textContent?.trim().replace(/\s+/g,' ')||'';
        // Matches ICD ranges, categories and exact ICD prefixes;
        // the surrounding ".-" notation identifies a prefix family.
        const parent=anchor.parentElement?.textContent||'';
        const prefix=parent.includes(display+'.-') || parent.includes(display+'-') ||
          target.length===3;
        const key=name+'|'+target+'|'+noteText;
        if(seen.has(key))continue;
        seen.add(key);
        found.push({ruleType:name,target,display,prefix,noteText});
      }
    }
    return {code:String(sourceCode).toUpperCase(),release:VERSION,title:payload.title,notes:found};
  }

  function targetMatches(target,code,prefix=false) {
    const value=norm(code);
    const text=String(target||'').toUpperCase();
    const range=/^([A-Z][0-9A-Z]{2}(?:\.[0-9A-Z]+)?)-([A-Z][0-9A-Z]{2}(?:\.[0-9A-Z]+)?)$/.exec(text);
    if(range) {
      const a=norm(range[1]),b=norm(range[2]);
      if(a.length!==b.length)return false;
      return value.slice(0,a.length)>=a && value.slice(0,a.length)<=b;
    }
    const normal=norm(text.replace(/-$/,''));
    return prefix || text.endsWith('-') || normal.length===3
      ? value.startsWith(normal) : value===normal;
  }

  async function lookup(code) {
    const normalized=String(code||'').trim().toUpperCase();
    if(!safe(normalized))throw new Error('Invalid ICD code');
    if(cache.has(normalized))return cache.get(normalized);
    const query=new URL('tabular.php',BASE);
    query.searchParams.set('Version',VERSION);
    query.searchParams.set('Code',dotted(normalized));
    const work=(async()=>{
      const controller=new AbortController();
      const timeout=setTimeout(()=>controller.abort(),6500);
      try {
        const response=await fetch(query.toString(),{
          method:'GET',mode:'cors',credentials:'omit',
          cache:'no-store',signal:controller.signal
        });
        if(!response.ok)throw new Error('Smart ICD-10 HTTP '+response.status);
        return parseTabular(await response.json(),normalized);
      } finally { clearTimeout(timeout); }
    })();
    cache.set(normalized,work);
    // A rejected lookup can be retried on another run.
    work.catch(()=>cache.delete(normalized));
    return work;
  }

  root.IcdSmartFallback=Object.freeze({
    lookup,parseTabular,targetMatches,dotted,VERSION,BASE
  });
  if(typeof module!=='undefined'&&module.exports)module.exports=root.IcdSmartFallback;
})(typeof window!=='undefined'?window:globalThis);
