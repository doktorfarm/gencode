/**
 * GenCode® Clinical Genomic Dashboard & Adaptive Reporting Controller (index.html)
 * - Adapts the glassmorphic 3D pedestal dashboard architecture 100% to GenCode® genomic telemetry
 * - Implements 3-Mode Audience-Adaptive Reporting:
 *     1) Clinical / Professional View
 *     2) Research / Advanced Bioinformatics View
 *     3) Patient-Friendly View
 * - Implements 3-Level Progressive Disclosure (Level 1 Essential -> Level 2 Interpretation -> Level 3 Provenance)
 * - Clearly separates Observed Findings vs. Inferred Interpretations, Pathogenicity vs. Diagnosis, and Uncertainty
 */

import { CASES_DATA, DEFAULT_CASE_ID } from '../data/cases.js?v=202612031742';
import { renderPedigreeSVG } from './pedigree.js?v=202612031742';
import { analyzeClinicalCase, analyzeOfflineGeneralGenetics, ensureIntegrity, completeFromOffline, aiProxyEnabled, aiRemaining, AiProxyError, translateCaseToEnglish, collectUntranslated } from './analyzer.js?v=202612031742';
const AI_CODE_KEY = 'gencode_ai_code_v1';
import { installRoles } from './roles.js?v=202612031742';
import { sanitizeUntrustedCase, escapeHtml } from './sanitize.js?v=202612031742';
import { toEnWhole as toEn, startEnglishPass } from './report-en.js?v=202612031742';
import { renderClinicPlan, resetPubs } from './clinician-panels.js?v=202612031742';
import { initCaseTabs, renderCaseTabs } from './case-tabs.js?v=202612031742';
import { initClinics as initClinicsUI, renderClinics as renderClinicsUI } from './clinics-ui.js?v=202612031742';
import { liveLookup, applyLiveData, ensurePatientCard } from './live-lookup.js?v=202612031742';
import { readCaseFile, redactPersonalData } from './file-intake.js?v=202612031742';
import { requestReview, reviewAvailable, requestRevision, applyRevision, reviseAvailable } from './review.js?v=202612031742';
import { redactImage } from './image-redact.js?v=202612031742';
import { UI_TRANSLATIONS } from './ui-text.js?v=202612031742';
import { telemetryDefaults as telemetryDefaultsFn, renderDashboardTelemetry as renderDashboardTelemetryFn } from './overview.js?v=202612031742';
import { renderEvidenceSummary as renderEvidenceSummaryFn } from './evidence-card.js?v=202612031742';

const LANG_STORAGE_KEY = 'gencode_lang_v1';
// release tag of this app build (the ?v= of app.js) — written into each case's "metryczka"
const APP_VERSION = (() => { try { return new URL(import.meta.url).searchParams.get('v') || 'dev'; } catch (e) { return 'dev'; } })();
const SESSION_STORAGE_KEY = 'gencode_session_v1';
const ACTIVE_CASE_STORAGE_KEY = 'gencode_active_case_v1';


class ClinicalGeneticsWorkspace {
  constructor() {
    this.lang = 'pl';
    this.activeCase = null;
    this.audienceMode = 'clinical'; // 'clinical' | 'research' | 'patient'
    // on a phone the report starts with Level 1 only (Level 2 one tap away) — the full page was ~15 000 px long
    this.level2Expanded = !(typeof window !== 'undefined' && window.matchMedia?.('(max-width: 700px)').matches);
    this.level3Expanded = false;
    this.selectedMemberId = null;
    this.pedigreeMode = 'color';
    this.simScenario = 'germline_paternal';
    this.activeTableFilter = 'all';
    this.uploadedImageBase64 = null;
    this.uploadedImageMimeType = null;

    this.init();
  }

  init() {
    try {
      const savedLang = localStorage.getItem(LANG_STORAGE_KEY);
      if (savedLang === 'pl' || savedLang === 'en') {
        this.lang = savedLang;
      }
      const savedSession = localStorage.getItem(SESSION_STORAGE_KEY);
      if (savedSession) {
        const parsed = JSON.parse(savedSession);
        if (['clinical', 'research', 'patient'].includes(parsed.role)) {
          this.audienceMode = parsed.role;
        }
      }
    } catch (e) {
      // ignore
    }

    document.documentElement.lang = this.lang;
    document.getElementById('lang-pl')?.classList.toggle('active', this.lang === 'pl');
    document.getElementById('lang-en')?.classList.toggle('active', this.lang === 'en');

    this.bindEvents();

    const params = new URLSearchParams(window.location.search);
    const paramCaseId = params.get('case');
    const paramMode = params.get('mode') || params.get('view');
    const action = params.get('action');

    if (paramMode === 'pro' || paramMode === 'clinical') {
      this.audienceMode = 'clinical';
    } else if (paramMode === 'research') {
      this.audienceMode = 'research';
    } else if (paramMode === 'patient') {
      this.audienceMode = 'patient';
    }

    let initialCaseId = DEFAULT_CASE_ID;
    if (paramCaseId && CASES_DATA[paramCaseId]) {
      initialCaseId = paramCaseId;
    } else {
      try {
        const savedCaseId = sessionStorage.getItem(ACTIVE_CASE_STORAGE_KEY);
        if (savedCaseId && CASES_DATA[savedCaseId]) {
          initialCaseId = savedCaseId;
        }
      } catch (e) {
        // ignore
      }
    }

    this.applyTranslations();
    // English mode: fixed Polish phrases from the app rules are translated wherever they appear (also later renders)
    this._enPass = startEnglishPass(() => this.lang === 'en');
    this.initClinics();
    // Role entry (?role=clinician | ?role=patient): no demo case is preloaded
    if (installRoles(this, { CASES_DATA })) {
      this.setAudienceMode(this.audienceMode, false);
      document.documentElement.classList.remove('gc-booting');
      return;
    }
    this.loadCase(CASES_DATA[initialCaseId], false);
    this.setAudienceMode(this.audienceMode, false);

    if (action === 'new') {
      this.openCaseModal();
    }
  }

