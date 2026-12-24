(function() {
  'use strict';

  const SUPPORTED_DIAGNOSIS_TYPES = new Set(['PRINCIPAL', 'SECONDARY']);

  function getDirectChildrenByLocalName(parent, targetName) {
    if (!parent || !parent.children) return [];
    const normalizedTarget = String(targetName || '').toUpperCase();
    const matches = [];

    for (const child of parent.children) {
      const local = (child.localName || child.nodeName || '').toUpperCase();
      const localNameOnly = local.includes(':') ? local.split(':').pop() : local;
      if (localNameOnly === normalizedTarget) {
        matches.push(child);
      }
    }

    return matches;
  }

  function getDirectChildText(parent, tagName) {
    const child = getDirectChildrenByLocalName(parent, tagName)[0];
    return child && child.textContent ? child.textContent.trim() : '';
  }

  function getClaimElements(xmlDoc) {
    let claims = Array.from(xmlDoc.getElementsByTagName('Claim'));
    if (claims.length === 0 && typeof xmlDoc.getElementsByTagNameNS === 'function') {
      claims = Array.from(xmlDoc.getElementsByTagNameNS('*', 'Claim'));
    }
    return claims;
  }

  function extractClaimDiagnoses(claim) {
    const diagnoses = [];
    const diagnosisElements = getDirectChildrenByLocalName(claim, 'Diagnosis');

    diagnosisElements.forEach(diagnosisElement => {
      const type = getDirectChildText(diagnosisElement, 'Type');
      const normalizedType = String(type || '').toUpperCase();
      if (!SUPPORTED_DIAGNOSIS_TYPES.has(normalizedType)) {
        return;
      }

      const code = getDirectChildText(diagnosisElement, 'Code');
      if (!code) {
        return;
      }

      diagnoses.push({
        type,
        code
      });
    });

    return diagnoses;
  }


  // Only a verified public lookup endpoint could support machine-checked
  // remote results. The Belgian site exposes tabular.php; cross-origin access is not guaranteed.
  // Opening it here is a manual fallback; ICD codes only, never full XML,
  // claim identifiers, patient demographics or clinical history.
  const externalOpened = new Set();

  function sanitizeForHTML(value) {
    return String(value == null ? '' : value)
      .replace(/&/g,'&amp;').replace(/</g,'&lt;')
      .replace(/>/g,'&gt;').replace(/"/g,'&quot;')
      .replace(/'/g,'&#039;');
  }

  function normalizedCode(value) {
    const engine = typeof window !== 'undefined' && window.IcdExclusionLocal;
    return engine ? engine.normalize(value) : String(value || '').toUpperCase().replace(/\./g,'').trim();
  }

  // Per-render lookup metadata is intentionally never placed in HTML
  // attributes (claim details stay in memory). Check All clone buttons retain
  // their IDs and are rebound by the unified controller.
  const lookupDetails=new Map();
  let nextLookupId=0, activeLocalRules=null;
  const remoteDetails=new Map();

  function icdLabel(code) {
    const c=normalizedCode(code);
    return c.length>3?c.slice(0,3)+'.'+c.slice(3):c;
  }

  function externalUrl(code) {
    return window.IcdExclusionLocal.SMART_URL+
      '#!tabular/2025/'+encodeURIComponent(icdLabel(code));
  }

  function lookupButton(row) {
    const code=normalizedCode(row.diagnosis1);
    if(!/^[A-Z][A-Z0-9]{2,7}$/.test(code))return sanitizeForHTML(row.source||'-');
    const id=String(++nextLookupId);
    lookupDetails.set(id,{code,source:(row.externalCode || row.source==='Smart ICD-10 2025 (advisory)')?'external':'local',row});
    return '<button type="button" class="btn btn-sm btn-outline-info" data-icd-lookup-id="'+id+
      '" title="View local ICD evidence or external lookup inside a modal">View lookup</button>';
  }

  // A native dialog avoids dependency on cloned Bootstrap modal elements.
  // Only controlled text and trusted fixed-origin URLs are interpolated.
  function ensureLookupModal() {
    let modal=document.getElementById('icd-exclusion-lookup-modal');
    if(modal)return modal;
    modal=document.createElement('dialog');
    modal.id='icd-exclusion-lookup-modal';
    modal.setAttribute('aria-label','ICD exclusion lookup details');
    modal.style.cssText='width:min(1000px,95vw);max-height:90vh;padding:0;'+
      'border:1px solid #777;border-radius:10px;background:#25282b;color:#f5f5f5;';
    modal.innerHTML='<div style="padding:16px 20px;position:sticky;top:0;'+
      'background:#25282b;border-bottom:1px solid #555;display:flex;'+
      'justify-content:space-between;align-items:center;gap:12px">'+
      '<strong id="icd-exclusion-lookup-title">ICD lookup</strong>'+
      '<button type="button" id="icd-exclusion-modal-close" class="btn btn-sm btn-outline-light">Close</button>'+
      '</div><div id="icd-exclusion-lookup-body" style="padding:18px;overflow:auto;max-height:75vh"></div>';
    document.body.appendChild(modal);
    modal.querySelector('#icd-exclusion-modal-close').addEventListener('click',()=>modal.close());
    modal.addEventListener('click',event=>{
      if(event.target===modal)modal.close();
    });
    return modal;
  }

  function localLookupHTML(code,context) {
    const rules=activeLocalRules;
    const secondary=normalizedCode(context?.diagnosis2);
    const related=secondary && /^[A-Z][A-Z0-9]{2,7}$/.test(secondary)?secondary:null;
    const engine=window.IcdExclusionLocal;
    const codeStatus=engine.getCodeStatus
      ? engine.getCodeStatus(code,rules)
      : {status:rules?.reportableCodes?.has(code)?'reportable':'unknown',children:[]};
    const known=codeStatus.status==='reportable';
    const seen=new Set(),entries=[];
    for(const [owner,other] of [[code,related],[related,code]]) {
      if(!owner)continue;
      const notes=rules&&engine.notesFor?engine.notesFor(owner,rules):[];
      for(const note of notes) {
        const key=owner+'|'+note.type+'|'+note.source+'|'+note.noteText;
        if(seen.has(key))continue;
        seen.add(key);
        const matches=other&&note.targets.some(match=>match(other));
        entries.push({owner,note,matches});
      }
    }
    const rows=entries.map(({owner,note,matches})=>{
      const assessment=note.nonCoded?
        'Clinical context needed — no machine-readable target':
        note.hasUnparsed?'Needs manual coding review':
        related?(matches?'Matches this pair':'No match for this pair'):
          'No second diagnosis selected';
      return '<tr><td>'+sanitizeForHTML(icdLabel(owner))+'</td><td>'+
        sanitizeForHTML(note.type)+'</td><td>'+
        sanitizeForHTML(note.source)+'</td><td>'+
        sanitizeForHTML(note.noteText)+'</td><td>'+
        sanitizeForHTML((note.referenceTokens||[]).join('; ')||'—')+
        (note.recoveredFromNote?' (recovered from note text)':'')+'</td><td>'+
        sanitizeForHTML(assessment)+'</td></tr>';
    }).join('');
    const evidence=Array.isArray(context?.evidence)?context.evidence:[];
    // Summarize the decision first; raw exclusion rows are optional evidence.
    const isConflict=context?.ruleType==='Excludes1';
    const isExcludes2=context?.ruleType==='Excludes2';
    let verdict='Unknown',reason='';
    if(codeStatus.status==='nonreportable') {
      verdict='Invalid';
      reason='ICD '+icdLabel(code)+' is a recognized FY2027 parent code, but is NOT reportable as submitted. A more specific diagnosis code is required.';
    } else if(codeStatus.status==='reportable') {
      if(isConflict) {
        verdict='Unknown';
        reason='ICD '+icdLabel(code)+' is reportable, but Excludes1 flags a possible conflict with '+
          icdLabel(related||context?.diagnosis2)+'. A coder must determine whether these conditions are unrelated before deciding if this combination is allowed.';
      } else {
        verdict='Valid';
        reason='ICD '+icdLabel(code)+' exists in the FY2027 reportable code list.'+
          (isExcludes2?' Excludes2 permits both conditions when clinically appropriate.':
           ' No automatic Excludes1 conflict was detected for this result.');
      }
    } else if(context?.status==='Valid') {
      verdict='Valid';
      reason='The code was classified as reportable by the local checker; the detailed index is not loaded in this preview.';
    } else {
      reason='ICD '+icdLabel(code)+' is not confirmed in the local FY2027 reportable code list. Its validity has not been established.';
    }
    const color=verdict==='Valid'?'#86dda5':verdict==='Invalid'?'#ff9a9a':'#f7d27a';
    const top='<div style="border-bottom:1px solid #555;padding-bottom:12px;margin-bottom:14px">'+
      '<div style="font-size:1.2rem;font-weight:700;color:'+color+'">'+verdict+'</div>'+
      '<p style="margin:8px 0 0">'+sanitizeForHTML(reason)+'</p></div>';
    const help=codeStatus.status==='nonreportable'
      ? '<p><strong>What to do:</strong> '+sanitizeForHTML(codeStatus.note||'Choose a more specific code from the clinical record.')+
        '</p><p><strong>Possible FY2027 codes (not automatic replacements):</strong> '+
        sanitizeForHTML((codeStatus.children||[]).join(', '))+'</p>'
      : isConflict?'<p><strong>What to do:</strong> Review the relationship between the diagnoses before submission.</p>':'';
    const details=rows
      ? '<details style="margin-top:16px"><summary style="cursor:pointer;font-weight:600">Show detailed exclusion notes ('+
        entries.length+')</summary>'+
        '<div style="overflow-x:auto;margin-top:10px"><table class="table table-sm table-bordered table-dark">'+
        '<thead><tr><th>ICD</th><th>Type</th><th>Inherited from</th><th>Note</th>'+
        '<th>Reference</th><th>Assessment</th></tr></thead><tbody>'+rows+'</tbody></table></div>'+
        (evidence.length>1?'<p>'+evidence.length+' source notes support this pair.</p>':'')+
        '</details>'
      : '<details style="margin-top:16px"><summary>Detailed exclusion notes</summary>'+
        '<p>No indexed exclusion notes were found for this ICD.</p></details>';
    return top+help+
      '<p style="font-size:.9rem;opacity:.85">FY2027 reportability does not prove clinical appropriateness or payer acceptance.</p>'+
      details;
  }

  function remoteLookupHTML(code) {
    const url=externalUrl(code),safeUrl=sanitizeForHTML(url);
    const result=remoteDetails.get(code);
    const summary=result
      ? '<p><strong>Automatic 2025 response:</strong> received. '+
        sanitizeForHTML(result.title||'')+'. '+result.notes.length+
        ' parsed linked exclusion note(s).</p>'+
        (result.notes.length?'<div style="overflow-x:auto"><table class="table table-sm table-bordered table-dark">'+
          '<thead><tr><th>Rule</th><th>Referenced code</th><th>Details</th></tr></thead><tbody>'+
          result.notes.map(n=>'<tr><td>'+sanitizeForHTML(n.ruleType)+'</td><td>'+
            sanitizeForHTML(n.target)+'</td><td>'+sanitizeForHTML(n.noteText)+'</td></tr>').join('')+
          '</tbody></table></div>':'')
      : '<p>Automatic retrieval has not returned a usable response. '+
        'The embedded 2025 page may also be blocked by the site’s iframe policy.</p>';
    return '<div style="border-bottom:1px solid #555;padding-bottom:12px;margin-bottom:14px">'+
      '<div style="font-size:1.2rem;font-weight:700;color:#f7d27a">Unknown</div>'+
      '<p>ICD '+sanitizeForHTML(icdLabel(code))+
      ' is not confirmed as reportable in FY2027. This 2025 website cannot establish FY2027 validity.</p></div>'+
      '<p>Smart ICD-10 is a <strong>2025 external reference</strong>. '+
      'It cannot establish FY2027 or UAE coding validity.</p>'+summary+
      '<iframe title="Smart ICD-10 2025 tabular lookup" loading="lazy" '+
      'referrerpolicy="no-referrer" src="'+safeUrl+'" '+
      'style="width:100%;height:430px;border:1px solid #777;background:white"></iframe>'+
      '<p style="margin-top:12px">If the embedded website is blocked, '+
      '<a href="'+safeUrl+'" target="_blank" rel="noopener noreferrer">'+
      'open this ICD lookup directly</a>.</p>';
  }

  function openLookupModal(id) {
    const lookup=lookupDetails.get(String(id));
    if(!lookup)return;
    const {code,source,row}=lookup;
    const modal=ensureLookupModal();
    modal.querySelector('#icd-exclusion-lookup-title').textContent=
      'ICD '+icdLabel(code)+' — '+(source==='external'?'Smart ICD-10 lookup':'Local FY2027 lookup');
    modal.querySelector('#icd-exclusion-lookup-body').innerHTML=
      source==='external'?remoteLookupHTML(code):localLookupHTML(code,row);
    if(source==='external') {
      externalOpened.add(code);
      document.querySelectorAll('[data-icd-code]').forEach(cell=>{
        if(cell.getAttribute('data-icd-code')===code) {
          cell.style.textDecoration='underline';
          cell.style.textUnderlineOffset='2px';
        }
      });
    }
    if(typeof modal.showModal==='function')modal.showModal();
    else modal.setAttribute('open','');
  }

  const boundTables=new WeakSet();
  function renderExclusionResultsTable(rows, summary = {}) {
    const table = document.createElement('table');
    table.className = 'table table-striped table-bordered';
    table.style.borderCollapse = 'collapse';
    table.style.width = '100%';

    const codeCell = value => {
      if (!value || value === '-') return '-';
      const key=normalizedCode(value);
      const escaped=sanitizeForHTML(value);
      return '<span data-icd-code="' + sanitizeForHTML(key) + '"' +
        (externalOpened.has(key) ? ' style="text-decoration:underline;text-underline-offset:2px"' : '') +
        '>' + escaped + '</span>';
    };
    const renderRow=row=>{
      const rowClass=row.status==='Invalid'?'table-danger' :
        row.status==='Unverified'?'table-warning' :
        row.status==='Review' || row.status==='Unknown'?'table-warning' :
        row.status==='Valid'?'table-success' :
        row.status==='Info'?'table-info' :
        row.status==='Externally checked (2025)'?'table-info' : '';
      const detailsButton=lookupButton(row);
      return '<tr class="' + rowClass + '">'+
        '<td class="claim-id-cell">' + sanitizeForHTML(row.claimId) + '</td>'+
        '<td>' + sanitizeForHTML(row.status) + '</td>'+
        '<td>' + codeCell(row.diagnosis1) + '</td>'+
        '<td>' + codeCell(row.diagnosis2) + '</td>'+
        '<td>' + sanitizeForHTML(row.ruleType) + '</td>'+
        '<td>' + sanitizeForHTML(row.remarks) + '</td>'+
        '<td>' + detailsButton + '</td>'+
        '</tr>';
    };
    const body=rows.length?rows.map(renderRow).join(''):
      '<tr class="table-success"><td>-</td><td>Clear locally</td>'+
      '<td>-</td><td>-</td><td>Exclusion</td>'+
      '<td>No matched exclusion pairs in the FY2027 local reference.</td>'+
      '<td>Local FY2027</td></tr>';
    table.innerHTML = '<caption style="caption-side:top">ICD-10-CM FY2027 local reference. '+
      'Valid means reportable ICD code confirmed, not clinical appropriateness. Excludes1 is a coding review; Excludes2 does not prevent reporting both conditions. '+
      'Underlined code = Smart ICD-10 lookup attempted or opened; read the status for verification. '+
      'Only diagnosis codes are sent; claim data is never sent.</caption>'+
      '<thead><tr><th>Claim ID</th><th>Status</th><th>Diagnosis 1</th>'+
      '<th>Diagnosis 2</th><th>Rule Type</th><th>Remarks</th><th>Lookup</th></tr></thead>'+
      '<tbody>'+body+'</tbody>';

    attachExclusionLookupButtons(table);
    return table;
  }

  function attachExclusionLookupButtons(table) {
    if(!table || boundTables.has(table))return;
    boundTables.add(table);
    table.addEventListener('click',event=>{
      const button=event.target && event.target.closest
        ? event.target.closest('button[data-icd-lookup-id]'):null;
      if(button)openLookupModal(button.getAttribute('data-icd-lookup-id'));
    });
  }

  function runExclusionCheck() {
    const status = document.getElementById('uploadStatus');
    if(status)status.textContent='';
    const input=document.getElementById('xmlFile');
    const file=input?.files?.[0] ||
      (window.unifiedCheckerFiles && window.unifiedCheckerFiles.xml);
    if(!file) {
      if(status)status.textContent='Please select an XML file first.';
      return Promise.resolve(null);
    }
    externalOpened.clear();
    remoteDetails.clear();

    return new Promise(resolve=>{
      const reader=new FileReader();
      reader.onload=async evt=>{
        try {
          const doc=new DOMParser().parseFromString(evt.target.result || '','application/xml');
          if(doc.getElementsByTagName('parsererror').length){
            if(status)status.textContent='XML Parsing Error: The file is not well-formed.';
            return resolve(null);
          }
          const engine=window.IcdExclusionLocal;
          if(!engine || typeof engine.load!=='function'){
            if(status)status.textContent='Exclusion Checker Error: Local FY2027 ICD engine missing.';
            return resolve(null);
          }
          let rules;
          try { rules=await engine.load(); activeLocalRules=rules; }
          catch(error) {
            if(status) status.textContent='Exclusion Checker Error: Cannot load FY2027 local data. '+error.message;
            return resolve(null); // Do not report "Valid" if local database is missing.
          }
          const claims=getClaimElements(doc);
          if(!claims.length) {
            if(status)status.textContent='No Claim elements found in the XML file.';
            return resolve(null);
          }
          const rows=[], reviewClaims=new Set();
          let ex1=0,ex2=0,unverified=0,knownCodes=0,recognizedParents=0;
          claims.forEach((claim,index)=>{
            const claimId=getDirectChildText(claim,'ID') || 'Unknown-'+(index+1);
            const diagnoses=extractClaimDiagnoses(claim);
            if(!diagnoses.length)return;
            const local=engine.compareDiagnoses(diagnoses,rules);
            const findingCodes=new Set();
            local.findings.forEach(finding=>{
              findingCodes.add(normalizedCode(finding.diagnosis1));
              findingCodes.add(normalizedCode(finding.diagnosis2));
              if(finding.ruleType==='Excludes1'){ex1++;reviewClaims.add(claimId);}
              else ex2++;
              rows.push({
                claimId,status:finding.ruleType==='Excludes1'?'Unknown':'Valid',
                evidence:finding.evidence,
                diagnosis1:finding.diagnosis1,diagnosis2:finding.diagnosis2,
                ruleType:finding.ruleType,source:'Local FY2027',
                remarks:'Inherited from '+finding.inheritedFrom+': '+
                  finding.remarks+
                  (finding.ruleType==='Excludes1'?
                    ' Coding review required; unrelated-condition exception may apply.':
                    ' Excludes2 permits both when clinically appropriate.')
              });
            });
            // "Valid" confirms inclusion in the FY2027 reportable ICD code
            // list only. Clinical appropriateness and unsupported note prose
            // are NOT automatically verified by that membership check.
            const unique=new Map(diagnoses.map(d=>[normalizedCode(d.code),d]));
            const incomplete=new Set(local.incompleteReferences.map(normalizedCode));
            const contextual=new Set((local.requiresContextReview||[]).map(normalizedCode));
            for(const [code,diagnosis] of unique) {
              const codeStatus=engine.getCodeStatus
                ? engine.getCodeStatus(code,rules)
                : {status:rules.reportableCodes?.has(code)?'reportable':'unknown'};
              const known=codeStatus.status==='reportable';
              if(known) {
                knownCodes++;
                if(!findingCodes.has(code)) {
                  rows.push({
                    claimId,claimIndex:index,status:'Valid',
                    diagnosis1:diagnosis.code,diagnosis2:'-',
                    ruleType:'ICD code',source:'Local FY2027',
                    remarks:'Valid reportable FY2027 ICD-10-CM code. '+
                      (contextual.has(code)||incomplete.has(code)?
                        'No coded pair conflict detected, but contextual exclusion notes require clinical coding review.':
                        'No exclusion conflict detected against other diagnoses in this claim.')
                  });
                }
              } else if(codeStatus.status==='nonreportable') {
                recognizedParents++;
                rows.push({
                  claimId,claimIndex:index,status:'Invalid',
                  diagnosis1:diagnosis.code,diagnosis2:'-',
                  ruleType:'Recognized nonreportable ICD',source:'Local FY2027',
                  remarks:'ICD '+diagnosis.code+' ('+codeStatus.title+
                    ') is recognized in FY2027 but is not reportable on its own. '+
                    codeStatus.note+' More specific FY2027 codes: '+
                    codeStatus.children.join(', ')+
                    '. Select based on clinical documentation; no automatic substitution.'
                });
              } else {
                unverified++;
                rows.push({
                  claimId,claimIndex:index,status:'Unverified',
                  diagnosis1:diagnosis.code,diagnosis2:'-',
                  ruleType:'Code not in FY2027 list',externalCode:code,
                  remarks:'ICD '+diagnosis.code+' is not in the local FY2027 reportable code list. '+
                    'It may be incomplete, invalid, or belong to a different ICD release. '+
                    'Smart ICD-10 2025 can provide an advisory lookup, not FY2027 validation.'
                });
              }
            }
          });
          // Only unresolved local codes are sent to the public PHP endpoint.
          // The remote 2025 data is advisory and cannot override FY2027.
          // A browser may block cross-origin fetch (CORS); fall back to the
          // existing direct tabular link without claiming remote verification.
          const remote=window.IcdSmartFallback;
          const allUnresolved=Array.from(new Set(rows.filter(r=>r.externalCode)
            .map(r=>normalizedCode(r.externalCode))));
          // Cap remote traffic per run. One probe first avoids issuing many
          // requests when Chrome blocks the third-party domain via CORS.
          const pending=allUnresolved.slice(0,12);
          let remoteChecked=0,remoteBlocked=false,remoteMatches=0,remoteAttempted=0;
          if(remote && pending.length) {
            let firstBatch=true;
            for(let offset=0;offset<pending.length;) {
              const batch=pending.slice(offset,offset+(firstBatch?1:4));
              firstBatch=false;
              offset+=batch.length;
              batch.forEach(code=>externalOpened.add(code));
              remoteAttempted+=batch.length;
              const responses=await Promise.all(batch.map(async code=>{
                try { return {code,result:await remote.lookup(code)}; }
                catch(error) { return {code,error}; }
              }));
              for(const response of responses) {
                const {code,result,error}=response;
                if(error) {
                  remoteBlocked=true;
                  console.warn('[EXCLUSION] Smart ICD-10 lookup unavailable; manual link remains.',error);
                  continue;
                }
                remoteChecked++;
                remoteDetails.set(code,result);
                const targetRows=rows.filter(r=>normalizedCode(r.externalCode)===code);
                for(const targetRow of targetRows) {
                  // Match by original claim position. Duplicate IDs or
                  // unnumbered XML claims must never inherit another claim's DX.
                  const claim=claims[targetRow.claimIndex];
                  if(!claim)continue;
                  const matching=[];
                  const seenMatches=new Set();
                  for(const other of extractClaimDiagnoses(claim)) {
                    if(normalizedCode(other.code)===code)continue;
                    for(const note of result.notes) {
                      if(!remote.targetMatches(note.target,other.code,note.prefix))continue;
                      const matchKey=normalizedCode(other.code)+'|'+note.ruleType+'|'+note.target;
                      if(seenMatches.has(matchKey))continue;
                      seenMatches.add(matchKey);
                      matching.push({other:other.code,note});
                    }
                  }
                  for(const item of matching) {
                    remoteMatches++;
                    rows.push({
                      claimId:targetRow.claimId,status:'Unknown',
                      diagnosis1:code,diagnosis2:item.other,ruleType:item.note.ruleType,
                      source:'Smart ICD-10 2025 (advisory)',
                      remarks:item.note.noteText+
                        ' (2025 external reference; confirm against FY2027 before acting.)'
                    });
                  }
                  targetRow.status='Unverified';
                  targetRow.remarks='ICD '+icdLabel(code)+': Smart ICD-10 2025 returned '+result.notes.length+
                    ' linked exclusion note(s). '+(matching.length?
                    matching.length+' matching diagnosis rule(s) shown separately.':
                    'No linked rule matched another diagnosis in this claim.')+
                    ' Local FY2027 remains authoritative.';
                }
              }
              if(remoteBlocked)break;
            }
          }
          const pendingCount=Math.max(0,allUnresolved.length-remoteAttempted);
          if(status) status.textContent=
            'Claims checked: '+claims.length+
            ' | Excludes1 pairs for review: '+ex1+
            ' | Excludes2 informational pairs: '+ex2+
            ' | Valid reportable ICD codes: '+knownCodes+
            ' | Recognized nonreportable ICD codes: '+recognizedParents+
            ' | Codes not recognized locally: '+unverified+
            ' | Source: '+engine.RELEASE+
            ' | Smart ICD-10 2025 responses: '+remoteChecked+
            ' | Remote advisory matches: '+remoteMatches+
            (remoteBlocked?' | Automatic remote access blocked; manual links available.':'')+
            (pendingCount?' | '+pendingCount+' additional codes require manual review.':'')+
            '. Only ICD codes are submitted to Smart ICD-10.';
          resolve(renderExclusionResultsTable(rows,{
            claimsChecked:claims.length,reviewClaims:reviewClaims.size,ex1,ex2,unverified
          }));
        }catch(error){
          console.error('[EXCLUSION] Checker error:',error);
          if(status)status.textContent='Exclusion Checker Error: '+error.message;
          resolve(null);
        }
      };
      reader.onerror=()=>{if(status)status.textContent='Error reading the XML file.';resolve(null);};
      reader.readAsText(file);
    });
  }

  if(typeof window!=='undefined'){
    window.runExclusionCheck=runExclusionCheck;
    window.attachExclusionLookupButtons=attachExclusionLookupButtons;
  }
  if(typeof module!=='undefined'&&module.exports)module.exports={
    getDirectChildrenByLocalName,getDirectChildText,extractClaimDiagnoses,
    sanitizeForHTML,renderExclusionResultsTable,attachExclusionLookupButtons,
    localLookupHTML,remoteLookupHTML,openLookupModal
  };
})();
