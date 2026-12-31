/* ADOC / pricing.js — routes ADOC classes away from CPT facility-factor tariffs.
 * Gross base prices are supplied by tariff.js. A claim's Net is NOT the base
 * price: ADOC reimbursement uses adjusters, a negotiated SERIES multiplier,
 * and applicable patient share. Never guess omitted values.
 */
(function(root) {
  'use strict';
  const normalize = value => String(value == null ? '' : value).trim();
  const upper = value => normalize(value).toUpperCase();
  const key = (claimID,activityID) => normalize(claimID)+'|'+normalize(activityID);
  const amount = value => {
    const text = normalize(value);
    return text !== '' && Number.isFinite(Number(text)) ? Number(text) : null;
  };
  const near = (a,b) => a !== null && b !== null && Math.abs(a-b) <= 0.005;
  const money = number => Number(number).toFixed(2);

  function buildContext(xmlDocument,options={}) {
    const shared = root.AdocValidationShared;
    const tariff = root.AdocTariff2027;
    const events = root.AdocPreSubmission;
    const getText = options.getText;
    const activities = new Map();
    const classes = new Map();
    const reimbursedClaimIDs = new Set();
    if (!shared || !tariff || !xmlDocument?.getElementsByTagName || !getText)
      return {activities,classes,reimbursedClaimIDs};

    const eligibleClaims = [];
    const receiverID = upper(options.receiverID);
    for (const claim of Array.from(xmlDocument.getElementsByTagName('Claim'))) {
      const scope = shared.getScopeDecision(claim,{
        claimTypeMode: options.claimTypeMode,
        receiverID
      });
      if (!scope.active || !scope.applicable || !scope.encounterTypeInScope) continue;
      const claimID = getText(claim,'ID');
      const lines = Array.from(claim.getElementsByTagName('Activity'));
      if (!lines.some(act=>getText(act,'Type')==='11')) continue;
      const payer = upper(getText(claim,'PayerID'));
      const reimbursed = receiverID==='D001' || receiverID==='D004' ||
        /\bABM\b/.test(payer) || /\bABM\b/.test(upper(options.programme));
      if (reimbursed) reimbursedClaimIDs.add(claimID);
      eligibleClaims.push({claim,claimID,lines,reimbursed});

      for (const act of lines) {
        const type=getText(act,'Type');
        if (type!=='11') continue;
        const id=getText(act,'ID');
        const code=upper(getText(act,'Code'));
        const record=tariff.lookup(code);
        // Even an unrecognized Activity Type 11 ADOC code must never fall
        // through to legacy CPT factor pricing; Schema handles its validity.
        const ref={claimID,id,type,code,reimbursed,record,activity:act};
        classes.set(key(claimID,id),ref);
        activities.set(key(claimID,id),ref);
      }
    }
    for (const {claimID,lines,reimbursed} of eligibleClaims) {
      if (!reimbursed) continue; // Enhanced CPTs stay on FFS.
      for (const act of lines) {
        if(getText(act,'Type')!=='3')continue;
        const id=getText(act,'ID');
        const link=events?.adocLink?.(act)||{};
        const parent=classes.get(key(link.claimID,link.activityID))||null;
        activities.set(key(claimID,id),{
          claimID,id,type:'3',code:upper(getText(act,'Code')),
          reimbursed,parent
        });
      }
    }
    return {activities,classes,reimbursedClaimIDs};
  }

  function priceRecord(rec,context,options={}) {
    const entry=context?.activities?.get(key(rec.ClaimID,rec.ActivityID));
    if (!entry) return null;  // Ordinary FFS path must remain unchanged.
    const tariff = root.AdocTariff2027;
    const code=entry.code, type=entry.type;
    const base=tariff?.getBasePrice(code);
    const net=amount(rec.Net);
    const isZero=near(net,0);
    let status='Unknown',remark='';

    if(type==='11' && entry.record?.series==='D') {
      status=isZero?'Valid':'Invalid';
      remark=isZero?'':'ADOC '+code+' must have Net 0.';
    } else if(type==='3') {
      if(entry.parent) {
        // Bundled CPT linked to an existing ADOC service in this XML.
        status=isZero?'Valid':'Invalid';
        remark=isZero?'':'Supporting CPT '+code+' linked to an ADOC class must have Net 0.';
      } else {
        remark='CPT '+code+' on an ADOC claim requires event-level pricing/linkage review.';
      }
    } else if(type==='11' && base===null) {
      remark='ADOC '+code+' has no published base tariff (N/A). Price cannot be validated.';
    } else if(type==='11' && entry.record?.isZeroTariff && entry.reimbursed) {
      status=isZero?'Valid':'Invalid';
      remark=isZero?'':'ADOC '+code+' has a zero gross base tariff; verify this payable class has Net 0.';
    } else if(type==='11') {
      const amountNote=base===undefined?'without an available base tariff':
        'with base tariff AED '+money(base);
      remark='ADOC '+code+' '+amountNote+
        '. Expected Net requires the ADOC series multiplier, applicable adjusters and patient share. CPT facility factors do not apply.';
    }

    return {
      ClaimID:rec.ClaimID,ActivityID:rec.ActivityID,ActivityType:type,
      CPT:code,ClaimedNet:rec.Net,ClaimedQty:rec.Quantity,
      ReferenceNetPrice:'',AdocBaseTariffAED:base==null?'':base,
      AppliedFactor:'',FactoredReference:'',
      PricingContext:'ADOC Mandatory Tariff 2027 (gross base; no CPT facility factor)',
      PricingRow:null,XmlRow:rec,
      isValid:status==='Valid',status,Remarks:remark,
      ComputedRef:null,xmlNetNum:net,
      PatientShare:rec.PatientShare||'0',ClaimGross:rec.ClaimGross||'',
      ClaimNet:rec.ClaimNet||'',ReceiverID:upper(options.receiverID),
      ClaimPayerID:rec.PayerID||'',PayerID:upper(options.receiverID),
      _adocPricingRow:true
    };
  }

  const api=Object.freeze({buildContext,priceRecord});
  root.AdocPricing2027=api;
  if(typeof module!=='undefined' && module.exports)module.exports=api;
})(typeof window!=='undefined'?window:globalThis);
