(function() {
    try {
        'use strict';
        // checker_schema.js with modal table view and Person schema support.
        // Includes medical consistency validation, pregnancy diagnosis validation,
        // Mandatory Tariff occurrence limits, and claim-merge validation.
        //
        // Expected resources:
        // ../json/clinician_licenses.json
        // ../json/pregnancy_diagnosis_codes.json
        //
        // Expected globals:
        // XLSX
        // window.MandatoryTariffShared
        const AMPERSAND_REPLACEMENT_ERROR = "Please replace `&` in the observations to `and` because this will cause error.";
        const CLAIM_NOT_MERGED = "CLAIM_NOT_MERGED";
        const NOT_MERGED_RECEIVER_IDS = new Set(['D001', 'A001', 'D004']);
        const CONSULTATION_CODE_REGEX = /^(92|992)/;
        const GP_992_CODES = new Set(['99202', '99203', '99212', '99213']);
        const GP_992_FORBIDDEN_CODES = new Set(['99203', '99213']);
        const GP_992_FORBIDDEN_SPECIALTY_EXCEPTIONS = [
            { clinicianLicense: 'D5230', codes: ['99203', '99213'] },
            { clinicianLicense: 'GD11027', codes: ['99203', '99213'] }
        ];
        const GP_992_REQUIRED_CODES = new Set(['99202', '99212']);
        const THERAPY_SPECIALTY_RULES = new Map([
            ['92507', {
                label: 'Speech Therapist',
                specialties: ['Speech Therapist']
            }],
            ['92523', {
                label: 'Speech Therapist',
                specialties: ['Speech Therapist']
            }],
            ['92526', {
                label: 'Speech Therapist',
                specialties: ['Speech Therapist']
            }],
            ['97032', {
                label: 'Physiotherapist',
                specialties: ['Physiotherapist']
            }],
            ['97110', {
                label: 'Physiotherapist',
                specialties: ['Physiotherapist']
            }],
            ['97116', {
                label: 'Physiotherapist',
                specialties: ['Physiotherapist']
            }],
            ['97127', {
                label: 'Occupational Therapist',
                specialties: ['Occupational Therapist']
            }],
            ['97129', {
                label: 'Occupational Therapist',
                specialties: ['Occupational Therapist']
            }],
            ['97140', {
                label: 'Physiotherapist',
                specialties: ['Physiotherapist']
            }],
            ['97161', {
                label: 'Physiotherapist',
                specialties: ['Physiotherapist']
            }],
            ['97166', {
                label: 'Occupational Therapist',
                specialties: ['Occupational Therapist']
            }],
            ['97168', {
                label: 'Occupational Therapist',
                specialties: ['Occupational Therapist']
            }],
            ['97530', {
                label: 'Physiotherapist or Occupational Therapist',
                specialties: [
                    'Physiotherapist',
                    'Occupational Therapist'
                ]
            }],
            ['97533', {
                label: 'Occupational Therapist',
                specialties: ['Occupational Therapist']
            }],
            ['97535', {
                label: 'Physiotherapist or Occupational Therapist',
                specialties: [
                    'Physiotherapist',
                    'Occupational Therapist'
                ]
            }]
        ]);
        const MUTUALLY_EXCLUSIVE_INFUSION_CODES = new Set(['96360', '96365', '96374']);
        const INVALID_ACTIVITY_CODES = new Set(['36591']);
        const FIXED_QUANTITY_TWO_CODES = new Set(['87400', '87804']);
        // All five-digit CPT 878xx tests can be performed by the ordering clinician;
        // their Performing Clinician must match OrderingClinician instead of requiring Pathology.
        const LAB_ORDERING_PERFORMING_MATCH_PATTERN = /^878\d{2}$/;
        const DAMAN_RECEIVER_IDS = new Set(['D004', 'A001']);
        const DAMAN_BASIC_RECEIVER_ID = 'D004';
        const THIQA_RECEIVER_ID = 'D001';
        // These therapy services became Cash-only for Thiqa and Daman
        // encounters on/after 01-Dec-2026.
        const CASH_ONLY_THERAPY_CODES_FROM_DEC_2026 = new Set([
            '97012', '97014', '97016', '97018', '97022', '97024', '97026'
        ]);
        const CASH_ONLY_THERAPY_RECEIVERS = new Set(['D001', 'A001', 'D004']);

        const POSSIBLE_MINOR_BIRTH_YEAR_MIN = 2008;
        const ADULT_BMI_Z68_39_NORMALIZED = 'Z6839';
        const VITAMIN_D_82306_PRICED_RECEIVER_IDS = new Set(['D001', 'A001']);
        const CHECKPOINT_EXPECTED_CLAIM_PAYER_IDS = Object.freeze({
            D001: new Set(['E001']),
            A001: new Set(['A001']),
            D004: new Set(['A001'])
        });
        const DAMAN_BASIC_PRIMARY_EXACT_EXCLUSIONS = new Set(['L910', 'N529', 'A539', 'E282', 'R5383']);
        const O_CODE_PRIMARY_SECONDARY_EXCLUSIONS = new Set(['D649', 'R5383', 'N760', 'N96']);
        const O_CODE_FORBIDDEN_ACTIVITY_CODES = new Set(['76856', '76857', '76830']);
        // CHECKPOINTS.docx says "Z68 must not be coded with O codes - except"
        // but does not identify the exceptions. Keep the rule active and the
        // exception list explicitly editable rather than silently disabling it.
        const CHECKPOINT_Z68_O_CODE_EXCEPTIONS = new Set([]);
        const CHECKPOINT_MUTUALLY_EXCLUSIVE_ACTIVITY_PAIRS = [
            ['31231', '31575'],
            ['30901', '31231'],
            ['76770', '76775'],
            ['86140', '85651']
        ];
        const ICD10_CM_FORMAT_PATTERN = /^[A-Z][0-9][A-Z0-9](?:\.[A-Z0-9]{1,4})?$/;
        const NON_REPORTABLE_ICD10_CODES = new Map([
            ['O34.21', ['O34.211', 'O34.212', 'O34.218', 'O34.219']]
        ]);
        const OLD_DUPLICATE_ORDERING_PATTERN = /^Duplicate code\s+.+?\s+with Ordering Clinician\s+.+?\.?$/i;
        const OK_REMARK_PATTERN = /^OK\.?$/i;
        let clinicianSpecialtyMapPromise = null;
        const clinicianNameMap = new Map();
        let pregnancyDiagnosisDataPromise = null;

        // =====================================================================
        // DISPLAY, MODAL, AND EXPORT
        // =====================================================================
        function claimToHtmlTable(xmlString) {
            const parser = new DOMParser();
            const documentXML = parser.parseFromString(xmlString, 'application/xml');
            let root = documentXML.documentElement;
            if (root.nodeName !== 'Claim' && root.nodeName !== 'Person') root = documentXML.getElementsByTagName('Claim')[0] || documentXML.getElementsByTagName('Person')[0];
            if (!root) return '<b>Entry not found!</b>';
            function renderNode(node, level = 0) {
                let html = '';
                Array.from(node.children || []).forEach(child => {
                    const padding = level * 20;
                    if (!child.children.length) {
                        html += `
              <tr>
                <td style="padding-left:${padding}px">
                  <b>${sanitizeForHTML(child.nodeName)}</b>
                </td>
                <td>${sanitizeForHTML(child.textContent)}</td>
              </tr>
            `;
                    } else {
                        html += `
              <tr>
                <td style="padding-left:${padding}px">
                  <b>${sanitizeForHTML(child.nodeName)}</b>
                </td>
                <td></td>
              </tr>
            `;
                        html += renderNode(child, level + 1);
                    }
                });
                return html;
            }
            return `
        <table
          border="1"
          cellpadding="4"
          style="
            border-collapse:collapse;
            font-family:sans-serif;
            font-size:14px;
          "
        >
          <tr>
            <th style="background:#f0f0f0">Field</th>
            <th style="background:#f0f0f0">Value</th>
          </tr>
          ${renderNode(root)}
        </table>
      `;
        }

        function ensureModal() {
            if (document.getElementById('modalOverlay')) return;
            const modalHTML = `
        <div
          id="modalOverlay"
          style="
            display:none;
            position:fixed;
            z-index:9999;
            left:0;
            top:0;
            width:100vw;
            height:100vh;
            background:rgba(0,0,0,0.35);
          "
        >
          <div
            id="modalContent"
            style="
              background:#fff;
              width:90%;
              max-width:1000px;
              max-height:95vh;
              overflow:auto;
              position:absolute;
              left:50%;
              top:50%;
              transform:translate(-50%,-50%);
              padding:20px;
              border-radius:8px;
              box-shadow:0 6px 18px rgba(0,0,0,0.2);
            "
          >
            <button
              id="modalCloseBtn"
              style="
                float:right;
                font-size:18px;
                padding:2px 10px;
                cursor:pointer;
              "
              aria-label="Close"
            >
              &times;
            </button>
            <div id="modalTable"></div>
          </div>
        </div>
      `;
            document.body.insertAdjacentHTML('beforeend', modalHTML);
            const closeButton = document.getElementById('modalCloseBtn');
            const overlay = document.getElementById('modalOverlay');
            if (closeButton) closeButton.onclick = hideModal;
            if (overlay) {
                overlay.onclick = event => {
                    if (event.target === overlay) hideModal();
                };
            }
        }

        function exportErrorsToXLSX(data, schemaType) {
            const rows = Array.isArray(data) ? data : (Array.isArray(window._lastValidationResults) ? window._lastValidationResults : []);
            const schema = schemaType || window._lastValidationSchema || 'claim';
            if (!rows.length) {
                alert('No results available to export.');
                return;
            }
            if (typeof XLSX === 'undefined') {
                console.error('SheetJS (XLSX) is not loaded.');
                alert('Export failed: XLSX library not loaded.');
                return;
            }
            const errorRows = rows.filter(row => !OK_REMARK_PATTERN.test(String(row?.Remark || '').trim()));
            if (!errorRows.length) {
                alert('No errors to export.');
                return;
            }
            const identifierHeader = schema === 'person' ? 'UnifiedNumber' : 'ClaimID';
            const exportData = errorRows.map(row => ({[identifierHeader]: row.ClaimID, Remark: row.Remark }));
            const storedFileName = window._lastValidationFileName || '';
            const fileInput = document.getElementById('xmlFile');
            let fileName;
            if (storedFileName) fileName = storedFileName.replace(/\.[^/.]+$/, '') + '_errors.xlsx'; else if (fileInput?.files?.[0]?.name) fileName = fileInput.files[0].name.replace(/\.[^/.]+$/, '') + '_errors.xlsx'; else {
                const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
                fileName = `${schema}_errors_${timestamp}.xlsx`;
            }
            try {
                const worksheet = XLSX.utils.json_to_sheet(exportData);
                const workbook = XLSX.utils.book_new();
                XLSX.utils.book_append_sheet(workbook, worksheet, 'Errors');
                XLSX.writeFile(workbook, fileName);
            } catch (error) {
                console.error('Export failed:', error);
                alert('Export failed. See the console for details.');
            }
        }

        function hideModal() {
            const overlay = document.getElementById('modalOverlay');
            if (overlay) overlay.style.display = 'none';
        }

        function renderResults(results, schemaType, options = {}) {
            const safeResults = Array.isArray(results) ? results.slice() : [];
            window._lastValidationResults = safeResults;
            window._lastValidationSchema = schemaType || 'claim';
            window._lastValidationFileName = options.fileName || '';
            const identifierLabel = schemaType === 'person' ? 'Member ID' : 'Claim ID';
            const table = document.createElement('table');
            table.className = 'table table-striped table-bordered';
            table.style.borderCollapse = 'collapse';
            table.style.width = '100%';
            table.dataset.schemaType = schemaType || 'claim';
            table.dataset.sourceFileName = options.fileName || '';
            table.innerHTML = `
        <thead>
          <tr>
            <th style="padding:8px;border:1px solid #ccc">
              ${identifierLabel}
            </th>
            <th style="padding:8px;border:1px solid #ccc">
              Remark
            </th>

            <th style="padding:8px;border:1px solid #ccc">
              Valid
            </th>

            <th style="padding:8px;border:1px solid #ccc">
              View Full Entry
            </th>
          </tr>
        </thead>

        <tbody>
          ${safeResults.map((row, index) => {
            const rowClass = row.Unknown ? 'table-warning' : (row.Valid ? 'table-success' : 'table-danger');
            return `
              <tr class="${rowClass}">
                <td style="padding:6px;border:1px solid #ccc">
                  ${sanitizeForHTML(row.ClaimID)}
                </td>

                <td
                  style="
                    padding:6px;
                    border:1px solid #ccc;
                    white-space:pre-line;
                  "
                >
                  ${sanitizeForHTML(row.Remark)}
                </td>
                <td style="padding:6px;border:1px solid #ccc">
                  ${row.Valid ? 'Yes' : 'No'}
                </td>
                <td style="padding:6px;border:1px solid #ccc">
                  <button
                    type="button"
                    class="view-claim-btn"
                    data-index="${index}"
                    data-claim-xml="${encodeURIComponent(row.ClaimXML || '')}"
                  >
                    View
                  </button>
                </td>
              </tr>
            `;
          }).join('')}
        </tbody>
      `;
            safeResults.forEach((row, index) => {
                const button = table.querySelector(`.view-claim-btn[data-index="${index}"]`);
                if (button) {
                    button.onclick = () => {
                        showModal(claimToHtmlTable(row.ClaimXML));
                    };
                }
            });
            return table;
        }

        function sanitizeForHTML(value) {
            if (value == null) return '';
            return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');
        }

        function showModal(html) {
            ensureModal();
            const modalTable = document.getElementById('modalTable');
            const overlay = document.getElementById('modalOverlay');
            if (modalTable) modalTable.innerHTML = html;
            if (overlay) overlay.style.display = 'block';
        }


        // =====================================================================
        // GENERAL XML AND FORMATTING HELPERS
        // =====================================================================
        function buildSchemaMessageElement(message, className = 'checker-error') {
            const element = document.createElement('div');
            element.className = className;
            element.textContent = message;
            return element;
        }

        function cleanSchemaRemarkLines(remark) {
            return String(remark == null ? '' : remark).split(/\r?\n/).map(line => line.trim()).filter(Boolean).filter(line => !OLD_DUPLICATE_ORDERING_PATTERN.test(line));
        }

        function formatNaturalList(values) {
            const items = Array.from(values || []).filter(Boolean);
            if (!items.length) return '';
            if (items.length === 1) return items[0];
            if (items.length === 2) {
                return `${items[0]} and ${items[1]}`;
            }
            return (`${items.slice(0, -1).join(', ')}, ` + `and ${items[items.length - 1]}`);
        }

        function getDirectChildElement(parent, tagName) {
            return (Array.from(parent?.children || []).find(child => String(child?.nodeName || child?.tagName || '').trim() === tagName) || null);
        }

        function getDirectChildText(parent, tagName) {
            const child = getDirectChildElement(parent, tagName);
            return String(child?.textContent || '').trim();
        }

        function getScopedElement(container, selector) {
            if (container && typeof container.querySelector === 'function') {
                const scoped = container.querySelector(selector);
                if (scoped) return scoped;
            }
            if (typeof document !== 'undefined' && typeof document.querySelector === 'function') return document.querySelector(selector);
            return null;
        }

        function getSelectedClaimTypeMode() {
            const medical = document.getElementById('claimTypeMedical');
            const dental = document.getElementById('claimTypeDental');
            if (medical?.checked) return 'MEDICAL';
            if (dental?.checked) return 'DENTAL';
            return null;
        }

        function normalizeDiagnosisCode(value) {
            return String(value == null ? '' : value).trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
        }

        function getPossibleBirthYearFromEmiratesID(value) {
            const emiratesID = String(value || '').trim();

            // This is only a tentative age signal. A UAE Emirates ID normally
            // carries a four-digit year in the second segment, but the checker
            // must not treat that as an exact date of birth.
            if (!/^784-\d{4}-\d{7}-\d$/.test(emiratesID)) return null;

            const digits = emiratesID.replace(/-/g, '');
            if (
                /^0+$/.test(digits) ||
                /^1+$/.test(digits) ||
                /^2+$/.test(digits) ||
                /^9+$/.test(digits)
            ) {
                return null;
            }

            const year = Number.parseInt(emiratesID.split('-')[1], 10);
            const currentYear = new Date().getFullYear();

            if (!Number.isInteger(year) || year < 1900 || year > currentYear) {
                return null;
            }

            return year;
        }

        function getPossibleAgeRangeFromBirthYear(birthYear, encounter = null) {
            if (!Number.isInteger(birthYear)) return '';

            const encounterDate =
                parseEncounterDateTime(safeTextByTag(encounter, 'Start')) ||
                parseEncounterDateTime(safeTextByTag(encounter, 'End'));

            let referenceYear = new Date().getFullYear();

            if (encounterDate?.dateKey) {
                const parsedYear = Number.parseInt(
                    String(encounterDate.dateKey).slice(0, 4),
                    10
                );

                if (Number.isInteger(parsedYear)) {
                    referenceYear = parsedYear;
                }
            }

            const maximumAge = referenceYear - birthYear;
            const minimumAge = maximumAge - 1;

            if (maximumAge < 0) return '';

            return minimumAge === maximumAge
                ? String(maximumAge)
                : `${Math.max(0, minimumAge)}-${maximumAge}`;
        }

        function checkPotentialAgeDiagnosisRules(
            diagnoses,
            getText,
            emiratesID,
            encounter,
            remarks,
            pregnancyData
        ) {
            const birthYear = getPossibleBirthYearFromEmiratesID(emiratesID);

            if (
                birthYear == null ||
                birthYear < POSSIBLE_MINOR_BIRTH_YEAR_MIN
            ) {
                return false;
            }

            const diagnosisCodes = Array.from(diagnoses || [])
                .map(diagnosis =>
                    normalizeDiagnosisCode(getText('Code', diagnosis))
                )
                .filter(Boolean);

            const possibleAge =
                getPossibleAgeRangeFromBirthYear(birthYear, encounter);

            const ageText = possibleAge
                ? `age ${possibleAge}`
                : `birth year ${birthYear}`;

            let hasUnknownFinding = false;

            const pregnancyCodes = Array.from(
                new Set(
                    diagnosisCodes.filter(code =>
                        pregnancyData?.zCodes?.has(code) ||
                        pregnancyData?.oCodes?.has(code)
                    )
                )
            );

            if (pregnancyCodes.length) {
                remarks.push(
                    `Patient may be too young for Diagnosis ${formatNaturalList(pregnancyCodes)}; ` +
                    `Emirates ID suggests ${ageText}.`
                );
                hasUnknownFinding = true;
            }

            if (diagnosisCodes.includes(ADULT_BMI_Z68_39_NORMALIZED)) {
                remarks.push(
                    `Z68.39 may conflict with the patient's possible ${ageText}; ` +
                    `verify whether Z68.54 should be used.`
                );
                hasUnknownFinding = true;
            }

            return hasUnknownFinding;
        }

        function normalizeSpecialty(value) {
            return String(value || '').trim().toUpperCase();
        }

        function parseEncounterDateTime(value) {
            const raw = String(value || '').trim();
            if (!raw) return null;
            const match = /^(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}):(\d{2})$/.exec(raw);
            if (!match) return null;
            const day = Number.parseInt(match[1], 10);
            const month = Number.parseInt(match[2], 10);
            const year = Number.parseInt(match[3], 10);
            const hour = Number.parseInt(match[4], 10);
            const minute = Number.parseInt(match[5], 10);
            if (month < 1 || month > 12 || day < 1 || day > 31 || hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
            const date = new Date(Date.UTC(year, month - 1, day, hour, minute));
            if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
            return { raw, dateKey: `${String(year).padStart(4, '0')}-` + `${String(month).padStart(2, '0')}-` + `${String(day).padStart(2, '0')}`, timestamp: date.getTime() };
        }

        // Inpatient OR coding duration is taken from the overall Encounter.Start
        // and Encounter.End as supplied by the claim XML (including overnight stays).
        function calculateOperatingRoomServiceUnits(start, end) {
            const parse = value => {
                const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(String(value || '').trim());
                if (!match) return null;
                const [, dayRaw, monthRaw, yearRaw, hourRaw, minuteRaw, secondRaw] = match;
                const day = Number(dayRaw), month = Number(monthRaw), year = Number(yearRaw);
                const hour = Number(hourRaw), minute = Number(minuteRaw), second = Number(secondRaw || 0);
                const time = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
                if (time.getUTCFullYear() !== year || time.getUTCMonth() !== month - 1 ||
                    time.getUTCDate() !== day || time.getUTCHours() !== hour ||
                    time.getUTCMinutes() !== minute || time.getUTCSeconds() !== second) return null;
                return time.getTime();
            };
            const begin = parse(start), finish = parse(end);
            if (begin === null || finish === null || finish < begin) return null;
            const minutes = (finish - begin) / 60000;
            if (minutes < 31) return { minutes, review: true, firstHour: null, additionalHalfHours: null };
            if (minutes < 76) return { minutes, review: false, firstHour: 1, additionalHalfHours: 0 };
            // Exact original Excel behavior: round a 30-minute block up ONLY
            // when its fractional part is strictly greater than 0.5.
            const blocks = minutes / 30;
            const roundedBlocks = Math.floor(blocks) + (blocks % 1 > 0.5 ? 1 : 0);
            return { minutes, review: false, firstHour: 1, additionalHalfHours: Math.max(0, roundedBlocks - 2) };
        }

        const INPATIENT_OPERATING_ROOM_SERVICE_CODES = new Set([
            '20', '20-01', '20-02', '20-03', '20-04', '20-05'
        ]);
        function validateInpatientServiceAndDRGTypes(activities, text, invalidFields, remarks, options = {}) {
            if (!options.isMedicalClaim || !['3', '4'].includes(String(options.encounterType || '').trim())) return false;
            const rows = Array.from(activities || []).map(activity => ({
                code: String(text('Code', activity) || '').trim().toUpperCase(),
                type: String(text('Type', activity) || '').trim(),
                qty: Number(text('Quantity', activity) || 0)
            }));
            rows.forEach(row => {
                if (INPATIENT_OPERATING_ROOM_SERVICE_CODES.has(row.code) && row.type !== '8') {
                    invalidFields.push('Service Code ' + row.code + ' must have Activity Type 8 but found Type ' + (row.type || '(missing)') + '.');
                }
                // The standard IR-DRG code identifies MDC, group and severity
                // in six/seven digits. Shorter numeric codes overlap other code
                // sets and cannot be safely classified without a DRG catalogue.
                // Do not interpret branded/generic drug activities as IR-DRGs.
                if (/^\d{6,7}$/.test(row.code) && !['5', '10'].includes(row.type) && row.type !== '9') {
                    invalidFields.push('IR-DRG code ' + row.code + ' must have Activity Type 9 but found Type ' + (row.type || '(missing)') + '.');
                }
            });
            const firstHour = rows.filter(row => row.code === '20-02');
            const additional = rows.filter(row => row.code === '20-03');
            if (additional.length && !firstHour.length) {
                invalidFields.push('Service Code 20-03 requires Service Code 20-02 in the same inpatient claim.');
            }

            // Operating-room quantities are evaluated only when the claim has
            // a 20-01/20-02/20-03 charge. Do not invent an OR charge for an
            // inpatient admission without one.
            const hasORBilling = rows.some(row => ['20-01', '20-02', '20-03'].includes(row.code));
            if (!hasORBilling) return false;

            // Use the encounter window, not Activity.Start or Activity.End.
            // Schema validation already detects missing encounter timestamps.
            const encounterStart = String(options.encounterStart || '').trim();
            const encounterEnd = String(options.encounterEnd || '').trim();
            if (!encounterStart || !encounterEnd) return false;
            const expected = calculateOperatingRoomServiceUnits(encounterStart, encounterEnd);
            if (!expected) {
                invalidFields.push('Operating Room service validation requires a valid inpatient Encounter.Start and Encounter.End.');
                return false;
            }
            if (expected.review) {
                if (additional.length) {
                    invalidFields.push('Service Code 20-03 cannot be used for an encounter under 31 minutes.');
                }
                remarks.push('Inpatient encounter duration is under 31 minutes. Confirm whether 20-01 or 20-02 applies.');
                return true;
            }
            const firstHourQuantity = firstHour.reduce((sum, row) => sum + row.qty, 0);
            const additionalQuantity = additional.reduce((sum, row) => sum + row.qty, 0);
            if (firstHourQuantity !== expected.firstHour) {
                invalidFields.push('Service Code 20-02 quantity must be ' + expected.firstHour + ' for the recorded inpatient encounter duration.');
            }
            if (additionalQuantity !== expected.additionalHalfHours) {
                invalidFields.push('Service Code 20-03 quantity must be ' + expected.additionalHalfHours + ' for the recorded inpatient encounter duration.');
            }
            return false;
        }

        function getDec2026CashOnlyTherapyRemarks(receiverID, payerID, start, end, codes) {
            const normalizedReceiver = String(receiverID || '').trim().toUpperCase();
            const normalizedPayer = String(payerID || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
            if (!CASH_ONLY_THERAPY_RECEIVERS.has(normalizedReceiver) ||
                ['CASH', 'SELF', 'SELFPAY'].includes(normalizedPayer)) return [];

            const encounterDate = parseEncounterDateTime(start) || (!start && parseEncounterDateTime(end));
            if (!encounterDate || encounterDate.dateKey < '2026-12-01') return [];

            return Array.from(new Set(Array.from(codes || []).map(code => String(code || '').trim().toUpperCase())))
                .filter(code => CASH_ONLY_THERAPY_CODES_FROM_DEC_2026.has(code))
                .map(code => `${code} is excluded starting from Dec 1, 2026.`);
        }

        function safeTextByTag(parent, tagName) {
            if (!parent) return '';
            const element = parent.getElementsByTagName(tagName)[0];
            return element?.textContent ? element.textContent.trim() : '';
        }

        function specialtyContains(specialty, searchText) {
            return normalizeSpecialty(specialty).includes(normalizeSpecialty(searchText));
        }

        function specialtyMatchesAny(specialty, allowedSpecialties) {
            return Array.from(allowedSpecialties || []).some(
                allowedSpecialty => specialtyContains(specialty, allowedSpecialty)
            );
        }

        function validateTherapyCodeSpecialty(code, clinicianSpecialty, invalidFields) {
            const rule = THERAPY_SPECIALTY_RULES.get(String(code || '').trim());
            if (!rule) return;

            if (!specialtyMatchesAny(clinicianSpecialty, rule.specialties)) {
                invalidFields.push(
                    `Activity ${code} requires Performing Clinician specialty as ${rule.label} ` +
                    `(Currently \`${clinicianSpecialty || 'Unknown'}\`).`
                );
            }
        }

        function validateDiagnosisCodeValue(value, invalidFields) {
            const code = String(value == null ? '' : value).trim();
            if (!code) return;
            if (code !== code.toUpperCase()) {
                invalidFields.push(`Diagnosis Code ${code} contains lowercase characters. ` + `ICD-10-CM codes are case sensitive and must be uppercase.`);
                return;
            }
            if (!ICD10_CM_FORMAT_PATTERN.test(code)) {
                invalidFields.push(`Diagnosis Code ${code} has an invalid ICD-10-CM format.`);
                return;
            }
            if (code === 'R51') {
                invalidFields.push('Diagnosis Code R51 is invalid. Use R51.9 instead.');
                return;
            }
            if (code === 'M79.1') {
                invalidFields.push('Diagnosis Code M79.1 is invalid. Use M79.10 instead.');
                return;
            }
            if (code === 'I48.2') {
                invalidFields.push('Diagnosis Code I48.2 is invalid. Use I48.20 instead.');
                return;
            }
            if (code === 'H57.8A2') {
                invalidFields.push('Diagnosis Code H57.8A2 requires correction to T15.92XA, provided the clinical documentation supports a foreign body in the left external eye, initial encounter.');
                return;
            }
            const reportableAlternatives = NON_REPORTABLE_ICD10_CODES.get(code);
            if (reportableAlternatives) {
                invalidFields.push(`Diagnosis Code ${code} is an incomplete ICD-10-CM category. ` + `Use a specific reportable code: ${formatNaturalList(reportableAlternatives)}, ` + `according to the documented scar type.`);
            }
        }


        function validateRequired83036Observation(activity, getText, invalidFields) {
            const code = String(getText('Code', activity) || '').trim().toUpperCase();
            if (code !== '83036') return;

            const percentLoincCodes = new Set(['4548-4', '17855-8', '17856-6', '4549-2']);
            const acceptedLoincCodes = new Set([...percentLoincCodes, '41995-2']);
            const observations = Array.from(activity.getElementsByTagName('Observation'));

            const acceptedObservation = observations.find(observation => {
                const type = String(getText('Type', observation) || '').trim().toUpperCase();
                const observationCode = String(getText('Code', observation) || '').trim();
                return type === 'LOINC' && acceptedLoincCodes.has(observationCode);
            });

            if (!acceptedObservation) {
                invalidFields.push(
                    '83036 is missing a valid HbA1c LOINC observation. Use 4548-4, 17855-8, 17856-6, 41995-2, or 4549-2.'
                );
                return;
            }

            const observationCode = String(getText('Code', acceptedObservation) || '').trim();
            const valueRaw = String(getText('Value', acceptedObservation) || '').trim();
            const valueType = String(getText('ValueType', acceptedObservation) || '').trim();
            const value = Number(valueRaw);

            if (!valueRaw || !Number.isFinite(value)) {
                invalidFields.push(
                    `83036 LOINC ${observationCode} is missing a valid numeric HbA1c value. Correct the Observation Value.`
                );
                return;
            }

            if (percentLoincCodes.has(observationCode)) {
                if (valueType !== '%') {
                    invalidFields.push(
                        `83036 LOINC ${observationCode} must use ValueType %. Change the Observation ValueType to %.`
                    );
                    return;
                }
                if (value <= 0 || value > 20) {
                    invalidFields.push(
                        `83036 LOINC ${observationCode} has invalid HbA1c value ${valueRaw}%. Correct the Observation Value to the actual HbA1c percentage.`
                    );
                }
                return;
            }

            if (observationCode === '41995-2') {
                if (valueType.toLowerCase() !== 'g/dl') {
                    invalidFields.push(
                        '83036 LOINC 41995-2 must use ValueType g/dL. Change the Observation ValueType to g/dL.'
                    );
                    return;
                }
                if (value <= 0) {
                    invalidFields.push(
                        `83036 LOINC 41995-2 has invalid HbA1c value ${valueRaw}. Correct the Observation Value.`
                    );
                }
            }
        }

        // =====================================================================
        // RESOURCE LOADING AND LOOKUPS
        // =====================================================================
        async function fetchFirstAvailableJSON(paths) {
            const failures = [];
            for (const path of paths) {
                try {
                    const response = await fetch(path, { cache: 'no-store' });
                    if (!response.ok) {
                        failures.push(`${path}: HTTP ${response.status}`);
                        continue;
                    }
                    return { path, data: await response.json() };
                } catch (error) {
                    failures.push(`${path}: ` + `${error?.message || String(error)}`);
                }
            }
            throw new Error('Pregnancy diagnosis code data could not be loaded. ' + failures.join(' | '));
        }

        async function resolveMissingClinicianSpecialtiesFromExcel(map, requiredLicenses) {
            const missing = Array.from(requiredLicenses || []).filter(license =>
                !map.has(license) || !String(map.get(license) || '').trim()
            );
            if (missing.length === 0) return map;

            try {
                const response = await fetch('../resources/ClinicianLicenses.xlsx', { cache: 'no-store' });
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                const workbook = XLSX.read(new Uint8Array(await response.arrayBuffer()), { type: 'array' });
                const sheet = workbook.Sheets['Clinician Data'] || workbook.Sheets[workbook.SheetNames[0]];
                if (!sheet) throw new Error('No worksheet found.');

                const matrix = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: true, blankrows: false });
                const headerRowIndex = matrix.findIndex(row =>
                    Array.isArray(row) &&
                    row.some(value => String(value || '').trim() === 'Clinician License')
                );
                if (headerRowIndex < 0) throw new Error('Clinician License header not found.');

                const headers = matrix[headerRowIndex].map(value => String(value || '').trim());
                const licenseIndex = headers.indexOf('Clinician License');
                const categoryIndex = headers.indexOf('Category');
                const professionIndex = headers.indexOf('Profession');
                const nameIndex = headers.findIndex(header =>
                    /^(?:clinician name|doctor name|physician name|name)$/i.test(header)
                );
                const needed = new Set(missing);

                for (let index = headerRowIndex + 1; index < matrix.length && needed.size > 0; index += 1) {
                    const row = matrix[index] || [];
                    const license = String(row[licenseIndex] || '').trim().toUpperCase();
                    if (!needed.has(license)) continue;
                    const specialty = String(
                        (categoryIndex >= 0 ? row[categoryIndex] : '') ||
                        (professionIndex >= 0 ? row[professionIndex] : '') ||
                        ''
                    ).trim();
                    if (specialty) map.set(license, specialty);
                    const name = nameIndex >= 0 ? String(row[nameIndex] || '').trim() : '';
                    if (name) clinicianNameMap.set(license, name);
                    needed.delete(license);
                }

                if (needed.size > 0) {
                    console.warn('[SCHEMA] Clinician specialties not found in JSON or ClinicianLicenses.xlsx:', Array.from(needed));
                } else {
                    console.log(`[SCHEMA] Resolved ${missing.length} missing clinician specialty record(s) from ClinicianLicenses.xlsx.`);
                }
            } catch (error) {
                console.warn('[SCHEMA] ClinicianLicenses.xlsx fallback failed:', error.message);
            }

            return map;
        }

        async function loadClinicianSpecialtyMap(requiredLicenses = []) {
            const required = new Set(
                Array.from(requiredLicenses || [])
                    .map(value => String(value || '').trim().toUpperCase())
                    .filter(Boolean)
            );

            if (!clinicianSpecialtyMapPromise) {
                clinicianSpecialtyMapPromise = fetch('../json/clinician_licenses.json', { cache: 'no-store' })
                    .then(response => {
                        if (!response.ok) throw new Error(`Failed to load clinician specialties (HTTP ${response.status}).`);
                        return response.json();
                    })
                    .then(rows => {
                        const map = new Map();
                        (Array.isArray(rows) ? rows : []).forEach(row => {
                            const license = String(row?.['Phy Lic'] || '').trim().toUpperCase();
                            if (!license) return;
                            const specialty = String(row?.Specialty || '').trim();
                            const name = String(row?.['Clinician Name'] || '').trim();
                            if (name) clinicianNameMap.set(license, name);
                            if (!map.has(license) || specialty) map.set(license, specialty);
                        });
                        return map;
                    })
                    .catch(error => {
                        console.warn('[SCHEMA] Failed to load clinician specialties:', error.message);
                        return new Map();
                    });
            }

            const map = await clinicianSpecialtyMapPromise;
            await resolveMissingClinicianSpecialtiesFromExcel(map, required);
            return map;
        }

        function loadPregnancyDiagnosisData() {
            if (pregnancyDiagnosisDataPromise) return pregnancyDiagnosisDataPromise;
            const paths = ['../json/pregnancy_diagnosis_codes.json', './json/pregnancy_diagnosis_codes.json', 'json/pregnancy_diagnosis_codes.json'];
            pregnancyDiagnosisDataPromise = fetchFirstAvailableJSON(paths).then(({ path, data }) => {
                if (!data || typeof data !== 'object') throw new Error('Pregnancy diagnosis JSON must contain an object.');
                if (!Array.isArray(data.zCodes) || !Array.isArray(data.oCodes)) throw new Error('Pregnancy diagnosis JSON must contain ' + 'zCodes and oCodes arrays.');
                function buildCodeMap(rows, listName) {
                    const map = new Map();
                    rows.forEach((row, index) => {
                        const code = normalizeDiagnosisCode(row?.code);
                        const trimester = Number(row?.trimester);
                        const description = String(row?.description || '').trim();
                        if (!code) {
                            throw new Error(`${listName}[${index}] has no code.`);
                        }
                        if (![0, 1, 2, 3].includes(trimester)) {
                            throw new Error(`${listName}[${index}] ` + `(${row?.code || code}) ` + `has invalid trimester ` + `${row?.trimester}.`);
                        }
                        if (map.has(code)) {
                            throw new Error(`${listName} contains duplicate code ` + `${row?.code || code}.`);
                        }
                        map.set(code, { code: String(row?.code || code).trim().toUpperCase(), normalizedCode: code, description, trimester });
                    });
                    return map;
                }
                const trimesterLabels = new Map([[0, 'Unspecified trimester'],[1, 'First trimester'],[2, 'Second trimester'],[3, 'Third trimester']]);
                if (data.trimesterValues && typeof data.trimesterValues === 'object') {
                    Object.entries(data.trimesterValues).forEach(([key, value]) => {
                        const trimester = Number(key);
                        const label = String(value || '').trim();
                        if ([0, 1, 2, 3].includes(trimester) && label) trimesterLabels.set(trimester, label);
                    });
                }
                const parsed = { sourcePath: path, zCodes: buildCodeMap(data.zCodes, 'zCodes'), oCodes: buildCodeMap(data.oCodes, 'oCodes'), trimesterLabels };
                console.log(`[SCHEMA][PREGNANCY] Loaded ` + `${parsed.zCodes.size} Z-codes and ` + `${parsed.oCodes.size} O-codes from ` + `${path}.`);
                return parsed;
            }).catch(error => {
                pregnancyDiagnosisDataPromise = null;
                throw error;
            });
            return pregnancyDiagnosisDataPromise;
        }


        // =====================================================================
        // PREGNANCY VALIDATION
        // =====================================================================
        function checkPregnancyDiagnosisTrimesterConsistency(diagnoses, getText, invalidFields, pregnancyData) {
            if (!pregnancyData) return;
            try {
                const normalizedCodes = Array.from(diagnoses || []).map(diagnosis => normalizeDiagnosisCode(getText('Code', diagnosis))).filter(Boolean);
                const uniqueCodes = Array.from(new Set(normalizedCodes));
                const pregnancyZCodes = uniqueCodes.map(code => pregnancyData.zCodes.get(code)).filter(Boolean);
                if (!pregnancyZCodes.length) return;
                const pregnancyOCodes = uniqueCodes.map(code => pregnancyData.oCodes.get(code)).filter(Boolean);
                const zTrimesters = Array.from(new Set(pregnancyZCodes.map(entry => entry.trimester)));
                if (zTrimesters.length > 1) {
                    invalidFields.push('Pregnancy Z-codes indicate conflicting trimesters: ' + formatNaturalList(pregnancyZCodes.map(entry => formatPregnancyEntry(entry,
                    pregnancyData.trimesterLabels))));
                    return;
                }
                const requiredTrimester = zTrimesters[0];
                const requiredLabel = pregnancyData.trimesterLabels.get(requiredTrimester) || `Trimester ${requiredTrimester}`;
                const zCodeDisplay = formatNaturalList(pregnancyZCodes.map(entry => entry.code));
                pregnancyOCodes.forEach(entry => {
                    if (entry.trimester === requiredTrimester) return;
                    const actualLabel = pregnancyData.trimesterLabels.get(entry.trimester) || `Trimester ${entry.trimester}`;
                    invalidFields.push(`Pregnancy trimester mismatch: ` + `${zCodeDisplay} indicates ${requiredLabel}, ` + `but ${entry.code} indicates ${actualLabel}.`);
                });
            } catch (error) {
                console.error('[SCHEMA][PREGNANCY] Validation failed:', error);
                invalidFields.push(`Pregnancy diagnosis validation failed: ` + `${error?.message || String(error)}`);
            }
        }

        function formatPregnancyEntry(entry, trimesterLabels) {
            const label = trimesterLabels.get(entry.trimester) || `Trimester ${entry.trimester}`;
            return `${entry.code} (${label})`;
        }


        // =====================================================================
        // TARIFF AND CLAIM-MERGE VALIDATION
        // =====================================================================
        function applyTariffFindingsToResult(result, findings) {
            const originalLines = String(result?.Remark || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
            const removedLegacyDuplicate = originalLines.some(line => OLD_DUPLICATE_ORDERING_PATTERN.test(line));
            let lines = cleanSchemaRemarkLines(result?.Remark).filter(line => !OK_REMARK_PATTERN.test(line));
            Array.from(findings || []).forEach(finding => {
                const remark = String(finding?.remark || '').trim();
                if (remark && !lines.includes(remark)) lines.push(remark);
            });
            if (findings?.length) {
                result.Valid = false;
                result.Unknown = false;
            } else if (removedLegacyDuplicate && !lines.length) {
                result.Valid = true;
                result.Unknown = false;
            }
            result.Remark = lines.length ? lines.join('\n') : 'OK';
            result.TariffOccurrenceFindings = Array.from(findings || []);
            return result;
        }

        async function applyTariffOccurrenceLimits(xmlDocument, results, options = {}) {
            const claimTypeMode = String(options.claimTypeMode || getSelectedClaimTypeMode() || '').trim().toUpperCase();
            // Dental and Medical can share identical numeric codes.
            // Medical MUE limits must therefore not run on Dental claims.
            if (claimTypeMode === 'DENTAL') {
                window._lastTariffOccurrenceFindings = [];
                console.log('[SCHEMA][TARIFF] Skipped occurrence limits because Dental is selected.');
                return results;
            }
            if (!window.MandatoryTariffShared) throw new Error('MandatoryTariffShared is unavailable. ' + 'Load mandatory_tariff_shared.js before checker_schema.js.');
            const tariffData = await window.MandatoryTariffShared.loadBundledMandatoryTariff();
            Array.from(tariffData.warnings || []).forEach(warning => console.warn('[SCHEMA][TARIFF]', warning));
            const findings = window.MandatoryTariffShared.validateSubmissionOccurrenceLimits(xmlDocument, tariffData.map);
            const findingsByClaim = groupTariffFindingsByClaim(findings);
            Array.from(results || []).forEach(result => {
                const claimID = String(result?.ClaimID || 'Unknown').trim();
                applyTariffFindingsToResult(result, findingsByClaim.get(claimID) || []);
            });
            window._lastTariffOccurrenceFindings = findings;
            console.log(`[SCHEMA][TARIFF] Applied MUE limits from ` + `${tariffData.sheetName}. ` + `Findings: ${findings.length}; ` + `rows: ${tariffData.rows.length}; ` + `source: ${tariffData.path}`);
            return results;
        }

        function buildNotMergedRemarksFromContexts(contexts) {
            const grouped = new Map();
            Array.from(contexts || []).forEach(context => {
                if (!context.memberID || !context.providerID || !context.facilityID || !context.encounterDate) return;
                if (!NOT_MERGED_RECEIVER_IDS.has(context.receiverID)) return;
                // Merge detection only applies to claims containing at least one
                // activity code beginning with 97.
                if (!context.has97Activity) return;
                const groupKey = [context.receiverID, context.memberID, context.providerID, context.facilityID, context.encounterDate].join('|');
                if (!grouped.has(groupKey)) grouped.set(groupKey,[]);
                grouped.get(groupKey).push(context);
            });
            const remarksByClaimID = new Map();
            const processedPairs = new Set();
            grouped.forEach(groupClaims => {
                for (let firstIndex = 0;firstIndex < groupClaims.length;firstIndex += 1) {
                    for (let secondIndex = firstIndex + 1;secondIndex < groupClaims.length;secondIndex += 1) {
                        const first = groupClaims[firstIndex];
                        const second = groupClaims[secondIndex];
                        if (!first.claimID || !second.claimID || first.claimID === second.claimID) continue;
                        if (!first.parsedStart || !first.parsedEnd || !second.parsedStart || !second.parsedEnd) continue;
                        const overlaps = first.parsedStart.timestamp <= second.parsedEnd.timestamp && second.parsedStart.timestamp <= first.parsedEnd.timestamp;
                        if (!overlaps) continue;
                        const sharedClinicians = Array.from(first.clinicians).filter(clinician => second.clinicians.has(clinician));
                        if (!sharedClinicians.length) continue;
                        const sharedDiagnoses = Array.from(first.diagnoses).filter(code => second.diagnoses.has(code));
                        if (!sharedDiagnoses.length) continue;
                        const pairKey = [first.claimID, second.claimID].sort().join('|');
                        if (processedPairs.has(pairKey)) continue;
                        processedPairs.add(pairKey);
                        if (!remarksByClaimID.has(first.claimID)) remarksByClaimID.set(first.claimID,[]);
                        if (!remarksByClaimID.has(second.claimID)) remarksByClaimID.set(second.claimID,[]);
                        remarksByClaimID.get(first.claimID).push(`${first.claimID} must be merged with ` + `${second.claimID}.`);
                        remarksByClaimID.get(second.claimID).push(`${second.claimID} must be merged with ` + `${first.claimID}.`);
                    }
                }
            });
            return remarksByClaimID;
        }

        function collectNotMergedClaimContext(claim, receiverID = '') {
            const encounter = claim.getElementsByTagName('Encounter')[0] || null;
            const startRaw = safeTextByTag(encounter, 'Start');
            const endRaw = safeTextByTag(encounter, 'End');
            const parsedStart = parseEncounterDateTime(startRaw);
            const parsedEnd = parseEncounterDateTime(endRaw);
            const clinicians = new Set();
            let has97Activity = false;
            Array.from(claim.getElementsByTagName('Activity')).forEach(activity => {
                const activityCode = String(safeTextByTag(activity, 'Code') || '').trim();
                if (activityCode.startsWith('97')) has97Activity = true;
                const clinician = safeTextByTag(activity, 'OrderingClinician').toUpperCase();
                if (clinician) clinicians.add(clinician);
            });
            const diagnoses = new Set();
            Array.from(claim.getElementsByTagName('Diagnosis')).forEach(diagnosis => {
                const code = normalizeDiagnosisCode(safeTextByTag(diagnosis, 'Code'));
                if (code) diagnoses.add(code);
            });
            return { receiverID: String(receiverID || '').trim().toUpperCase(), claimID: safeTextByTag(claim, 'ID'), memberID: safeTextByTag(claim, 'MemberID').toUpperCase(),
                providerID: safeTextByTag(claim, 'ProviderID').toUpperCase(), facilityID: safeTextByTag(encounter, 'FacilityID').toUpperCase(), encounterDate: parsedStart?.dateKey || parsedEnd?.dateKey || null,
                startRaw, endRaw, parsedStart, parsedEnd, clinicians, diagnoses, has97Activity
            };
        }

        function detectNotMergedRemarksByClaim(claims, receiverID = '') {
            const contexts = Array.from(claims || []).map((claim, index) => {
                try {
                    return collectNotMergedClaimContext(claim, receiverID);
                } catch (error) {
                    console.warn('[SCHEMA][NOT_MERGED]', `Claim index ${index}: ${error.message}`);
                    return null;
                }
            }).filter(Boolean);
            return buildNotMergedRemarksFromContexts(contexts);
        }

        function groupTariffFindingsByClaim(findings) {
            const grouped = new Map();
            Array.from(findings || []).forEach(finding => {
                const claimID = String(finding?.claimID || 'Unknown').trim();
                if (!grouped.has(claimID)) grouped.set(claimID,[]);
                grouped.get(claimID).push(finding);
            });
            return grouped;
        }


        // =====================================================================
        // MEDICAL AND SPECIALIZED VALIDATION
        // =====================================================================
        function checkForFalseValues(parent, invalidFields, prefix = '', activityContext = null, falseValueErrors = null) {
            const errors = falseValueErrors || { activity: new Map(), nonActivity: [] };
            function normalizeFieldPath(currentPrefix, nodeName, removeActivityPrefix = false) {
                let fieldPath = (currentPrefix ? `${currentPrefix} → ${nodeName}` : nodeName).replace(/^Claim(?:[.\s→]*)/, '').replace(/^Person(?:[.\s→]*)/,
                '');
                if (removeActivityPrefix) fieldPath = fieldPath.replace(/Activity\s*→\s*/g, '');
                return fieldPath;
            }
            Array.from(parent?.children || []).forEach(element => {
                const value = String(element.textContent || '').trim().toLowerCase();
                let currentActivity = activityContext;
                if (element.nodeName === 'Activity') currentActivity = safeTextByTag(element, 'Code') || '(unknown)';
                if (!element.children.length && value === 'false' && element.nodeName !== 'MiddleNameEn') {
                    if (currentActivity) {
                        const field = normalizeFieldPath(prefix, element.nodeName, true).split(/\s*→\s*/).join(' ');
                        if (!errors.activity.has(field)) errors.activity.set(field,[]);
                        errors.activity.get(field).push(currentActivity);
                    } else {
                        const field = normalizeFieldPath(prefix, element.nodeName, false).replace(/\s*→\s*/g, ' ');
                        errors.nonActivity.push(`${field} has invalid value of \`false\`.`);
                    }
                }
                if (element.children.length) {
                    checkForFalseValues(element, invalidFields, prefix ? `${prefix} → ${element.nodeName}` : element.nodeName, currentActivity, errors);
                }
            });
            if (prefix === 'Claim.' && activityContext === null) {
                errors.nonActivity.forEach(message => invalidFields.push(message));
                errors.activity.forEach((activities, field) => {
                    const uniqueActivities = Array.from(new Set(activities));
                    invalidFields.push(`${uniqueActivities.length === 1 ? 'Activity' : 'Activities'} ` + `${formatNaturalList(uniqueActivities)} ` + `${uniqueActivities.length === 1 ? 'has' : 'have'} ` + `${field} as \`false\`.`);
                });
            }
        }

        function checkGTLicenseValidation(activities, getText, invalidFields) {
            const hasGTLicense = Array.from(activities || []).some(activity => String(getText('OrderingClinician', activity) || '').trim().toUpperCase().startsWith('GT'));
            if (hasGTLicense && !invalidFields.includes('Ordering Clinician is under Physiotherapist.')) invalidFields.push('Ordering Clinician is under Physiotherapist.');
        }

        function checkImplantActivityDiagnosis(activities, diagnoses, getText, invalidFields) {
            const implantCodes = new Set(['79931', '79932', '79933', '79934']);
            const foundCodes = Array.from(activities || []).map(activity => String(getText('Code', activity) || '').trim()).filter(code => implantCodes.has(code));
            if (!foundCodes.length) return;
            const diagnosisCodes = Array.from(diagnoses || []).map(diagnosis => normalizeDiagnosisCode(getText('Code', diagnosis))).filter(Boolean);
            const hasValidDiagnosis = diagnosisCodes.some(code => code.startsWith('K081') || code.startsWith('K083') || code.startsWith('K084'));
            if (!hasValidDiagnosis) {
                invalidFields.push(`Activity code(s) ` + `${formatNaturalList(new Set(foundCodes))} ` + `require at least one Diagnosis code from K08.1, K08.3, or K08.4.`);
            }
        }

        function checkSpecialActivityDiagnosis(activities, diagnoses, getText, invalidFields) {
            const specialCodes = new Set(['11111', '11119', '11101', '11109']);
            const foundCodes = Array.from(activities || []).map(activity => String(getText('Code', activity) || '').trim()).filter(code => specialCodes.has(code));
            if (!foundCodes.length) return;
            const diagnosisCodes = Array.from(diagnoses || []).map(diagnosis => String(getText('Code', diagnosis) || '').trim().toUpperCase()).filter(Boolean);
            const hasRequiredDiagnosis = diagnosisCodes.some(code =>
                code.startsWith('K05.') ||
                code.startsWith('K03.6')
            );
            if (!hasRequiredDiagnosis) {
                invalidFields.push(
                    `Activity code(s) ` +
                    `${formatNaturalList(new Set(foundCodes))} ` +
                    `require a Diagnosis code in the K05.* family or K03.6.`
                );
            }
        }

        function isConsultationCode(code) {
            return CONSULTATION_CODE_REGEX.test(String(code || '').trim());
        }

        function isGp992ForbiddenSpecialtyException(clinicianLicense, code) {
            const normalizedLicense = String(clinicianLicense || '').trim().toUpperCase();
            const normalizedCode = String(code || '').trim();
            return GP_992_FORBIDDEN_SPECIALTY_EXCEPTIONS.some(exception =>
                String(exception.clinicianLicense || '').trim().toUpperCase() === normalizedLicense &&
                Array.isArray(exception.codes) && exception.codes.includes(normalizedCode)
            );
        }

        function isOphthalmologySpecialty(value) {
            const specialty = normalizeSpecialty(value);
            return specialty.includes('OPHTHALMOLOGY') || specialty.includes('OPTHALMOLOGY');
        }

        function isPsychiatrySpecialty(value) {
            const specialty = normalizeSpecialty(value);
            return specialty.includes('PSYCHIATRY') || specialty.includes('PSYCHIATR');
        }

        function isForbidden992Specialty(value, code) {
            const normalizedCode = String(code || '').trim();

            // Keep the existing Ophthalmology restriction for 992-series codes.
            if (isOphthalmologySpecialty(value)) return /^992/.test(normalizedCode);

            // Psychiatry is allowed for 99213. All other currently restricted
            // 992-series psychiatry combinations remain invalid, including 99212.
            if (isPsychiatrySpecialty(value)) {
                return /^992/.test(normalizedCode) && normalizedCode !== '99213';
            }

            return false;
        }

        // Only explicit abortion diagnoses qualify for the 76830 exception:
        // O02.1 missed abortion; O03 spontaneous abortion; O04 medical abortion;
        // O05 other abortion; O06 unspecified abortion; O07 failed attempted abortion.
        // O08 includes complications after ectopic/molar pregnancy, so it cannot
        // be assumed to describe abortion solely from the code.
        function isExplicitAbortionDiagnosis(code) {
            const normalized = normalizeDiagnosisCode(code);
            return normalized === 'O021' || /^O0[3-7](?:[0-9A-Z]*)$/.test(normalized);
        }

        function is76830AbortionException(diagnosisCodes) {
            const oCodes = Array.from(diagnosisCodes || []).filter(code => String(code || '').startsWith('O'));
            return oCodes.length > 0 && oCodes.every(isExplicitAbortionDiagnosis);
        }

        function validateCheckpointClaimRules(diagnoses, activities, text, invalidFields, options = {}) {
            if (!options.isMedicalClaim) return;
            const receiverID = String(options.receiverID || '').trim().toUpperCase();
            const claimPayerID = String(options.claimPayerID || '').trim().toUpperCase();
            const packageName = String(options.packageName || '').trim().toUpperCase();
            const isDamanBasic = receiverID === DAMAN_BASIC_RECEIVER_ID;
            const isDaman = DAMAN_RECEIVER_IDS.has(receiverID);
            const isNas = receiverID === 'NAS' || receiverID.startsWith('NAS') ||
                claimPayerID === 'NAS' || claimPayerID.startsWith('NAS') ||
                packageName.includes('NAS');
            const diagnosisRows = Array.from(diagnoses || []).map(diagnosis => ({
                type: String(text('Type', diagnosis) || '').trim(),
                code: normalizeDiagnosisCode(text('Code', diagnosis))
            })).filter(row => row.code);
            const activityRows = Array.from(activities || []).map(activity => ({
                code: String(text('Code', activity) || '').trim().toUpperCase(),
                net: Number(text('Net', activity) || 0)
            })).filter(row => row.code);
            const diagnosisCodes = new Set(diagnosisRows.map(row => row.code));
            const activityCodes = new Set(activityRows.map(row => row.code));
            const principal = diagnosisRows.find(row => row.type === 'Principal') || null;
            const hasOCode = diagnosisRows.some(row => row.code.startsWith('O'));

            const expectedClaimPayers = CHECKPOINT_EXPECTED_CLAIM_PAYER_IDS[receiverID] || null;
            if (expectedClaimPayers && !expectedClaimPayers.has(claimPayerID)) {
                invalidFields.push(
                    `Claim PayerID ${claimPayerID || '(blank)'} does not match ReceiverID ${receiverID}; ` +
                    `expected ${Array.from(expectedClaimPayers).join(' or ')}.`
                );
            }

            if (isDamanBasic && principal && (principal.code.startsWith('Q') || principal.code.startsWith('F'))) invalidFields.push(`Principal Diagnosis ${principal.code} is not covered for Daman Basic.`);
            if (isDamanBasic && principal && principal.code.startsWith('E66')) invalidFields.push(`Principal Diagnosis ${principal.code} is not covered for Daman Basic.`);
            if (isDamanBasic && principal && principal.code.startsWith('O9921')) invalidFields.push(`Principal Diagnosis ${principal.code} is not covered for Daman Basic.`);
            if (isDamanBasic && principal && DAMAN_BASIC_PRIMARY_EXACT_EXCLUSIONS.has(principal.code)) invalidFields.push(`Principal Diagnosis ${principal.code} is not covered for Daman Basic.`);
            if (isNas && principal?.code === 'E282') invalidFields.push('Principal Diagnosis E28.2 is not covered for NAS.');

            // L70.0 is excluded for Daman Basic/Enhanced only when it is the
            // Principal diagnosis. Secondary/ReasonForVisit L70.0 does not
            // trigger this coverage rule.
            if (isDaman && principal?.code === 'L700') {
                invalidFields.push('Principal Diagnosis L70.0 is not covered for Daman Basic or Daman Enhanced.');
            }

            // For Thiqa, Principal L70.0 requires B96.89 specifically as
            // ReasonForVisit. Accept both common text spellings of the type.
            if (receiverID === THIQA_RECEIVER_ID && principal?.code === 'L700') {
                const hasRequiredReason = diagnosisRows.some(row => {
                    const normalizedType = String(row.type || '')
                        .replace(/\s+/g, '')
                        .toLowerCase();
                    return normalizedType === 'reasonforvisit' && row.code === 'B9689';
                });
                if (!hasRequiredReason) invalidFields.push('Principal Diagnosis L70.0 for Thiqa requires B96.89 as Reason for Visit.');
            }

            if (diagnosisCodes.has('J309') && diagnosisCodes.has('J459')) invalidFields.push('Diagnosis codes J30.9 and J45.9 cannot be coded together.');
            // J00 and J02-family diagnoses may coexist when at least one of
            // them is coded as ReasonForVisit. Otherwise the combination is invalid.
            const j00Rows = diagnosisRows.filter(row => row.code === 'J00');
            const j02Rows = diagnosisRows.filter(row => row.code.startsWith('J02'));
            if (j00Rows.length && j02Rows.length) {
                const isReasonForVisit = row =>
                    String(row.type || '')
                        .replace(/\s+/g, '')
                        .toLowerCase() === 'reasonforvisit';

                const hasReasonForVisit =
                    j00Rows.some(isReasonForVisit) ||
                    j02Rows.some(isReasonForVisit);

                if (!hasReasonForVisit) {
                    invalidFields.push('J02 diagnosis codes cannot be coded together with J00 unless at least one is Reason for Visit.');
                }
            }
            if (diagnosisCodes.has('N39') && ['O2341', 'O2342', 'O2343'].some(code => diagnosisCodes.has(code))) invalidFields.push('O23.41/O23.42/O23.43 cannot be coded together with N39.');

            if (hasOCode) {
                // When all O-series diagnoses explicitly concern abortion, the
                // N76.0 Primary/Secondary restriction is also exempted.
                const abortionException = is76830AbortionException(diagnosisCodes);
                diagnosisRows.forEach(row => {
                    if ((row.type === 'Principal' || row.type === 'Secondary') &&
                        O_CODE_PRIMARY_SECONDARY_EXCLUSIONS.has(row.code) &&
                        !(row.code === 'N760' && abortionException)) {
                        // Normalization removes punctuation for comparisons, but
                        // user-facing ICD-10 codes should retain the decimal.
                        const displayedCode = row.code.length > 3
                            ? row.code.slice(0, 3) + '.' + row.code.slice(3)
                            : row.code;
                        invalidFields.push(`Diagnosis ${displayedCode} cannot be coded as ${row.type} when an O-series diagnosis is present.`);
                    }
                });
                const allow76830WithAbortion = abortionException;
                const forbiddenOActivities = Array.from(activityCodes).filter(code =>
                    O_CODE_FORBIDDEN_ACTIVITY_CODES.has(code) &&
                    !(code === '76830' && allow76830WithAbortion)
                );
                if (forbiddenOActivities.length) invalidFields.push(`Activities ${formatNaturalList(forbiddenOActivities)} cannot be coded with O-series diagnoses.`);
            }

            const z68Rows = diagnosisRows.filter(row => row.code.startsWith('Z68'));
            if (z68Rows.length) {
                if (hasOCode) {
                    const oRows = diagnosisRows.filter(row => row.code.startsWith('O'));
                    const unexceptedPair = z68Rows.some(z68Row =>
                        oRows.some(oRow => !CHECKPOINT_Z68_O_CODE_EXCEPTIONS.has(`${z68Row.code}|${oRow.code}`))
                    );
                    if (unexceptedPair) {
                        invalidFields.push(
                            'Z68 diagnoses cannot be coded with O-series diagnoses. ' +
                            'No CHECKPOINT_Z68_O_CODE_EXCEPTIONS entry matched this claim.'
                        );
                    }
                }
                const e66Rows = diagnosisRows.filter(row => row.code.startsWith('E66'));

                // Z68 should normally be coded with E66. When E66 is absent,
                // either an R63-family or Z71-family diagnosis is an accepted
                // alternative companion.
                const hasAlternativeCompanion = diagnosisRows.some(row =>
                    row.code.startsWith('R63') || row.code.startsWith('Z71')
                );
                if (!e66Rows.length && !hasAlternativeCompanion) {
                    invalidFields.push('Z68 diagnosis requires E66, R63, or Z71.');
                }

                if (e66Rows.length) {
                    const normalizeComparableType = value => {
                        const compact = String(value || '')
                            .replace(/\s+/g, '')
                            .toLowerCase();
                        if (compact === 'principal') return 'Principal';
                        if (compact === 'secondary') return 'Secondary';
                        if (compact === 'reasonforvisit') return 'ReasonForVisit';
                        return '';
                    };

                    const z68Types = z68Rows
                        .map(row => normalizeComparableType(row.type))
                        .filter(Boolean);
                    const e66Types = e66Rows
                        .map(row => normalizeComparableType(row.type))
                        .filter(Boolean);

                    const z68TypeSet = new Set(z68Types);
                    const e66TypeSet = new Set(e66Types);

                    // Principal does not itself trigger a same-type requirement,
                    // but it is an allowed counterpart. Therefore:
                    // - Secondary must pair with Secondary OR Principal.
                    // - ReasonForVisit must pair with ReasonForVisit OR Principal.
                    // Apply this in both directions so either diagnosis can be
                    // the non-Principal one that creates the requirement.
                    const requirements = ['Secondary', 'ReasonForVisit'];
                    const mismatchedTypes = [];

                    requirements.forEach(type => {
                        if (
                            z68TypeSet.has(type) &&
                            !e66TypeSet.has(type) &&
                            !e66TypeSet.has('Principal')
                        ) {
                            mismatchedTypes.push(type);
                        }

                        if (
                            e66TypeSet.has(type) &&
                            !z68TypeSet.has(type) &&
                            !z68TypeSet.has('Principal')
                        ) {
                            mismatchedTypes.push(type);
                        }
                    });

                    const uniqueMismatchedTypes = [...new Set(mismatchedTypes)];
                    if (uniqueMismatchedTypes.length) {
                        invalidFields.push(
                            `Z68 and E66 diagnoses must use the same non-Principal Diagnosis Type ` +
                            `(or the counterpart may be Principal). Mismatch: ${uniqueMismatchedTypes.join(', ')}.`
                        );
                    }
                }
            }

            CHECKPOINT_MUTUALLY_EXCLUSIVE_ACTIVITY_PAIRS.forEach(([left, right]) => {
                if (activityCodes.has(left) && activityCodes.has(right)) invalidFields.push(`Activities ${left} and ${right} cannot be coded together.`);
            });
            if (activityCodes.has('94760') && Array.from(activityCodes).some(isConsultationCode)) invalidFields.push('Activity 94760 cannot be coded together with an E/M consultation code.');
            if (isDamanBasic && activityCodes.has('86703')) invalidFields.push('Activity 86703 is not covered for Daman Basic.');

            // 82306 (Vitamin D; 25 hydroxy) must have Net 0 only for
            // Daman Basic (D004). Other receivers may submit it priced.
            if (isDamanBasic) {
                activityRows
                    .filter(row => row.code === '82306' && Number.isFinite(row.net) && row.net !== 0)
                    .forEach(row => {
                        invalidFields.push('Activity 82306 must have Net 0 for Daman Basic (D004).');
                    });
            }

            if (receiverID && receiverID !== 'HAAD' && activityCodes.has('87635')) invalidFields.push('Activity 87635 cannot be coded for insurance claims.');
        }

        function buildCheckpointHistoricalRemarksByClaim(claims) {
            const remarksByClaim = new Map();
            const eventsByMember = new Map();
            const addRemark = (claimID, message) => {
                if (!claimID || !message) return;
                if (!remarksByClaim.has(claimID)) remarksByClaim.set(claimID, []);
                const rows = remarksByClaim.get(claimID);
                if (!rows.includes(message)) rows.push(message);
            };
            const toDayTimestamp = value => {
                const parsed = parseEncounterDateTime(value);
                if (!parsed?.dateKey) return null;
                const [y, m, d] = parsed.dateKey.split('-').map(Number);
                const date = new Date(Date.UTC(y, m - 1, d));
                return Number.isNaN(date.getTime()) ? null : date.getTime();
            };
            Array.from(claims || []).forEach(claim => {
                const claimID = getDirectChildText(claim, 'ID') || 'Unknown';
                const memberID = String(getDirectChildText(claim, 'MemberID') || '').trim();
                const encounter = claim.getElementsByTagName('Encounter')[0] || null;
                const timestamp = toDayTimestamp(safeTextByTag(encounter, 'Start') || safeTextByTag(encounter, 'End'));
                if (!memberID || timestamp == null) return;
                if (!eventsByMember.has(memberID)) eventsByMember.set(memberID, []);
                Array.from(claim.getElementsByTagName('Activity')).forEach(activity => {
                    const code = String(safeTextByTag(activity, 'Code') || '').trim().toUpperCase();
                    if (!code) return;
                    eventsByMember.get(memberID).push({ claimID, code, timestamp });
                });
            });

            eventsByMember.forEach(events => {
                events.sort((a, b) => a.timestamp - b.timestamp || a.claimID.localeCompare(b.claimID));
                const dietHistory = [];

                events.forEach(event => {
                    // Do not enforce lab/test repeat intervals from Claim.Submission
                    // alone. The XML is not a complete patient visit history, so it
                    // cannot establish whether a prior occurrence was truly the most
                    // recent visit/test for interval validation.
                    if (event.code === '97802' || event.code === '97803') {
                        const previousDiet = dietHistory[dietHistory.length - 1] || null;
                        if (event.code === '97802' && previousDiet) {
                            addRemark(event.claimID, '97802 is the initial dietician visit code and cannot follow an earlier 97802/97803 visit in the same submission history.');
                        }
                        dietHistory.push(event);
                    }
                });
            });

            return remarksByClaim;
        }

        function validateConsultationAndSpecialtyRules(activities, text, invalidFields, clinicianSpecialtyMap, options = {}) {
            const contexts = Array.from(activities || []).map(activity => {
                const clinician = String(text('Clinician', activity) || '').trim().toUpperCase();
                const orderingClinician = String(text('OrderingClinician', activity) || '').trim().toUpperCase();
                const netRaw = String(text('Net', activity) || '').trim();
                return { clinician, orderingClinician, code: String(text('Code', activity) || '').trim(), quantityRaw: String(text('Quantity', activity) || '').trim(), quantity: Number(text('Quantity', activity) || 0),
                    netRaw, net: Number(netRaw || 0), clinicianSpecialty: clinicianSpecialtyMap.get(clinician) || '', orderingSpecialty: clinicianSpecialtyMap.get(orderingClinician) || ''
                };
            });

            // HAAD submissions may use nurses as the Performing Clinician.
            // The exemption is determined solely by the Header ReceiverID; PayerID
            // does not affect this rule. Ordering Clinician validation is unchanged.
            const receiverID = String(options.receiverID || '').trim().toUpperCase();
            const claimPayerID = String(options.claimPayerID || '').trim().toUpperCase();
            const isHaadReceiver = receiverID === 'HAAD';
            const isCashClaim =
                isHaadReceiver ||
                ['CASH', 'SELF', 'SELFPAY'].includes(claimPayerID.replace(/[^A-Z0-9]/g, ''));

            // This validation applies only to the Performing Clinician (<Clinician>),
            // never to the Ordering Clinician. All HAAD ReceiverID claims are exempt.
            if (!isHaadReceiver) {
                const reportedNurseClinicians = new Set();
                contexts.forEach(({ clinician, clinicianSpecialty }) => {
                    const normalizedSpecialty = normalizeSpecialty(clinicianSpecialty);
                    const isNurse = /\bNURS(?:E|ES|ING)\b/.test(normalizedSpecialty);
                    if (clinician && isNurse && !reportedNurseClinicians.has(clinician)) {
                        invalidFields.push(`Performing Clinician ${clinician} is invalid because the clinician is a nurse (Specialty: \`${clinicianSpecialty || 'Unknown'}\`).`);
                        reportedNurseClinicians.add(clinician);
                    }
                });
            }

            if (!options.isMedicalClaim) return;
            const infusionCodes = new Set();
            const consultationCodes = new Set();
            const zeroPricedContexts = contexts.filter(context =>
                context.code &&
                context.netRaw !== '' &&
                Number.isFinite(context.net) &&
                context.net === 0
            );
            contexts.forEach(context => {
                const { code, quantityRaw, quantity, net, clinician, clinicianSpecialty, orderingClinician, orderingSpecialty } = context;
                if (!code) return;
                if (MUTUALLY_EXCLUSIVE_INFUSION_CODES.has(code)) infusionCodes.add(code);
                if (GP_992_CODES.has(code)) consultationCodes.add(code);
                if (INVALID_ACTIVITY_CODES.has(code)) invalidFields.push(`Activity ${code} is invalid and cannot be used.`);
                validateTherapyCodeSpecialty(code, clinicianSpecialty, invalidFields);
                if (
                    /^8/.test(code) &&
                    code !== '82948' &&
                    !LAB_ORDERING_PERFORMING_MATCH_PATTERN.test(code) &&
                    !specialtyContains(clinicianSpecialty, 'Pathology')
                ) {
                    invalidFields.push(`Activity ${code} requires Clinician specialty containing Pathology (Currently \`${clinicianSpecialty || 'Unknown'}\`).`);
                }
                if (
                    LAB_ORDERING_PERFORMING_MATCH_PATTERN.test(code) &&
                    (!clinician || !orderingClinician || clinician !== orderingClinician)
                ) {
                    invalidFields.push(
                        `Activity ${code} requires Performing Clinician to be the same as OrderingClinician ` +
                        `(Performing: \`${clinician || 'Missing'}\`, Ordering: \`${orderingClinician || 'Missing'}\`).`
                    );
                }
                if ((code === '97802' || code === '97803') && !specialtyContains(clinicianSpecialty, 'Dietician')) invalidFields.push(`Activity ${code} requires Clinician specialty containing Dietician (Currently \`${clinicianSpecialty || 'Unknown'}\`).`);
                if (specialtyContains(clinicianSpecialty, 'Dietician') && code !== '97802' && code !== '97803') invalidFields.push(`Performing Clinician specialty Dietician can only be used for 97802/97803 (Currently ${code}).`);
                if (specialtyContains(clinicianSpecialty, 'Pathology') && !/^8/.test(code)) invalidFields.push(`Performing Clinician specialty ${clinicianSpecialty || 'Pathology'} can only be used for 8-series laboratory codes (Currently ${code}).`);
                const isSoleZeroPriced99202Or99212 =
                    GP_992_REQUIRED_CODES.has(code) &&
                    net === 0 &&
                    zeroPricedContexts.length === 1 &&
                    zeroPricedContexts[0] === context;
                const isOnlyActivity99202Or99212 =
                    (code === '99202' || code === '99212') &&
                    contexts.length === 1 &&
                    contexts[0] === context;
                if (
                    GP_992_REQUIRED_CODES.has(code) &&
                    !isSoleZeroPriced99202Or99212 &&
                    !isOnlyActivity99202Or99212 &&
                    !specialtyContains(orderingSpecialty, 'General Practitioner')
                ) {
                    invalidFields.push(`Activity ${code} requires OrderingClinician specialty as General Practitioner (Currently \`${orderingSpecialty || 'Unknown'}\`).`);
                }
                if (GP_992_FORBIDDEN_CODES.has(code) && net !== 0 && specialtyContains(orderingSpecialty, 'General Practitioner') && !(code === '99213' && contexts.some(item => item.code === '99212')) && !isGp992ForbiddenSpecialtyException(orderingClinician, code)) invalidFields.push(`Activity ${code} requires OrderingClinician specialty to NOT be General Practitioner (Currently \`${orderingSpecialty || 'Unknown'}\`).`);
                if (isForbidden992Specialty(orderingSpecialty, code)) invalidFields.push(`${orderingSpecialty || 'OrderingClinician Specialty'} cannot be used as OrderingClinician specialty for ${code}.`);
                if (isForbidden992Specialty(clinicianSpecialty, code)) invalidFields.push(`${clinicianSpecialty || 'Performing Clinician Specialty'} cannot be used as Performing Clinician specialty for ${code}.`);
                if (code === '82607' && DAMAN_RECEIVER_IDS.has(receiverID) && specialtyContains(clinicianSpecialty, 'General Practitioner')) invalidFields.push(`Activity 82607 cannot use a General Practitioner as Performing Clinician for Daman receiver ${receiverID}.`);
                if (MUTUALLY_EXCLUSIVE_INFUSION_CODES.has(code) && quantityRaw && quantity !== 1) invalidFields.push(`Activity ${code} must have Quantity of 1.`);
                if (
                    FIXED_QUANTITY_TWO_CODES.has(code) &&
                    quantityRaw &&
                    quantity !== 2 &&
                    !(code === '87400' && isCashClaim)
                ) {
                    invalidFields.push(`Activity ${code} must have Quantity of 2.`);
                }
            });
            const hasNewPatientCode = consultationCodes.has('99202') || consultationCodes.has('99203');
            const hasEstablishedPatientCode = consultationCodes.has('99212') || consultationCodes.has('99213');
            if (hasNewPatientCode && hasEstablishedPatientCode) invalidFields.push('99202/99203 cannot be combined with 99212/99213 in the same claim.');
            if (String(receiverID || '').trim().toUpperCase() !== 'HAAD' && infusionCodes.size > 1) invalidFields.push(`Codes ${Array.from(infusionCodes).join(', ')} cannot coexist in the same claim.`);
        }

        function validateMedicalOrderingConsistency(activities, getText, invalidFields, options = {}) {
            if (!options.isMedicalClaim) return;
            const orderingClinicians = new Set();
            const missingOrderingCodes = [];
            const duplicatePairs = new Map();
            Array.from(activities || []).forEach(activity => {
                const code = String(getText('Code', activity) || '').trim();
                const orderingClinician = String(getText('OrderingClinician', activity) || '').trim().toUpperCase();
                const normalizedCode = code.toUpperCase().replace(/[^A-Z0-9\-]/g, '');
                if (!orderingClinician) {
                    if (code) missingOrderingCodes.push(code);
                    return;
                }
                orderingClinicians.add(orderingClinician);
                if (!normalizedCode) return;
                const pairKey = `${normalizedCode}|${orderingClinician}`;
                duplicatePairs.set(pairKey,(duplicatePairs.get(pairKey) || 0) + 1);
            });
            if (orderingClinicians.size > 1) {
                invalidFields.push(`Claim has multiple Ordering Clinicians: ` + `${Array.from(orderingClinicians).join(', ')}.`);
            }
            if (missingOrderingCodes.length) {
                invalidFields.push(`Missing OrderingClinician for activities: ` + `${formatNaturalList(new Set(missingOrderingCodes))}.`);
            }
            duplicatePairs.forEach((count, pairKey) => {
                if (count < 2) return;
                const [code, orderingClinician] = pairKey.split('|');
                invalidFields.push(`Duplicate code ${code} with Ordering Clinician ` + `${orderingClinician}.`);
            });
        }


        // =====================================================================
        // SCHEMA VALIDATION AND ENTRY POINT
        // =====================================================================
        // Medical Tourism status is represented by an activity observation,
        // not by a separate payer code in the claim XML.
        function hasClaimMedicalTourismObservation(activities, text) {
            return Array.from(activities || []).some(activity =>
                Array.from(activity.getElementsByTagName('Observation')).some(observation => {
                    const marker = ['Description', 'Code', 'Value']
                        .map(field => String(text(field, observation) || '').toUpperCase())
                        .join(' ');
                    return marker.includes('MEDICALTOURISM');
                })
            );
        }

        function getSelfpayEidMismatch(emiratesID, medicalTourismObservationPresent) {
            const digits = String(emiratesID || '').replace(/-/g, '');
            if (/^2+$/.test(digits) && !medicalTourismObservationPresent) {
                return 'EID (222) does not match Selfpay Details. Payer in Selfpay Details must be Self-pay Medical Tourism.';
            }
            if (/^1+$/.test(digits) && medicalTourismObservationPresent) {
                return 'EID (111) does not match Selfpay Details. Payer in Selfpay Details must be Self-pay (not Medical Tourism).';
            }
            if (/^0+$/.test(digits) && medicalTourismObservationPresent) {
                return 'EID (000) does not match Selfpay Details. Payer in Selfpay Details must be Self-pay (not Medical Tourism).';
            }
            return '';
        }

        function removeRedundantEidConfirmation(remarks, emiratesID) {
            const digits = String(emiratesID || '').replace(/-/g, '');
            const confirmation = /^2+$/.test(digits)
                ? 'Kindly confirm if the PT is a non-national and non-resident.'
                : /^1+$/.test(digits)
                    ? 'Kindly confirm if the PT is a non-national resident.'
                    : /^0+$/.test(digits)
                        ? 'Kindly confirm if the PT is a national resident.'
                        : '';
            const index = confirmation ? remarks.indexOf(confirmation) : -1;
            if (index !== -1) remarks.splice(index, 1);
        }

        function validateClaimSchema(xmlDocument, originalXMLContent = '', options = {}) {
            const results = [];
            const claims = xmlDocument.getElementsByTagName('Claim');
            const clinicianSpecialtyMap = options.clinicianSpecialtyMap instanceof Map ? options.clinicianSpecialtyMap : new Map();
            const pregnancyData = options.pregnancyDiagnosisData || null;
            const claimTypeMode = String(options.claimTypeMode || '').trim().toUpperCase();
            const claimIDCounts = new Map();
            Array.from(claims).forEach(claim => {
                const claimID = getDirectChildText(claim, 'ID');
                if (claimID) claimIDCounts.set(claimID,(claimIDCounts.get(claimID) || 0) + 1);
            });
            const duplicateClaimIDs = new Set(Array.from(claimIDCounts.entries()).filter(([, count]) => count > 1).map(([claimID]) => claimID));
            const receiverID = safeTextByTag(xmlDocument.querySelector('Header'), 'ReceiverID');
            const mergeRemarks = detectNotMergedRemarksByClaim(claims, receiverID);
            const checkpointHistoricalRemarks = buildCheckpointHistoricalRemarksByClaim(claims);
            // ADOC pre-submission rules use the CURRENT XML only. This never
            // loads historical claims, prior approvals or submission statuses.
            const adocSubmissionFindings=typeof window!=='undefined' &&
              window.AdocPreSubmission?.validateSubmission
              ? window.AdocPreSubmission.validateSubmission(xmlDocument,{
                  claimTypeMode,receiverID
                })
              : new Map();
            Array.from(claims).forEach(claim => {
                const missingFields = [];
                const invalidFields = [];
                const remarks = [];
                let isUnknown = false;
                const text = (tagName, parent = claim) => safeTextByTag(parent, tagName);
                const invalidIfEmpty = (tagName, parent = claim, prefix = '') => {
                    if (!text(tagName, parent)) {
                        invalidFields.push(`${prefix}${tagName} (null/empty)`);
                    }
                };
                if (!receiverID) invalidFields.push('CRITICAL ERROR: ReceiverID is missing from XML Header. ' + 'This file cannot be processed.');
                const claimID = getDirectChildText(claim, 'ID');
                if (claimID && duplicateClaimIDs.has(claimID)) {
                    invalidFields.push(`Duplicate Claim ID '${claimID}' found within this submission.`);
                }
                let claimHadAmpersand = false;
                if (originalXMLContent && claimID) {
                    const idTag = `<ID>${claimID}</ID>`;
                    const idPosition = originalXMLContent.indexOf(idTag);
                    if (idPosition !== - 1) {
                        let claimStart = originalXMLContent.lastIndexOf('<Claim>', idPosition);
                        if (claimStart === - 1) claimStart = originalXMLContent.lastIndexOf('<Claim ', idPosition);
                        const claimEnd = originalXMLContent.indexOf('</Claim>', idPosition);
                        if (claimStart !== - 1 && claimEnd !== - 1) {
                            const originalClaim = originalXMLContent.substring(claimStart, claimEnd + '</Claim>'.length);
                            claimHadAmpersand = /&(?!(amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-fA-F]+;))/.test(originalClaim);
                        }
                    }
                }
                ['ID', 'MemberID', 'PayerID', 'ProviderID', 'EmiratesIDNumber', 'Gross', 'PatientShare', 'Net'].forEach(field => invalidIfEmpty(field));
                const payerID = text('PayerID');
                const claimNetRaw = text('Net');
                const claimNet = Number.parseFloat(claimNetRaw);
                if (Number.isFinite(claimNet) && claimNet < 0) {
                    invalidFields.push(`Claim Net is negative (${claimNetRaw}).`);
                }
                if (payerID === 'A02' && Number.isFinite(claimNet) && claimNet < 500) invalidFields.push('ADNIC (A02) claim is auto-rejected because ' + 'total sponsor price is under 500.');
                const patientShareRaw = text('PatientShare');
                const patientShareValue = Number.parseFloat(patientShareRaw);

                // Daman Basic (D004) claim-level Patient Share may not exceed 70.
                // This is a schema validation only and does not alter any
                // checker_pricing Patient Share calculations.
                if (
                    String(receiverID || '').trim().toUpperCase() === DAMAN_BASIC_RECEIVER_ID &&
                    Number.isFinite(patientShareValue) &&
                    patientShareValue > 70
                ) {
                    invalidFields.push(
                        `Daman Basic Patient Share ${patientShareRaw} exceeds the maximum allowed amount of 70.`
                    );
                }

                if (patientShareRaw.includes('.')) {
                    const decimalPlaces = patientShareRaw.length - patientShareRaw.indexOf('.') - 1;
                    if (decimalPlaces > 2) {
                        const parsed = Number.parseFloat(patientShareRaw);
                        const rounded = Number.isFinite(parsed) ? parsed.toFixed(2) : 'Invalid number';
                        invalidFields.push(`PatientShare has invalid precision: ` + `\`${patientShareRaw}\`. ` + `Should be \`${rounded}\`.`);
                    }
                }
                const emiratesID = text('EmiratesIDNumber');
                let medicalTourismEID = false;
                let residentPlaceholderEID = false;
                let allNinesEID = false;
                if (emiratesID) {
                    const parts = emiratesID.split('-');
                    const digits = emiratesID.replace(/-/g, '');
                    const allZeros = /^0+$/.test(digits);
                    const allOnes = /^1+$/.test(digits);
                    const allTwos = /^2+$/.test(digits);
                    const allNines = /^9+$/.test(digits);
                    const placeholder = allZeros || allOnes || allTwos || allNines;
                    medicalTourismEID = allTwos;
                    residentPlaceholderEID = allZeros || allOnes;
                    allNinesEID = allNines;
                    if (parts.length !== 4) {
                        invalidFields.push(`EmiratesIDNumber '${emiratesID}' must have ` + `4 parts separated by dashes.`);
                    } else {
                        if (!placeholder && parts[0] !== '784') {
                            invalidFields.push(`EmiratesIDNumber '${emiratesID}' first part ` + `must be 784.`);
                        }
                        if (!/^\d{4}$/.test(parts[1])) {
                            invalidFields.push(`EmiratesIDNumber '${emiratesID}' second part ` + `must be 4 digits.`);
                        }
                        if (!/^\d{7}$/.test(parts[2])) {
                            invalidFields.push(`EmiratesIDNumber '${emiratesID}' third part ` + `must be 7 digits.`);
                        }
                        if (!/^\d$/.test(parts[3])) {
                            invalidFields.push(`EmiratesIDNumber '${emiratesID}' fourth part ` + `must be 1 digit.`);
                        }
                    }
                    if (allZeros) remarks.push('Kindly confirm if the PT is a national resident.'); else if (allOnes) remarks.push('Kindly confirm if the PT is a non-national resident.'); else if (allTwos) {
                        remarks.push('Kindly confirm if the PT is a non-national and non-resident.');
                        isUnknown = true;
                    } else if (allNines) {
                        remarks.push('Kindly confirm if the PT has an unknown status.');
                        isUnknown = true;
                    }
                }
                const encounter = claim.getElementsByTagName('Encounter')[0];
                if (!encounter) missingFields.push('Encounter'); else {
                    ['FacilityID', 'Type', 'PatientID', 'Start', 'End', 'StartType', 'EndType'].forEach(field => invalidIfEmpty(field, encounter, 'Encounter.'));
                }
                const diagnoses = claim.getElementsByTagName('Diagnosis');
                if (!diagnoses.length) missingFields.push('Diagnosis'); else {
                    let principalCode = null;
                    const codesByType = new Map();
                    Array.from(diagnoses).forEach((diagnosis, index) => {
                        const type = text('Type', diagnosis);
                        const code = text('Code', diagnosis);
                        if (!type) {
                            missingFields.push(`Diagnosis[${index}].Type`);
                        }
                        if (!code) {
                            missingFields.push(`Diagnosis[${index}].Code`);
                        } else {
                            validateDiagnosisCodeValue(code, invalidFields);
                        }
                        if (type === 'Principal') {
                            if (principalCode) invalidFields.push('Principal Diagnosis (multiple found)'); else {
                                principalCode = code;
                            }
                        } else if (code) {
                            if (!codesByType.has(type)) codesByType.set(type, new Set());
                            const set = codesByType.get(type);
                            if (set.has(code)) {
                                invalidFields.push(`Duplicate Diagnosis Code within Type ` + `'${type}': ${code}`);
                            } else {
                                set.add(code);
                            }
                            if (principalCode && code === principalCode) {
                                invalidFields.push(`Diagnosis Code ${code} duplicates Principal.`);
                            }
                        }
                    });
                    if (!principalCode) invalidFields.push('Principal Diagnosis (none found)');
                }
                checkPregnancyDiagnosisTrimesterConsistency(diagnoses, text, invalidFields, pregnancyData);

                if (
                    checkPotentialAgeDiagnosisRules(
                        diagnoses,
                        text,
                        emiratesID,
                        encounter,
                        remarks,
                        pregnancyData
                    )
                ) {
                    isUnknown = true;
                }

                const activities = claim.getElementsByTagName('Activity');
                invalidFields.push(...getDec2026CashOnlyTherapyRemarks(
                    receiverID, payerID,
                    encounter ? text('Start', encounter) : '',
                    encounter ? text('End', encounter) : '',
                    Array.from(activities).map(activity => text('Code', activity))
                ));
                const invalidQuantityCodes = [];
                const excessiveDecimalQuantityCodes = new Set();
                const normalizedReceiverID = String(receiverID || '').trim().toUpperCase();
                const normalizedPayerID = String(payerID || '').trim().toUpperCase();
                const isThiqaClaim = normalizedReceiverID === 'D001' || normalizedPayerID === 'E001';
                const isHaadCashClaim =
                    normalizedReceiverID === 'HAAD' ||
                    ['CASH', 'SELF', 'SELFPAY'].includes(normalizedPayerID.replace(/[^A-Z0-9]/g, ''));
                let requiresOpticalEligibilityCheck = false;
                const specialMedicalCodes = new Set(['17999', '96999', '0232T', 'J3490', '81479', '41899']);
                if (!activities.length) invalidFields.push('Kindly verify activities as there are no codes ' + 'showing in the XML for this claim.');
                Array.from(activities).forEach((activity, index) => {
                    const code = text('Code', activity);
                    const quantity = text('Quantity', activity);
                    const quantityValue = Number.parseFloat(quantity);
                    if (code === '92015' && !isThiqaClaim && !isHaadCashClaim) {
                        requiresOpticalEligibilityCheck = true;
                    }
                    ['Start', 'Type', 'Code', 'Quantity', 'Net', 'Clinician'].forEach(field => invalidIfEmpty(field, activity, `Activity[${index}].`));

                    if (quantity === '0') invalidQuantityCodes.push(code || '(unknown)');

                    // High activity quantities require manual confirmation rather
                    // than making the claim invalid. Default threshold is > 4.
                    // Code 86003 commonly uses higher quantities, so only flag it > 50.
                    // CPT 86235 is acceptable through quantity 10; review only above 10.
                    const quantityReviewThreshold = code === '86003' ? 50 : code === '86235' ? 10 : 4;
                    if (Number.isFinite(quantityValue) && quantityValue > quantityReviewThreshold) {
                        remarks.push(
                            `The quantity for ${code || '(unknown)'} is ${quantity}. Kindly double-check if this is correct.`
                        );
                        isUnknown = true;
                    }
                    const quantityDecimalMatch = /^[-+]?\d+\.(\d+)$/.exec(quantity);
                    if (quantityDecimalMatch && quantityDecimalMatch[1].length > 4) {
                        excessiveDecimalQuantityCodes.add(code || '(unknown)');
                    }
                    Array.from(activity.getElementsByTagName('Observation')).forEach((observation, observationIndex) => {
                        ['Type', 'Code'].forEach(field => invalidIfEmpty(field, observation, `Activity[${index}].` + `Observation[${observationIndex}].`));
                    });
                    validateRequired83036Observation(activity, text, invalidFields);
                    if (code && specialMedicalCodes.has(code)) {
                        Array.from(activity.getElementsByTagName('Observation')).forEach(observation => {
                            const type = text('Type', observation);
                            const observationCode = text('Code', observation);
                            const valueType = text('ValueType', observation);
                            const isMedicalTourismUnplannedFlag = type.trim().toUpperCase() === 'FLAGS' && observationCode.trim().toUpperCase() === 'MEDICALTOURISMUNPLANNED';
                            // MedicalTourismUnplanned is a required claim marker.
                            // It is intentionally a Flags observation and must not be
                            // validated as the free-text activity description.
                            if (isMedicalTourismUnplannedFlag) return;
                            if (type && type.toUpperCase() !== 'TEXT') {
                                invalidFields.push(`Activity ${code} has invalid Observation Type ` + `of \`${type}\` but must be \`Text\`.`);
                            }
                            if (valueType && valueType.toUpperCase() !== 'TEXT') {
                                invalidFields.push(`Activity ${code} has invalid Observation ValueType ` + `of \`${valueType}\` but must be \`Text\`.`);
                            }
                        });
                    }
                });
                if (requiresOpticalEligibilityCheck) { remarks.push('Code 92015 is on a non-Thiqa claim. Please check the eligibility and confirm whether `Optical` is `Covered` before proceeding.'); isUnknown = true; }
                if (invalidQuantityCodes.length) {
                    invalidFields.push(`${invalidQuantityCodes.length === 1 ? 'Activity' : 'Activities'} ` + `${formatNaturalList(invalidQuantityCodes)} ` + `${invalidQuantityCodes.length === 1 ? 'has' : 'have'} ` + `invalid quantity of 0.`);
                }
                excessiveDecimalQuantityCodes.forEach(code => {
                    invalidFields.push(`Quantity of ${code} must have 4 decimal values or less.`);
                });
                if (emiratesID) {
                    const hasMedicalTourismObservation = hasClaimMedicalTourismObservation(activities, text);
                    const mismatch = getSelfpayEidMismatch(emiratesID, hasMedicalTourismObservation);
                    if (mismatch) {
                        invalidFields.push(mismatch);
                        // The specific Selfpay Details error replaces the
                        // generic confirmation remark rather than duplicating it.
                        removeRedundantEidConfirmation(remarks, emiratesID);
                    } else if (!allNinesEID && !residentPlaceholderEID && !medicalTourismEID && hasMedicalTourismObservation) {
                        invalidFields.push('Kindly clarify if patient is Medical Tourism as EID does not reflect this.');
                    }
                }
                checkSpecialActivityDiagnosis(activities, diagnoses, text, invalidFields);
                checkImplantActivityDiagnosis(activities, diagnoses, text, invalidFields);
                checkGTLicenseValidation(activities, text, invalidFields);
                const encounterType = encounter ? text('Type', encounter) : '';
                const isMedicalClaim = claimTypeMode ? claimTypeMode === 'MEDICAL' : String(encounterType).trim() === '3';
                validateConsultationAndSpecialtyRules(activities, text, invalidFields, clinicianSpecialtyMap, {
                    isMedicalClaim,
                    receiverID,
                    claimPayerID: payerID
                });
                if (validateInpatientServiceAndDRGTypes(activities, text, invalidFields, remarks, {
                    isMedicalClaim, encounterType,
                    encounterStart: encounter ? text('Start', encounter) : '',
                    encounterEnd: encounter ? text('End', encounter) : ''
                })) isUnknown = true;
                validateMedicalOrderingConsistency(activities, text, invalidFields, { isMedicalClaim });
                const contract = claim.getElementsByTagName('Contract')[0];
                const packageName = contract ? text('PackageName', contract) : '';
                validateCheckpointClaimRules(diagnoses, activities, text, invalidFields, {
                    isMedicalClaim,
                    receiverID,
                    claimPayerID: payerID,
                    packageName
                });

                // -----------------------------------------------------------------
                // ADOC 2027 FRAMEWORK
                // Only -AD-suffixed Claim IDs are ADOC; the existing effective
                // date of 01-Jan-2027 still governs the framework.
                // The shared module currently enforces only objective v1.4 rules:
                //   * ADOC class codes use Activity Type 11.
                //   * ADOC code shape is Pxx/Cxx/Sxx/Dxx.
                //   * ADOC is limited to Encounter Types 1, 10 and 103.
                //   * Dental and self-pay activities are outside ADOC scope.
                //
                // DOH INPUT STILL REQUIRED TO FINISH SCHEMA ADOC VALIDATION:
                //   1. Final 2027 Claims & Adjudication Rules / production XML spec.
                //   2. Rule defining when an in-scope outpatient claim MUST contain
                //      an ADOC service event (absence cannot yet be safely invalidated).
                //   3. Final primary-care, diagnostic-origin and exclusion handling.
                //   4. Official ADOC class/code crosswalk if DoH publishes one.
                //
                // Until those are received, do not infer an ADOC class from CPT,
                // diagnosis or specialty and do not require ADOC on every 2027 claim.
                // -----------------------------------------------------------------
                if (window.AdocValidationShared) {
                    const adocFindings = window.AdocValidationShared.validateSchemaClaim(claim, {
                        claimTypeMode,
                        payerID
                    });
                    adocFindings.forEach(finding => {
                        const remark = String(finding?.remark || '').trim();
                        if (remark) invalidFields.push(remark);
                    });
                    if (adocFindings.length) {
                        console.log('[SCHEMA][ADOC]', claimID || 'Unknown', adocFindings);
                    }

                    // GP and Family Medicine primary care may not be submitted
                    // as ADOC service events, unless specifically privileged
                    // to perform the service in another specialty.
                    const primaryCareFindings =
                        window.AdocValidationShared.validatePrimaryCareClinicians?.(claim, {
                            claimTypeMode,
                            payerID,
                            clinicianSpecialtyMap,
                            clinicianNameMap,
                            privilegedClinicianLicenses: options.privilegedClinicianLicenses
                        }) || [];
                    for (const entry of primaryCareFindings) {
                        invalidFields.push(entry.remark);
                    }
                }
                for (const adocFinding of adocSubmissionFindings.get(claim) || []) {
                    if (adocFinding.status === 'Invalid') invalidFields.push(adocFinding.remark);
                    else if (adocFinding.status === 'Unknown') {
                        isUnknown = true;
                        remarks.push(adocFinding.remark);
                    }
                }
                if (contract && !packageName) invalidFields.push('Contract.PackageName (null/empty)');
                checkForFalseValues(claim, invalidFields, 'Claim.');
                if (claimHadAmpersand) invalidFields.push(AMPERSAND_REPLACEMENT_ERROR);
                if (claimID && mergeRemarks.has(claimID)) mergeRemarks.get(claimID).forEach(message => invalidFields.push(message));
                if (claimID && checkpointHistoricalRemarks.has(claimID)) checkpointHistoricalRemarks.get(claimID).forEach(message => invalidFields.push(message));
                if (missingFields.length) {
                    remarks.push(`Missing: ${missingFields.join(', ')}`);
                }
                invalidFields.forEach(error => remarks.push(error));
                if (!remarks.length) remarks.push('OK');
                results.push({ ClaimID: claimID || 'Unknown', Valid: !missingFields.length && !invalidFields.length && !isUnknown, Unknown: isUnknown && !missingFields.length && !invalidFields.length, Remark: remarks.map(message => message && !message.endsWith('.') ? `${message}.` : message).join('\n'),
                    ClaimXML: claim.outerHTML, SchemaType: 'claim'
                });
            });
            return results;
        }

        function validatePersonSchema(xmlDocument, originalXMLContent = '') {
            const results = [];
            const persons = xmlDocument.getElementsByTagName('Person');
            Array.from(persons).forEach(person => {
                const missingFields = [];
                const invalidFields = [];
                const remarks = [];
                let isUnknown = false;
                const text = (tagName, parent = person) => safeTextByTag(parent, tagName);
                const invalidIfEmpty = (tagName, parent = person, prefix = '') => {
                    if (!text(tagName, parent)) {
                        invalidFields.push(`${prefix}${tagName} (null/empty)`);
                    }
                };
                const unifiedNumber = text('UnifiedNumber');
                let hadAmpersand = false;
                if (originalXMLContent && unifiedNumber) {
                    const tag = `<UnifiedNumber>${unifiedNumber}</UnifiedNumber>`;
                    const position = originalXMLContent.indexOf(tag);
                    if (position !== - 1) {
                        let start = originalXMLContent.lastIndexOf('<Person>', position);
                        if (start === - 1) start = originalXMLContent.lastIndexOf('<Person ', position);
                        const end = originalXMLContent.indexOf('</Person>', position);
                        if (start !== - 1 && end !== - 1) {
                            const originalPerson = originalXMLContent.substring(start, end + '</Person>'.length);
                            hadAmpersand = /&(?!(amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-fA-F]+;))/.test(originalPerson);
                        }
                    }
                }
                ['UnifiedNumber', 'FirstName', 'FirstNameEn', 'LastNameEn', 'ContactNumber', 'BirthDate', 'Gender', 'Nationality', 'City', 'CountryOfResidence',
                'EmirateOfResidence', 'EmiratesIDNumber'].forEach(field => invalidIfEmpty(field));
                const emiratesID = text('EmiratesIDNumber');
                if (emiratesID) {
                    const parts = emiratesID.split('-');
                    const digits = emiratesID.replace(/-/g, '');
                    const allZeros = /^0+$/.test(digits);
                    const allOnes = /^1+$/.test(digits);
                    const allTwos = /^2+$/.test(digits);
                    const allNines = /^9+$/.test(digits);
                    const placeholder = allZeros || allOnes || allTwos || allNines;
                    if (parts.length !== 4) {
                        invalidFields.push(`EmiratesIDNumber '${emiratesID}' must have ` + `4 parts separated by dashes.`);
                    } else {
                        if (!placeholder && parts[0] !== '784') {
                            invalidFields.push(`EmiratesIDNumber '${emiratesID}' first part ` + `must be 784.`);
                        }
                        if (!/^\d{4}$/.test(parts[1])) {
                            invalidFields.push(`EmiratesIDNumber '${emiratesID}' second part ` + `must be 4 digits.`);
                        }
                        if (!/^\d{7}$/.test(parts[2])) {
                            invalidFields.push(`EmiratesIDNumber '${emiratesID}' third part ` + `must be 7 digits.`);
                        }
                        if (!/^\d$/.test(parts[3])) {
                            invalidFields.push(`EmiratesIDNumber '${emiratesID}' fourth part ` + `must be 1 digit.`);
                        }
                    }
                    if (allZeros) remarks.push('Kindly confirm if the PT is a national resident.'); else if (allOnes) remarks.push('Kindly confirm if the PT is a non-national resident.'); else if (allTwos) {
                        remarks.push('Kindly confirm if the PT is a non-national and non-resident.');
                        isUnknown = true;
                    } else if (allNines) {
                        remarks.push('Kindly confirm if the PT has an unknown status.');
                        isUnknown = true;
                    }
                }
                const member = person.getElementsByTagName('Member')[0];
                const memberID = member ? text('ID', member) : '';
                if (!memberID) invalidFields.push('Member.ID (null/empty)');
                checkForFalseValues(person, invalidFields);
                if (hadAmpersand) invalidFields.push(AMPERSAND_REPLACEMENT_ERROR);
                if (missingFields.length) {
                    remarks.push(`Missing: ${missingFields.join(', ')}`);
                }
                invalidFields.forEach(error => remarks.push(error));
                if (!remarks.length) remarks.push('OK');
                results.push({ ClaimID: memberID || unifiedNumber || 'Unknown', Valid: !missingFields.length && !invalidFields.length, Unknown: isUnknown,
                    Remark: remarks.map(message => message && !message.endsWith('.') ? `${message}.` : message).join('\n'), ClaimXML: person.outerHTML,
                    SchemaType: 'person'
                });
            });
            return results;
        }

        function validateXmlSchema(options = {}) {
            const container = options.container || null;
            const status = getScopedElement(container, '[data-role="schema-status"], #uploadStatus');
            if (status) status.textContent = '';
            const fileInput = getScopedElement(container, '[data-role="schema-xml-file"], #xmlFile');
            let file = options.file || fileInput?.files?.[0] || window.unifiedCheckerFiles?.xml || null;
            if (!file) {
                if (status) status.textContent = 'Please select an XML file first.';
                return buildSchemaMessageElement('Schema Checker failed: Please select an XML file first.');
            }
            return new Promise(resolve => {
                const reader = new FileReader();
                reader.onload = async event => {
                    try {
                        const originalXMLContent = String(event.target?.result || '');
                        const sanitizedXMLContent = originalXMLContent.replace(/&(?!(amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-fA-F]+;))/g, 'and');
                        const parser = new DOMParser();
                        const xmlDocument = parser.parseFromString(sanitizedXMLContent, 'application/xml');
                        const parserError = xmlDocument.getElementsByTagName('parsererror')[0];
                        if (parserError) {
                            const message = `XML Parsing Error: ` + `${parserError.textContent}`;
                            if (status) status.textContent = message;
                            resolve(buildSchemaMessageElement(`Schema Checker failed: ${message}`));
                            return;
                        }
                        let results;
                        let schemaType;
                        if (xmlDocument.documentElement.nodeName === 'Claim.Submission') {
                            schemaType = 'claim';
                            const requiredClinicianLicenses = new Set(Array.from(xmlDocument.getElementsByTagName('Clinician')).map(node => String(node.textContent || '').trim().toUpperCase()).filter(Boolean));
                            const [clinicianSpecialtyMap, pregnancyDiagnosisData] = await Promise.all([loadClinicianSpecialtyMap(requiredClinicianLicenses), loadPregnancyDiagnosisData()]);
                            const claimTypeMode = String(options.claimTypeMode || getSelectedClaimTypeMode() || '').trim().toUpperCase();
                            // Preload the v2.0 mapping data only for ADOC claims
                            // effective from 01-Jan-2027. Read failures never
                            // block existing schema validation or turn reference
                            // guidance into automatic invalid remarks.
                            if (window.AdocV2Reference && window.AdocValidationShared) {
                                const hasEligibleAdoc = Array.from(xmlDocument.getElementsByTagName('Claim')).some(claim => {
                                    const scope = window.AdocValidationShared.getScopeDecision(claim, { claimTypeMode });
                                    return scope.active && scope.applicable;
                                });
                                if (hasEligibleAdoc) {
                                    try {
                                        await window.AdocV2Reference.load();
                                    } catch (error) {
                                        console.warn('[ADOC v2.0] Mapping reference unavailable; standard checks continue.', error);
                                    }
                                }
                            }
                            results = validateClaimSchema(xmlDocument, originalXMLContent, { clinicianSpecialtyMap, pregnancyDiagnosisData, claimTypeMode });
                            results = await applyTariffOccurrenceLimits(xmlDocument, results, { claimTypeMode });
                        } else if (xmlDocument.documentElement.nodeName === 'Person.Register') {
                            schemaType = 'person';
                            results = validatePersonSchema(xmlDocument, originalXMLContent);
                        } else {
                            const message = `Unknown schema: ` + `${xmlDocument.documentElement.nodeName}`;
                            if (status) status.textContent = message;
                            resolve(buildSchemaMessageElement(`Schema Checker failed: ${message}`));
                            return;
                        }
                        const table = renderResults(results, schemaType, { fileName: file.name || '' });
                        const total = results.length;
                        const valid = results.filter(result => result.Valid).length;
                        const percentage = total ? (valid / total * 100).toFixed(1) : '0.0';
                        if (status) {
                            status.textContent = `Valid ` + `${schemaType === 'claim' ? 'claims' : 'persons'}: ` + `${valid} / ${total} (${percentage}%)`;
                        }
                        resolve(table);
                    } catch (error) {
                        console.error('[SCHEMA] Error during validation:', error);
                        if (status) {
                            status.textContent = `Error: ${error.message}`;
                        }
                        resolve(buildSchemaMessageElement(`Schema Checker failed: ${error.message}`));
                    }
                };
                reader.onerror = () => {
                    const message = 'Error reading the XML file.';
                    if (status) status.textContent = message;
                    resolve(buildSchemaMessageElement(`Schema Checker failed: ${message}`));
                };
                reader.readAsText(file);
            });
        }

        // =====================================================================
        // GLOBAL EXPORTS
        // =====================================================================
        window.validateXmlSchema = validateXmlSchema;
        window.showModal = showModal;
        window.hideModal = hideModal;
        window.claimToHtmlTable = claimToHtmlTable;
        window.ensureModal = ensureModal;
        window.exportErrorsToXLSX = exportErrorsToXLSX;
        window.NOT_MERGED_RECEIVER_IDS = Array.from(NOT_MERGED_RECEIVER_IDS);
        window._schemaNotMergedUtils = { CLAIM_NOT_MERGED, parseEncounterDateTime, buildNotMergedRemarksFromContexts };
        window._schemaTestApi = { calculateOperatingRoomServiceUnits, validateInpatientServiceAndDRGTypes, getDec2026CashOnlyTherapyRemarks, validateXmlSchema, validateClaimSchema, validatePersonSchema, renderResults, validateMedicalOrderingConsistency, validateConsultationAndSpecialtyRules, validateCheckpointClaimRules, isExplicitAbortionDiagnosis, is76830AbortionException, hasClaimMedicalTourismObservation, getSelfpayEidMismatch, removeRedundantEidConfirmation,
            applyTariffOccurrenceLimits, loadPregnancyDiagnosisData, checkPregnancyDiagnosisTrimesterConsistency,
            getPossibleBirthYearFromEmiratesID, getPossibleAgeRangeFromBirthYear, checkPotentialAgeDiagnosisRules,
            normalizeDiagnosisCode, validateDiagnosisCodeValue
        };
        console.log('[SCHEMA] checker_schema.js loaded successfully.');
    } catch (error) {
        console.error('[CHECKER-ERROR] Failed to load checker_schema.js:', error);
        console.error(error?.stack || error);
    }
})();