  bindEvents() {
    document.getElementById('lang-pl')?.addEventListener('click', () => this.setLanguage('pl'));
    document.getElementById('lang-en')?.addEventListener('click', () => this.setLanguage('en'));

    const openModalBtns = [
      document.getElementById('btn-open-case-modal'),
      document.getElementById('btn-change-case')
    ];
    openModalBtns.forEach((btn) => {
      btn?.addEventListener('click', (e) => {
        e.preventDefault();
        this.openCaseModal();
      });
    });

    document.getElementById('btn-close-case-modal')?.addEventListener('click', () => this.closeCaseModal());
    document.getElementById('btn-cancel-case-modal')?.addEventListener('click', () => this.closeCaseModal());

    // Case Switcher Chips & Template Buttons
    document.querySelectorAll('[data-load-case]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const caseId = btn.getAttribute('data-load-case');
        if (CASES_DATA[caseId]) {
          this.closeCaseModal();
          this.loadCase(CASES_DATA[caseId], true);
        }
      });
    });

    // Image upload preview in Add Case Modal
    const imgInput = document.getElementById('case-image-input');
    imgInput?.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      e.target.value = ''; // allow choosing the same file again
      if (file) this.handleCaseFile(file);
    });
    // drag & drop a file onto the drop zone
    const dz = document.querySelector('label.upload-dropzone[for="case-image-input"]');
    if (dz) {
      ['dragenter', 'dragover'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('is-drag'); }));
      ['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, () => dz.classList.remove('is-drag')));
      dz.addEventListener('drop', (e) => {
        e.preventDefault();
        const file = e.dataTransfer?.files?.[0];
        if (file) this.handleCaseFile(file);
      });
    }

    document.getElementById('ai-code-input')?.addEventListener('change', () => this.refreshAiBox());
    document.getElementById('ai-code-input')?.addEventListener('input', (e) => { if (!e.target.value.trim()) this.refreshAiBox(); });
    // AI (paid, daily limit) runs only when ticked for this case; the saved code is offered, never used silently
    document.getElementById('ai-use')?.addEventListener('change', (e) => {
      const input = document.getElementById('ai-code-input');
      if (e.target.checked && input && !input.value) { try { input.value = localStorage.getItem(AI_CODE_KEY) || ''; } catch (err) { /* storage blocked */ } }
      if (!e.target.checked && input) input.value = '';
      this.refreshAiBox();
      if (e.target.checked && input && !input.value) input.focus();
    });
    // the review-and-correct step: the doctor's choice is remembered (on by default)
    const rev = document.getElementById('ai-revise');
    if (rev) {
      try { rev.checked = localStorage.getItem('gencode_ai_revise_v1') !== '0'; } catch (e) { /* storage blocked */ }
      rev.addEventListener('change', () => { try { localStorage.setItem('gencode_ai_revise_v1', rev.checked ? '1' : '0'); } catch (e) { /* storage blocked */ } });
    }
    document.getElementById('custom-case-textarea')?.addEventListener('input', () => {
      if (this.uploadedImageBase64) this.resetCaseFileState();
      const rev = document.getElementById('case-review');
      if (rev && !rev.hidden) this.renderCaseReview();
    });
    document.getElementById('btn-run-case-analysis')?.addEventListener('click', () => {
      this.handleAnalyzeCustomCase();
    });

    // 3-Mode Audience Tabs (Clinical, Research, Patient)
    document.getElementById('tab-clinical-view')?.addEventListener('click', () => {
      this.setAudienceMode('clinical', true);
    });
    document.getElementById('tab-research-view')?.addEventListener('click', () => {
      this.setAudienceMode('research', true);
    });
    document.getElementById('tab-patient-view')?.addEventListener('click', () => {
      this.setAudienceMode('patient', true);
    });

    // Progressive Disclosure Toggles (Level 2 & Level 3)
    document.getElementById('btn-toggle-level2')?.addEventListener('click', () => {
      this.setLevel2Expanded(!this.level2Expanded);
    });
    document.getElementById('btn-toggle-level3')?.addEventListener('click', () => {
      this.setLevel3Expanded(!this.level3Expanded);
      if (this.level3Expanded) {
        document.getElementById('level3-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });

    document.getElementById('btn-print-report')?.addEventListener('click', () => {
      window.print();
    });

    document.getElementById('btn-toggle-pcard')?.addEventListener('click', () => {
      this.setPatientCardExpanded(!this.pcardExpanded);
    });

    // Print only the patient information sheet
    document.getElementById('btn-print-pcard')?.addEventListener('click', () => {
      this.setPatientCardExpanded(true);
      document.body.classList.add('gc-print-pcard');
      const done = () => {
        document.body.classList.remove('gc-print-pcard');
        window.removeEventListener('afterprint', done);
      };
      window.addEventListener('afterprint', done);
      window.print();
      setTimeout(done, 1500);
    });

    // Pedigree Color vs Classic B&W Mode
    document.getElementById('ped-mode-color')?.addEventListener('click', () => {
      this.pedigreeMode = 'color';
      document.getElementById('ped-mode-color')?.classList.add('active');
      document.getElementById('ped-mode-bw')?.classList.remove('active');
      this.renderPedigree();
    });
    document.getElementById('ped-mode-bw')?.addEventListener('click', () => {
      this.pedigreeMode = 'bw';
      document.getElementById('ped-mode-bw')?.classList.add('active');
      document.getElementById('ped-mode-color')?.classList.remove('active');
      this.renderPedigree();
    });

    // Export SVG
    document.getElementById('btn-export-svg')?.addEventListener('click', () => {
      const svgEl = document.getElementById('pedigree-svg');
      if (!svgEl) return;
      const serializer = new XMLSerializer();
      const svgMarkup = serializer.serializeToString(svgEl);
      const blob = new Blob([svgMarkup], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `gencode_rodowod_${this.activeCase?.id || 'kliniczny'}.svg`;
      a.click();
      URL.revokeObjectURL(url);
    });

    // Simulator Scenario Switch
    document.getElementById('sim-btn-germline')?.addEventListener('click', () => {
      this.simScenario = 'germline_paternal';
      document.getElementById('sim-btn-germline')?.classList.add('active');
      document.getElementById('sim-btn-somatic')?.classList.remove('active');
      this.renderPedigree();
      this.renderSimulator();
    });
    document.getElementById('sim-btn-somatic')?.addEventListener('click', () => {
      this.simScenario = 'somatic';
      document.getElementById('sim-btn-somatic')?.classList.add('active');
      document.getElementById('sim-btn-germline')?.classList.remove('active');
      this.renderPedigree();
      this.renderSimulator();
    });

    // Diagnostic Table Filters
    document.querySelectorAll('.filter-pill').forEach((pill) => {
      pill.addEventListener('click', () => {
        document.querySelectorAll('.filter-pill').forEach((p) => p.classList.remove('active'));
        pill.classList.add('active');
        this.activeTableFilter = pill.getAttribute('data-filter') || 'all';
        this.renderDiagnosticTable();
      });
    });

    // =====================================================================
    // GENCODE GLASS MONITOR INTERACTIVE CONTROLS
    // =====================================================================
    document.querySelectorAll('.mydna-hotspot').forEach((hs) => {
      hs.addEventListener('click', () => {
        document.querySelectorAll('.mydna-hotspot').forEach((h) => h.classList.remove('active'));
        hs.classList.add('active');
        const title = hs.getAttribute('data-hotspot-title') || '';
        const sub = hs.getAttribute('data-hotspot-sub') || '';
        const locus = hs.getAttribute('data-hotspot-locus') || '';
        const titleEl = document.getElementById('anatomy-card-title');
        const subEl = document.getElementById('anatomy-card-sub');
        const locusEl = document.getElementById('anatomy-card-locus');
        if (titleEl) titleEl.textContent = title;
        if (subEl) subEl.textContent = sub;
        if (locusEl) locusEl.textContent = locus;
      });
    });

    const setRailActive = (btnId, moduleLabel) => {
      document.querySelectorAll('.mydna-rail-btn').forEach((b) => b.classList.remove('active'));
      document.getElementById(btnId)?.classList.add('active');
      const bcMod = document.getElementById('bc-module-name');
      if (bcMod && moduleLabel) bcMod.textContent = moduleLabel;
    };

    document.getElementById('rail-btn-dashboard')?.addEventListener('click', () => {
      setRailActive(
        'rail-btn-dashboard',
        this.lang === 'pl' ? 'Przegląd i Próbki' : 'Overview & Samples'
      );
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });

    document.getElementById('rail-btn-pedigree')?.addEventListener('click', () => {
      setRailActive(
        'rail-btn-pedigree',
        this.lang === 'pl' ? 'Wizualizacja Rodowodu I–IV' : 'Pedigree Visualization I–IV'
      );
      document.getElementById('pedigree-anchor')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });

    document.getElementById('rail-btn-patient')?.addEventListener('click', () => {
      setRailActive(
        'rail-btn-patient',
        this.lang === 'pl' ? 'Raporty Adaptacyjne' : 'Adaptive Reports'
      );
      document.getElementById('results-workspace')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });

    document.getElementById('rail-btn-doctor')?.addEventListener('click', () => {
      setRailActive(
        'rail-btn-doctor',
        this.lang === 'pl' ? 'Interpretacja i Kaskada' : 'Interpretation & Cascade'
      );
      this.setLevel2Expanded(true);
      document.getElementById('level2-disclosure-bar')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });

    document.getElementById('rail-btn-add')?.addEventListener('click', () => {
      setRailActive(
        'rail-btn-add',
        this.lang === 'pl' ? 'Rejestracja Przypadku' : 'Case Intake'
      );
      this.openCaseModal();
    });

    // Quick switch button in topbar
    document.getElementById('btn-trigger-case-switch')?.addEventListener('click', () => {
      const ids = Object.keys(CASES_DATA);
      const nextId = ids[(ids.indexOf(this.activeCase?.id) + 1) % ids.length];
      this.loadCase(CASES_DATA[nextId], false);
    });

    // Action Banner CTA -> scroll smoothly to Report & Pedigree
    document.getElementById('btn-relax-action')?.addEventListener('click', () => {
      document.getElementById('results-workspace')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });

    // Search Input in GenCode Topbar (search gene, HGVS, or pedigree member ID/name)
    const searchInput = document.getElementById('mydna-search-input');
    searchInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        const q = searchInput.value.trim().toLowerCase();
        if (!q) return;

        // Check if query matches a pedigree member in active case
        const matchedMember = this.activeCase?.pedigreeMembers?.find(
          (m) =>
            m.id.toLowerCase() === q ||
            (m.label && m.label.toLowerCase() === q) ||
            m.name?.pl?.toLowerCase().includes(q) ||
            m.name?.en?.toLowerCase().includes(q)
        );
        if (matchedMember) {
          this.selectPedigreeMember(matchedMember.id);
          document.getElementById('pedigree-anchor')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          return;
        }

        if (q.includes('nf1') || q.includes('neurofib') || q.includes('3525') || q.includes('rasop')) {
          this.loadCase(CASES_DATA.nf1, false);
        } else {
          this.openCaseModal();
          const customTxt = document.getElementById('custom-case-textarea');
          if (customTxt) customTxt.value = searchInput.value;
        }
      }
    });

    // Top 3 Telemetry Cards Click -> jump to relevant report level
    document.getElementById('vital-card-temp')?.addEventListener('click', () => {
      this.setLevel3Expanded(true);
      document.getElementById('level3-disclosure-bar')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    document.getElementById('vital-card-hr')?.addEventListener('click', () => {
      document.getElementById('integrity-grid')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    document.getElementById('vital-card-glucose')?.addEventListener('click', () => {
      this.setLevel2Expanded(true);
      document.getElementById('simulator-anchor')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });

    this.initScrollSystem();
    initCaseTabs(this);
  }

  setAudienceMode(mode, scrollToWorkspace = false) {
    this.audienceMode = mode;

    const tabs = {
      clinical: document.getElementById('tab-clinical-view'),
      research: document.getElementById('tab-research-view'),
      patient: document.getElementById('tab-patient-view')
    };

    Object.entries(tabs).forEach(([k, btn]) => {
      const isAct = k === mode;
      btn?.classList.toggle('active', isAct);
      btn?.setAttribute('aria-selected', isAct ? 'true' : 'false');
    });

    const modeIndicator = document.getElementById('level1-mode-indicator');
    const modeLabels = {
      clinical: {
        pl: 'Tryb aktywny: Widok Kliniczny (Lekarz) — Poziom 1 + Poziom 2',
        en: 'Active Mode: Clinical View (MD) — Level 1 + Level 2'
      },
      research: {
        pl: 'Tryb aktywny: Widok Badawczy (NGS / 3D) — Poziom 1 + Poziom 2 + Poziom 3',
        en: 'Active Mode: Research View (NGS / 3D) — Level 1 + Level 2 + Level 3'
      },
      patient: {
        pl: 'Tryb aktywny: Widok dla Pacjenta — Poziom 1 (Język przystępny)',
        en: 'Active Mode: Patient-Friendly View — Level 1 (Plain Language)'
      }
    };
    if (modeIndicator) {
      modeIndicator.textContent = modeLabels[mode]?.[this.lang] || '';
    }

    document.body.dataset.audience = mode;
    if (this.activeCase?.patientCard) this.setPatientCardExpanded(mode === 'patient');
    const patientSection = document.getElementById('patient-report-section');
    if (mode === 'patient') {
      patientSection?.classList.add('patient-mode-highlighted');
      this.setLevel2Expanded(false);
      this.setLevel3Expanded(false);
    } else if (mode === 'clinical') {
      patientSection?.classList.remove('patient-mode-highlighted');
      // phones: Level 2 stays one tap away unless the doctor chose it (switching the clinical view on explicitly)
      this.setLevel2Expanded(scrollToWorkspace || !window.matchMedia?.('(max-width: 700px)').matches);
      this.setLevel3Expanded(false);
    } else if (mode === 'research') {
      patientSection?.classList.remove('patient-mode-highlighted');
      this.setLevel2Expanded(true);
      this.setLevel3Expanded(true);
    }

    if (this.activeCase) renderCaseTabs(this);
    if (scrollToWorkspace) {
      document.getElementById('results-workspace')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  setLevel2Expanded(expanded) {
    this.level2Expanded = expanded;
    const sec = document.getElementById('level2-section');
    const btn = document.getElementById('btn-toggle-level2');
    const lbl = document.getElementById('btn-toggle-level2-label');
    const ico = document.getElementById('btn-toggle-level2-icon');

    sec?.classList.toggle('hidden', !expanded);
    btn?.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    if (lbl) {
      lbl.textContent =
        this.lang === 'pl'
          ? expanded
            ? 'Zwiń Poziom 2 (Interpretacja i Kaskada)'
            : 'Rozwiń Poziom 2 (Interpretacja i Kaskada)'
          : expanded
          ? 'Collapse Level 2 (Interpretation & Cascade)'
          : 'Expand Level 2 (Interpretation & Cascade)';
    }
    if (ico) ico.textContent = expanded ? '↑' : '↓';
  }

  setLevel3Expanded(expanded) {
    this.level3Expanded = expanded;
    const sec = document.getElementById('level3-section');
    const btn = document.getElementById('btn-toggle-level3');
    const lbl = document.getElementById('btn-toggle-level3-label');
    const ico = document.getElementById('btn-toggle-level3-icon');

    sec?.classList.toggle('hidden', !expanded);
    btn?.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    if (lbl) {
      lbl.textContent =
        this.lang === 'pl'
          ? expanded
            ? 'Zwiń Poziom 3 (Dowody Źródłowe i 3D)'
            : 'Rozwiń Poziom 3 (Dowody Źródłowe i 3D)'
          : expanded
          ? 'Collapse Level 3 (Evidence & 3D)'
          : 'Expand Level 3 (Evidence & 3D)';
    }
    if (ico) ico.textContent = expanded ? '↑' : '↓';
  }

  /** Forget any staged file/photo so it can never travel with another patient's case. */
  resetCaseFileState() {
    this.pendingOcrText = '';
    this.uploadedImageBase64 = null;
    this.uploadedImageMimeType = null;
    const preview = document.getElementById('case-image-preview');
    if (preview) {
      if (preview.src && preview.src.startsWith('blob:')) URL.revokeObjectURL(preview.src);
      preview.removeAttribute('src');
      preview.classList.add('hidden');
    }
    const info = document.getElementById('case-file-info');
    if (info) info.textContent = '';
    const rev = document.getElementById('case-review');
    if (rev) { rev.hidden = true; rev.innerHTML = ''; }
    const err = document.getElementById('gc-case-error');
    if (err) err.hidden = true;
    const label = document.getElementById('btn-run-case-label');
    if (label) label.textContent = this.lang === 'pl' ? 'Uruchom analizę i wygeneruj raport' : 'Run analysis & generate report';
  }

  openCaseModal() {
    this.resetCaseFileState();
    const ta = document.getElementById('custom-case-textarea');
    if (ta) ta.value = '';
    // every new case starts without AI
    const use = document.getElementById('ai-use');
    if (use) use.checked = false;
    const ci = document.getElementById('ai-code-input');
    if (ci) ci.value = '';
    document.getElementById('case-modal')?.classList.remove('hidden');
    this.refreshAiBox();
  }

  // Permanent AI engine (proxy with access code) — shows the field and today's remaining analyses
  async refreshAiBox() {
    const box = document.getElementById('gc-ai-box');
    const input = document.getElementById('ai-code-input');
    const status = document.getElementById('ai-code-status');
    if (!box || !input || !status) return;
    box.hidden = !aiProxyEnabled();
    if (box.hidden) return;
    const dict = UI_TRANSLATIONS[this.lang];
    const useAi = document.getElementById('ai-use')?.checked ?? true;
    const wrap = document.getElementById('ai-code-wrap');
    if (wrap) wrap.hidden = !useAi;
    const rw = document.getElementById('ai-revise-wrap');
    if (rw) { rw.hidden = true; if (useAi) reviseAvailable().then((ok) => { rw.hidden = !ok; }).catch(() => {}); }
    if (!useAi) { status.textContent = dict.ai_off_hint; status.classList.remove('is-warn'); return; }
    const code = input.value.trim();
    if (!code) { status.textContent = dict.ai_code_hint; status.classList.remove('is-warn'); return; }
    const info = await aiRemaining(code);
    if (info?.model) this._aiModel = info.model;
    if (!info) { status.textContent = dict.ai_code_hint; return; }
    if (info.error === 'bad_code') { status.textContent = dict.ai_err_bad_code; status.classList.add('is-warn'); return; }
    status.classList.toggle('is-warn', info.remaining <= 0);
    status.textContent = (info.remaining > 0 ? dict.ai_remaining : dict.ai_err_limit)
      .replace('{n}', info.remaining).replace('{m}', info.limit);
  }

  aiErrorMessage(err) {
    const dict = UI_TRANSLATIONS[this.lang];
    const map = { bad_code: dict.ai_err_bad_code, limit: dict.ai_err_limit, network: dict.ai_err_network, image: dict.ai_err_image, busy: dict.ai_err_busy, bad_output: dict.ai_err_bad_output, truncated: dict.ai_err_bad_output, empty_output: dict.ai_err_bad_output, too_large: dict.ai_err_upstream };
    return (map[err.code] || dict.ai_err_upstream).replace('{n}', 0).replace('{m}', err.limit ?? '');
  }

  closeCaseModal() {
    document.getElementById('case-modal')?.classList.add('hidden');
    this.resetCaseFileState();
  }

  async handleAnalyzeCustomCase() {
    const textarea = document.getElementById('custom-case-textarea');
    const codeInput = document.getElementById('ai-code-input');
    const runBtnLabel = document.getElementById('btn-run-case-label');

    // pasted text gets the same personal-data removal as an uploaded file, before it is stored or sent anywhere
    const red = redactPersonalData(textarea?.value?.trim() || '');
    const rawText = red.text;
    if (red.removed && textarea) textarea.value = rawText;
    const useAi = document.getElementById('ai-use')?.checked ?? true;
    const accessCode = aiProxyEnabled() && useAi ? (codeInput?.value?.trim() || '') : '';

    const errEl = document.getElementById('gc-case-error');
    if (errEl) errEl.hidden = true;
    if (!rawText && !this.uploadedImageBase64) {
      if (this.role) {
        this.showCaseError?.(this.rolesText?.().needText);
        return;
      }
      this.closeCaseModal();
      this.loadCase(CASES_DATA[DEFAULT_CASE_ID], true);
      return;
    }

    if (!rawText && this.uploadedImageBase64 && !accessCode) {
      const el = document.getElementById('gc-case-error');
      if (el) {
        el.textContent = this.lang === 'pl'
          ? 'To jest zdjęcie lub skan — bez kodu AI nie da się go odczytać. Wgraj wynik jako PDF z laboratorium (z tekstem), wklej tekst albo zaznacz „Użyj analizy AI” i wpisz kod.'
          : 'This is a photo or scan — it cannot be read without an AI code. Upload the lab PDF (with text), paste the text, or enter an AI code.';
        el.hidden = false;
      }
      if (runBtnLabel) runBtnLabel.textContent = this.lang === 'pl' ? 'Uruchom analizę i wygeneruj raport' : 'Run analysis & generate report';
      return;
    }

    if (runBtnLabel) {
      runBtnLabel.textContent = accessCode
        ? (this.lang === 'pl' ? 'Analiza AI w toku… (do 2–3 min)' : 'AI analysis running… (up to 2–3 min)')
        : (this.lang === 'pl' ? 'Analizowanie przypadku...' : 'Analyzing case...');
    }

    try {
      const sourceText = rawText || this.pendingOcrText || '';
      let analyzedCase;
      let aiFallback = null;
      try {
        analyzedCase = await analyzeClinicalCase({
          text: rawText,
          imageBase64: this.uploadedImageBase64,
          imageMimeType: this.uploadedImageMimeType,
          accessCode,
          lang: this.lang
        });
      } catch (aiErr) {
        // AI failed for a reason that is not the user's (bad answer, overload, network, daily limit):
        // when there is text, still give a report — local rules + the live database check.
        const recoverable = aiErr instanceof AiProxyError && ['upstream', 'no_credits', 'bad_output', 'truncated', 'empty_output', 'blocked', 'busy', 'network', 'limit', 'overloaded', 'timeout'].includes(aiErr.code);
        if (!recoverable || !sourceText.trim()) throw aiErr;
        console.warn('GenCode AI failed, falling back to local analysis:', aiErr.code);
        aiFallback = aiErr.code;
        analyzedCase = analyzeOfflineGeneralGenetics({ text: sourceText, lang: this.lang });
      }
      // nothing genetic found in the text: say so instead of building a report around "Gene / Locus"
      if (analyzedCase.variant?.gene === 'Gen / Locus' && /nieodczytany/.test(analyzedCase.variant?.hgvs_c || '')) {
        const el = document.getElementById('gc-case-error');
        if (el) {
          el.textContent = this.lang === 'pl'
            ? 'Nie znaleziono w tekście nazwy genu ani zapisu zmiany (np. BRCA1 c.68_69del albo chr12:21007962-21392730). Sprawdź, czy wklejony jest cały wynik — raport nie został utworzony.'
            : 'No gene name or variant notation was found in the text (e.g. BRCA1 c.68_69del or chr12:21007962-21392730). Check that the whole result was pasted — no report was created.';
          el.hidden = false;
        }
        return;
      }
      if (accessCode && !aiFallback) { try { localStorage.setItem(AI_CODE_KEY, accessCode); } catch (e) { /* storage blocked */ } }
      // keep the result text with the case (the live database check reads coordinates / c. notation from it);
      // for a photo sent to the AI this is the locally OCR-ed, already redacted text
      analyzedCase.analysisSource = accessCode && !aiFallback ? 'ai' : 'offline';
      // report "metryczka": who wrote what, with which version — makes "once right, once wrong" traceable
      analyzedCase.meta = {
        appVersion: APP_VERSION,
        createdAt: new Date().toISOString().slice(0, 16).replace('T', ' '),
        path: aiFallback ? 'ai-fallback' : accessCode ? 'ai' : 'offline',
        aiFallback: aiFallback || null,
        aiModel: accessCode && !aiFallback ? this._aiModel || null : null,
        aiTruncated: !!analyzedCase.aiTruncated,
        aiIncomplete: Array.isArray(analyzedCase.aiIncomplete) ? analyzedCase.aiIncomplete : [],
        input: this.pendingOcrText && !rawText ? 'photo-ocr' : rawText ? 'text' : 'image'
      };
      if (aiFallback) {
        analyzedCase.aiFallback = aiFallback;
        const ip = (analyzedCase.integrityAndProvenance ||= {});
        const prev = ip.uncertaintyNote || {};
        const plN = aiFallback === 'no_credits' ? 'Konto Gemini nie ma środków (doładuj w Google AI Studio) — raport przygotowały reguły aplikacji i sprawdzenie baz na żywo, bez opisu AI.' : `Silnik AI nie odpowiedział poprawnie (${aiFallback}) — raport przygotowały reguły aplikacji i sprawdzenie baz na żywo, bez opisu AI.`;
        const enN = aiFallback === 'no_credits' ? 'The Gemini account has no credits (top up in Google AI Studio) — this report was prepared by the app\'s rules and the live database check, without the AI write-up.' : `The AI engine did not answer correctly (${aiFallback}) — this report was prepared by the app's rules and the live database check, without the AI write-up.`;
        ip.uncertaintyNote = { pl: `${plN} ${prev.pl || ''}`.trim(), en: `${enN} ${prev.en || ''}`.trim() };
      }
      if (sourceText && !analyzedCase.rawText?.pl) analyzedCase.rawText = { pl: sourceText, en: sourceText };
      await this.runLiveLookup(analyzedCase, runBtnLabel);
      // review + correction by Claude Opus 5.5 before the report is shown (opt-in box in the AI section, paid per use)
      if (analyzedCase.analysisSource === 'ai' && document.getElementById('ai-revise')?.checked && !document.getElementById('ai-revise-wrap')?.hidden) {
        if (runBtnLabel) runBtnLabel.textContent = this.lang === 'pl' ? 'Recenzja i korekta raportu (Claude Opus 5.5)… do 2 min' : 'Reviewing and correcting the report (Claude Opus 5.5)… up to 2 min';
        const rv = await requestRevision(analyzedCase);
        if (rv.ok) applyRevision(analyzedCase, rv);
        else analyzedCase.revision = { error: rv.error, at: new Date().toISOString().slice(0, 16).replace('T', ' ') };
      }
      // the three-reviewer panel is paid per use — it runs only from its button in the evidence card
      this.closeCaseModal();
      this.uploadedImageBase64 = null;
      this.uploadedImageMimeType = null;
      if (textarea) textarea.value = '';
      const fi = document.getElementById('case-file-info');
      if (fi) fi.textContent = '';
      document.getElementById('case-image-preview')?.classList.add('hidden');
      if (this.onCaseAnalyzed) this.onCaseAnalyzed(analyzedCase);
      else this.loadCase(sanitizeUntrustedCase(analyzedCase), true);
    } catch (err) {
      console.error('Case analysis fallback:', err);
      if (err instanceof AiProxyError) {
        const el = document.getElementById('gc-case-error');
        if (el) { el.textContent = this.aiErrorMessage(err); el.hidden = false; }
        if (err.code === 'bad_code') { try { localStorage.removeItem(AI_CODE_KEY); } catch (e) { /* storage blocked */ } }
        this.refreshAiBox();
        return;
      }
      if (this.role) {
        this.showCaseError?.();
        return;
      }
      // never show someone else's (demo) report in place of a failed analysis
      const el = document.getElementById('gc-case-error');
      if (el) {
        el.textContent = this.lang === 'pl' ? 'Nie udało się przygotować raportu. Spróbuj ponownie albo wklej tekst wyniku.' : 'The report could not be prepared. Try again or paste the result text.';
        el.hidden = false;
      }
    } finally {
      if (runBtnLabel) {
        runBtnLabel.textContent =
          this.lang === 'pl'
            ? 'Uruchom analizę i wygeneruj raport'
            : 'Run analysis & generate report';
      }
    }
  }

  /** A result file was chosen: read it in the browser, strip personal data, run the analysis at once. */
  async handleCaseFile(file) {
    const L = this.lang === 'pl';
    const label = document.getElementById('btn-run-case-label');
    const errEl = document.getElementById('gc-case-error');
    const info = document.getElementById('case-file-info');
    const preview = document.getElementById('case-image-preview');
    const textarea = document.getElementById('custom-case-textarea');
    this.resetCaseFileState();
    if (info) info.textContent = `${L ? 'Odczytywanie pliku' : 'Reading file'}: ${file.name}…`;
    let res;
    try {
      res = await readCaseFile(file, (step) => { if (info) info.textContent = `${L ? 'Odczytywanie PDF' : 'Reading PDF'}: ${step}…`; });
    } catch (e) {
      const msg = {
        too_large: L ? 'Plik jest za duży (limit 25 MB).' : 'File is too large (25 MB limit).',
        word: L ? 'Pliki Word nie są obsługiwane — zapisz wynik jako PDF i wgraj ponownie.' : 'Word files are not supported — save the result as PDF and upload again.',
        unsupported: L ? 'Nieobsługiwany typ pliku. Wgraj PDF, zdjęcie (JPG/PNG) albo plik tekstowy.' : 'Unsupported file type. Upload a PDF, an image (JPG/PNG) or a text file.'
      }[e.message] || (L ? 'Nie udało się odczytać pliku.' : 'Could not read the file.');
      if (errEl) { errEl.textContent = msg; errEl.hidden = false; }
      if (info) info.textContent = '';
      console.error('file intake', e);
      return;
    }
    if (res.kind === 'text') {
      const { text, removed } = redactPersonalData(res.text);
      if (textarea) textarea.value = text;
      if (info) {
        info.textContent = `${file.name}: ${L ? 'odczytano tekst' : 'text read'}${res.pages ? ` (${res.pages} ${L ? 'str.' : 'p.'})` : ''}${
          removed ? (L ? ` • usunięto dane osobowe: ${removed}` : ` • personal data removed: ${removed}`) : ''
        }`;
      }
    } else {
      // Photo / scan: OCR locally and black out PESEL + personal-data lines before anything is sent anywhere
      if (textarea) textarea.value = '';
      const kind = res.source === 'pdf-scan' ? (L ? 'skan PDF' : 'scanned PDF') : (L ? 'zdjęcie' : 'photo');
      let red;
      try {
        red = await redactImage(res, (status, p) => {
          if (info) info.textContent = `${file.name} (${kind}): ${L ? 'szukanie PESEL i danych osobowych na obrazie' : 'finding PESEL and personal data'}… ${Math.round((p || 0) * 100)}%`;
        });
      } catch (e) {
        console.error('image redaction', e);
        if (errEl) {
          errEl.textContent = L
            ? 'Nie udało się automatycznie zamalować danych osobowych na obrazie — analiza wstrzymana. Wgraj PDF albo wklej tekst.'
            : 'Could not black out personal data on the image — analysis stopped. Upload a PDF or paste the text.';
          errEl.hidden = false;
        }
        if (info) info.textContent = '';
        return;
      }
      if (preview) { preview.src = red.previewUrl; preview.classList.remove('hidden'); }
      const code = (document.getElementById('ai-use')?.checked ?? true) ? (document.getElementById('ai-code-input')?.value || '').trim() : '';
      const n = red.covered;
      const plPlural = n === 1 ? 'miejsce' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'miejsca' : 'miejsc';
      const covered = L ? `zamalowano ${n} ${plPlural}` : `${n} area(s) blacked out`;
      const readable = red.text && red.text.replace(/\s/g, '').length >= 40;

      if (readable) {
        // TRANSCRIBE → CHECK → ANALYSE: show the OCR text for correction; the photo itself never leaves the browser
        if (textarea) textarea.value = red.text;
        this.renderCaseReview();
        if (info) {
          info.textContent = L
            ? `${file.name}: przepisano tekst ze zdjęcia (pewność OCR ${red.confidence}%) • ${covered}. Sprawdź tekst poniżej, popraw pomyłki i kliknij „Sprawdziłem — analizuj”.${code ? ' Do AI trafi tylko ten tekst, nie zdjęcie.' : ''}`
            : `${file.name}: text transcribed from the photo (OCR confidence ${red.confidence}%) • ${covered}. Check the text below, fix mistakes and click “Checked — analyse”.${code ? ' Only this text is sent to the AI, not the photo.' : ''}`;
        }
        if (label) label.textContent = L ? 'Sprawdziłem — analizuj' : 'Checked — analyse';
        textarea?.focus();
        return;
      }

      // OCR could not read enough text
      if (code) {
        // fall back to the blacked-out image for the AI reader — only after an explicit click
        this.uploadedImageBase64 = red.base64;
        this.pendingOcrText = red.text || '';
        this.uploadedImageMimeType = red.mime;
        if (info) {
          info.textContent = L
            ? `${file.name}: nie udało się przepisać tekstu, ${covered}. Sprawdź podgląd poniżej — dopiero po kliknięciu „Wyślij do analizy AI” zamalowany obraz zostanie wysłany.`
            : `${file.name}: could not transcribe the text, ${covered}. Check the preview below — the blacked-out image is sent only after you click “Send to AI analysis”.`;
        }
        if (label) label.textContent = L ? 'Wyślij do analizy AI' : 'Send to AI analysis';
        if (red.covered === 0 && errEl) {
          errEl.textContent = L
            ? 'Nie znaleziono na obrazie PESEL ani danych osobowych. Jeśli są widoczne na podglądzie, nie wysyłaj — przytnij zdjęcie albo wgraj PDF.'
            : 'No PESEL or personal data found. If they are visible in the preview, do not send — crop the photo or upload a PDF.';
          errEl.hidden = false;
        }
        return;
      }
      if (errEl) {
        errEl.textContent = L ? 'Nie udało się odczytać tekstu ze zdjęcia. Zrób ostrzejsze zdjęcie, wgraj PDF albo zaznacz „Użyj analizy AI” i wpisz kod.' : 'Could not read text from the photo. Take a sharper photo, upload a PDF or enter an AI code.';
        errEl.hidden = false;
      }
      return;
    }
    if (label) label.textContent = L ? 'Analizowanie…' : 'Analysing…';
    await this.handleAnalyzeCustomCase();
  }

  /** Highlights what the analysis will use (gene, c. notation, coordinates, zygosity) so OCR mistakes are easy to spot. */
  renderCaseReview() {
    const box = document.getElementById('case-review');
    const text = document.getElementById('custom-case-textarea')?.value || '';
    if (!box) return;
    const L = this.lang === 'pl';
    const esc = escapeHtml;
    const uniq = (arr) => [...new Set(arr)];
    const hgvs = uniq((text.match(/\bc\.[0-9_+*\-]+(?:del|dup|ins|[ACGTacgt]>[ACGTacgt])[A-Za-z0-9]*/g) || []).slice(0, 4));
    const prot = uniq((text.match(/\bp\.\(?[A-Z][a-z]{2}\d+[A-Za-z*=]+[\w*]*\)?/g) || []).slice(0, 3));
    const nm = uniq((text.match(/\bNM_\d+\.\d+/g) || []).slice(0, 3));
    const coords = uniq((text.match(/arr\s*\[[^\]]+\][^\s]*\([\d,_\-–]+\)x\d|chr\.?\s*(?:\d{1,2}|X|Y)\s*:\s*(?:g\.)?[\d\s.,]+[–\-_][\d\s.,]*\d/gi) || []).slice(0, 3));
    const genes = uniq((text.match(/\b[A-Z][A-Z0-9]{1,8}\d[A-Z0-9]*\b|\b(?:BRCA1|BRCA2|CFTR|TP53|APC|RET|NF1|DMD|FMR1|PAH|HBB|GJB2|MECP2|HTT|RERE)\b/g) || [])
      .filter((g) => !/^(NM|NC|NGS|MLPA|GRCH\d+|HG\d+|RS\d+|VCV\d+|COVID\d*)$/i.test(g))).slice(0, 6);
    const zyg = (text.match(/\b(homozygot|heterozygot|hemizygot)\p{L}*/iu) || [])[0];
    const chip = (label, vals, warnIfEmpty) =>
      `<span class="gc-rev-chip${!vals.length && warnIfEmpty ? ' is-missing' : ''}"><b>${label}:</b> ${vals.length ? vals.map(esc).join(', ') : (L ? 'nie znaleziono' : 'not found')}</span>`;
    const hasVariant = hgvs.length || coords.length;
    box.innerHTML =
      `<div class="gc-rev-title">${L ? 'Co analiza odczyta z tekstu' : 'What the analysis will read'}</div>` +
      chip(L ? 'Gen' : 'Gene', genes, true) +
      chip(L ? 'Wariant (c.)' : 'Variant (c.)', hgvs, !coords.length) +
      (prot.length ? chip(L ? 'Białko (p.)' : 'Protein (p.)', prot) : '') +
      (nm.length ? chip(L ? 'Transkrypt' : 'Transcript', nm) : '') +
      chip(L ? 'Koordynaty (CNV)' : 'Coordinates (CNV)', coords, !hgvs.length) +
      (zyg ? chip(L ? 'Zygotyczność' : 'Zygosity', [zyg]) : '') +
      (hasVariant ? '' : `<div class="gc-rev-warn">${L ? 'Nie znaleziono zapisu c. ani koordynat — sprawdź, czy OCR dobrze odczytał wynik (np. „c.” jako „e.”, „O” zamiast „0”).' : 'No c. notation or coordinates found — check the OCR (e.g. “c.” read as “e.”, “O” instead of “0”).'}</div>`);
    box.hidden = false;
  }

  /** Live ClinVar / Ensembl / gnomAD lookup; results replace any guessed database values. */
  async runLiveLookup(caseObj, labelEl) {
    const say = (step) => {
      if (labelEl) labelEl.textContent = this.lang === 'pl' ? `Sprawdzanie w bazach na żywo: ${step}…` : `Live database check: ${step}…`;
    };
    say('start');
    if (caseObj.review && !caseObj.review.error) caseObj.review.stale = true;
    const live = await liveLookup(caseObj, say);
    applyLiveData(caseObj, live);
    caseObj.meta = { ...(caseObj.meta || {}), dbCheckVersion: APP_VERSION };
    return live;
  }

  setLanguage(lang) {
    this.lang = lang;
    try {
      localStorage.setItem(LANG_STORAGE_KEY, lang);
    } catch (e) {
      // ignore
    }
    document.documentElement.lang = lang;
    document.getElementById('lang-pl')?.classList.toggle('active', lang === 'pl');
    document.getElementById('lang-en')?.classList.toggle('active', lang === 'en');
    this.applyTranslations();
    if (this.activeCase) {
      this.renderActiveCase();
    }
    this.setAudienceMode(this.audienceMode, false);
    // English: also the fixed Polish phrases written by the app rules (variant descriptions, notes, labels)
    if (lang === 'en') this._enPass?.run();
    if (!document.getElementById('gc-clinics-panel')?.hidden) this.renderClinics();
  }

  applyTranslations() {
    const dict = UI_TRANSLATIONS[this.lang];
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const key = el.getAttribute('data-i18n');
      if (dict[key]) {
        el.textContent = dict[key];
      }
    });
    this.setLevel2Expanded(this.level2Expanded);
    this.setLevel3Expanded(this.level3Expanded);
  }

  initClinics() {
    return initClinicsUI(this);
  }

  async renderClinics() {
    return renderClinicsUI(this);
  }

  /** Built-in demo cases may carry authored HTML; everything else (uploaded, AI, links) is escaped. */
  htmlOf(t) {
    return CASES_DATA[this.activeCase?.id] ? String(t ?? '') : escapeHtml(t);
  }

  telemetryDefaults(c) {
    return telemetryDefaultsFn(this, c);
  }

  /** Text of a {pl, en} field in the current language; English also gets the app's fixed Polish phrases translated. */
  T(o) {
    if (o == null) return '';
    if (typeof o !== 'object') return this.lang === 'en' ? toEn(o) : String(o);
    return this.lang === 'en' ? toEn(o.en || o.pl || '') : o.pl || o.en || '';
  }

  loadCase(caseData, scrollToReport = false) {
    // Reset the recommendations filter so a new case never opens on an empty table
    this.activeTableFilter = 'all';
    document.querySelectorAll('.filter-pill').forEach((p) => p.classList.toggle('active', p.getAttribute('data-filter') === 'all'));
    this.activeCase = caseData;
    // saved AI cases from an incomplete answer: fill the missing parts from the local analysis of the same text
    if (!CASES_DATA[caseData.id] && caseData.analysisSource === 'ai') {
      const gaps = completeFromOffline(caseData, caseData.rawText?.pl || '');
      if (gaps.length && this.onCaseAnalyzed && caseData.live?.checkedAt) {
        // keep the repaired case (re-saved without reopening)
        try {
          const KEY = 'gencode_my_cases_v1';
          const list = JSON.parse(localStorage.getItem(KEY) || '[]');
          const i = list.findIndex((x) => x.id === caseData.id);
          if (i >= 0) { list[i] = sanitizeUntrustedCase(caseData); localStorage.setItem(KEY, JSON.stringify(list)); }
        } catch (e) { /* storage blocked */ }
      }
    }
    // older saved cases (analysed before the rule-based sheet existed): build the sheet from the stored database check
    if (!CASES_DATA[caseData.id] && !caseData.patientCard && caseData.live?.kind) {
      try { ensurePatientCard(caseData, caseData.live); } catch (e) { /* leave the case as it is */ }
    }
    // An uploaded result says nothing about which parent passed the variant on: open the family view on
    // "not yet tested" (both parents to be tested). Scenario A/B buttons still switch it. Demo cases keep A.
    const isDemo = Boolean(CASES_DATA[caseData.id]);
    document.body.classList.toggle('gc-own-case', !isDemo);
    if (!isDemo) this.simScenario = 'pending';
    else if (this.simScenario === 'pending') this.simScenario = 'germline_paternal';
    document.getElementById('sim-btn-germline')?.classList.toggle('active', this.simScenario === 'germline_paternal');
    document.getElementById('sim-btn-somatic')?.classList.toggle('active', this.simScenario === 'somatic');
    try {
      if (caseData.id) {
        sessionStorage.setItem(ACTIVE_CASE_STORAGE_KEY, caseData.id);
      }
    } catch (e) {
      // ignore
    }

    document.querySelectorAll('.mydna-case-chip').forEach((chip) => {
      const chipCase = chip.getAttribute('data-load-case');
      chip.classList.toggle('active', chipCase === caseData.id);
    });

    const bcCase = document.getElementById('bc-active-case');
    if (bcCase) {
      bcCase.textContent =
        caseData.id === 'cftr_ar'
          ? 'Przypadek 2 (CFTR F508del/G542X)'
          : caseData.id === 'nf1'
          ? 'Przypadek 1 (NF1 c.3525_3526del)'
          : caseData.id === 'zestaw11'
          ? 'Zestaw 11 (BRCA1 c.3607C>T)'
          : caseData.title?.[this.lang] || 'Przypadek Kliniczny';
    }

    const proband =
      caseData.pedigreeMembers?.find((m) => m.proband || m.isProband) ||
      caseData.pedigreeMembers?.[0];
    this.selectedMemberId = proband ? proband.id : null;

    this.renderActiveCase();

    if (scrollToReport) {
      setTimeout(() => {
        document.getElementById('results-workspace')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 60);
    }
  }

  renderDashboardTelemetry() {
    return renderDashboardTelemetryFn(this);
  }

  renderActiveCase() {
    if (!this.activeCase) return;
    const c = this.activeCase;

    ensureIntegrity(c); // first: the evidence card checks what still needs English
    // "where to go": the oncogenetics sentence only for cancer-predisposition genes
    const leadEl = document.querySelector('#gc-clinics .gc-clinics-lead');
    if (leadEl) {
      const dict = UI_TRANSLATIONS[this.lang];
      const onco = /\b(BRCA1|BRCA2|PALB2|ATM|CHEK2|TP53|MLH1|MSH2|MSH6|PMS2|EPCAM|APC|MUTYH|PTEN|CDH1|STK11|RAD51C|RAD51D|BRIP1|BARD1|NF1|NF2|RET|VHL|MEN1|SDH[ABCD]|BAP1|CDKN2A|CDK4|POLE|POLD1|SMAD4|BMPR1A|RB1|WT1|DICER1|FH|FLCN|MET)\b/.test(String(c.variant?.gene || ''));
      leadEl.textContent = dict.clinics_lead + (onco ? dict.clinics_onco : '');
    }
    this.renderDashboardTelemetry();
    this.renderEvidenceSummary();

    const badgeEl = document.getElementById('active-case-badge');
    const domainEl = document.getElementById('active-domain-badge');
    const titleEl = document.getElementById('active-case-title');

    if (badgeEl) badgeEl.textContent = c.badge?.[this.lang] || 'Przypadek Kliniczny';
    if (domainEl) domainEl.textContent = c.inheritanceMode?.[this.lang] || c.category?.[this.lang] || '';
    if (badgeEl) badgeEl.title = badgeEl.textContent;
    if (domainEl) domainEl.title = domainEl.textContent;
    // live cases: the case badge is the inheritance mode, which the longer domain badge already starts with
    if (badgeEl) badgeEl.hidden = Boolean(domainEl && badgeEl.textContent.trim() && domainEl.textContent.trim().startsWith(badgeEl.textContent.trim()));
    if (titleEl) titleEl.textContent = this.T(c.title);

    // Populate Level 1 Scientific Integrity & Uncertainty Separation Grid
    // (cases written by the AI before this grid was filled in: build it from the report's own fields)
    if (/^Laboratorium opisuje:.*\(GRCh3[78]/.test(c.integrityAndProvenance?.observedFinding?.pl || '')) c.integrityAndProvenance.observedFinding = null;
    ensureIntegrity(c);
    const ip = c.integrityAndProvenance || {};
    const obsEl = document.getElementById('int-observed-text');
    const infEl = document.getElementById('int-inferred-text');
    const bndEl = document.getElementById('int-boundary-text');
    const uncEl = document.getElementById('int-uncertainty-text');

    if (obsEl) obsEl.textContent = this.T(ip.observedFinding);
    if (infEl) infEl.textContent = this.T(ip.inferredInterpretation);
    if (bndEl) bndEl.textContent = this.T(ip.classificationVsDiagnosis);
    if (uncEl) uncEl.textContent = this.T(ip.uncertaintyNote);

    this.renderPatientReport();
    this.renderPatientCard();
    renderClinicPlan(this);
    const sameCase = this.pubsCaseId === this.activeCase?.id;
    if (!sameCase) { this.pubsCaseId = this.activeCase?.id; this.caseTab = 'result'; }
    resetPubs(this, sameCase); // language switch: same case, same category and order
    this.renderPedigree();
    if (this.selectedMemberId) {
      this.selectPedigreeMember(this.selectedMemberId);
    }
    this.renderProfessionalView();
    renderCaseTabs(this);
  }

  renderPatientReport() {
    const c = this.activeCase;
    const pr = c.patientReport;
    if (!pr) return;

    const headline = document.getElementById('patient-headline');
    const lead = document.getElementById('patient-summary-lead');
    const whatItMeans = document.getElementById('patient-what-it-means');
    const familyNote = document.getElementById('patient-family-note');
    const stepsList = document.getElementById('patient-steps-list');
    const reassurance = document.getElementById('patient-reassurance-text');

    if (headline && pr.headline?.[this.lang]) headline.textContent = pr.headline[this.lang];
    // Lead = first sentence only (the full summary is shown in the card below — no duplicated paragraph)
    if (lead) {
      const full = pr.summary?.[this.lang] || '';
      const first = (full.match(/^.*?[.!?](\s|$)/) || [full])[0].trim();
      lead.textContent = pr.lead?.[this.lang] || first;
    }
    if (whatItMeans) {
      // the lead already shows the first sentence: the card continues from there instead of repeating it
      const full = pr.summary?.[this.lang] || '';
      const first = (full.match(/^.*?[.!?](\s|$)/) || [full])[0].trim();
      const rest = full.slice(first.length).trim();
      whatItMeans.textContent = !pr.lead?.[this.lang] && rest ? rest : full;
    }
    if (familyNote) familyNote.textContent = pr.hereditaryExplanation?.[this.lang] || '';
    if (reassurance) {
      reassurance.textContent =
        this.lang === 'pl'
          ? 'Informacja dotycząca bezpieczeństwa klinicznego: Ten opis w prostym języku ma charakter edukacyjny i przygotowuje do rozmowy z lekarzem genetykiem klinicznym. Nie zastępuje on formalnego rozpoznania lekarskiego ani nie stanowi samodzielnego zalecenia terapeutycznego.'
          : 'Clinical Safety Notice: This plain-language summary is educational and supports consultation with a qualified clinical geneticist. It does not constitute an independent medical diagnosis or treatment prescription.';
    }

    const stepsArr = pr.simpleSteps?.[this.lang] || pr.simpleSteps?.pl || [];
    if (stepsList && Array.isArray(stepsArr)) {
      stepsList.innerHTML = stepsArr
        .map((stepText, idx) => {
          const colonIdx = stepText.indexOf(':');
          const titlePart = colonIdx > -1 ? stepText.slice(0, colonIdx + 1) : `${this.lang === 'pl' ? 'Krok' : 'Step'} ${idx + 1}`;
          const descPart = colonIdx > -1 ? stepText.slice(colonIdx + 1).trim() : stepText;
          return `
            <div class="patient-step-item">
              <span class="patient-step-num">${idx + 1}</span>
              <div class="patient-step-content">
                <strong>${this.htmlOf(titlePart)}</strong>
                <span>${this.htmlOf(descPart)}</span>
              </div>
            </div>
          `;
        })
        .join('');
    }
  }

  renderPedigree() {
    const svgWrapper = document.getElementById('pedigree-svg-wrapper');
    if (!svgWrapper || !this.activeCase) return;
    // badge names the generations actually drawn (not a fixed "I–IV")
    const badge = document.querySelector('#pedigree-anchor .card-step-num');
    if (badge) {
      const ROM = ['I', 'II', 'III', 'IV', 'V'];
      const gens = [...new Set((this.activeCase.pedigreeMembers || []).map((m) => String(m.gen || m.id || '').split('-')[0]).filter((g) => ROM.includes(g)))].sort((a, b) => ROM.indexOf(a) - ROM.indexOf(b));
      const base = this.lang === 'pl' ? 'WIZUALIZACJA GENOMOWA I RODOWODOWA' : 'GENOMIC & PEDIGREE VISUALIZATION';
      const word = this.lang === 'pl' ? (gens.length > 1 ? 'POKOLENIA' : 'POKOLENIE') : (gens.length > 1 ? 'GENERATIONS' : 'GENERATION');
      badge.textContent = gens.length ? `${base} • ${word} ${gens.length > 1 ? `${gens[0]}–${gens[gens.length - 1]}` : gens[0]}` : base;
    }
    renderPedigreeSVG(
      svgWrapper,
      this.activeCase,
      this.lang,
      this.selectedMemberId,
      this.simScenario,
      (member) => this.selectPedigreeMember(member.id),
      this.pedigreeMode === 'bw'
    );
  }

  selectPedigreeMember(memberId) {
    if (!this.activeCase) return;
    const member = this.activeCase.pedigreeMembers?.find((m) => m.id === memberId);
    if (!member) return;

    this.selectedMemberId = memberId;
    this.renderPedigree();

    const idEl = document.getElementById('insp-id');
    const nameEl = document.getElementById('insp-name');
    const roleEl = document.getElementById('insp-role');
    const phenoEl = document.getElementById('insp-phenotype');
    const genoEl = document.getElementById('insp-genotype');
    const recEl = document.getElementById('insp-recommendation');

    const scenarioObj =
      member.riskByScenario?.[this.simScenario] || member.riskByScenario?.pending || {};

    if (idEl) {
      idEl.textContent = `${member.label || member.id} ${member.proband ? '• PROBAND' : ''}`;
    }
    if (nameEl) {
      nameEl.textContent = member.name?.[this.lang] || member.name?.pl || '';
    }
    if (roleEl) {
      roleEl.textContent = `${member.age?.[this.lang] || ''} • ${member.subLabel?.[this.lang] || ''}`;
    }
    if (phenoEl) {
      phenoEl.textContent = member.condition?.[this.lang] || '';
    }
    if (genoEl) {
      const rk = this.lang === 'en' ? toEn(String(scenarioObj.riskEn || scenarioObj.risk || '').trim()) : String(scenarioObj.risk || '').trim();
      // proband: a bare percentage, or a parent label written onto the proband by older versions, says nothing true
      genoEl.textContent = member.proband && (/^\d{1,3}\s?%$/.test(rk) || /nosiciel obligatoryjny|obligate carrier/i.test(rk))
        ? (this.lang === 'pl' ? `Nosiciel wariantu (z wyniku)${this.activeCase.variant?.germlineLikelihood ? ` — ${this.activeCase.variant.germlineLikelihood}` : ''}` : 'Carries the variant (per report)')
        : rk || '—';
    }
    if (recEl) {
      recEl.textContent =
        (this.lang === 'pl' ? scenarioObj.actionPl : scenarioObj.actionEn) ||
        member.testMethod?.[this.lang] ||
        '';
    }
  }

  renderEvidenceSummary() {
    return renderEvidenceSummaryFn(this);
  }

  renderProfessionalView() {
    const c = this.activeCase;
    if (!c) return;

    const v = c.variant || {};
    const kvContainer = document.getElementById('pro-variant-kv');
    const acmgBadge = document.getElementById('pro-acmg-badge');
    const origText = document.getElementById('pro-original-text');

    if (acmgBadge) {
      acmgBadge.textContent = v.classification?.[this.lang] || (this.lang === 'pl' ? 'ACMG: niesklasyfikowany' : 'ACMG: not classified');
    }
    if (origText) {
      origText.textContent = c.rawText?.[this.lang] || '';
    }


    if (kvContainer) {
      const items = [
        { label: this.lang === 'pl' ? 'Gen / Transkrypt MANE' : 'Gene / MANE Transcript', val: `${v.gene || '—'} (${v.transcript || ''})` },
        c.live?.kind === 'cnv'
          ? { label: this.lang === 'pl' ? 'Opis zmiany (CNV — HGVS nie dotyczy)' : 'Change (CNV — HGVS n/a)', val: `${v.hgvs_c || '—'}` }
          : { label: this.lang === 'pl' ? 'HGVS cDNA i białko' : 'HGVS cDNA & Protein', val: `${v.hgvs_c || '—'} ${v.hgvs_p || ''}` },
        { label: this.lang === 'pl' ? 'Pozycja genomowa / rsID' : 'Genomic position / rsID', val: `${v.genomic_grch38 || '—'} (${v.rsid || ''})` },
        { label: this.lang === 'pl' ? 'Materiał badany' : 'Sample Source', val: v.sampleSource?.[this.lang] || '—' },
        { label: this.lang === 'pl' ? 'Zygotyczność / frakcja allelu' : 'Zygosity / allele fraction', val: v.germlineLikelihood || '—' },
        { label: this.lang === 'pl' ? 'Skutek molekularny' : 'Molecular Consequence', val: v.consequence?.[this.lang] || '—', long: true }
      ];
      kvContainer.innerHTML = items
        .map(
          (item) => `
        <div class="kv-box${item.long ? ' kv-long' : ''}">
          <span class="kv-label">${escapeHtml(item.label)}</span>
          <span class="kv-val">${escapeHtml(this.T(item.val))}</span>
        </div>
      `
        )
        .join('');
    }

    // Science Multi-Omics & 3D Domain Track (Level 3)
    const sci = c.scienceAnalysis || {};
    const starsBadge = document.getElementById('pro-clinvar-stars');
    if (starsBadge) {
      const st = sci.clinvar?.stars || '';
      const known = /★/.test(st);
      starsBadge.textContent = known ? `ClinVar ${st.match(/★+/)[0]}` : (this.lang === 'pl' ? 'ClinVar: do weryfikacji' : 'ClinVar: to verify');
      starsBadge.className = 'badge ' + (known ? 'badge-teal' : 'badge-amber');
    }
    const clinvarEl = document.getElementById('pro-science-clinvar');
    const gnomadEl = document.getElementById('pro-science-gnomad');
    const structEl = document.getElementById('pro-science-structure');
    const domainTrack = document.getElementById('pro-domain-track');
    const provList = document.getElementById('pro-provenance-list');

    if (clinvarEl) {
      const cvId = sci.clinvar?.variationId || v.clinvar_id || '—';
      const cvUrl = /^https:\/\/www\.ncbi\.nlm\.nih\.gov\/clinvar\/variation\/\d+\/$/.test(sci.clinvar?.url || '') ? sci.clinvar.url : '';
      clinvarEl.innerHTML = `<strong>ClinVar (${cvUrl ? `<a href="${cvUrl}" target="_blank" rel="noopener">${escapeHtml(cvId)}</a>` : escapeHtml(cvId)}):</strong> ${escapeHtml(this.T(
        sci.clinvar?.significance || (this.lang === 'pl' ? 'do weryfikacji' : 'to verify')
      ))} — ${escapeHtml(sci.clinvar?.stars || v.review_status || (this.lang === 'pl' ? 'status do weryfikacji' : 'status to verify'))}`;
    }
    if (gnomadEl) {
      gnomadEl.innerHTML = `<strong>gnomAD v4.1 (${escapeHtml(sci.gnomad?.variantId || v.genomic_grch38 || 'GRCh38')}):</strong> AF = ${escapeHtml(this.T(
        sci.gnomad?.globalAF || (this.lang === 'pl' ? 'do weryfikacji' : 'to verify')
      ))} — ${escapeHtml(this.lang === 'pl' ? sci.gnomad?.summaryPl || '' : sci.gnomad?.summaryEn || '')}`;
    }
    // In-silico predictors (Ensembl VEP plugins) — evidence only
    const predEl = document.getElementById('pro-science-predictors');
    if (predEl) {
      const pr = sci.predictors;
      const escP = escapeHtml;
      if (pr && Array.isArray(pr.rows) && pr.rows.length) {
        const pl = this.lang === 'pl';
        predEl.innerHTML = `<table class="gc-pred-table"><thead><tr><th>${pl ? 'Predyktor' : 'Predictor'}</th><th>${pl ? 'Wynik' : 'Score'}</th><th>${pl ? 'Sugerowany dowód' : 'Suggested evidence'}</th></tr></thead><tbody>${pr.rows
          .map((r) => `<tr><td>${escP(r.name)}</td><td>${escP(r.value)}</td><td>${r.code ? `<span class="gc-pred-${r.code === 'PP3' ? 'pp3' : 'bp4'}">${escP(r.code)}</span> ${escP(r.strength)}` : '—'}</td></tr>`)
          .join('')}</tbody></table><small>${escP(pr.note)}</small>`;
        predEl.hidden = false;
      } else {
        predEl.innerHTML = '';
        predEl.hidden = true;
      }
    }
    const structLabel = document.getElementById('pro-structure-label');
    if (structLabel) {
      structLabel.textContent = Array.isArray(sci.omim) && sci.omim.length
        ? (this.lang === 'pl' ? 'OMIM — choroby genu i dziedziczenie' : 'OMIM — gene diseases & inheritance')
        : (this.lang === 'pl' ? 'Architektura domenowa białka (UniProt / AlphaFold 3D)' : 'Protein domain architecture (UniProt / AlphaFold 3D)');
    }

    if (structEl && Array.isArray(sci.omim) && sci.omim.length) {
      // OMIM (live: Ensembl MIM morbid + Monarch inheritance) — links only for validated 6-digit MIM numbers
      const pl = this.lang === 'pl';
      const link = (mim, prefix) => (/^\d{6}$/.test(String(mim)) ? `<a href="https://omim.org/entry/${mim}" target="_blank" rel="noopener">${prefix}${mim}</a>` : '');
      structEl.innerHTML = sci.omim
        .map((r) => {
          const head = `<strong>OMIM ${escapeHtml(r.gene)}${r.geneMim ? ` (${link(r.geneMim, '*')})` : ''}:</strong> `;
          if (!r.phenotypes?.length) return head + (pl ? 'brak chorób przypisanych do genu' : 'no diseases linked to this gene');
          const esc = escapeHtml;
          return head + r.phenotypes
            .map((ph) => {
              const inh = pl ? ph.inheritancePl : ph.inheritanceEn;
              let line = `${esc(ph.name)} (${link(ph.mim, '#')})${inh ? ` — ${pl ? 'dziedziczenie' : 'inheritance'}: ${esc(inh)}${ph.inheritanceSource ? ` <small>(${esc(ph.inheritanceSource)})</small>` : ''}` : ''}`;
              if (Array.isArray(ph.synopsis) && ph.synopsis.length) {
                line += `<details class="gc-omim-synopsis"><summary>${pl ? 'Opis kliniczny OMIM' : 'OMIM clinical synopsis'}${ph.onset?.length ? ` • ${esc(ph.onset.join('; '))}` : ''}</summary><ul>${ph.synopsis
                  .map((sec) => `<li><strong>${esc(sec.section)}:</strong> ${esc((sec.items || []).join('; '))}</li>`)
                  .join('')}</ul><small>© OMIM® — Johns Hopkins University. ${pl ? 'Źródło' : 'Source'}: ${link(ph.mim, '#')}</small></details>`;
              }
              return line;
            })
            .join('; ');
        })
        .join('<br>');
    } else if (structEl) {
      structEl.innerHTML = `<strong>UniProt ${escapeHtml(sci.structural3D?.uniprot || v.uniprotId || '—')} (${escapeHtml(
        sci.structural3D?.alphafoldModel || 'AlphaFold 3D'
      )}):</strong> ${escapeHtml(
        this.lang === 'pl'
          ? sci.structural3D?.therapeuticImpactPl || v.consequence?.pl || ''
          : sci.structural3D?.therapeuticImpactEn || v.consequence?.en || ''
      )}`;
    }

    if (domainTrack && Array.isArray(sci.structural3D?.domains)) {
      domainTrack.innerHTML = sci.structural3D.domains
        .map(
          (d) => `
        <div class="domain-seg ${d.status === 'lost' ? 'lost' : ''}" title="${escapeHtml(
            this.lang === 'pl' ? d.rolePl : d.roleEn
          )}">
          <span>${escapeHtml(d.name)}</span>
          <small style="display:block; opacity:0.8;">${escapeHtml(d.range)}</small>
        </div>
      `
        )
        .join('');
    } else if (domainTrack) {
      domainTrack.innerHTML = '';
    }

    // Provenance Table
    const sources = c.integrityAndProvenance?.sources || [];
    if (provList && !sources.length) {
      provList.innerHTML = `<div class="gc-prov-row"><span class="gc-prov-status is-pending">${
        this.lang === 'pl' ? 'Brak zweryfikowanych źródeł dla tego przypadku' : 'No verified sources for this case'
      }</span></div>`;
    } else if (provList && Array.isArray(sources)) {
      provList.innerHTML = sources
        .map(
          (s) => `
        <div class="gc-prov-row">
          <span class="gc-prov-db">${escapeHtml(this.T(s.db))} <small>(${escapeHtml(s.version)})</small></span>
          <code class="gc-prov-id">${escapeHtml(s.id)}</code>
          <span class="gc-prov-status${/weryfik|verif|—|brak/i.test(s.status) ? ' is-pending' : ''}">${escapeHtml(this.T(s.status))}</span>
        </div>
      `
        )
        .join('');
    }

    // Level 2 Specialist Verdict & Reasoning
    const q2 = c.q2Analysis || {};
    const verdictEl = document.getElementById('pro-q2-verdict');
    const pointsEl = document.getElementById('pro-q2-points');

    if (verdictEl) {
      verdictEl.innerHTML = `<strong>${escapeHtml(q2.verdictBanner?.[this.lang] || '')}</strong>`;
    }
    if (pointsEl && Array.isArray(q2.cards)) {
      pointsEl.innerHTML = q2.cards
        .map((card) => {
          const pts = card.points?.[this.lang] || card.points?.pl || [];
          return `
            <div class="reasoning-card">
              <div style="font-size:0.68rem; font-weight:800; text-transform:uppercase; color:var(--brand-primary); margin-bottom:3px;">
                ${this.htmlOf(card.tag?.[this.lang] || '')}
              </div>
              <h4>${this.htmlOf(card.title?.[this.lang] || '')}</h4>
              <ul style="padding-left:18px; margin-top:6px; font-size:0.81rem; color:var(--text-secondary); line-height:1.55;">
                ${pts.map((p) => `<li>${this.htmlOf(p)}</li>`).join('')}
              </ul>
            </div>
          `;
        })
        .join('');
    } else if (pointsEl) {
      pointsEl.innerHTML = '';
    }

    this.renderSimulator();
    this.renderDiagnosticTable();
  }

  renderPatientCard() {
    const wrap = document.getElementById('patient-card-section');
    if (!wrap) return;
    const pc = this.activeCase?.patientCard;
    // shortcut at the top of the report: the sheet sits below the plain-language report and is easy to miss
    const go = document.getElementById('btn-goto-pcard');
    if (go) {
      go.hidden = !pc;
      const lbl = go.querySelector('span');
      if (lbl) lbl.textContent = this.lang === 'pl' ? 'Karta informacyjna' : 'Information sheet';
    }
    if (!pc) {
      wrap.hidden = true;
      return;
    }
    const L = this.lang === 'pl' ? 'pl' : 'en';
    const t = (o) => (o && (o[L] || o.pl)) || '';
    const esc = escapeHtml;
    document.getElementById('pcard-title').textContent = t(pc.title);
    document.getElementById('pcard-subtitle').textContent = t(pc.subtitle);
    document.getElementById('pcard-footer').textContent = t(pc.footer);
    document.getElementById('pcard-body').innerHTML = (pc.sections || [])
      .map(
        (sec, i) => `
        <section class="pcard-sec" data-key="${esc(sec.key || '')}">
          <h4><span class="pcard-n">${i + 1}</span>${esc(t(sec.title))}</h4>
          <dl>${(sec.items || [])
            .map((it) => `<div class="pcard-row"><dt>${esc(t(it.label))}</dt><dd>${esc(t(it.text))}</dd></div>`)
            .join('')}</dl>
        </section>`
      )
      .join('');
    wrap.hidden = false;
    this.setPatientCardExpanded(this.audienceMode === 'patient' || this.pcardExpanded === true);
  }

  setPatientCardExpanded(open) {
    this.pcardExpanded = open;
    const wrap = document.getElementById('patient-card-section');
    const btn = document.getElementById('btn-toggle-pcard');
    if (!wrap) return;
    wrap.classList.toggle('is-collapsed', !open);
    if (btn) {
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      btn.textContent = open
        ? (this.lang === 'pl' ? 'Zwiń kartę' : 'Collapse sheet')
        : (this.lang === 'pl' ? 'Pokaż całą kartę' : 'Show full sheet');
    }
  }

  renderSimulator() {
    const simBox = document.getElementById('sim-output-box');
    const btnA = document.getElementById('sim-btn-germline');
    const btnB = document.getElementById('sim-btn-somatic');
    if (!simBox || !this.activeCase) return;

    // Case-defined simulator texts (generic — any case can provide `simulator`)
    const sim = this.activeCase.simulator;
    if (sim) {
      const L = this.lang === 'pl' ? 'pl' : 'en';
      if (btnA && sim.btnA) btnA.textContent = sim.btnA[L] || sim.btnA.pl;
      if (btnB && sim.btnB) btnB.textContent = sim.btnB[L] || sim.btnB.pl;
      const box = this.simScenario === 'somatic' ? sim.boxB : sim.boxA;
      simBox.innerHTML = box ? box[L] || box.pl : '';
      return;
    }

    if (this.activeCase.id === 'cftr_ar') {
      if (btnA) {
        btnA.textContent =
          this.lang === 'pl'
            ? 'Scenariusz A: Potwierdzony układ TRANS u rodziców (>99%)'
            : 'Scenario A: Confirmed Parental TRANS Phase (>99%)';
      }
      if (btnB) {
        btnB.textContent =
          this.lang === 'pl'
            ? 'Scenariusz B: Rzadki allel złożony CIS u jednego rodzica (<1%)'
            : 'Scenario B: Rare Complex CIS Allele in One Parent (<1%)';
      }
      if (this.simScenario !== 'somatic') {
        simBox.innerHTML =
          this.lang === 'pl'
            ? `
          <strong style="color:var(--status-danger); display:block; margin-bottom:6px;">
            ✓ Scenariusz A: Układ TRANS potwierdzony (Marta niesie jeden wariant CFTR, Tomasz drugi)
          </strong>
          <ul style="padding-left:18px; line-height:1.6;">
            <li><strong>Probant (Antoś, II-2):</strong> Potwierdzona bialleliczna mukowiscydoza (złożona heterozygotyczność) — kwalifikacja do terapii modulatorami CFTR (ETI).</li>
            <li><strong>Kolejne ciąże rodziców (I-1 i I-2):</strong> Stałe <strong>25% ryzyka</strong> choroby AR (oraz 50% nosicielstwa); możliwość diagnostyki prenatalnej lub PGT-M.</li>
            <li><strong>Siostra matki planująca ciążę (I-3, 27 l.):</strong> Ma 50% ryzyka nosicielstwa dokładnie tego wariantu, który wykryto u Marty (I-2) — pilne badanie celowane przed ciążą.</li>
            <li><strong>Starsza siostra Zuzia (II-1, 4 l.):</strong> Jako zdrowe dziecko pary nosicieli ma <strong>2/3 (~67%)</strong> prawdopodobieństwa bycia bezobjawową nosicielką.</li>
          </ul>
        `
            : `
          <strong style="color:var(--status-danger); display:block; margin-bottom:6px;">
            ✓ Scenario A: TRANS Phase Confirmed (One CFTR variant maternal, one paternal)
          </strong>
          <ul style="padding-left:18px; line-height:1.6;">
            <li><strong>Proband (Antoś, II-2):</strong> Confirmed biallelic Cystic Fibrosis (compound heterozygote) — eligible for ETI CFTR modulators.</li>
            <li><strong>Future pregnancies of parents (I-1 &amp; I-2):</strong> <strong>25% recurrence risk</strong> (50% carrier risk); eligible for prenatal diagnosis or PGT-M.</li>
            <li><strong>Maternal Aunt planning pregnancy (I-3, 27y):</strong> 50% risk of carrying Marta's identified maternal variant — urgent preconception testing.</li>
            <li><strong>Older sister Zuzia (II-1, 4y):</strong> As an unaffected sibling, she has a <strong>2/3 (~67%)</strong> probability of being a heterozygous carrier.</li>
          </ul>
        `;
      } else {
        simBox.innerHTML =
          this.lang === 'pl'
            ? `
          <strong style="color:var(--brand-primary); display:block; margin-bottom:6px;">
            ✓ Scenariusz B: Oba warianty na jednym chromosomie (Układ CIS) — wymagane poszerzenie diagnostyki
          </strong>
          <ul style="padding-left:18px; line-height:1.6;">
            <li><strong>Implikacja diagnostyczna:</strong> Gdyby oba warianty pochodziły wyłącznie od jednego rodzica (w układzie <em>cis</em>), przy chlorkach potu 98 mmol/L u dziecka należałoby pilnie szukać <strong>trzeciego wariantu patogennego</strong> (np. dużej delecji eksonowej metodą MLPA lub wariantu głęboko intronowego) na drugim chromosomie.</li>
            <li><strong>Dlatego badanie obojga rodziców jest obowiązkowe:</strong> Zakładanie układu <em>trans</em> bez zbadania krwi rodziców stanowi błąd w sztuce poradnictwa genetycznego.</li>
          </ul>
        `
            : `
          <strong style="color:var(--brand-primary); display:block; margin-bottom:6px;">
            ✓ Scenario B: Both variants on the same chromosome (CIS Phase) — extended workup required
          </strong>
          <ul style="padding-left:18px; line-height:1.6;">
            <li><strong>Diagnostic implication:</strong> If both variants were inherited on a single parental allele (<em>cis</em>), given sweat chloride of 98 mmol/L, full CFTR sequencing + MLPA copy-number analysis must be performed to identify the true pathogenic variant on the second allele.</li>
            <li><strong>Why parental segregation is mandatory:</strong> Never assume <em>trans</em> phase without testing both parents.</li>
          </ul>
        `;
      }
      return;
    }

    // Custom cases without their own `simulator`: neutral text only.
    // (Previously the BRCA1 demo family — olaparib, III-3, II-6 Wiesława, twins — leaked into every custom case.)
    const v = this.activeCase.variant || {};
    const what = [v.gene, v.hgvs_c].filter(Boolean).join(' ') || (this.lang === 'pl' ? 'zmiana' : 'the variant');
    if (btnA) btnA.textContent = this.lang === 'pl' ? 'Scenariusz A: zmiana konstytucyjna (germinalna)' : 'Scenario A: constitutional (germline) change';
    if (btnB) btnB.textContent = this.lang === 'pl' ? 'Scenariusz B: zmiana wyłącznie somatyczna' : 'Scenario B: somatic-only change';
    // "somatic only" makes sense only when tumour tissue was tested
    const tumour = /\bguz|somatycz|\btumou?r|FFPE|nowotwor/i.test(`${this.activeCase.rawText?.pl || ''} ${v.sampleSource?.pl || ''}`);
    if (btnB) btnB.hidden = !tumour;
    if (!tumour && this.simScenario === 'somatic') this.simScenario = 'pending';
    const esc = escapeHtml;
    simBox.innerHTML =
      this.simScenario !== 'somatic'
        ? this.lang === 'pl'
          ? `<strong style="display:block; margin-bottom:6px;">Scenariusz A: ${esc(what)} — zmiana konstytucyjna (we wszystkich komórkach)</strong>
             <ul style="padding-left:18px; line-height:1.6;"><li>Zmiana może być dziedziczona — zakres badań u krewnych zależy od modelu dziedziczenia i decyzji lekarza genetyka.</li>
             <li>Ten przypadek nie ma zdefiniowanych scenariuszy — szczegółowe zalecenia wymagają oceny klinicznej.</li></ul>`
          : `<strong style="display:block; margin-bottom:6px;">Scenario A: ${esc(what)} — constitutional change (in all cells)</strong>
             <ul style="padding-left:18px; line-height:1.6;"><li>The change may be heritable — the scope of family testing depends on the inheritance model and the clinical geneticist.</li>
             <li>No scenarios are defined for this case — detailed recommendations require clinical review.</li></ul>`
        : this.lang === 'pl'
          ? `<strong style="display:block; margin-bottom:6px;">Scenariusz B: ${esc(what)} wyłącznie w materiale z guza</strong>
             <ul style="padding-left:18px; line-height:1.6;"><li>Zmiana somatyczna nie jest dziedziczona — badania kaskadowe u krewnych nie wynikają z niej samej.</li>
             <li>Wymaga potwierdzenia badaniem z krwi; ma zastosowanie tylko, gdy badano materiał nowotworowy.</li></ul>`
          : `<strong style="display:block; margin-bottom:6px;">Scenario B: ${esc(what)} only in tumour tissue</strong>
             <ul style="padding-left:18px; line-height:1.6;"><li>A somatic change is not inherited — it does not by itself indicate cascade testing.</li>
             <li>Requires confirmation with a blood test; applies only when tumour tissue was tested.</li></ul>`;
  }

  renderDiagnosticTable() {
    const tbody = document.getElementById('pro-diagnostic-tbody');
    if (!tbody || !this.activeCase) return;

    const members = this.activeCase.pedigreeMembers || [];
    const filtered = members.filter((m) => {
      if (this.activeTableFilter === 'all') return true;
      if (this.activeTableFilter === 'urgent') return m.priority === 'step1';
      if (this.activeTableFilter === 'cascade') return m.priority === 'step2' || m.priority === 'step3';
      if (this.activeTableFilter === 'cytogenetics') return m.priority === 'step4' || m.priority === 'low';
      return true;
    });

    const priorityBadgeMap = {
      step1: {
        cls: 'badge-danger',
        pl: 'KROK 1 • NAJPIERW',
        en: 'STEP 1 • FIRST'
      },
      step2: {
        cls: 'badge-amber',
        pl: 'KROK 2 • RODZICE',
        en: 'STEP 2 • PARENTS'
      },
      step3: {
        cls: 'badge-teal',
        pl: 'KROK 3 • RODZEŃSTWO',
        en: 'STEP 3 • SIBLINGS'
      },
      step4: {
        cls: 'badge-indigo',
        pl: 'KROK 4 • ≥18 R.Ż. / CYTO',
        en: 'STEP 4 • ≥18Y / CYTO'
      },
      low: {
        cls: 'badge-slate',
        pl: 'NISKI PRIORYTET',
        en: 'LOW PRIORITY'
      },
      none: {
        cls: 'badge-slate',
        pl: 'ZMARLI / BRAK BADANIA',
        en: 'DECEASED / NO TEST'
      }
    };

    // Filter pills: show counts and disable options with no matching family members
    const FILTERS = {
      all: () => true,
      urgent: (m) => m.priority === 'step1',
      cascade: (m) => m.priority === 'step2' || m.priority === 'step3',
      cytogenetics: (m) => m.priority === 'step4' || m.priority === 'low'
    };
    document.querySelectorAll('.filter-pill[data-filter]').forEach((pill) => {
      const key = pill.getAttribute('data-filter');
      const n = members.filter(FILTERS[key] || FILTERS.all).length;
      let cnt = pill.querySelector('.filter-count');
      if (!cnt) {
        cnt = document.createElement('span');
        cnt.className = 'filter-count';
        pill.appendChild(cnt);
      }
      cnt.textContent = n;
      const empty = n === 0 && key !== 'all';
      pill.disabled = empty;
      pill.setAttribute('aria-disabled', empty ? 'true' : 'false');
      pill.title = empty ? (this.lang === 'pl' ? 'Brak osób w tej kategorii w tym przypadku' : 'No family members in this category for this case') : '';
    });

    if (filtered.length === 0) {
      tbody.innerHTML = `<tr class="gc-empty-row"><td colspan="5">${
        this.lang === 'pl'
          ? 'Brak członków rodziny w tej kategorii dla aktywnego przypadku. <button type="button" class="gc-link-btn" data-reset-filter>Pokaż wszystkich</button>'
          : 'No family members in this category for the active case. <button type="button" class="gc-link-btn" data-reset-filter>Show all</button>'
      }</td></tr>`;
      tbody.querySelector('[data-reset-filter]')?.addEventListener('click', () => {
        document.querySelector('.filter-pill[data-filter="all"]')?.click();
      });
      return;
    }

    tbody.innerHTML = filtered
      .map((m) => {
        const pInfo = priorityBadgeMap[m.priority] || priorityBadgeMap.none;
        const testStr =
          m.testMethod?.[this.lang] ||
          (this.lang === 'pl'
            ? m.riskByScenario?.pending?.actionPl
            : m.riskByScenario?.pending?.actionEn) ||
          '—';
        const ratStr = this.T(m.clinicalRationale) || '—';

        return `
        <tr data-member-row="${escapeHtml(m.id)}" style="cursor:pointer;">
          <td>
            <strong style="color:var(--text-primary);">${this.htmlOf(m.label || m.id)} — ${this.htmlOf(m.name?.[this.lang] || '')}</strong>
            <div style="font-size:0.74rem; color:var(--text-muted);">${this.htmlOf(m.age?.[this.lang] || '')} • ${this.htmlOf(
          m.subLabel?.[this.lang] || ''
        )}</div>
          </td>
          <td>${this.htmlOf(m.condition?.[this.lang] || '')}</td>
          <td><span class="badge ${pInfo.cls}">${pInfo[this.lang]}</span></td>
          <td style="font-weight:500; color:var(--text-primary);">${this.htmlOf(this.lang === 'en' ? toEn(testStr) : testStr)}</td>
          <td>${this.htmlOf(ratStr)}</td>
        </tr>
      `;
      })
      .join('');

    tbody.querySelectorAll('[data-member-row]').forEach((row) => {
      row.addEventListener('click', () => {
        const id = row.getAttribute('data-member-row');
        if (id) {
          this.selectPedigreeMember(id);
          document.getElementById('pedigree-anchor')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      });
    });
  }

  initScrollSystem() {
    const progressBar = document.getElementById('scroll-progress-bar');
    const scrollFab = document.getElementById('scroll-up-fab');
    const ringCircle = document.getElementById('scroll-ring-circle');
    const circumference = 94.25;
    let lastScrollY = window.scrollY || 0;

    const onScroll = () => {
      const y = window.scrollY || 0;
      const docHeight = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
      const progress = Math.min(1, Math.max(0, y / docHeight));

      if (progressBar) {
        progressBar.style.transform = `scaleX(${progress.toFixed(4)})`;
      }
      if (ringCircle) {
        const offset = circumference * (1 - progress);
        ringCircle.style.strokeDashoffset = offset.toFixed(2);
      }

      const delta = y - lastScrollY;
      if (Math.abs(delta) > 4) {
        const dir = delta > 0 ? 'down' : 'up';
        document.body.setAttribute('data-scroll-dir', dir);
        if (scrollFab) {
          scrollFab.classList.toggle('is-scrolling-up', dir === 'up');
        }
        lastScrollY = y;
      }

      if (scrollFab) {
        scrollFab.classList.toggle('visible', y > 220);
      }
    };

    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();

    scrollFab?.addEventListener('click', () => {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  }
}

document.addEventListener('DOMContentLoaded', () => {
  window.clinicalApp = new ClinicalGeneticsWorkspace();
});
