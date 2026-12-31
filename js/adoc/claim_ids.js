// ADOC / claim_ids.js — Visual marker for ADOC claims. Presentation only; never changes claim data.
// Underline displayed Claim IDs ending exactly in "-AD", in all checker tables.
(function(root) {
  'use strict';

  function isAdocClaimID(value) {
    return /-AD$/i.test(String(value || '').trim());
  }

  function underlineClaimIds(area) {
    if (!area) return 0;
    const tables = [];
    if (area.matches?.('table')) tables.push(area);
    if (typeof area.querySelectorAll === 'function') {
      tables.push(...area.querySelectorAll('table'));
    }
    let marked = 0;
    for (const table of tables) {
      const heads = [...(table.querySelectorAll?.('thead th') || [])];
      const claimIndex = heads.findIndex(th =>
        /^claim\s*id$/i.test(String(th.textContent || '').trim()));
      const rows = table.querySelectorAll?.('tbody tr') || [];
      for (const row of rows) {
        const cell = row.querySelector?.('.claim-id-cell') ||
          (claimIndex >= 0 ? row.querySelectorAll?.('td')?.[claimIndex] : null);
        if (!cell) continue;
        const shownID = String(cell.textContent || '').trim();
        // The claim must actually be visible in this cell. Repeated/blank
        // grouped rows stay blank and are never overwritten or duplicated.
        if (!shownID) continue;
        if (isAdocClaimID(shownID) && cell.style.textDecoration !== 'underline') {
          cell.style.textDecoration = 'underline';
          cell.style.textUnderlineOffset = '2px';
          marked++;
        }
      }
    }
    return marked;
  }

  let observer = null;
  let pending = new Set();
  let scheduled = false;
  function schedule(rootNode) {
    if (!rootNode) return;
    pending.add(rootNode);
    if (scheduled) return;
    scheduled = true;
    const flush = () => {
      scheduled = false;
      const roots = [...pending];
      pending.clear();
      for (const candidate of roots) underlineClaimIds(candidate);
    };
    // Coalesce large checker tables into one scan per animation frame, rather
    // than rescanning for every row inserted by the renderer.
    if (typeof root.requestAnimationFrame === 'function')
      root.requestAnimationFrame(flush);
    else Promise.resolve().then(flush);
  }

  function install(doc) {
    if (!doc || observer || typeof MutationObserver === 'undefined') return;
    if (!doc.body) return;
    underlineClaimIds(doc);
    observer = new MutationObserver(mutations => {
      for (const mutation of mutations) {
        const table = mutation.target?.closest?.('table');
        if (table) {
          schedule(table);
          continue;
        }
        for (const node of mutation.addedNodes || []) {
          if (node.nodeType !== 1) continue;
          if (node.matches?.('table')) schedule(node);
          else if (node.querySelector?.('table')) schedule(node);
        }
      }
    });
    // Listen only for structural/text-node changes, not style attributes, to
    // avoid observer loops. Grouped claim IDs reinserted by filters are marked.
    observer.observe(doc.body, { childList: true, subtree: true });
  }

  root.AdocClaimVisuals = Object.freeze({
    isAdocClaimID, underlineClaimIds, install
  });
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading')
      document.addEventListener('DOMContentLoaded', () => install(document), {once:true});
    else install(document);
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = root.AdocClaimVisuals;
})(typeof window !== 'undefined' ? window : globalThis);
