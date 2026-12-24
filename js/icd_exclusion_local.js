/* ICD-10-CM FY2027 local Excludes1/Excludes2 notes.
 * Source files: CDC/CMS FY2027 tabular derivatives, CC0 by
 * https://github.com/makevision/icd10cm-open-data
 * External Smart ICD-10 has no verified public API: never label a remote
 * page visit as an automatic, successful lookup.
 */
(function(root) {
  'use strict';
  const RELEASE = 'FY2027 (October 1, 2026)';
  const SMART_URL = 'https://smarticd10.health.belgium.be/default.php';
  const LOCAL_FILES = Object.freeze({
    Excludes1: '../data/icd10cm_fy2027_excludes1.csv',
    Excludes2: '../data/icd10cm_fy2027_excludes2.csv',
    reportableCodes: '../data/icd10cm_fy2027_reportable_codes.txt'
  });
  // The six codes supplied in the 24-Dec-2026 manual review list are
  // recognized FY2027 *nonreportable parent/subcategory* codes. They must not
  // be inserted into reportableCodes, as each requires greater specificity.
  // Classification only: suggestions are options, NEVER automatic replacements.
  const REVIEWED_NONREPORTABLE = Object.freeze({
    M545: {title:'Low back pain', note:'Select a specific low-back-pain diagnosis.'},
    M5136: {title:'Other intervertebral disc degeneration, lumbar region',
      note:'Choose based on documented discogenic back pain and/or lower-extremity pain.'},
    B373: {title:'Candidiasis of vulva and vagina',
      note:'Choose acute or chronic/recurrent candidiasis from the clinical record.'},
    M722: {title:'Plantar fascial fibromatosis',
      note:'Specify the affected foot. Do not equate fibromatosis with plantar fasciitis.'},
    E8881: {title:'Metabolic syndrome and other insulin resistance',
      note:'Distinguish metabolic syndrome from the documented insulin-resistance subtype.'},
    R102: {title:'Pelvic and perineal pain',
      note:'Specify laterality or suprapubic pain as documented.'}
  });

  function getCodeStatus(code, data) {
    const key=norm(code);
    if (!validCode(key))return {status:'unknown',code:key,children:[]};
    if(data?.reportableCodes?.has(key))
      return {status:'reportable',code:key,children:[]};
    const cache=data?.codeStatusCache || (data && (data.codeStatusCache=new Map()));
    if(cache?.has(key))return cache.get(key);
    // A valid FY2027 child in the authoritative list establishes that this
    // prefix is a recognized nonreportable header, not a missing ICD.
    const children=data?.reportableCodes
      ? [...data.reportableCodes].filter(value=>value.startsWith(key) && value.length>key.length)
        .sort().map(value=>value.length>3?value.slice(0,3)+'.'+value.slice(3):value)
      : [];
    const info=REVIEWED_NONREPORTABLE[key]||{};
    const result=children.length
      ? {status:'nonreportable',code:key,title:info.title||'ICD-10-CM parent category',
        note:info.note||'A more specific reportable diagnosis code is required.',children}
      : {status:'unknown',code:key,children:[]};
    cache?.set(key,result);
    return result;
  }

  const CHAPTER_RANGES = Object.freeze({
    1:['A00','B99'],2:['C00','D49'],3:['D50','D89'],4:['E00','E89'],
    5:['F01','F99'],6:['G00','G99'],7:['H00','H59'],8:['H60','H95'],
    9:['I00','I99'],10:['J00','J99'],11:['K00','K95'],12:['L00','L99'],
    13:['M00','M99'],14:['N00','N99'],15:['O00','O9A'],16:['P00','P96'],
    17:['Q00','QA1'],18:['R00','R99'],19:['S00','T88'],20:['V00','Y99'],
    21:['Z00','Z99'],22:['U00','U85']
  });
  const norm = value => String(value || '').trim().toUpperCase().replace(/\./g, '');
  const validCode = code => /^[A-Z][A-Z0-9]{2,7}$/.test(norm(code));

  // Quoted fields may contain commas, newlines, and doubled quotes.
  function parseCSV(csv) {
    const rows = [];
    let row = [], cell = '', quoted = false;
    const input = String(csv || '');
    for (let i=0;i<input.length;i++) {
      const c=input[i];
      if (quoted) {
        if (c==='"' && input[i+1]==='"') { cell+='"';i++; }
        else if (c==='"') quoted=false;
        else cell+=c;
      } else if (c==='"') quoted=true;
      else if (c===',') {row.push(cell);cell='';}
      else if (c==='\n') {
        row.push(cell.replace(/\r$/, ''));cell='';
        if(row.some(v=>v!=='')) rows.push(row);
        row=[];
      } else cell+=c;
    }
    if (quoted) throw new Error('Unterminated quoted ICD dataset field');
    row.push(cell.replace(/\r$/, ''));
    if(row.some(v=>v!==''))rows.push(row);
    return rows;
  }

  function inRange(code, a, b) {
    const c=norm(code).slice(0,3), lo=norm(a), hi=norm(b);
    return c.length===3 && lo.length===3 && hi.length===3 &&
      c>=lo && c<=hi;
  }

  function sourceIndex(raw) {
    const value=String(raw||'').trim();
    const chapter=/^Chapter\s+(\d+)$/i.exec(value);
    if(chapter) return {kind:'chapter', chapter:Number(chapter[1])};
    const block=/^Block\s+([A-Z][A-Z0-9]{2})-([A-Z][A-Z0-9]{2})$/i.exec(value);
    if(block) return {kind:'block',lo:block[1],hi:block[2]};
    const singleBlock=/^Block\s+([A-Z][A-Z0-9]{2})$/i.exec(value);
    if(singleBlock)return {kind:'prefix',code:singleBlock[1]};
    const code=norm(value);
    if(validCode(code)) return {kind:'prefix',code};
    return null;
  }

  // The official notes often reference prefixes (J10.-) and ranges
  // (O00-O07 or A04.0-A04.4), not merely individual reportable codes.
  // Unsupported free-form patterns are not silently interpreted as a match.
  function compileTarget(raw) {
    // The FY2027 CSV has four common syntaxes:
    //   F45.8 (exact); F44.- / F44- (prefix);
    //   O00-O07 (category range); T40.0-T40.2- (prefix range).
    // It also contains incidental spaces and variants like F98.2.-F98.3.
    // Do not assume an undashed four-character code means all descendants.
    let token=String(raw||'').trim().toUpperCase().replace(/\s+/g,'');
    if(!token)return null;
    token=token.replace(/\.-/g,'-').replace(/--+/g,'-');
    const match=/^([A-Z][A-Z0-9]{2}(?:\.[A-Z0-9]+)?)-([A-Z][A-Z0-9]{2}(?:\.[A-Z0-9]+)?)-?$/.exec(token);
    if(match) {
      const lo=norm(match[1]),hi=norm(match[2]);
      if(lo>hi)return null;
      // The reference contains unequal-length intervals (J60-J67.9,
      // M43.3-M43.5X9). Compare normalized code order, including descendants
      // of the inclusive upper endpoint, without inventing unrelated targets.
      return value=>{
        const candidate=norm(value);
        return candidate>=lo && (candidate<=hi || candidate.startsWith(hi));
      };
    }
    const prefix=/(?:\.-|-)$/.test(token);
    const stripped=token.replace(/(?:\.-|-)$/,'');
    if(!/^[A-Z][A-Z0-9]{2}(?:\.[A-Z0-9]+)?$/.test(stripped))return null;
    const code=norm(stripped);
    if(prefix || code.length===3)
      return value=>norm(value).startsWith(code);
    return value=>norm(value)===code;
  }

  // The CSV extractor occasionally omits a plain ICD parenthetical, e.g.
  // "polymyositis (M33.2.-)". Recover only groups consisting *entirely* of
  // ICD expressions; NEVER guess conditional phrases such as "E08-E13 with
  // .52" or final-character restrictions from the surrounding prose.
  function recoverExplicitParentheticals(noteText) {
    const matches=[];
    const groups=String(noteText||'').matchAll(/\(([^()]*)\)/g);
    for(const group of groups) {
      const tokens=group[1].split(/[,;]/).map(v=>v.trim()).filter(Boolean);
      if(tokens.length && tokens.every(t=>compileTarget(t)!==null)){
        for(const token of tokens) if(!matches.includes(token))matches.push(token);
      }
    }
    return matches;
  }

  function compileRecords(ex1Csv,ex2Csv) {
    const bySource=new Map(),blocks=[],chapters=[];
    const counts={Excludes1:0,Excludes2:0,unparsedReferences:0,unparsedSources:0,nonCodedNotes:0,unparsedTokens:0,recoveredReferences:0};
    for(const [type,csv] of [['Excludes1',ex1Csv],['Excludes2',ex2Csv]]) {
      const rows=parseCSV(csv);
      if(rows[0]?.join(',')!=='chapter,code,codeTitle,noteType,noteText,referencedCodes,referencedCategories')
        throw new Error('Unexpected '+type+' dataset header');
      for(const row of rows.slice(1)) {
        if(row.length!==7) throw new Error('Malformed '+type+' dataset row');
        const [chapter,source,sourceTitle,kind,noteText,references]=row;
        if(kind.toLowerCase()!==type.toLowerCase()) throw new Error('Unexpected note type');
        counts[type]++;
        const sourceSpec=sourceIndex(source);
        if(!sourceSpec){counts.unparsedSources++;continue;}
        const explicitTokens=references.split(';').map(x=>x.trim()).filter(Boolean);
        const recovered=explicitTokens.length?[]:recoverExplicitParentheticals(noteText);
        const tokens=explicitTokens.length?explicitTokens:recovered;
        if(recovered.length)counts.recoveredReferences+=recovered.length;
        const compiled=tokens.map(token=>({token,match:compileTarget(token)}));
        const targets=compiled.filter(item=>item.match).map(item=>item.match);
        const unsupported=compiled.filter(item=>!item.match).map(item=>item.token);
        // Free-text group headings (e.g. "irregular menstruation with:")
        // have no target code. Preserve them as notes, not failed parsing.
        if(!tokens.length)counts.nonCodedNotes++;
        if(unsupported.length){
          counts.unparsedReferences++;
          counts.unparsedTokens+=unsupported.length;
        }
        const entry={type,source,sourceTitle,noteText,chapter,targets,
          referenceTokens:tokens,unsupportedTokens:unsupported,
          hasUnparsed:unsupported.length>0,
          nonCoded:tokens.length===0,recoveredFromNote:recovered.length>0};
        if(sourceSpec.kind==='prefix'){
          if(!bySource.has(sourceSpec.code))bySource.set(sourceSpec.code,[]);
          bySource.get(sourceSpec.code).push(entry);
        }else if(sourceSpec.kind==='block')blocks.push({...sourceSpec,entry});
        else chapters.push({...sourceSpec,entry});
      }
    }
    return {bySource,blocks,chapters,counts,release:RELEASE};
  }

  function notesFor(code,data) {
    const normalized=norm(code);
    if(!validCode(normalized))return [];
    const entries=[];
    for(let i=3;i<=normalized.length;i++){
      const notes=data.bySource.get(normalized.slice(0,i));
      if(notes)entries.push(...notes);
    }
    for(const block of data.blocks){
      if(inRange(normalized,block.lo,block.hi))entries.push(block.entry);
    }
    for(const chapter of data.chapters) {
      const range=CHAPTER_RANGES[chapter.chapter];
      if(range && inRange(normalized,range[0],range[1])) entries.push(chapter.entry);
    }
    return entries;
  }

  function compareDiagnoses(diagnoses,data) {
    const input=(Array.isArray(diagnoses)?diagnoses:[])
      .map(d=>({code:norm(d.code),display:String(d.code||'').trim().toUpperCase(),type:String(d.type||'').toUpperCase()}))
      .filter(d=>validCode(d.code) && ['PRINCIPAL','SECONDARY'].includes(d.type));
    const unique=Array.from(new Map(input.map(d=>[d.code,d])).values());
    const notes=new Map(unique.map(d=>[d.code,notesFor(d.code,data)]));
    const findings=[];
    const byPair=new Map();
    for(let i=0;i<unique.length;i++)for(let j=i+1;j<unique.length;j++){
      const left=unique[i],right=unique[j];
      for(const [source,target] of [[left,right],[right,left]]) {
        for(const note of notes.get(source.code)) {
          if(!note.targets.some(match=>match(target.code)))continue;
          const key=[left.code,right.code].sort().join('|')+'|'+note.type;
          let finding=byPair.get(key);
          if(!finding) {
            finding={diagnosis1:left.display,diagnosis2:right.display,
              ruleType:note.type,status:note.type==='Excludes1'?'Review':'Info',
              remarks:note.noteText,inheritedFrom:note.source,
              source:'Local '+RELEASE,evidence:[]};
            byPair.set(key,finding);
            findings.push(finding);
          }
          const evidenceKey=source.code+'|'+target.code+'|'+note.source+'|'+note.noteText;
          if(!finding.evidence.some(item=>item.key===evidenceKey)) {
            finding.evidence.push({
              key:evidenceKey,sourceCode:source.display,targetCode:target.display,
              inheritedFrom:note.source,noteText:note.noteText,
              referenceTokens:note.referenceTokens
            });
          }
        }
      }
    }
    return {findings,
      // The FY2027 code index distinguishes known, note-free reportable codes
      // from unknown ICDs. Neither absence of notes nor presence in the index
      // establishes clinical compatibility with every other ICD.
      // A reportable FY2027 code without exclusion notes is locally known.
      // Never submit it to a third party merely because it has no notes.
      noLocalNotes:unique.filter(d=>!data.reportableCodes?.has(d.code) &&
        notes.get(d.code).length===0).map(d=>d.display),
      incompleteReferences:unique.filter(d=>notes.get(d.code).some(n=>n.hasUnparsed)).map(d=>d.display),
      requiresContextReview:unique.filter(d=>notes.get(d.code).some(n=>
        n.nonCoded || n.hasUnparsed)).map(d=>d.display),
      release:RELEASE};
  }

  let datasetPromise=null;
  async function load() {
    if(!datasetPromise){
      datasetPromise=Promise.all(Object.values(LOCAL_FILES).map(async path=>{
        const r=await fetch(path,{cache:'force-cache'});
        if(!r.ok)throw new Error('ICD local reference HTTP '+r.status);
        return r.text();
      })).then(([ex1,ex2,allCodes])=>{
        const data=compileRecords(ex1,ex2);
        data.reportableCodes=new Set(allCodes.split(/\r?\n/)
          .filter(code=>code && !code.startsWith('#')));
        if(data.reportableCodes.size!==74879 ||
            data.counts.Excludes1!==5411 || data.counts.Excludes2!==2529)
          throw new Error('Incomplete ICD-10-CM FY2027 local reference');
        return data;
      }).catch(err=>{datasetPromise=null;throw err;});
    }
    return datasetPromise;
  }

  root.IcdExclusionLocal=Object.freeze({
    RELEASE,SMART_URL,LOCAL_FILES,parseCSV,compileRecords,notesFor,
    compareDiagnoses,load,normalize:norm,validCode,compileTarget,
    recoverExplicitParentheticals,
    REVIEWED_NONREPORTABLE,getCodeStatus,
    _internal:{compileTarget,sourceIndex,inRange}
  });
  if(typeof module!=='undefined' && module.exports)module.exports=root.IcdExclusionLocal;
})(typeof window!=='undefined'?window:globalThis);
