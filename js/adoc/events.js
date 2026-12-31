// ADOC / events.js — Pre-submission ADOC event checks using ONLY the current Claim.Submission XML.
// Authoritative references: DoH ADOC v2.0 Counting Rules sections 2.1, 2.3,
// 2.5 and draft Claims & Adjudication Rules section 4.6.
// This module never fetches a prior claim, authorization history or remittance.
(function(root) {
  'use strict';

  const normalize=value=>String(value==null?'':value).trim();
  const upper=value=>normalize(value).toUpperCase();
  const tag=(node,name)=>{
    if(!node)return '';
    const direct=Array.from(node.children||[]).find(child=>
      (child.localName||child.tagName||'')===name);
    if(direct)return normalize(direct.textContent);
    return normalize(node.getElementsByTagName?.(name)?.[0]?.textContent);
  };
  const getActivities=claim=>Array.from(claim.getElementsByTagName?.('Activity')||[]);
  const number=value=>{
    const str=normalize(value);
    return str!=='' && Number.isFinite(Number(str))?Number(str):null;
  };
  const finding=(status,ruleId,remark,activityID='')=>({
    status,ruleId,remark,activityID
  });
  const classCode=value=>/^[PCSDM]\d{2}$/.test(upper(value));
  const seriesName=series=>({
    P:'P-Series',C:'C-Series',S:'S-Series',M:'M-Series'
  })[series]||series;

  function observationValue(activity,code) {
    for(const obs of activity.getElementsByTagName?.('Observation')||[]) {
      if(upper(tag(obs,'Code'))===upper(code))
        return tag(obs,'Value');
    }
    return '';
  }

  function adocLink(activity) {
    return {
      claimID:observationValue(activity,'RelatedClaimID'),
      activityID:observationValue(activity,'RelatedActivityID')
    };
  }

  function validateSubmission(documentXml,options={}) {
    const findingsByClaim=new Map();
    // The shared scope gate admits only Thiqa (D001) and Basic (D004).
    // Enhanced never reaches these ADOC event pricing checks.
    const shared=root.AdocValidationShared;
    if(!documentXml || !shared?.getScopeDecision)return findingsByClaim;
    const claims=Array.from(documentXml.getElementsByTagName('Claim')||[]);
    const byID=new Map();
    for(const claim of claims){
      const id=tag(claim,'ID');
      if(!byID.has(id))byID.set(id,[]);
      byID.get(id).push(claim);
    }
    const add=(claim,status,ruleId,remark,activityID='')=>{
      if(!findingsByClaim.has(claim))findingsByClaim.set(claim,[]);
      const set=findingsByClaim.get(claim);
      if(!set.some(x=>x.ruleId===ruleId && x.activityID===activityID && x.remark===remark))
        set.push(finding(status,ruleId,remark,activityID));
    };
    const candidate=[];
    const diagnosticCandidates=[];
    for(const claim of claims) {
      const scope=shared.getScopeDecision(claim,options);
      if(!scope.active || !scope.applicable || !scope.encounterTypeInScope)continue;
      const activities=getActivities(claim);
      const claimID=tag(claim,'ID');
      const adoc=activities.filter(a=>tag(a,'Type')==='11' && classCode(tag(a,'Code')));
      if(!adoc.length) {
        add(claim,'Unknown','ADOC_NO_CLASS',
          'ADOC claim has no Activity Type 11 class. Confirm whether it requires an ADOC service event.');
        continue;
      }

      for(const activity of activities) {
        const type=tag(activity,'Type');
        const code=upper(tag(activity,'Code'));
        const id=tag(activity,'ID');
        const billedNet=number(tag(activity,'Net'));
        const isADOC=type==='11' && classCode(code);
        const diagnostic=isADOC && /^[DM]\d{2}$/.test(code);
        const link=adocLink(activity);
        const hasLink=Boolean(link.claimID||link.activityID);

        if(isADOC && /^D0[1-7]$/.test(code)) {
          const member=upper(tag(claim,'MemberID'));
          const ordering=upper(tag(activity,'OrderingClinician'));
          const date=shared.parseDateKey?.(
            tag(activity,'Start')||
            tag(claim.getElementsByTagName?.('Encounter')?.[0],'Start')
          );
          if(member && ordering && date)
            diagnosticCandidates.push({claim,id,code,member,ordering,date});
        }

        if(isADOC && code[0]==='D') {
          if(billedNet===null || Math.abs(billedNet)>0.005)
            add(claim,'Invalid','ADOC_D_NET',
              'ADOC '+code+' must have Net 0.',id);
          const qty=number(tag(activity,'Quantity'));
          if(qty===null || !Number.isInteger(qty) || qty<1)
            add(claim,'Invalid','ADOC_D_QTY',
              'ADOC '+code+' must have a positive whole-number Quantity.',id);
        }

        // Diagnostics may link to a prior parent claim, which is NOT expected
        // to be present in today's XML. Only validate the observation presence
        // and any parent that actually exists in the current upload.
        if(diagnostic || (type==='3' && hasLink)) {
          const absent=['RelatedClaimID','RelatedActivityID'].filter((name,index)=>
            !(index===0?link.claimID:link.activityID));
          if(absent.length) {
            add(claim,'Invalid','ADOC_INCOMPLETE_LINK',
              'Activity '+id+' ('+code+') is missing '+absent.join(' and ')+'.',id);
            continue;
          }
          const possible=byID.get(link.claimID)||[];
          // Do not treat an unavailable historical claim as a missing parent.
          if(possible.length!==1)continue;
          const parentClaim=possible[0];
          const parentCandidates=getActivities(parentClaim).filter(a=>
            tag(a,'ID')===link.activityID);
          if(parentCandidates.length!==1){
            add(claim,'Invalid','ADOC_BAD_ACTIVITY_LINK',
              'Activity '+id+' ('+code+') references RelatedActivityID '+
              link.activityID+' not found in Claim '+link.claimID+'.',id);
            continue;
          }
          const parent=parentCandidates[0];
          const parentCode=upper(tag(parent,'Code'));
          const parentType=tag(parent,'Type');
          if(parentType!=='11' || !classCode(parentCode) ||
              (diagnostic && !/^[PCS]/.test(parentCode))) {
            add(claim,'Invalid','ADOC_BAD_PARENT',
              'Activity '+id+' ('+code+') must link to an eligible parent ADOC activity.',id);
            continue;
          }
          const member=upper(tag(claim,'MemberID'));
          const parentMember=upper(tag(parentClaim,'MemberID'));
          if(member && parentMember && member!==parentMember)
            add(claim,'Invalid','ADOC_MEMBER_MISMATCH',
              'Activity '+id+' ('+code+') links to a parent belonging to a different member.',id);

          if(diagnostic) {
            const ordered=upper(tag(activity,'OrderingClinician'));
            const parentClinician=upper(tag(parent,'Clinician'));
            if(ordered && parentClinician && ordered!==parentClinician)
              add(claim,'Invalid','ADOC_CLINICIAN_LINK',
                'ADOC '+code+' Ordering Clinician does not match its linked parent clinician.',id);
          }
          if(type==='3' && billedNet!==null && Math.abs(billedNet)>0.005)
            add(claim,'Invalid','ADOC_SUPPORT_NET',
              'Supporting CPT '+code+' linked to ADOC '+parentCode+' must have Net 0.',id);
        } else if(type==='3' && !hasLink && adoc.length) {
          // Not every standalone code is necessarily bundled. No unjustified
          // hard failure if the current claim lacks clinical-event grouping.
          add(claim,'Unknown','ADOC_CPT_LINK_REVIEW',
            'CPT '+code+' has no ADOC parent link. Confirm whether it is a supporting activity.',id);
        }

        if(isADOC && /^[PCSM]/.test(code)) {
          const clinician=upper(tag(activity,'Clinician'));
          const member=upper(tag(claim,'MemberID'));
          const dateRaw=tag(activity,'Start')||
            tag(claim.getElementsByTagName?.('Encounter')?.[0],'Start');
          const date=shared.parseDateKey?.(dateRaw);
          if(member && clinician && date && billedNet!==null && billedNet>0) {
            candidate.push({claim,id,code,series:code[0],member,clinician,date});
          }
        }
      }
    }

    // Same-class diagnostics performed on the same day and ordered by the
    // same clinician must be ONE D-Series line with combined Quantity.
    // Different ordering clinicians must remain separate.
    const dGroups=new Map();
    for(const item of diagnosticCandidates) {
      const key=[item.member,item.date,item.ordering,item.code].join('|');
      if(!dGroups.has(key))dGroups.set(key,[]);
      dGroups.get(key).push(item);
    }
    for(const same of dGroups.values()){
      if(same.length<2)continue;
      for(const item of same) {
        add(item.claim,'Invalid','ADOC_D_CONSOLIDATE',
          'ADOC '+item.code+' must be reported once for the same member, '+
          'ordering clinician and date '+item.date+
          '. Consolidate these diagnostics and combine their Quantity.',item.id);
      }
    }

    // Only events shown in this XML are compared. Other claims, earlier
    // visits and resubmission histories are never inferred or queried.
    const groups=new Map();
    for(const c of candidate) {
      const key=[c.member,c.clinician,c.date,c.series].join('|');
      if(!groups.has(key))groups.set(key,[]);
      groups.get(key).push(c);
    }
    for(const group of groups.values()) {
      if(group.length<2)continue;
      const names=[...new Set(group.map(e=>e.code))].join(', ');
      for(const e of group){
        add(e.claim,'Invalid','ADOC_MULTIPLE_PRICED_SERIES',
          'Multiple priced '+seriesName(e.series)+' classes ('+names+
          ') for the same member, clinician and date '+e.date+
          '. Only one class in this series may have a positive Net.',e.id);
      }
    }
    return findingsByClaim;
  }

  const api=Object.freeze({validateSubmission,observationValue,adocLink});
  root.AdocPreSubmission=api;
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
})(typeof window!=='undefined'?window:globalThis);
