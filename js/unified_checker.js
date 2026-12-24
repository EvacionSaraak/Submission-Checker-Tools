// unified_checker.js - Unified controller for all checkers
// Refactored: Checkers return tables; rendering handled centrally

(function() {
  'use strict';

  // BUILD: HISTORY_RESTORE_REAL_v4_20260806
  const UNIFIED_CHECKER_BUILD = 'HISTORY_RESTORE_REAL_v4_20260806';

  // Constants
  const CLIPBOARD_FEEDBACK_DURATION_MS = 2000;
  const ERROR_FEEDBACK_DURATION_EXTENSION_FACTOR = 1.5; // Extend error messages display time by 50%
  const INVALID_ROW_CLASSES = 'tbody tr.table-danger, tbody tr.invalid';
  const UNKNOWN_ROW_CLASSES = 'tbody tr.table-warning, tbody tr.unknown';

  // Checkers that are only applicable in Medical mode
  const MEDICAL_ONLY_CHECKERS = new Set(['exclusion', 'modifiers']);

  // Initialize session counter immediately
  (function initSessionCounter() {
    let sessionCount = sessionStorage.getItem('checkerSessionCount');
    sessionCount = sessionCount ? parseInt(sessionCount) + 1 : 1;
    sessionStorage.setItem('checkerSessionCount', sessionCount);
    console.log(`[INIT] Unified Checker v1.2.107 - Session #${sessionCount}`);
    
    // Update DOM when ready
    document.addEventListener('DOMContentLoaded', () => {
      const sessionElement = document.getElementById('sessionCount');
      if (sessionElement) {
        sessionElement.textContent = `v1.2.98 | Session #${sessionCount}`;
      }
    });
  })();

  // File storage
  const files = {
    xml: null,
    clinician: null,
    eligibility: null,
    auth: null,
    status: null,
    pricing: null
  };

  // Expose files globally for checkers to access
  window.unifiedCheckerFiles = files;

  // XML text cache: reads each uploaded File object at most once.
  // Keyed by File identity (object reference) so that two files with the
  // same name but different content are never confused.
  const parsedFileCache = {
    xmlFile: null,
    xmlTextPromise: null
  };

  function getXmlText(file) {
    if (!file) {
      return Promise.reject(new Error('No XML file uploaded.'));
    }

    // If the cached entry belongs to a different File object, invalidate it.
    if (parsedFileCache.xmlFile !== file) {
      parsedFileCache.xmlFile = file;
      parsedFileCache.xmlTextPromise = file.text();
    }

    return parsedFileCache.xmlTextPromise;
  }

  function clearXmlTextCache() {
    parsedFileCache.xmlFile = null;
    parsedFileCache.xmlTextPromise = null;
  }

  // Expose so the Observation checker can reuse the already-read text.
  window.getUnifiedXmlText = () => getXmlText(files.xml);

  /**
   * Normalise a value returned by any checker into { root, table }.
   *  - If the checker returned a <table> directly, root === table.
   *  - If the checker returned a wrapper <div> that contains a <table>,
   *    root is the wrapper and table is the first contained <table>.
   *  - Returns null when neither condition holds (checker produced no result).
   */
  function resolveCheckerResult(resultElement) {
    if (resultElement instanceof HTMLTableElement) {
      return { root: resultElement, table: resultElement };
    }
    if (resultElement instanceof HTMLElement) {
      const table = resultElement.querySelector('table');
      if (table instanceof HTMLTableElement) {
        return { root: resultElement, table };
      }
    }
    return null;
  }

  let activeChecker = null;
  
  // Result-status filter state. A true value means that status is visible.
  const FILTER_STATUSES = ['valid', 'unknown', 'invalid'];
  const FILTER_VARIANTS = {
    valid: 'success',
    unknown: 'warning',
    invalid: 'danger'
  };
  const filterVisibility = {
    valid: true,
    unknown: true,
    invalid: true
  };
  
  // Debug log for Check All functionality
  let debugLog = [];
  
  // Storage for invalid rows from Check All
  let invalidRowsData = [];

  // Helper function to add to debug log
  function logDebug(message, data = null) {
    const timestamp = new Date().toISOString();
    const logEntry = {
      timestamp,
      message,
      data
    };
    debugLog.push(logEntry);
    console.log(`[DEBUG-LOG] ${timestamp} - ${message}`, data || '');
  }

  // Returns true when the Medical claim-type radio is checked
  function getGlobalClaimTypeMode() {
    const medical = document.getElementById('claimTypeMedical');
    const dental = document.getElementById('claimTypeDental');
    if (medical && medical.checked) return 'MEDICAL';
    if (dental && dental.checked) return 'DENTAL';
    return null;
  }

  // Returns true when the Medical claim-type radio is checked
  function isMedicalModeSelected() {
    return getGlobalClaimTypeMode() === 'MEDICAL';
  }

  // Returns the sidebar button element for a given checker name
  function getCheckerButton(checker) {
    const btnName = `btn${checker.charAt(0).toUpperCase() + checker.slice(1)}`;
    return elements[btnName] || null;
  }

  // Hides the checker container and clears its content if it is currently active
  function hideAndClearChecker(checker) {
    const container = document.getElementById(`checker-container-${checker}`);
    if (container && activeChecker === checker) {
      container.style.display = 'none';
      container.innerHTML = '';
      activeChecker = null;
      console.log(`[BUTTON] Cleared ${checker} container (switched to DENTAL)`);
    }
  }

  // Loading overlay functions
  function showLoadingOverlay(text = 'Processing...', subtext = 'Please wait while we check your data') {
    const overlay = document.getElementById('loadingOverlay');
    const loadingText = document.getElementById('loadingText');
    const loadingSubtext = document.getElementById('loadingSubtext');
    
    if (overlay) {
      overlay.classList.add('active');
      if (loadingText) loadingText.textContent = text;
      if (loadingSubtext) loadingSubtext.textContent = subtext;
      console.log('[LOADING] Showing loading overlay:', text);
    }
  }
  
  function hideLoadingOverlay() {
    const overlay = document.getElementById('loadingOverlay');
    if (overlay) {
      overlay.classList.remove('active');
      console.log('[LOADING] Hiding loading overlay');
    }
  }
  
  function updateLoadingOverlay(text, subtext) {
    const loadingText = document.getElementById('loadingText');
    const loadingSubtext = document.getElementById('loadingSubtext');
    if (loadingText) loadingText.textContent = text;
    if (loadingSubtext) loadingSubtext.textContent = subtext;
  }

  // DOM elements
  let elements = {};
  let unifiedCheckerInitialized = false;

  function startUnifiedChecker() {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', init, { once: true });
    } else {
      init();
    }
  }

  startUnifiedChecker();

  // LocalStorage helpers for file persistence
  function init() {
    if (unifiedCheckerInitialized) return;
    unifiedCheckerInitialized = true;
    console.log(`[INIT] Unified checker build: ${UNIFIED_CHECKER_BUILD}`);
    elements = {
      // File inputs
      xmlInput: document.getElementById('xmlFileInput'),
      clinicianInput: document.getElementById('clinicianFileInput'),
      eligibilityInput: document.getElementById('eligibilityFileInput'),
      authInput: document.getElementById('authFileInput'),
      statusInput: document.getElementById('statusFileInput'),
      pricingInput: document.getElementById('pricingFileInput'),
      
      // Status spans
      xmlStatus: document.getElementById('xmlStatus'),
      clinicianStatus: document.getElementById('clinicianStatus'),
      eligibilityStatus: document.getElementById('eligibilityStatus'),
      authStatus: document.getElementById('authStatus'),
      statusStatus: document.getElementById('statusStatus'),
      pricingStatus: document.getElementById('pricingStatus'),
      
      // Buttons
      btnClinician: document.getElementById('btn-clinician'),
      btnElig: document.getElementById('btn-elig'),
      btnAuths: document.getElementById('btn-auths'),
      btnTimings: document.getElementById('btn-timings'),
      btnObservations: document.getElementById('btn-observations'),
      btnSchema: document.getElementById('btn-schema'),
      btnExclusion: document.getElementById('btn-exclusion'),
      btnPricing: document.getElementById('btn-pricing'),
      btnModifiers: document.getElementById('btn-modifiers'),
      btnCheckAll: document.getElementById('btn-check-all'),
      
      // Export and filter
      exportBtn: document.getElementById('exportBtn'),
      exportAllBtn: document.getElementById('exportAllBtn'),
      exportInvalidsBtn: document.getElementById('exportInvalidsBtn'),
      floatingFilterBtn: document.getElementById('floatingFilterBtn'),
      debugLogContainer: document.getElementById('debugLogContainer'),
      downloadDebugLogBtn: document.getElementById('downloadDebugLogBtn'),
      
      // Results
      uploadStatus: document.getElementById('uploadStatus'),
      resultsContainer: document.getElementById('results-container')
    };

    initializeStatusFilterControls();

    const installedFilterButtons = document.querySelectorAll('#floatingFilterGroup [data-filter-status]');
    if (installedFilterButtons.length !== 3) {
      console.error(
        `[FILTER] ${UNIFIED_CHECKER_BUILD} failed to install all three status buttons.`,
        { installed: installedFilterButtons.length }
      );
    } else {
      console.log('[FILTER] Installed buttons in order: Valid | Unknown | Invalid');
    }

    // File input event listeners - add null checks to prevent crashes
    // Also add click listeners to reset input value (allows re-uploading same filename)
    if (elements.xmlInput) {
      elements.xmlInput.addEventListener('click', (e) => {
        e.target.value = ''; // Reset to allow same file to be re-uploaded
      });
      elements.xmlInput.addEventListener('change', (e) => {
        handleFileChange(e, 'xml', elements.xmlStatus);
      });
    }
    if (elements.clinicianInput) {
      elements.clinicianInput.addEventListener('click', (e) => {
        e.target.value = '';
      });
      elements.clinicianInput.addEventListener('change', (e) => {
        handleFileChange(e, 'clinician', elements.clinicianStatus);
      });
    }
    if (elements.eligibilityInput) {
      elements.eligibilityInput.addEventListener('click', (e) => {
        e.target.value = '';
      });
      elements.eligibilityInput.addEventListener('change', (e) => {
        handleFileChange(e, 'eligibility', elements.eligibilityStatus);
      });
    }
    if (elements.authInput) {
      elements.authInput.addEventListener('click', (e) => {
        e.target.value = '';
      });
      elements.authInput.addEventListener('change', (e) => {
        handleFileChange(e, 'auth', elements.authStatus);
      });
    }
    if (elements.statusInput) {
      elements.statusInput.addEventListener('click', (e) => {
        e.target.value = '';
      });
      elements.statusInput.addEventListener('change', (e) => {
        handleFileChange(e, 'status', elements.statusStatus);
      });
    }
    if (elements.pricingInput) {
      elements.pricingInput.addEventListener('click', (e) => {
        e.target.value = '';
      });
      elements.pricingInput.addEventListener('change', (e) => {
        handleFileChange(e, 'pricing', elements.pricingStatus);
      });
    }

    // Checker button event listeners
    elements.btnTimings.addEventListener('click', () => {
      runChecker('timings');
    });
    elements.btnObservations.addEventListener('click', () => {
      runChecker('observations');
    });
    elements.btnSchema.addEventListener('click', () => {
      runChecker('schema');
    });
    elements.btnExclusion.addEventListener('click', () => {
      runChecker('exclusion');
    });
    elements.btnClinician.addEventListener('click', () => {
      runChecker('clinician');
    });
    elements.btnElig.addEventListener('click', () => {
      runChecker('elig');
    });
    elements.btnAuths.addEventListener('click', () => {
      runChecker('auths');
    });
    elements.btnPricing.addEventListener('click', () => {
      runChecker('pricing');
    });
    elements.btnModifiers.addEventListener('click', () => {
      runChecker('modifiers');
    });
    elements.btnCheckAll.addEventListener('click', () => {
      runAllCheckers();
    });

    // Each status button independently controls whether that result type is visible.
    Object.values(elements.statusFilterButtons || {}).forEach(button => {
      button.addEventListener('click', () => {
        const status = button.dataset.filterStatus;
        if (!FILTER_STATUSES.includes(status)) return;

        filterVisibility[status] = !filterVisibility[status];
        updateStatusFilterButtons();
        applyFilter();
      });
    });

    // Claim type radio buttons - update button states when changed
    const claimTypeDental = document.getElementById('claimTypeDental');
    const claimTypeMedical = document.getElementById('claimTypeMedical');
    if (claimTypeDental) {
      claimTypeDental.addEventListener('change', () => {
        updateButtonStates();
      });
    }
    if (claimTypeMedical) {
      claimTypeMedical.addEventListener('change', () => {
        updateButtonStates();
      });
    }

    // Export button
    if (elements.exportBtn) elements.exportBtn.addEventListener('click', exportResults);
    
    // Export All button
    if (elements.exportAllBtn) elements.exportAllBtn.addEventListener('click', exportResults);
    
    // Export Invalids button
    if (elements.exportInvalidsBtn) {
      elements.exportInvalidsBtn.addEventListener('click', exportInvalids);
      // Speech bubble is visible by default in HTML with initial message
    }

    // Debug log download button
    if (elements.downloadDebugLogBtn) {
      console.log('[INIT] Debug log button found, attaching click listener');
      elements.downloadDebugLogBtn.addEventListener('click', () => {
        console.log('[DEBUG-LOG] Debug button clicked');
        downloadDebugLog();
      });
    } else {
      console.warn('[INIT] Debug log button not found in DOM');
    }

    // Clear All button
    const clearAllBtn = document.getElementById('clearAllBtn');
    if (clearAllBtn) {
      clearAllBtn.addEventListener('click', clearAll);
    }

    console.log('[INIT] Performing initial button state update...');
    updateButtonStates();
    
    console.log('[INIT] ✓ Initialization complete! Ready for file uploads.');
  }

  function handleFileChange(event, fileKey, statusElement) {
    const file = event.target.files[0];
    if (file) {
      files[fileKey] = file;
      statusElement.textContent = `✓ ${file.name}`;
      statusElement.style.color = '#0f5132';
      statusElement.style.backgroundColor = '#d1e7dd';
      statusElement.style.fontWeight = 'bold';
      
      // Console log
      console.log(`[FILE] Uploaded: ${fileKey} = "${file.name}" (${(file.size / 1024).toFixed(1)} KB, type: ${file.type})`);

      // Invalidate XML text cache whenever a new XML file is selected.
      if (fileKey === 'xml') {
        clearXmlTextCache();
      }
    } else {
      files[fileKey] = null;
      statusElement.textContent = '';
      statusElement.style.backgroundColor = '';
      
      console.log(`[FILE] Cleared: ${fileKey}`);

      if (fileKey === 'xml') {
        clearXmlTextCache();
      }
    }
    updateButtonStates();
  }

  function clearAll() {
    console.log('[CLEAR] Clearing all inputs and resetting to defaults...');

    // Clear file data
    for (const key in files) { files[key] = null; }

    // Clear file input elements and status spans
    const fileInputMap = [
      { input: elements.xmlInput,         status: elements.xmlStatus },
      { input: elements.clinicianInput,   status: elements.clinicianStatus },
      { input: elements.eligibilityInput, status: elements.eligibilityStatus },
      { input: elements.authInput,        status: elements.authStatus },
      { input: elements.statusInput,      status: elements.statusStatus },
      { input: elements.pricingInput,     status: elements.pricingStatus }
    ];
    fileInputMap.forEach(({ input, status }) => {
      if (input) input.value = '';
      if (status) {
        status.textContent = '';
        status.removeAttribute('style');
      }
    });

    // Reset radio buttons to default (Dental)
    const claimTypeDental = document.getElementById('claimTypeDental');
    if (claimTypeDental) claimTypeDental.checked = true;

    // Clear results and status message
    if (elements.uploadStatus) elements.uploadStatus.innerHTML = '';
    hideAllCheckerContainers();
    activeChecker = null;

    // Reset all status filters to visible.
    resetStatusFilters();

    // Clear file cache
    if (window.FileCache && typeof window.FileCache.clear === 'function') window.FileCache.clear();

    // Clear XML text cache
    clearXmlTextCache();

    // Reset debug log and export state
    debugLog = [];
    invalidRowsData = [];
    if (elements.exportInvalidsBtn) {
      elements.exportInvalidsBtn.disabled = true;
    }
    if (elements.exportAllBtn) {
      elements.exportAllBtn.disabled = true;
    }
    if (elements.debugLogContainer) {
      elements.debugLogContainer.style.display = 'none';
    }

    updateButtonStates();
    console.log('[CLEAR] All inputs cleared and defaults restored.');
  }

  function updateButtonStates() {
    console.log('[BUTTON] Updating button states based on available files and claim type...');
    console.log('[BUTTON] Current files state:', JSON.stringify(files));
    
    const isMedical = isMedicalModeSelected();
    
    const requirements = {
      clinician: ['xml'], // clinician and status files are auto-loaded from resources
      elig: ['xml', 'eligibility'],
      auths: ['xml', 'auth'],
      timings: ['xml'],
      observations: ['xml'],
      schema: ['xml'],
      exclusion: ['xml'],
      pricing: ['xml'],
      modifiers: ['xml', 'eligibility']
    };

    for (const [checker, reqs] of Object.entries(requirements)) {
      const button = getCheckerButton(checker);
      console.log(`[BUTTON] Checking ${checker}: button element found = ${!!button}`);

      if (!button) {
        console.log(`[BUTTON] ${checker}: BUTTON ELEMENT NOT FOUND`);
        continue;
      }

      // Medical-only checkers are hidden and disabled when Dental is selected
      const isMedicalOnly = MEDICAL_ONLY_CHECKERS.has(checker);
      if (isMedicalOnly && !isMedical) {
        button.disabled = true;
        button.style.display = 'none';
        hideAndClearChecker(checker);
        console.log(`[BUTTON] ${checker}: HIDDEN (claim type is DENTAL, ${checker} only available for MEDICAL)`);
        continue;
      }

      button.style.display = ''; // Restore from possible Medical-only hide

      const hasAll = reqs.every(req => {
        const hasFile = files[req] !== null && files[req] !== undefined;
        console.log(`[BUTTON]   - Checking requirement '${req}': ${hasFile ? 'YES' : 'NO'} (value: ${files[req] ? 'File object' : files[req]})`);
        return hasFile;
      });
      button.disabled = !hasAll;
      
      const missingFiles = reqs.filter(req => !files[req]);
      if (hasAll) {
        console.log(`[BUTTON] ${checker}: ENABLED (has all required: ${reqs.join(', ')})`);
      } else {
        console.log(`[BUTTON] ${checker}: DISABLED (missing: ${missingFiles.join(', ')})`);
      }
    }

    if (elements.btnCheckAll) {
      elements.btnCheckAll.disabled = !files.xml;
      if (files.xml) {
        console.log('[BUTTON] Check All: ENABLED (has XML file)');
      } else {
        console.log('[BUTTON] Check All: DISABLED (missing XML file)');
      }
    }
    
    console.log('[BUTTON] Button state update complete');
  }

  // Use the same clipboard controls for a standalone checker run and Check All.
  // They live outside #results so checker rerenders cannot remove them.
  function ensureSoloCopyButtons(checkerName, container) {
    const results = container.querySelector('#results, [data-role="schema-results"]');
    if (!results) return;
    let bar = container.querySelector('.checker-solo-copy-bar');
    if (!bar) {
      bar = document.createElement('div');
      bar.className = 'checker-solo-copy-bar';
      bar.style.cssText = 'display:flex;justify-content:flex-end;gap:6px;flex-wrap:wrap;margin:12px 0;';
      const unknown = document.createElement('button');
      unknown.type = 'button';
      unknown.className = 'btn btn-sm btn-outline-warning checker-copy-button checker-copy-unknown-button';
      unknown.setAttribute('data-checker', checkerName);
      unknown.textContent = '📋 Copy Unknowns';
      unknown.title = 'Copy only unknown results from this checker';
      unknown.addEventListener('click', () => copyCheckerUnknownResults(checkerName));
      const invalid = document.createElement('button');
      invalid.type = 'button';
      invalid.className = 'btn btn-sm btn-outline-danger checker-copy-button checker-copy-invalid-button';
      invalid.setAttribute('data-checker', checkerName);
      invalid.textContent = '📋 Copy Invalids';
      invalid.title = 'Copy only invalid results from this checker';
      invalid.addEventListener('click', () => copyCheckerInvalidResults(checkerName));
      bar.append(unknown, invalid);
      results.parentNode.insertBefore(bar, results);
    }
  }

  async function runChecker(checkerName) {
    console.log(`[DEBUG] runChecker called with: ${checkerName}`);
    console.log(`[DEBUG] Files available:`, Object.keys(files).filter(k => files[k]));
    
    // Safety guard: Medical-only checkers must not run when Dental is selected.
    // This protects against stale or programmatic execution even when the button is hidden.
    if (MEDICAL_ONLY_CHECKERS.has(checkerName) && !isMedicalModeSelected()) {
      console.warn(
        `[CHECKER] Skipped ${checkerName}: ` +
        'Medical mode is not selected.'
      );
      return null;
    }
    
    try {
      // Show loading overlay
      showLoadingOverlay(`Running ${checkerName} checker...`, 'Processing your data...');
      
      elements.uploadStatus.innerHTML = `<div class="status-message info">Running ${checkerName} checker...</div>`;
      
      setActiveButton(checkerName);
      activeChecker = checkerName;

      // Reset all three status filters whenever a new checker starts.
      resetStatusFilters();
      console.log('[FILTER] Auto-reset: Valid, Unknown, and Invalid are all visible');

      // Hide all checker containers and show the active one
      hideAllCheckerContainers();
      const container = document.getElementById(`checker-container-${checkerName}`);
      if (!container) {
        throw new Error(`Container for ${checkerName} not found`);
      }
      container.style.display = 'block';

      // Always recreate interface to ensure fresh state (Bug #3 fix)
      console.log(`[DEBUG] Creating ${checkerName} interface...`);
      createCheckerInterface(checkerName, container);

      // Sync global claim type with timings checker if applicable
      if (checkerName === 'timings') {
        console.log('[DEBUG] Syncing claim type for timings');
        syncClaimType(container);
      }

      // Set files in the checker's hidden inputs and run
      console.log(`[DEBUG] Executing ${checkerName} checker...`);
      const tableElement = await executeChecker(checkerName, container);
      if (resolveCheckerResult(tableElement)) {
        ensureSoloCopyButtons(checkerName, container);
      }

      // Collect invalid rows from this individual checker
      if (tableElement) {
        const invalidRows = tableElement.querySelectorAll('tbody tr.table-danger, tbody tr.table-warning, tbody tr.invalid, tbody tr.unknown');
        if (invalidRows.length > 0) {
          console.log(`[CHECKER] Found ${invalidRows.length} invalid rows in ${checkerName}`);
          // Reset invalidRowsData for single checker (don't accumulate from previous runs)
          invalidRowsData = [];
          invalidRows.forEach(row => {
            const rowData = {
              checker: checkerName,
              cells: []
            };
            row.querySelectorAll('td').forEach(cell => {
              rowData.cells.push(cell.textContent.trim());
            });
            invalidRowsData.push(rowData);
          });
          
          // Enable Export Invalids button
          if (elements.exportInvalidsBtn) {
            elements.exportInvalidsBtn.disabled = false;
            console.log(`[CHECKER] Export Invalids button enabled (${invalidRows.length} invalid rows)`);
          }
        } else {
          // No invalids found, disable button
          invalidRowsData = [];
          if (elements.exportInvalidsBtn) {
            elements.exportInvalidsBtn.disabled = true;
            console.log(`[CHECKER] Export Invalids button disabled (no invalid rows)`);
          }
        }
      }

      // Bug #6: Clean up inactive containers to free memory
      cleanupInactiveContainers(checkerName);

      elements.uploadStatus.innerHTML = ''; // Clear status message
      if (elements.exportBtn) {
        elements.exportBtn.disabled = false;
      }
      if (elements.exportAllBtn) {
        elements.exportAllBtn.disabled = false;
      }
      console.log(`[DEBUG] ${checkerName} checker completed successfully`);

      // Apply the current three-button filter state after rendering.
      setTimeout(() => applyFilter(), 100); // Small delay to ensure table is fully rendered
      
      // Hide loading overlay after completion
      hideLoadingOverlay();

    } catch (error) {
      console.error('[DEBUG] Error running checker:', error);
      console.error(error.stack);
      elements.uploadStatus.innerHTML = `<div class="status-message error">Error: ${error.message}</div>`;
      const container = document.getElementById(`checker-container-${checkerName}`);
      if (container) {
        container.innerHTML = `<div class="alert alert-danger" role="alert"><strong>Error:</strong> ${error.message}</div>`;
      }
      // Hide loading overlay on error
      hideLoadingOverlay();
    }
  }

  function hideAllCheckerContainers() {
    const containers = document.querySelectorAll('.checker-container');
    containers.forEach(c => c.style.display = 'none');
  }

  // Bug #6: Memory cleanup for inactive containers
  function cleanupInactiveContainers(activeCheckerName) {
    console.log(`[DEBUG] Cleaning up inactive containers (keeping ${activeCheckerName})`);
    const allCheckers = ['schema', 'exclusion', 'timings', 'observations', 'elig', 'auths', 'clinician', 'pricing', 'modifiers'];
    
    allCheckers.forEach(checkerName => {
      if (checkerName !== activeCheckerName) {
        const container = document.getElementById(`checker-container-${checkerName}`);
        if (container && container.style.display === 'none') {
          // Clear results from hidden containers to free memory
          const resultsDiv = container.querySelector('#results');
          if (resultsDiv && resultsDiv.innerHTML) {
            resultsDiv.innerHTML = '';
            console.log(`[DEBUG] Cleared results from inactive container: ${checkerName}`);
          }
        }
      }
    });
  }

  function createCheckerInterface(checkerName, container) {
    // Create a simple interface for the checker with necessary DOM elements
    const interfaces = {
      timings: () => {
        // Read current global radio button state
        const globalDental = document.getElementById('claimTypeDental');
        const globalMedical = document.getElementById('claimTypeMedical');
        const isDental = globalDental ? globalDental.checked : true;
        const isMedical = globalMedical ? globalMedical.checked : false;
        
        console.log('🟡 [TIMINGS-INIT] Creating interface with claim type:', isDental ? 'DENTAL' : 'MEDICAL');
        
        return `
          <div id="typeSelector" style="display:none;">
            <label><input type="radio" name="claimType" value="DENTAL" ${isDental ? 'checked' : ''}> Dental</label>
            <label><input type="radio" name="claimType" value="MEDICAL" ${isMedical ? 'checked' : ''}> Medical</label>
          </div>
          <input type="file" id="xmlFileInput" accept=".xml" style="display:none" />
          <button id="exportBtn" class="btn btn-secondary" style="display:none;">Export Invalid Entries</button>
          <div id="resultsSummary" style="margin:10px;font-weight:bold;"></div>
          <div id="results"></div>
        `;
      },
      observations: `
        <input type="file" id="xmlFile" accept=".xml" style="display:none" />
        <button id="exportBtn" class="btn btn-secondary" style="display:none;">Export Invalid Activities</button>
        <div id="messageBox" style="color: red; font-weight: bold;"></div>
        <div id="resultsSummary" style="margin:10px;font-weight:bold;"></div>
        <div id="results"></div>
      `,
      schema: `
        <input type="file" data-role="schema-xml-file" accept=".xml" style="display:none" />
        <div data-role="schema-status" aria-live="polite"></div>
        <div data-role="schema-results"></div>
      `,
      exclusion: `
        <input type="file" id="xmlFile" accept=".xml" style="display:none" />
        <div id="uploadStatus" aria-live="polite"></div>
        <div id="results"></div>
      `,
      clinician: `
        <input type="file" id="xmlFileInput" accept=".xml" style="display:none" />
        <input type="file" id="clinicianFileInput" accept=".xlsx" style="display:none" />
        <input type="file" id="statusFileInput" accept=".xlsx" style="display:none" />
        <button id="processBtn" class="btn btn-primary" style="display:none;">Validate</button>
        <button id="exportCsvBtn" class="btn btn-secondary" style="display:none;">Export to Excel</button>
        <div id="uploadStatus" aria-live="polite"></div>
        <div id="results"></div>
      `,
      elig: `
        <div id="xmlReportInputGroup" style="display:block;">
          <input type="file" id="xmlFileInput" accept=".xml" style="display:none" />
        </div>
        <div id="reportInputGroup" style="display:none;">
          <input type="file" id="reportFileInput" accept=".xlsx" style="display:none" />
        </div>
        <input type="file" id="eligibilityFileInput" accept=".xlsx" style="display:none" />
        <div style="display:none;">
          <label><input type="radio" name="reportSource" value="xml" checked> XML</label>
          <label><input type="radio" name="reportSource" value="xls"> XLS</label>
        </div>
        <button id="processBtn" class="btn btn-primary" style="display:none;">Process</button>
        <button id="exportInvalidBtn" class="btn btn-secondary" style="display:none;">Export Invalid Rows</button>
        <div id="uploadStatus" style="margin-top:12px; color:#0074D9;"></div>
        <div id="results" style="margin-top:20px;"></div>
      `,
      auths: `
        <input type="file" id="xmlInput" accept=".xml" style="display:none" />
        <input type="file" id="xlsxInput" accept=".xlsx" style="display:none" />
        <button id="processBtn" class="btn btn-primary" style="display:none;">Run Checker</button>
        <div id="uploadStatus" style="margin-top:12px; color:#0074D9;"></div>
        <div id="file-status"></div>
        <div id="results"></div>
      `,
      pricing: `
        <input type="file" id="xml-file" accept=".xml" style="display:none" />
        <input type="file" id="xlsx-file" accept=".xlsx" style="display:none" />
        <button id="run-button" class="btn btn-primary" style="display:none;">Run Check</button>
        <button id="download-button" class="btn btn-secondary" style="display:none;">Download Results</button>
        <div id="progress-bar-container" class="progress-bar-container"></div>
        <div id="messageBox" class="message-box" aria-live="polite"></div>
        <div id="results">
          <div id="outputTableContainer" class="results-container"></div>
        </div>
      `,
      modifiers: `
        <input type="file" id="xml-file" accept=".xml" style="display:none" />
        <input type="file" id="xlsx-file" accept=".xlsx" style="display:none" />
        <button id="run-button" class="btn btn-primary" style="display:none;">Run Check</button>
        <button id="download-button" class="btn btn-secondary" style="display:none;">Download Results</button>
        <div id="messageBox" class="message-box" aria-live="polite"></div>
        <div id="results">
          <div id="outputTableContainer" class="results-container"></div>
        </div>
      `
    };

    container.innerHTML = (typeof interfaces[checkerName] === 'function' ? interfaces[checkerName]() : interfaces[checkerName]) || '<div id="results"></div>';
  }

  function syncClaimType(container) {
    // Get the global claim type selection
    const globalDental = document.getElementById('claimTypeDental');
    const globalMedical = document.getElementById('claimTypeMedical');
    
    if (!globalDental || !globalMedical) {
      console.warn('[SYNC] WARNING: Global claim type radio buttons not found');
      return;
    }
    
    const selectedType = globalDental.checked ? 'DENTAL' : 'MEDICAL';
    
    // Set the hidden radio buttons in the timings checker to match
    const timingsRadios = container.querySelectorAll('input[name="claimType"]');
    
    if (timingsRadios.length === 0) {
      console.error('[SYNC] ERROR: No radio buttons found in timings container');
      return;
    }
    
    timingsRadios.forEach((radio) => {
      radio.checked = (radio.value === selectedType);
    });
    
    // Verify the sync worked
    const checkedRadio = container.querySelector('input[name="claimType"]:checked');
    if (!checkedRadio) {
      console.error('[SYNC] ERROR: No radio button checked after sync');
    }
  }

  async function executeChecker(checkerName, container) {
    console.log(`[DEBUG] executeChecker called for: ${checkerName}`);
    
    // ✅ Clear previous results before running checker
    const resultsDiv = container.querySelector('#results, [data-role="schema-results"]');
    if (resultsDiv) {
      resultsDiv.innerHTML = '';
      console.log(`[DEBUG] Cleared previous results for ${checkerName}`);
    }
    
    // Also clear other common result containers
    const resultsSummary = container.querySelector('#resultsSummary');
    if (resultsSummary) {
      resultsSummary.innerHTML = '';
    }
    
    const messageBox = container.querySelector('#messageBox');
    if (messageBox) {
      messageBox.innerHTML = '';
    }
    
    const uploadStatus = container.querySelector('#uploadStatus, [data-role="schema-status"]');
    if (uploadStatus) {
      uploadStatus.innerHTML = '';
    }
    
    const fileStatus = container.querySelector('#file-status');
    if (fileStatus) {
      fileStatus.innerHTML = '';
    }
    
    const fileInputMap = {
      clinician: { xmlFileInput: 'xml' }, // clinician and status files are auto-loaded from resources
      elig: { xmlFileInput: 'xml', eligibilityFileInput: 'eligibility' },
      auths: { xmlInput: 'xml', xlsxInput: 'auth' },
      timings: { xmlFileInput: 'xml' },
      observations: { xmlFile: 'xml' },
      schema: {},
      exclusion: { xmlFile: 'xml' },
      pricing: { 'xml-file': 'xml', 'xlsx-file': 'pricing' },
      modifiers: { 'xml-file': 'xml', 'xlsx-file': 'eligibility' }
    };

    const inputMap = fileInputMap[checkerName];
    if (!inputMap) {
      console.warn(`[DEBUG] No input map found for: ${checkerName}`);
      return;
    }

    // Set files in hidden inputs within the container
    console.log(`[DEBUG] Setting files for ${checkerName}:`, inputMap);
    for (const [inputId, fileKey] of Object.entries(inputMap)) {
      const input = container.querySelector(`#${inputId}`);
      console.log(`[DEBUG] Looking for input #${inputId}, found:`, !!input, 'File key:', fileKey, 'Has file:', !!files[fileKey]);
      
      if (input && files[fileKey]) {
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(files[fileKey]);
        input.files = dataTransfer.files;
        console.log(`[DEBUG] Set file for #${inputId}:`, input.files[0]?.name);
        
        // Trigger change event
        const event = new Event('change', { bubbles: true });
        input.dispatchEvent(event);
      }
    }

    // Call the checker function directly (scripts are already loaded)
    // Bug #5 fix: Use function registry map instead of if-else chain
    try {
      console.log(`[DEBUG] Calling ${checkerName} checker function...`);
      
      const checkerFunctions = {
        schema: () => {
          if (typeof window.validateXmlSchema !== 'function') {
            throw new Error(
              'Schema Checker failed to load: window.validateXmlSchema is unavailable.'
            );
          }

          return window.validateXmlSchema({
            file: files.xml,
            container,
            claimTypeMode: getGlobalClaimTypeMode()
          });
        },
        exclusion: runExclusionCheck,
        timings: validateTimingsAsync,
        observations: () => parseXML(files.xml),
        elig: () => {
          if (typeof window.runEligCheck !== 'function') {
            throw new Error(
              'Eligibility Checker failed to load: window.runEligCheck is unavailable.'
            );
          }

          return window.runEligCheck({
            xmlFile: files.xml,
            eligibilityFile: files.eligibility,
            container
          });
        },
        auths: runAuthsCheck,
        // Pass the shared XML file directly so the clinician checker can read it
        // without depending on an asynchronous dispatched-event side-effect.
        clinician: () => runClinicianCheck(files.xml),
        pricing: () => runPricingCheck({
          xmlFile: files.xml,
          xlsxFile: files.pricing || null,
          drugsFile: files.drugs || null,
          claimTypeMode: isMedicalModeSelected() ? 'MEDICAL' : 'DENTAL'
        }),
        modifiers: runModifiersCheck
      };
      
      const checkerFn = checkerFunctions[checkerName];
      
      if (!checkerFn || typeof checkerFn !== 'function') {
        throw new Error(`Checker function not found for: ${checkerName}`);
      }
      
      console.log(`[DEBUG] Executing ${checkerName} checker function`);
      const resultElement = await checkerFn();  // GET the returned element

      // Resolve the element into { root, table } if possible.
      // This handles checkers that return a wrapper <div> (e.g. clinician) as well
      // as checkers that return a <table> directly.
      const checkerResult = resolveCheckerResult(resultElement);

      if (checkerResult && resultsDiv) {
        // Render the full root element (preserves summary, modals, etc.)
        console.log(`[DEBUG] Rendering result from ${checkerName}`);
        resultsDiv.appendChild(checkerResult.root);
      } else if (resultElement && !checkerResult && resultsDiv) {
        // Result exists but contains no table — render as-is (informational/warning element)
        console.log(`[DEBUG] Rendering non-table result from ${checkerName}`);
        resultsDiv.appendChild(resultElement);
      } else if (!resultElement) {
        console.log(`[DEBUG] ${checkerName} returned no result (may have rendered status message instead)`);
      }
      
      // Return the raw result element so Check All can resolve it independently.
      return resultElement;
      
    } catch (error) {
      console.error(`[DEBUG] Error executing ${checkerName}:`, error);
      throw error;
    }
  }

  function setActiveButton(checkerName) {
    const allButtons = [
      elements.btnClinician, elements.btnElig, elements.btnAuths,
      elements.btnTimings, elements.btnObservations, elements.btnSchema,
      elements.btnExclusion, elements.btnPricing, elements.btnModifiers,
      elements.btnCheckAll
    ];
    
    allButtons.forEach(btn => btn && btn.classList.remove('active'));
    
    const btnName = `btn${checkerName.charAt(0).toUpperCase() + checkerName.slice(1)}`;
    const currentBtn = elements[btnName];
    if (currentBtn) {
      currentBtn.classList.add('active');
    }
  }

  /**
   * Re-attach event listeners to a cloned table for Check-All functionality
   * When tables are cloned, event listeners are lost. This function restores them.
   */
  function reattachEventListeners(clonedTable, checkerName) {
    console.log(`[CHECK-ALL] Re-attaching event listeners for ${checkerName} table`);
    
    try {
      if (checkerName === 'schema') {
        const buttons = clonedTable.querySelectorAll('.view-claim-btn[data-claim-xml]');
        buttons.forEach(btn => {
          btn.onclick = () => {
            if (typeof window.showModal === 'function' && typeof window.claimToHtmlTable === 'function') {
              const claimXml = decodeURIComponent(btn.getAttribute('data-claim-xml') || '');
              window.showModal(window.claimToHtmlTable(claimXml));
            } else {
              console.error('[CHECK-ALL] Modal functions not available');
            }
          };
        });
        console.log(`[CHECK-ALL] Re-attached ${buttons.length} event listeners for schema checker`);
      } else if (checkerName === 'exclusion') {
        // Check All clones the exclusion table, which loses its click listener.
        // Rebind only on the clone; do not make a global document handler that
        // could trigger duplicate lookups on the original checker result.
        if (typeof window.attachExclusionLookupButtons === 'function') {
          const table = clonedTable.matches?.('table') ? clonedTable
            : clonedTable.querySelector('table');
          if (table) window.attachExclusionLookupButtons(table);
        }
      } else if (checkerName === 'elig') {
        // Eligibility detail buttons carry a stable detail ID. The Eligibility
        // checker registers one delegated document-level click handler, so the
        // buttons continue to work after Check All clones the result wrapper.
        if (typeof window.initEligibilityModal === 'function') {
          window.initEligibilityModal();
        }

        const detailButtons = clonedTable.querySelectorAll(
          'button.eligibility-details[data-eligibility-detail-id]'
        );

        detailButtons.forEach(button => {
          // Remove stale inline handlers from older Eligibility checker builds.
          button.removeAttribute('onclick');
        });

        console.log(
          `[CHECK-ALL] Found ${detailButtons.length} eligibility detail button(s) ` +
          '(handled by delegated modal listener).'
        );
      } else if (checkerName === 'clinician') {
        // Clinician checker uses .view-activities and .view-license-history buttons.
        // clonedTable is the full cloned root element (a <div> that contains the
        // <table>, summary, and modal elements).  All lookups must be scoped to
        // this root so they find the modals that were cloned along with it.
        console.log('[CHECK-ALL] Re-attaching clinician modal event listeners');
        
        const rootElement = clonedTable; // full cloned wrapper div
        
        // Re-attach .view-activities button listeners
        const activityButtons = rootElement.querySelectorAll('.view-activities');
        console.log(`[CHECK-ALL] Found ${activityButtons.length} activity buttons`);
        
        activityButtons.forEach(btn => {
          btn.addEventListener('click', function() {
            const uniqueIdFromButton = this.getAttribute('data-uniqueid');
            const modalId = this.getAttribute('data-modalid');
            
            console.log(`[CHECK-ALL] Activity button clicked: uniqueId=${uniqueIdFromButton}, modalId=${modalId}`);
            
            // Get modal data from global storage
            const modalData = window._clinicianModalData && window._clinicianModalData[uniqueIdFromButton];
            if (!modalData) {
              console.error('[CHECK-ALL] Modal data not found for uniqueId:', uniqueIdFromButton);
              return;
            }
            
            // Modals are inside the cloned root element
            const activityModal = rootElement.querySelector(`#activityModal_${uniqueIdFromButton}`);
            const activityModalText = rootElement.querySelector(`#activityModalText_${uniqueIdFromButton}`);
            
            if (activityModalText && modalData[modalId]) {
              activityModalText.innerHTML = modalData[modalId];
            }
            if (activityModal) {
              activityModal.style.display = 'block';
            }
          });
        });
        
        // Re-attach .view-license-history button listeners
        const licenseButtons = rootElement.querySelectorAll('.view-license-history');
        console.log(`[CHECK-ALL] Found ${licenseButtons.length} license history buttons`);
        
        licenseButtons.forEach(btn => {
          btn.addEventListener('click', function() {
            const uniqueIdFromButton = this.getAttribute('data-uniqueid');
            const fullHistory = decodeURIComponent(this.getAttribute('data-fullhistory'));
            
            console.log(`[CHECK-ALL] License history button clicked: uniqueId=${uniqueIdFromButton}`);
            
            // Modals are inside the cloned root element
            const licenseHistoryModal = rootElement.querySelector(`#licenseHistoryModal_${uniqueIdFromButton}`);
            const licenseHistoryText = rootElement.querySelector(`#licenseHistoryText_${uniqueIdFromButton}`);
            
            if (licenseHistoryText && window._formatClinicianLicenseHistory) {
              licenseHistoryText.innerHTML = window._formatClinicianLicenseHistory(fullHistory);
            }
            if (licenseHistoryModal) {
              licenseHistoryModal.style.display = 'block';
            }
          });
        });
        
        // Re-attach modal close handlers
        // Find all unique IDs from buttons
        const uniqueIds = new Set();
        activityButtons.forEach(btn => uniqueIds.add(btn.getAttribute('data-uniqueid')));
        licenseButtons.forEach(btn => uniqueIds.add(btn.getAttribute('data-uniqueid')));
        
        uniqueIds.forEach(uniqueId => {
          // Activity modal close handlers
          const activityModalClose = rootElement.querySelector(`#activityModalClose_${uniqueId}`);
          const activityModal = rootElement.querySelector(`#activityModal_${uniqueId}`);
          
          if (activityModalClose && activityModal) {
            activityModalClose.onclick = function() {
              activityModal.style.display = 'none';
            };
          }
          
          if (activityModal) {
            activityModal.onclick = function(event) {
              if (event.target === this) this.style.display = 'none';
            };
          }
          
          // License history modal close handlers
          const licenseHistoryClose = rootElement.querySelector(`#licenseHistoryClose_${uniqueId}`);
          const licenseHistoryModal = rootElement.querySelector(`#licenseHistoryModal_${uniqueId}`);
          
          if (licenseHistoryClose && licenseHistoryModal) {
            licenseHistoryClose.onclick = function() {
              licenseHistoryModal.style.display = 'none';
            };
          }
          
          if (licenseHistoryModal) {
            licenseHistoryModal.onclick = function(event) {
              if (event.target === this) this.style.display = 'none';
            };
          }
        });
        
        console.log(`[CHECK-ALL] Re-attached event listeners for ${activityButtons.length} activity buttons and ${licenseButtons.length} license buttons`);
      } else if (checkerName === 'pricing') {
        // Pricing checker uses Compare buttons with data-pricing-index
        const compareBtns = clonedTable.querySelectorAll('[data-pricing-index]');
        compareBtns.forEach(btn => {
          const idx = parseInt(btn.dataset.pricingIndex, 10);
          if (!isNaN(idx)) {
            btn.onclick = () => window.showPricingComparison(idx);
          }
        });
        console.log(`[CHECK-ALL] Re-attached ${compareBtns.length} pricing compare button(s)`);
      }
      // Add more checker types as needed
    } catch (error) {
      console.error(`[CHECK-ALL] Error re-attaching event listeners for ${checkerName}:`, error);
    }
  }

  async function runAllCheckers() {
    try {
      console.log('[CHECK-ALL] Starting Check All functionality...');
      
      // Show loading overlay
      showLoadingOverlay('Running all checkers...', 'Please wait while we check all your data');
      
      // Reset debug log and invalid rows data
      debugLog = [];
      invalidRowsData = [];
      logDebug('Check All Started', { timestamp: new Date().toISOString() });
    
    // Disable Export Invalids button initially
    if (elements.exportInvalidsBtn) {
      elements.exportInvalidsBtn.disabled = true;
    }
    
    // Disable Export All button initially
    if (elements.exportAllBtn) {
      elements.exportAllBtn.disabled = true;
    }
    
    // Hide debug log button initially
    if (elements.debugLogContainer) {
      elements.debugLogContainer.style.display = 'none';
    }
    
    // Log system information
    logDebug('System Information', {
      userAgent: navigator.userAgent,
      platform: navigator.platform,
      language: navigator.language,
      screenResolution: `${screen.width}x${screen.height}`,
      viewportSize: `${window.innerWidth}x${window.innerHeight}`
    });
    
    // Log uploaded files
    logDebug('Uploaded Files', {
      xml: files.xml ? files.xml.name : 'Not uploaded',
      clinician: files.clinician ? files.clinician.name : 'Not uploaded',
      eligibility: files.eligibility ? files.eligibility.name : 'Not uploaded',
      auth: files.auth ? files.auth.name : 'Not uploaded',
      status: files.status ? files.status.name : 'Not uploaded',
      pricing: files.pricing ? files.pricing.name : 'Not uploaded'
    });
    
    // Determine which checkers are available (enabled buttons)
    const availableCheckers = [];
    const checkerButtons = {
      'elig': elements.btnElig,
      'auths': elements.btnAuths,
      'timings': elements.btnTimings,
      'observations': elements.btnObservations,
      'schema': elements.btnSchema,
      'exclusion': elements.btnExclusion,
      'clinician': elements.btnClinician,
      'pricing': elements.btnPricing,
      'modifiers': elements.btnModifiers
    };
    
    // Find all enabled checkers, explicitly skipping Medical-only checkers in Dental mode
    const isMedical = isMedicalModeSelected();
    for (const [checkerName, button] of Object.entries(checkerButtons)) {
      if (MEDICAL_ONLY_CHECKERS.has(checkerName) && !isMedical) {
        logDebug(`Checker Skipped: ${checkerName}`, { reason: 'Medical-only checker' });
        continue;
      }
      if (button && !button.disabled) {
        availableCheckers.push(checkerName);
        logDebug(`Checker Available: ${checkerName}`, { 
          buttonEnabled: true,
          buttonExists: !!button 
        });
      } else {
        logDebug(`Checker Unavailable: ${checkerName}`, { 
          buttonEnabled: false,
          buttonExists: !!button,
          reason: !button ? 'Button element not found' : 'Button is disabled (missing required files)'
        });
      }
    }
    
    console.log('[CHECK-ALL] Available checkers:', availableCheckers);
    logDebug('Available Checkers Detected', { 
      count: availableCheckers.length,
      checkers: availableCheckers 
    });
    
    if (availableCheckers.length === 0) {
      const errorMsg = 'No checkers are available. Please upload the required files first.';
      elements.uploadStatus.innerHTML = `<div class="status-message error">${errorMsg}</div>`;
      logDebug('Check All Aborted', { reason: 'No checkers available' });
      
      // Show debug log button even if aborted
      if (elements.debugLogContainer) {
        elements.debugLogContainer.style.display = 'block';
      }
      
      // Hide loading overlay since we're done
      hideLoadingOverlay();
      return;
    }
    
    // Show progress message
    elements.uploadStatus.innerHTML = `<div class="status-message info">Running ${availableCheckers.length} checker(s): ${availableCheckers.join(', ')}... Please wait.</div>`;
    logDebug('Check All Progress Started', { 
      totalCheckers: availableCheckers.length,
      checkerList: availableCheckers.join(', ')
    });
    
    // Set Check All button as active
    setActiveButton('checkAll');
    activeChecker = 'check-all';
    
    // Reset all three status filters whenever Check All starts.
    resetStatusFilters();
    console.log('[FILTER] Auto-reset: Valid, Unknown, and Invalid are all visible');
    
    // Hide all containers and show the check-all container
    hideAllCheckerContainers();
    const checkAllContainer = document.getElementById('checker-container-check-all');
    if (checkAllContainer) {
      checkAllContainer.style.display = 'block';
      checkAllContainer.innerHTML = '<div id="results"></div>';
    }
    
    logDebug('Results Container Cleared');
    
    // Array to store all results for combined export
    const allResults = [];
    let successCount = 0;
    let errorCount = 0;
    const checkerTimings = [];
    
    // Run each available checker sequentially
    for (const checkerName of availableCheckers) {
      const checkerStartTime = performance.now();
      logDebug(`Starting Checker: ${checkerName}`, {
        checkerNumber: successCount + errorCount + 1,
        totalCheckers: availableCheckers.length,
        timestamp: new Date().toISOString()
      });
      
      try {
        console.log(`[CHECK-ALL] Running ${checkerName} checker...`);
        
        // Update loading overlay with current progress
        updateLoadingOverlay(
          `Running ${checkerName} checker...`,
          `Progress: ${successCount + errorCount + 1}/${availableCheckers.length} checkers`
        );
        
        // Update status
        if (elements.uploadStatus) {
          elements.uploadStatus.innerHTML = `<div class="status-message info">Running ${checkerName} checker (${successCount + errorCount + 1}/${availableCheckers.length})...</div>`;
        }
        
        // Create a section for this checker's results
        const sectionDiv = document.createElement('div');
        sectionDiv.id = `${checkerName}-section`;
        sectionDiv.style.marginBottom = '30px';
        
        // Add separate clipboard buttons for Unknown and Invalid findings.
        // Requested order: Unknown on the left, Invalid on the right.
        const clipboardButtons = `
          <div class="checker-copy-buttons" style="display:flex;gap:6px;margin-left:10px;">
            <button class="btn btn-sm btn-outline-warning checker-copy-button checker-copy-unknown-button" data-checker="${checkerName}" title="Copy only unknown ${checkerName.toUpperCase()} results to clipboard">📋 Copy Unknowns</button>
            <button class="btn btn-sm btn-outline-danger checker-copy-button checker-copy-invalid-button" data-checker="${checkerName}" title="Copy only invalid ${checkerName.toUpperCase()} results to clipboard">📋 Copy Invalids</button>
          </div>`;
        
        sectionDiv.innerHTML = `
          <div style="display:flex;justify-content:space-between;align-items:center;border-bottom:2px solid #0d6efd;padding-bottom:10px;margin-top:20px;">
            <h3 style="color:#0d6efd;margin:0;">
              ${checkerName.toUpperCase()} Checker Results
            </h3>
            ${clipboardButtons}
          </div>
          <div id="${checkerName}-results"></div>
        `;
        if (checkAllContainer) {
          checkAllContainer.appendChild(sectionDiv);
          
          const invalidCopyBtn = sectionDiv.querySelector('.checker-copy-invalid-button');
          if (invalidCopyBtn) {
            invalidCopyBtn.addEventListener('click', () => copyCheckerInvalidResults(checkerName));
            logDebug(`${checkerName} invalid-copy button event listener attached`);
          }

          const unknownCopyBtn = sectionDiv.querySelector('.checker-copy-unknown-button');
          if (unknownCopyBtn) {
            unknownCopyBtn.addEventListener('click', () => copyCheckerUnknownResults(checkerName));
            logDebug(`${checkerName} unknown-copy button event listener attached`);
          }
        }
        
        logDebug(`Created Results Section: ${checkerName}`);
        
        // Get this checker's persistent container and run it
        const checkerContainer = document.getElementById(`checker-container-${checkerName}`);
        let table = null;
        
        if (checkerContainer) {
          // IMPORTANT: Ensure checker container stays hidden during Check All
          checkerContainer.style.display = 'none';
          
          // Execute the checker and get returned element (Bug #10 fix: removed duplicate initialization check)
          logDebug(`Executing Checker: ${checkerName}`);
          table = await executeChecker(checkerName, checkerContainer);
          
          // Re-confirm container is hidden after execution
          checkerContainer.style.display = 'none';
        }
        const checkerEndTime = performance.now();
        const executionTime = (checkerEndTime - checkerStartTime).toFixed(2);
        
        // Get section results container (needed for both success and failure cases)
        const sectionResults = document.getElementById(`${checkerName}-results`);

        // Accept either a <table> directly or a wrapper element that contains a <table>
        // (e.g. the clinician checker returns a <div> with summary, table, and modals).
        const checkerResult = resolveCheckerResult(table);
        
        if (checkerResult) {
          successCount++;
          const tableEl = checkerResult.table;
          const rootEl  = checkerResult.root;
          const rowCount = tableEl.querySelectorAll('tbody tr').length;
          console.log(`[CHECK-ALL] ✓ ${checkerName} checker completed successfully`);
          
          // Collect invalid rows from the resolved table
          const invalidRows = tableEl.querySelectorAll('tbody tr.table-danger, tbody tr.table-warning, tbody tr.invalid, tbody tr.unknown');
          if (invalidRows.length > 0) {
            console.log(`[CHECK-ALL] Found ${invalidRows.length} invalid rows in ${checkerName}`);
            invalidRows.forEach(row => {
              const rowData = {
                checker: checkerName,
                cells: []
              };
              row.querySelectorAll('td').forEach(cell => {
                rowData.cells.push(cell.textContent.trim());
              });
              invalidRowsData.push(rowData);
            });
          }
          
          // Copy the full root element (preserves wrapper, summary, and modals for checkers
          // like clinician that return a <div> instead of a bare <table>).
          if (sectionResults && rootEl) {
            const clonedRoot = rootEl.cloneNode(true);
            sectionResults.appendChild(clonedRoot);
            
            // Re-attach event listeners that were lost during cloning
            reattachEventListeners(clonedRoot, checkerName);
          }
          
          logDebug(`Checker Success: ${checkerName}`, {
            status: 'success',
            executionTimeMs: executionTime,
            rowsGenerated: rowCount,
            tableGenerated: true
          });
          
          checkerTimings.push({
            checker: checkerName,
            executionTimeMs: executionTime,
            status: 'success',
            rowCount: rowCount
          });
          
          // Store the resolved table (not the wrapper) for combined export
          allResults.push({
            checkerName: checkerName,
            table: tableEl.cloneNode(true)
          });
        } else if (table instanceof HTMLElement) {
          successCount++;
          console.log(`[CHECK-ALL] ✓ ${checkerName} checker returned a non-table result element`);
          if (sectionResults) {
            sectionResults.appendChild(table.cloneNode(true));
          }
          logDebug(`Checker Success: ${checkerName}`, {
            status: 'success',
            executionTimeMs: executionTime,
            rowsGenerated: 0,
            tableGenerated: false,
            elementType: table.className || table.tagName
          });
          checkerTimings.push({
            checker: checkerName,
            executionTimeMs: executionTime,
            status: 'success',
            rowCount: 0
          });
        } else {
          errorCount++;
          console.log(`[CHECK-ALL] ✗ ${checkerName} checker failed to generate table`);
          if (sectionResults) {
            const noResultsMsg = checkerName === 'pricing'
              ? 'XML Claims are non-Thiqa, prices are not being checked.'
              : 'No results or checker did not complete';
            sectionResults.innerHTML = `<div class="alert alert-warning">${noResultsMsg}</div>`;
          }
          
          logDebug(`Checker Failed: ${checkerName}`, {
            status: 'failed',
            executionTimeMs: executionTime,
            reason: 'No table generated',
            tableGenerated: false
          });
          
          checkerTimings.push({
            checker: checkerName,
            executionTimeMs: executionTime,
            status: 'failed',
            reason: 'No table generated'
          });
        }
        
      } catch (error) {
        errorCount++;
        const checkerEndTime = performance.now();
        const executionTime = (checkerEndTime - checkerStartTime).toFixed(2);
        
        console.error(`[CHECK-ALL] Error running ${checkerName}:`, error);
        const errorDiv = document.getElementById(`${checkerName}-results`);
        if (errorDiv) {
          errorDiv.innerHTML = `<div class="alert alert-danger">Error: ${error.message}</div>`;
        }
        
        logDebug(`Checker Error: ${checkerName}`, {
          status: 'error',
          executionTimeMs: executionTime,
          errorMessage: error.message,
          errorStack: error.stack,
          errorType: error.name
        });
        
        checkerTimings.push({
          checker: checkerName,
          executionTimeMs: executionTime,
          status: 'error',
          errorMessage: error.message
        });
      }
    }
    
    // Calculate total execution time
    const totalExecutionTime = checkerTimings.reduce((sum, timing) => 
      sum + parseFloat(timing.executionTimeMs), 0
    ).toFixed(2);
    
    // Show completion status
    const totalRun = successCount + errorCount;
    if (elements.uploadStatus) {
      elements.uploadStatus.innerHTML = `<div class="status-message success">Check All complete: ${successCount} successful, ${errorCount} failed out of ${totalRun} checker(s)</div>`;
    }
    
    logDebug('Check All Completed', {
      totalCheckers: totalRun,
      successCount: successCount,
      errorCount: errorCount,
      totalExecutionTimeMs: totalExecutionTime,
      timestamp: new Date().toISOString()
    });
    
    logDebug('Checker Execution Timings', checkerTimings);
    
    // Enable export button if we have results
    if (successCount > 0 && elements.exportBtn) {
      elements.exportBtn.disabled = false;
      logDebug('Export Button Enabled', { resultsCount: successCount });
    }
    
    // Enable Export All button if we have results
    if (successCount > 0 && elements.exportAllBtn) {
      elements.exportAllBtn.disabled = false;
      logDebug('Export All Button Enabled', { resultsCount: successCount });
    }
    
    // Enable Export Invalids button if we have invalid rows
    if (invalidRowsData.length > 0 && elements.exportInvalidsBtn) {
      elements.exportInvalidsBtn.disabled = false;
      console.log(`[CHECK-ALL] Export Invalids button enabled (${invalidRowsData.length} invalid rows from ${successCount} checkers)`);
      logDebug('Export Invalids Button Enabled', { invalidRowsCount: invalidRowsData.length });
    } else if (elements.exportInvalidsBtn) {
      elements.exportInvalidsBtn.disabled = true;
      console.log(`[CHECK-ALL] Export Invalids button disabled (no invalid rows found)`);
    }
    
    // Store results globally for export
    window._checkAllResults = allResults;
    
    logDebug('Results Stored for Export', { 
      checkersWithResults: allResults.length,
      checkerNames: allResults.map(r => r.checkerName)
    });
    
    // Show debug log download button
    if (elements.debugLogContainer) {
      elements.debugLogContainer.style.display = 'block';
      logDebug('Debug Log Button Displayed');
    }
    
    // Hide loading overlay after all checkers complete
    hideLoadingOverlay();
    
    console.log('[CHECK-ALL] ✓ Check All functionality complete');
    console.log('[CHECK-ALL] Results collected from', allResults.length, 'checkers');
    console.log('[CHECK-ALL] Debug log contains', debugLog.length, 'entries');
  } catch (error) {
    // Catch any unexpected errors to ensure loading overlay is hidden
    console.error('[CHECK-ALL] Unexpected error in runAllCheckers:', error);
    logDebug('Check All Fatal Error', {
      errorMessage: error.message,
      errorStack: error.stack
    });
    
    // Show error message to user
    if (elements.uploadStatus) {
      elements.uploadStatus.innerHTML = `<div class="status-message error">An unexpected error occurred: ${error.message}</div>`;
    }
    
    // Show debug log button so user can download the log
    if (elements.debugLogContainer) {
      elements.debugLogContainer.style.display = 'block';
    }
    
    // Always hide loading overlay on error
    hideLoadingOverlay();
  }
  }

  function initializeStatusFilterControls() {
    const originalButton = elements.floatingFilterBtn;
    if (!originalButton) {
      console.warn('[FILTER] Original floating filter button was not found');
      elements.statusFilterButtons = {};
      return;
    }

    const group = document.createElement('div');
    group.id = 'floatingFilterGroup';
    group.dataset.filterBuild = UNIFIED_CHECKER_BUILD;
    group.className = 'floating-filter-btn';
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', 'Result status filters');
    group.style.display = 'flex';
    group.style.alignItems = 'center';
    group.style.gap = '6px';
    group.style.padding = '6px';
    group.style.background = '#fff';
    group.style.border = '1px solid #ced4da';
    group.style.borderRadius = '10px';
    group.style.boxShadow = '0 4px 12px rgba(0, 0, 0, 0.16)';
    group.style.whiteSpace = 'nowrap';

    FILTER_STATUSES.forEach(status => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn btn-sm status-filter-btn';
      button.dataset.filterStatus = status;
      button.textContent = status.charAt(0).toUpperCase() + status.slice(1);
      group.appendChild(button);
    });

    originalButton.replaceWith(group);
    elements.floatingFilterBtn = group;
    elements.statusFilterButtons = Object.fromEntries(
      FILTER_STATUSES.map(status => [
        status,
        group.querySelector(`[data-filter-status="${status}"]`)
      ])
    );

    updateStatusFilterButtons();
  }

  function updateStatusFilterButtons() {
    FILTER_STATUSES.forEach(status => {
      const button = elements.statusFilterButtons?.[status];
      if (!button) return;

      const visible = filterVisibility[status];
      const variant = FILTER_VARIANTS[status];
      const label = status.charAt(0).toUpperCase() + status.slice(1);

      button.classList.toggle(`btn-${variant}`, visible);
      button.classList.toggle(`btn-outline-${variant}`, !visible);
      button.setAttribute('aria-pressed', String(visible));
      button.title = visible
        ? `${label} rows are visible. Click to hide them.`
        : `${label} rows are hidden. Click to show them.`;
      button.style.opacity = visible ? '1' : '0.62';
      button.style.textDecoration = visible ? 'none' : 'line-through';
    });
  }

  function resetStatusFilters() {
    FILTER_STATUSES.forEach(status => {
      filterVisibility[status] = true;
    });
    updateStatusFilterButtons();
  }

  function hasActiveStatusFilter() {
    return FILTER_STATUSES.some(status => !filterVisibility[status]);
  }

  function getRowFilterStatus(row) {
    // Rows explicitly excluded from the old Invalid-only view are treated as
    // normal/valid display rows in the new three-status filter.
    if (row.getAttribute('data-hide-invalid-only') === 'true') return 'valid';

    // Invalid takes precedence if a checker accidentally applies both classes.
    if (
      row.classList.contains('table-danger') ||
      row.classList.contains('invalid')
    ) {
      return 'invalid';
    }

    if (
      row.classList.contains('table-warning') ||
      row.classList.contains('unknown')
    ) {
      return 'unknown';
    }

    return 'valid';
  }

  function clearInjectedClaimIds(table) {
    table.querySelectorAll('.claim-id-cell[data-filter-injected="true"]').forEach(cell => {
      cell.textContent = '';
      cell.style.color = '';
      cell.style.fontStyle = '';
      cell.removeAttribute('data-filter-injected');
    });
  }

  function applyFilter() {
    const container = document.getElementById(`checker-container-${activeChecker}`);
    if (!container) {
      console.warn('[FILTER] No active checker container found');
      return;
    }

    const tables = container.querySelectorAll('table');
    const filtering = hasActiveStatusFilter();
    console.log(
      '[FILTER] Applying status filters:',
      { ...filterVisibility },
      'to',
      tables.length,
      'table(s)'
    );

    tables.forEach(table => {
      clearInjectedClaimIds(table);

      const rows = Array.from(table.querySelectorAll('tbody tr'));
      const resultRows = rows.filter(row => !row.classList.contains('no-invalids-placeholder'));

      resultRows.forEach(row => {
        const status = getRowFilterStatus(row);
        row.style.display = filterVisibility[status] ? '' : 'none';
      });

      // When one or more categories are hidden, restore the Claim ID on the
      // first visible row for each claim so filtered tables remain readable.
      if (filtering) {
        const shownClaimIds = new Set();

        resultRows.forEach(row => {
          if (row.style.display === 'none') return;

          const claimId = row.getAttribute('data-claim-id');
          if (!claimId || shownClaimIds.has(claimId)) return;

          shownClaimIds.add(claimId);
          const claimIdCell = row.querySelector('.claim-id-cell');

          if (claimIdCell && claimIdCell.textContent.trim() === '') {
            claimIdCell.textContent = claimId;
            claimIdCell.style.color = '#666';
            claimIdCell.style.fontStyle = 'italic';
            claimIdCell.setAttribute('data-filter-injected', 'true');
          }
        });
      }

      const hasVisibleRows = resultRows.some(row => row.style.display !== 'none');
      const placeholder = table.querySelector('tbody tr.no-invalids-placeholder');

      if (placeholder) {
        const placeholderCell = placeholder.querySelector('td') || placeholder;

        if (!placeholder.dataset.originalFilterText) {
          placeholder.dataset.originalFilterText = placeholderCell.textContent;
        }

        if (filtering && !hasVisibleRows) {
          placeholderCell.textContent = 'No rows match the selected status filters.';
          placeholder.style.display = '';
        } else {
          placeholderCell.textContent = placeholder.dataset.originalFilterText;
          placeholder.style.display = 'none';
        }
      }
    });

    console.log('[FILTER] Status filter applied to', tables.length, 'table(s)');
  }

  /**
   * Clone a table and fill any blank "Claim ID" cells by propagating the last
   * non-empty value downward.  The original DOM table is never mutated.
   * @param {HTMLTableElement} table
   * @returns {HTMLTableElement}
   */
  function fillClaimIdColumn(table) {
    const clone = table.cloneNode(true);

    // Locate the "Claim ID" column index from the header row
    let claimIdColIndex = -1;
    const headerRow = clone.querySelector('thead tr');
    if (headerRow) {
      headerRow.querySelectorAll('th').forEach((th, idx) => {
        if (th.textContent.trim() === 'Claim ID') claimIdColIndex = idx;
      });
    }

    if (claimIdColIndex === -1) return clone; // no Claim ID column – nothing to do

    // Walk body rows and propagate the last seen Claim ID into blank cells
    let lastClaimId = '';
    clone.querySelectorAll('tbody tr').forEach(row => {
      const cells = row.querySelectorAll('td');
      if (claimIdColIndex < cells.length) {
        const cell = cells[claimIdColIndex];
        const value = cell.textContent.trim();
        if (value) {
          lastClaimId = value;
        } else if (lastClaimId) {
          cell.textContent = lastClaimId;
        }
      }
    });

    return clone;
  }

  function exportResults() {
    // Check if this is a Check All export
    if (activeChecker === 'check-all' && window._checkAllResults && window._checkAllResults.length > 0) {
      console.log('[EXPORT] Exporting Check All results from', window._checkAllResults.length, 'checkers');
      
      const wb = XLSX.utils.book_new();
      
      window._checkAllResults.forEach((result, index) => {
        const ws = XLSX.utils.table_to_sheet(fillClaimIdColumn(result.table));
        // Limit sheet name to 31 characters (Excel limit)
        const sheetName = result.checkerName.substring(0, 31);
        XLSX.utils.book_append_sheet(wb, ws, sheetName);
      });
      
      const filename = `check-all_results_${new Date().toISOString().slice(0, 10)}.xlsx`;
      XLSX.writeFile(wb, filename);
      console.log('[EXPORT] ✓ Check All export complete:', filename);
      return;
    }
    
    // Regular single checker export - get tables from active checker's container
    const container = document.getElementById(`checker-container-${activeChecker}`);
    if (!container) {
      alert('No active checker container found');
      return;
    }
    
    const tables = container.querySelectorAll('table');
    if (tables.length === 0) {
      alert('No results to export');
      return;
    }

    const wb = XLSX.utils.book_new();
    tables.forEach((table, index) => {
      const ws = XLSX.utils.table_to_sheet(fillClaimIdColumn(table));
      const sheetName = activeChecker ? activeChecker.substring(0, 31) : `Sheet${index + 1}`;
      XLSX.utils.book_append_sheet(wb, ws, sheetName);
    });

    const filename = `${activeChecker || 'checker'}_results_${new Date().toISOString().slice(0, 10)}.xlsx`;
    XLSX.writeFile(wb, filename);
    console.log('[EXPORT] ✓ Single checker export complete:', filename);
  }
  
  /**
   * Export only invalid rows to Excel with one sheet per checker (matching Export All style).
   * The Claim ID (first) column is guaranteed to be non-empty in every exported row.
   */
  function exportInvalids() {
    console.log('[EXPORT-INVALIDS] Starting per-checker sheet export of invalid rows...');

    const columnsToRemove = new Set(['View Full Entry', 'Valid']);

    // Group tables by resolved checker name
    const checkerTablesMap = new Map();
    const checkerContainers = document.querySelectorAll('[id^="checker-container-"]');
    checkerContainers.forEach(container => {
      const tables = container.querySelectorAll('table');
      tables.forEach(table => {
        let checkerName = container.id.replace('checker-container-', '');

        // If in check-all container, resolve the actual checker from its section
        if (checkerName === 'check-all') {
          const parentSection = table.closest('[id$="-section"]');
          if (parentSection) {
            checkerName = parentSection.id.replace('-section', '');
          } else {
            return; // skip unresolvable tables in check-all container
          }
        }

        if (!checkerTablesMap.has(checkerName)) {
          checkerTablesMap.set(checkerName, []);
        }
        checkerTablesMap.get(checkerName).push(table);
      });
    });

    const wb = XLSX.utils.book_new();
    let totalInvalidRows = 0;

    checkerTablesMap.forEach((tables, checkerName) => {
      const sheetRows = [];
      let sheetHeaders = null;

      tables.forEach(table => {
        // Extract raw column headers
        const rawHeaders = [];
        table.querySelectorAll('thead th').forEach(th => {
          rawHeaders.push(th.textContent.trim());
        });

        // Compute display headers: remove unwanted columns, normalise Remark -> Remarks
        const displayHeaders = rawHeaders
          .filter(h => !columnsToRemove.has(h))
          .map(h => (h === 'Remark' ? 'Remarks' : h));

        if (!sheetHeaders) sheetHeaders = displayHeaders;

        // Build a claim-ID lookup for every row by scanning all tbody rows in order.
        // This ensures that when a valid row is the first row of a claim (showing the
        // claim ID in its first cell) and is followed by an invalid row (whose first
        // cell is blank), the invalid row still gets the correct claim ID.
        let lastSeenClaimId = '';
        const rowClaimIdMap = new Map();
        table.querySelectorAll('tbody tr').forEach(rowElement => {
          const dataClaim = rowElement.getAttribute('data-claim-id');
          if (dataClaim) {
            // data-claim-id attribute is present and non-empty – use it
            lastSeenClaimId = dataClaim;
          } else if (dataClaim === null) {
            // No data-claim-id attribute – fall back to first cell content
            const firstTd = rowElement.querySelector('td');
            const firstCellText = firstTd ? firstTd.textContent.trim() : '';
            if (firstCellText) lastSeenClaimId = firstCellText;
          }
          rowClaimIdMap.set(rowElement, lastSeenClaimId);
        });

        // Collect only invalid rows
        const invalidRowElements = table.querySelectorAll(
          'tbody tr.table-danger, tbody tr.table-warning, tbody tr.invalid, tbody tr.unknown'
        );

        invalidRowElements.forEach(rowElement => {
          const cells = [];
          rowElement.querySelectorAll('td').forEach(td => {
            cells.push(td.textContent.trim());
          });

          // Resolve Claim ID from the pre-built lookup (covers both data-attribute
          // and first-cell patterns, propagating across valid rows that were skipped)
          const claimId = rowClaimIdMap.get(rowElement) || '';

          const rowObj = {};
          let isFirstKeptColumn = true;

          rawHeaders.forEach((rawHeader, idx) => {
            if (columnsToRemove.has(rawHeader)) return;

            const displayHeader = rawHeader === 'Remark' ? 'Remarks' : rawHeader;
            let value = idx < cells.length ? cells[idx] : '';

            // Guarantee the first kept column (Claim ID) is never empty
            if (isFirstKeptColumn && !value) {
              value = claimId;
            }
            isFirstKeptColumn = false;

            rowObj[displayHeader] = value;
          });

          sheetRows.push(rowObj);
          totalInvalidRows++;
        });
      });

      if (sheetRows.length > 0 && sheetHeaders) {
        const ws = XLSX.utils.json_to_sheet(sheetRows, { header: sheetHeaders });
        const sheetName = checkerName.toUpperCase().substring(0, 31);
        XLSX.utils.book_append_sheet(wb, ws, sheetName);
        console.log(`[EXPORT-INVALIDS] Added sheet "${sheetName}" with ${sheetRows.length} row(s)`);
      }
    });

    if (totalInvalidRows === 0) {
      alert('No invalid entries found in any tables.');
      return;
    }

    const filename = `invalid_entries_${new Date().toISOString().slice(0, 10)}.xlsx`;
    XLSX.writeFile(wb, filename);
    console.log(`[EXPORT-INVALIDS] ✓ Export complete: ${filename} (${totalInvalidRows} invalid rows)`);
  }

  /**
   * Download comprehensive debug log as text file
   */
  function downloadDebugLog() {
    console.log('[DEBUG-LOG] downloadDebugLog() function called');
    console.log('[DEBUG-LOG] Debug log array length:', debugLog ? debugLog.length : 'undefined');
    console.log('[DEBUG-LOG] Debug log contents:', debugLog);
    
    if (!debugLog || debugLog.length === 0) {
      console.error('[DEBUG-LOG] Debug log is empty or undefined');
      alert('No debug log available. Please run Check All first.');
      return;
    }
    
    console.log('[DEBUG-LOG] Preparing debug log download...');
    
    try {
      // Build debug log text content
      const logLines = [];
      
      // Header
      logLines.push('='.repeat(80));
      logLines.push('UNIFIED CHECKER TOOL - DEBUG LOG');
      logLines.push('='.repeat(80));
      logLines.push('');
      logLines.push(`Generated: ${new Date().toISOString()}`);
      logLines.push(`Total Log Entries: ${debugLog.length}`);
      logLines.push('');
      logLines.push('='.repeat(80));
      logLines.push('');
      
      // Log entries
      debugLog.forEach((entry, index) => {
        logLines.push(`[${index + 1}] ${entry.timestamp}`);
        logLines.push(`Message: ${entry.message}`);
        
        if (entry.data) {
          logLines.push('Data:');
          try {
            const dataStr = JSON.stringify(entry.data, null, 2);
            // Indent each line of data
            dataStr.split('\n').forEach(line => {
              logLines.push(`  ${line}`);
            });
          } catch (e) {
            logLines.push(`  [Error serializing data: ${e.message}]`);
          }
        }
        
        logLines.push('-'.repeat(80));
        logLines.push('');
      });
      
      // Footer
      logLines.push('='.repeat(80));
      logLines.push('END OF DEBUG LOG');
      logLines.push('='.repeat(80));
      
      console.log('[DEBUG-LOG] Generated log text, length:', logLines.join('\n').length);
      
      // Create blob and download
      const logText = logLines.join('\n');
      const blob = new Blob([logText], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      
      const filename = `check-all_debug_log_${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}.txt`;
      
      // Create temporary link and click it
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.style.display = 'none';
      document.body.appendChild(a);
      
      console.log('[DEBUG-LOG] Triggering download for:', filename);
      a.click();
      
      // Clean up
      setTimeout(() => {
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        console.log('[DEBUG-LOG] ✓ Download triggered and cleaned up');
      }, 100);
      
      logDebug('Debug Log Downloaded', { 
        filename: filename,
        entriesCount: debugLog.length,
        logSizeBytes: logText.length
      });
    } catch (error) {
      console.error('[DEBUG-LOG] Error during download:', error);
      alert(`Error downloading debug log: ${error.message}`);
    }
  }
  
  /**
   * Copy checker findings of one severity to the clipboard.
   * Format: CLAIM_ID\t\tRemark
   *
   * Pricing rows expose individual remark severities through
   * data-finding-status. Other checker tables fall back to their row class.
   * This prevents Unknown findings from being included in Copy Invalids and
   * also prevents the same remark from being duplicated across activities.
   *
   * @param {string} checkerName
   * @param {'Invalid'|'Unknown'} requestedStatus
   */
  function mergeRepeatedObservationMissingRemarks(remarks) {
    const source = Array.from(remarks || []);
    const pattern = /^([^\s]+) requires at least one observation but none were provided\.?$/i;
    const codes = [];
    const remaining = [];

    source.forEach(remark => {
      const text = String(remark || '').trim();
      const match = text.match(pattern);
      if (match) {
        const code = match[1].trim();
        if (code && !codes.includes(code)) codes.push(code);
      } else if (text) {
        remaining.push(text);
      }
    });

    if (codes.length > 0) {
      const codeText = codes.length === 1
        ? codes[0]
        : codes.length === 2
          ? `${codes[0]} and ${codes[1]}`
          : `${codes.slice(0, -1).join(', ')}, and ${codes[codes.length - 1]}`;
      remaining.unshift(`${codeText} requires at least one observation but none were provided.`);
    }

    return remaining;
  }

  function copyCheckerResultsByStatus(checkerName, requestedStatus) {
    const normalizedStatus = requestedStatus === 'Unknown' ? 'Unknown' : 'Invalid';
    const isUnknown = normalizedStatus === 'Unknown';
    const buttonSelector = isUnknown
      ? `.checker-copy-unknown-button[data-checker="${checkerName}"]`
      : `.checker-copy-invalid-button[data-checker="${checkerName}"]`;
    const rowSelector = isUnknown ? UNKNOWN_ROW_CLASSES : INVALID_ROW_CLASSES;
    const emptyLabel = isUnknown ? 'Unknowns' : 'Invalids';

    console.log(`[CLIPBOARD] Copying ${normalizedStatus.toLowerCase()} ${checkerName.toUpperCase()} findings...`);
    // A hidden Check All section may have buttons with the same checker ID.
    // Resolve both the button and table from the active result surface.
    const soloMode = activeChecker === checkerName;
    const checkerSection = soloMode
      ? document.getElementById(`checker-container-${checkerName}`)
      : document.getElementById(`${checkerName}-results`);
    const buttonScope = soloMode
      ? checkerSection
      : document.getElementById(`${checkerName}-section`);
    const button = buttonScope?.querySelector(buttonSelector) || null;

    const showButtonFeedback = (message, backgroundColor, duration = CLIPBOARD_FEEDBACK_DURATION_MS) => {
      if (!button) return;
      const originalText = button.textContent;
      button.textContent = message;
      button.style.backgroundColor = backgroundColor;
      button.style.color = 'white';

      setTimeout(() => {
        button.textContent = originalText;
        button.style.backgroundColor = '';
        button.style.color = '';
      }, duration);
    };

    if (!checkerSection) {
      console.error(`[CLIPBOARD] ${checkerName} results section not found`);
      showButtonFeedback('⚠ Section Not Found', '#dc3545');
      return;
    }

    const tableRoot = soloMode
      ? checkerSection.querySelector('#results, [data-role="schema-results"]')
      : checkerSection;
    const table = tableRoot?.querySelector('table');
    if (!table) {
      console.error(`[CLIPBOARD] ${checkerName} results table not found`);
      showButtonFeedback('⚠ Table Not Found', '#dc3545');
      return;
    }

    const headers = table.querySelectorAll('thead th');
    let remarksColumnIndex = -1;
    for (let i = 0; i < headers.length; i++) {
      const headerLower = headers[i].textContent.trim().toLowerCase();
      if (headerLower === 'remark' || headerLower === 'remarks') {
        remarksColumnIndex = i;
        break;
      }
    }

    if (remarksColumnIndex === -1) {
      console.error(`[CLIPBOARD] Could not find Remarks column in ${checkerName} table headers`);
      showButtonFeedback('⚠ No Remarks Column', '#dc3545');
      return;
    }

    const claimRemarks = new Map();
    let lastSeenClaimID = '';
    const allRows = Array.from(table.querySelectorAll('tbody tr'));

    const addRemark = (claimID, rawText) => {
      const remarkText = String(rawText || '')
        .trim()
        .replace(/\n+/g, ' ')
        .replace(/\s+/g, ' ');
      if (!claimID || !remarkText || remarkText === 'No remarks' || remarkText === 'OK') return;
      if (!claimRemarks.has(claimID)) claimRemarks.set(claimID, new Set());
      claimRemarks.get(claimID).add(remarkText);
    };

    allRows.forEach(row => {
      if (row.classList.contains('no-invalids-placeholder')) return;

      const cells = row.querySelectorAll('td');
      if (cells.length <= remarksColumnIndex) return;

      const dataClaimID = String(row.getAttribute('data-claim-id') || '').trim();
      const firstCellClaimID = cells[0] ? cells[0].textContent.trim() : '';
      if (dataClaimID) lastSeenClaimID = dataClaimID;
      else if (firstCellClaimID) lastSeenClaimID = firstCellClaimID;
      const claimID = dataClaimID || firstCellClaimID || lastSeenClaimID;
      if (!claimID) return;

      const remarksCell = cells[remarksColumnIndex];
      const taggedRemarks = Array.from(remarksCell.querySelectorAll('[data-finding-status]'));

      if (taggedRemarks.length > 0) {
        taggedRemarks.forEach(element => {
          const findingStatus = String(element.dataset.findingStatus || '').trim().toLowerCase();
          const matchesRequestedStatus = isUnknown
            ? findingStatus === 'unknown' || findingStatus === 'warning'
            : findingStatus === 'invalid' || findingStatus === 'error';
          if (matchesRequestedStatus && !element.classList.contains('source-note')) {
            addRemark(claimID, element.textContent);
          }
        });
        return;
      }

      // Backward-compatible fallback for checkers that do not tag each remark.
      if (!row.matches(rowSelector)) return;
      const remarkDivs = Array.from(remarksCell.querySelectorAll('div'))
        .filter(div => !div.classList.contains('source-note'));
      if (remarkDivs.length > 0) {
        remarkDivs.forEach(div => addRemark(claimID, div.textContent));
      } else {
        addRemark(claimID, remarksCell.textContent);
      }
    });

    const results = Array.from(claimRemarks.entries())
      .filter(([, remarks]) => remarks.size > 0)
      .map(([claimID, remarks]) => {
        const mergedRemarks = mergeRepeatedObservationMissingRemarks(remarks);
        return `${claimID}\t\t${mergedRemarks.join(' ')}`;
      });

    if (results.length === 0) {
      console.log(`[CLIPBOARD] No ${normalizedStatus.toLowerCase()} findings found in ${checkerName}`);
      showButtonFeedback(`⚠ No ${emptyLabel}`, '#ffc107');
      return;
    }

    const textToCopy = results.join('\n');
    navigator.clipboard.writeText(textToCopy).then(() => {
      console.log(`[CLIPBOARD] ✓ Copied ${results.length} ${normalizedStatus.toLowerCase()} ${checkerName.toUpperCase()} result(s)`);
      showButtonFeedback(`✓ Copied ${results.length}!`, '#198754');
    }).catch(err => {
      console.error(`[CLIPBOARD] Copy failed for ${checkerName}:`, err);
      const safeErrorMsg = err.name === 'NotAllowedError'
        ? 'Permission denied'
        : err.name === 'SecurityError'
          ? 'Security error'
          : 'Check console for details';
      showButtonFeedback(
        `❌ Copy Failed: ${safeErrorMsg}`,
        '#dc3545',
        CLIPBOARD_FEEDBACK_DURATION_MS * ERROR_FEEDBACK_DURATION_EXTENSION_FACTOR
      );
    });
  }

  function copyCheckerInvalidResults(checkerName) {
    copyCheckerResultsByStatus(checkerName, 'Invalid');
  }

  function copyCheckerUnknownResults(checkerName) {
    copyCheckerResultsByStatus(checkerName, 'Unknown');
  }

  // Bug #7 fix: Auto-table generation system removed (obsolete with persistent containers)
  // Bug #8 fix: Dead code in checkForExistingTable removed (lines after early return)

})();
