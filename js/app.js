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

import { CASES_DATA, DEFAULT_CASE_ID } from '../data/cases.js?v=gencode13';
import { renderPedigreeSVG } from './pedigree.js?v=gencode21';
import { analyzeClinicalCase, analyzeOfflineGeneralGenetics, ensureIntegrity, completeFromOffline, aiProxyEnabled, aiRemaining, AiProxyError, translateCaseToEnglish, collectUntranslated } from './analyzer.js?v=gencode32';
const AI_CODE_KEY = 'gencode_ai_code_v1';
import { installRoles } from './roles.js?v=10';
import { sanitizeUntrustedCase, escapeHtml } from './sanitize.js?v=3';
import { toEnWhole as toEn, startEnglishPass } from './report-en.js?v=7';
import { PROVINCES, fetchClinics } from './clinics.js?v=4';
import { liveLookup, applyLiveData } from './live-lookup.js?v=35';
import { readCaseFile, redactPersonalData } from './file-intake.js?v=5';
import { requestReview, reviewAvailable } from './review.js?v=23';
import { redactImage } from './image-redact.js?v=4';

const LANG_STORAGE_KEY = 'gencode_lang_v1';
const SESSION_STORAGE_KEY = 'gencode_session_v1';
const ACTIVE_CASE_STORAGE_KEY = 'gencode_active_case_v1';

const UI_TRANSLATIONS = {
  pl: {
    nav_lp: 'Strona główna',
    case_menu_label: 'Przypadek',
    btn_share_patient: "Udostępnij pacjentowi",
    empty_cl_kicker: "WORKSPACE KLINICYSTY",
    empty_cl_title: "Dodaj wynik badania",
    empty_cl_text: "Wybierz plik z wynikiem (PDF z laboratorium lub zdjęcie) — GenCode® sam go odczyta, sprawdzi wariant w ClinVar i gnomAD i przygotuje raport.",
    empty_cl_btn: "📄 Wybierz plik z wynikiem",
    empty_cl_btn2: "lub wklej tekst",
    empty_cl_note: "Przypadki zapisują się tylko w tej przeglądarce. Raport przekażesz pacjentowi przyciskiem „Udostępnij pacjentowi”.",
    empty_pt_kicker: "STREFA PACJENTA",
    empty_pt_title: "Otwórz swój raport",
    empty_pt_text: "Wklej link do raportu otrzymany od lekarza albo wybierz plik raportu (.gencode.json).",
    empty_pt_btn: "Otwórz raport",
    empty_pt_file: "lub wybierz plik raportu",
    empty_pt_note: "Raport ma charakter informacyjny i nie zastępuje rozmowy z lekarzem genetykiem.",
    share_kicker: "RAPORT DLA PACJENTA",
    share_title: "Udostępnij raport pacjentowi",
    share_lead: "Pacjent zobaczy tylko raport w prostym języku i rodowód (oraz pisemną kartę informacyjną, jeśli raport przygotowało AI) — bez narzędzi klinicznych. Dane są zapisane w samym linku, nie na serwerze.",
    share_download: "Pobierz plik raportu",
    share_copy: "Kopiuj link",
    test_badge: "Wersja testowa",
    ai_code_label: "Kod dostępu do analizy AI (otrzymany od autora)",
    ai_use_label: "Użyj analizy AI (zużywa dzienny limit; bez zaznaczenia — analiza lokalna i bazy na żywo)",
    ai_off_hint: "Analiza lokalna w przeglądarce + sprawdzenie baz na żywo (bez AI, bez limitu). Zaznacz „Użyj analizy AI”, aby wysłać zanonimizowany tekst do AI.",
    ai_code_hint: "Bez kodu działa uproszczona analiza lokalna w przeglądarce (bez karty dla pacjenta). Do AI wysyłaj tylko dane zanonimizowane.",
    ai_remaining: "Kod przyjęty. Pozostało dziś: {n} z {m} analiz AI. Do AI wysyłaj tylko dane zanonimizowane.",
    ai_err_bad_code: "Nieprawidłowy kod dostępu. Sprawdź kod albo usuń go, aby użyć analizy lokalnej.",
    ai_err_limit: "Dzienny limit analiz AI został wykorzystany ({m}). Usuń kod, aby użyć analizy lokalnej, albo spróbuj jutro.",
    ai_err_network: "Brak połączenia z silnikiem AI. Sprawdź internet albo usuń kod, aby użyć analizy lokalnej.",
    ai_err_image: "Zdjęcie jest za duże lub ma nieobsługiwany format (JPG, PNG, WEBP, maks. 4 MB).",
    ai_err_busy: "Model AI jest chwilowo przeciążony. Spróbuj ponownie za minutę — ta próba nie została policzona do limitu.",
    ai_err_upstream: "Silnik AI nie zwrócił poprawnej odpowiedzi. Spróbuj ponownie za chwilę lub skróć opis.",
    ai_err_bad_output: "Odpowiedź AI była niekompletna (ucięta lub w złym formacie). Spróbuj ponownie albo wgraj wynik jako PDF/tekst — wtedy raport powstanie także bez AI.",
    fb_btn: "Zgłoś uwagę",
    fb_kicker: "WERSJA TESTOWA",
    fb_title: "Zgłoś uwagę",
    fb_lead: "Co nie działa, jest niejasne albo merytorycznie wymaga poprawy? Uwaga otworzy się jako gotowy e-mail do autora.",
    fb_label: "Twoja uwaga",
    fb_ctx: "Do wiadomości dołączymy:",
    fb_warn: "Nie wpisuj danych osobowych pacjentów.",
    fb_to: "Adresat:",
    fb_copy: "Kopiuj treść",
    fb_send: "Otwórz e-mail",
    share_note: "Wyślij link bezpośrednio pacjentowi (np. e-mailem). Każdy, kto ma link, może otworzyć raport.",
    lvl3_mol_kicker: 'DIAGNOSTYKA MOLEKULARNA • HGVS / ACMG / GRCh38',
    lvl3_sci_kicker: 'BAZY POPULACYJNE I STRUKTURA BIAŁKA 3D',
    tpl_nf1_short: 'Przypadek 1: NF1 (RASopatie)',
    pcard_print: 'Drukuj kartę',
    report_heading: 'Raport adaptacyjny',
    level1_pill: 'POZIOM 1 • KLUCZOWE WNIOSKI I INTEGRALNOŚĆ KLINICZNA',
    level2_pill: 'POZIOM 2 • ROZSZERZONA INTERPRETACJA KLINICZNA',
    level3_pill: 'POZIOM 3 • ZAAWANSOWANE DOWODY BIOINFORMATYCZNE I PROWENIENCJA',
    live_check: 'Sprawdź w bazach',
    cm_eyebrow: 'NOWY WYNIK • GENCODE®',
    cm_title: 'Dodaj wynik badania do analizy',
    cm_paste: '…albo wklej tekst wyniku / opis przypadku',
    cm_file: 'Plik z wynikiem badania',
    cm_drop: 'Kliknij lub upuść tu plik z wynikiem',
    cm_drop_hint: 'PDF z laboratorium — analiza ruszy od razu. Zdjęcie lub skan — najpierw zobaczysz przepisany tekst do sprawdzenia. Plik jest odczytywany w przeglądarce; PESEL i dane osobowe są usuwane, zanim cokolwiek zostanie wysłane.',
    cm_cancel: 'Anuluj',
    clinics_title: '🏥 Gdzie się zgłosić po wyniku?',
    clinics_lead: 'Wynik omawia lekarz genetyk w poradni genetycznej. Na NFZ potrzebne jest skierowanie od lekarza (np. rodzinnego lub specjalisty).',
    clinics_onco: ' Przy wynikach dotyczących ryzyka nowotworów można też zgłosić się do poradni onkogenetycznej w ośrodku onkologicznym.',
    clinics_btn: '📍 Pokaż poradnie genetyczne w moim województwie',
    clinics_province: 'Województwo',
    clinics_choose: '— wybierz —',
    clinics_source: 'Źródło: NFZ, Informator o terminach leczenia (dane pobierane na bieżąco). Przed wizytą zadzwoń i potwierdź termin.',
    key_params: 'Kluczowe parametry wariantu',
    locus_map_tag: 'MAPA LOCUS GENOMOWEGO I STRUKTURY 3D',
    int_observed: 'POTWIERDZONA OBSERWACJA LABORATORYJNA',
    int_inferred: 'WNIOSKOWANIE I INTERPRETACJA KLINICZNA',
    int_boundary: 'KLASYFIKACJA PATOGENNOŚCI ≠ ROZPOZNANIE',
    int_uncertainty: 'OBSZAR NIEPEWNOŚCI I WYMAGANA WERYFIKACJA',
    bc_workspace: 'GenCode® Workspace',
    bc_module_overview: 'Przegląd i Próbki',
    tpl_zestaw11_short: 'Zestaw 11: BRCA1 c.3607C>T',
    tpl_cftr_short: 'Przypadek 2: CFTR (F508del)',
    btn_add_case_top: '+ Nowy przypadek',
    anat_click_hint: 'Kliknij węzeł molekularny (1–3)',
    btn_switch_case: '↺ Zmień / Dodaj przypadek kliniczny',
    active_case_subtitle:
      'Raport prezentuje dane w układzie progresywnego ujawniania (Poziom 1: Kluczowe wnioski i Rodowód → Poziom 2: Interpretacja i Kaskada → Poziom 3: Dowody źródłowe i 3D).',
    tab_clinical: 'Widok Kliniczny (Lekarz)',
    tab_research: 'Widok Badawczy (NGS / 3D)',
    tab_patient: 'Widok dla Pacjenta',
    btn_print: 'Drukuj / PDF',
    patient_badge: 'KOMUNIKACJA Z PACJENTEM — JĘZYK PRZYSTĘPNY I ZROZUMIAŁY',
    patient_badge_self: 'TWÓJ WYNIK W PROSTYCH SŁOWACH',
    patient_what_it_means_title: '💡 Co ten wynik oznacza dla Ciebie i rodziny?',
    patient_family_note_title: '👨‍👩‍👧‍👦 Wyjaśnienie sytuacji w rodzinie i niepewności',
    patient_steps_title: '✅ Najważniejsze kolejne kroki do omówienia z lekarzem',
    step_pedigree_badge: 'WIZUALIZACJA GENOMOWA I RODOWODOWA',
    card_pedigree_title: 'Interaktywny Rodowód Genetyczny (Kliknij dowolnego członka rodziny)',
    ped_mode_color: 'Kolor kliniczny',
    ped_mode_bw: 'Klasyczny B&W (ISCN/Egzamin)',
    btn_export_svg: 'Pobierz SVG',
    insp_pheno_label: 'Fenotyp i historia kliniczna',
    insp_geno_label: 'Status i ryzyko genetyczne',
    insp_rec_label: 'Zalecenie diagnostyczne',
    lvl2_banner_title:
      'Interpretacja Genotyp–Fenotyp, Symulator Kaskadowy i Tabela Zaleceń Rodzinnych',
    lvl2_banner_sub:
      'Kliknij, aby rozwinąć lub zwinąć szczegółowe uzasadnienie kliniczne, symulację scenariuszy oraz plan badań dla każdego członka rodziny.',
    lvl3_banner_title:
      'Adnotacja Molekularna (HGVS / GRCh38 / gnomAD v4.1), Domeny 3D Białka i Proweniencja Baz Danych',
    lvl3_banner_sub:
      'Przeznaczony dla diagnostów laboratoryjnych, bioinformatyków i audytu jakości (identyfikatory ClinVar, UniProt/AlphaFold 3D, wersje baz).',
    pro_variant_card_title: 'Charakterystyka Molekularna Wariantu',
    pro_case_prompt_label: 'Oryginalny opis przypadku klinicznego (Tekst źródłowy)',
    pro_science_card_title: 'Adnotacja Populacyjna i Strukturalna 3D',
    step_q2_badge: 'INTERPRETACJA KLINICZNA • GENOTYP–FENOTYP',
    card_q2_title: 'Czy w rodzinie występuje choroba genetycznie uwarunkowana?',
    step_sim_badge: 'SYMULATOR DECYZYJNY DLA LEKARZA',
    card_sim_title: 'Symulator Kaskadowy „What-If”',
    sim_desc:
      'Przełącz scenariusz (wariant dziedziczony lub de novo), aby zobaczyć, jak zmienia się plan badań i ryzyko u krewnych:',
    sim_btn_germline: 'Scenariusz A: Wariant odziedziczony od rodzica',
    sim_btn_somatic: 'Scenariusz B: Wariant de novo',
    step_q3_badge: 'PLAN POSTĘPOWANIA DIAGNOSTYCZNEGO W RODZINIE',
    card_q3_title: 'Szczegółowe zalecenia diagnostyczne dla poszczególnych członków rodziny',
    filter_all: 'Wszyscy',
    filter_urgent: 'Krok 1 (najpierw)',
    filter_cascade: 'Krok 2–3 (Kaskadowe)',
    filter_cyto: 'Krok 4 / Dalsi krewni',
    th_member: 'Członek rodziny',
    th_status: 'Status kliniczny',
    th_priority: 'Priorytet',
    th_test: 'Zalecane badanie i postępowanie lekarskie',
    th_rationale: 'Uzasadnienie patogenetyczne'
  },
  en: {
    nav_lp: 'Home Page',
    case_menu_label: 'Case',
    btn_share_patient: "Share with patient",
    empty_cl_kicker: "CLINICIAN WORKSPACE",
    empty_cl_title: "Add a test result",
    empty_cl_text: "Choose the result file (lab PDF or a photo) — GenCode® reads it, checks the variant in ClinVar and gnomAD and prepares the report.",
    empty_cl_btn: "📄 Choose result file",
    empty_cl_btn2: "or paste text",
    empty_cl_note: "Cases are saved only in this browser. Send the report to the patient with “Share with patient”.",
    empty_pt_kicker: "PATIENT AREA",
    empty_pt_title: "Open your report",
    empty_pt_text: "Paste the report link from your doctor or choose the report file (.gencode.json).",
    empty_pt_btn: "Open report",
    empty_pt_file: "or choose a report file",
    empty_pt_note: "The report is for information only and does not replace a conversation with a clinical geneticist.",
    share_kicker: "PATIENT REPORT",
    share_title: "Share the report with the patient",
    share_lead: "The patient sees only the plain-language report and the pedigree (plus the written information sheet when the report was prepared by AI) — no clinical tools. The data is stored in the link itself, not on a server.",
    share_download: "Download report file",
    share_copy: "Copy link",
    test_badge: "Test version",
    ai_code_label: "AI analysis access code (from the author)",
    ai_use_label: "Use AI analysis (uses the daily limit; unticked — local analysis and live databases)",
    ai_off_hint: "Local analysis in the browser + live database check (no AI, no limit). Tick “Use AI analysis” to send the anonymised text to the AI.",
    ai_code_hint: "Without a code a simplified local analysis runs in your browser (no patient sheet). Send only anonymised data to the AI.",
    ai_remaining: "Code accepted. Remaining today: {n} of {m} AI analyses. Send only anonymised data to the AI.",
    ai_err_bad_code: "Invalid access code. Check it, or clear it to use the local analysis.",
    ai_err_limit: "Today's AI analysis limit has been used ({m}). Clear the code to use the local analysis, or try tomorrow.",
    ai_err_network: "Cannot reach the AI engine. Check your connection, or clear the code to use the local analysis.",
    ai_err_image: "The image is too large or in an unsupported format (JPG, PNG, WEBP, max 4 MB).",
    ai_err_busy: "The AI model is temporarily overloaded. Try again in a minute — this attempt was not counted.",
    ai_err_upstream: "The AI engine did not return a valid answer. Try again shortly or shorten the description.",
    ai_err_bad_output: "The AI answer was incomplete (cut off or malformed). Try again, or upload the result as PDF/text — then a report is made even without AI.",
    fb_btn: "Send feedback",
    fb_kicker: "TEST VERSION",
    fb_title: "Send feedback",
    fb_lead: "Something broken, unclear or clinically inaccurate? Your note opens as a ready-to-send e-mail to the author.",
    fb_label: "Your feedback",
    fb_ctx: "We will attach:",
    fb_warn: "Do not enter patients' personal data.",
    fb_to: "To:",
    fb_copy: "Copy text",
    fb_send: "Open e-mail",
    share_note: "Send the link directly to the patient (e.g. by e-mail). Anyone with the link can open the report.",
    lvl3_mol_kicker: 'MOLECULAR DIAGNOSTICS • HGVS / ACMG / GRCh38',
    lvl3_sci_kicker: 'POPULATION DATA & 3D PROTEIN STRUCTURE',
    tpl_nf1_short: 'Case 1: NF1 (RASopathies)',
    pcard_print: 'Print sheet',
    report_heading: 'Adaptive report',
    level1_pill: 'LEVEL 1 • KEY FINDINGS & CLINICAL INTEGRITY',
    level2_pill: 'LEVEL 2 • EXTENDED CLINICAL INTERPRETATION',
    level3_pill: 'LEVEL 3 • ADVANCED BIOINFORMATIC EVIDENCE & PROVENANCE',
    live_check: 'Check databases',
    cm_eyebrow: 'NEW RESULT • GENCODE®',
    cm_title: 'Add a test result for analysis',
    cm_paste: '…or paste the result text / case description',
    cm_file: 'Result file',
    cm_drop: 'Click or drop the result file here',
    cm_drop_hint: 'Lab PDF — the analysis starts at once. Photo or scan — you will first see the transcribed text to check. The file is read in the browser; the PESEL number and personal data are removed before anything is sent.',
    cm_cancel: 'Cancel',
    clinics_title: '🏥 Where to go with this result?',
    clinics_lead: 'The result is discussed by a clinical geneticist at a genetic counselling clinic. Under the NFZ (Polish public health insurance) a referral from a doctor (e.g. GP or specialist) is needed.',
    clinics_onco: ' For results about cancer risk, an oncogenetics clinic at a cancer centre is also an option.',
    clinics_btn: '📍 Show genetic clinics in my voivodeship',
    clinics_province: 'Voivodeship (region)',
    clinics_choose: '— choose —',
    clinics_source: 'Source: NFZ waiting-times register (loaded live). Call to confirm before your visit.',
    key_params: 'Key variant parameters',
    locus_map_tag: 'GENOMIC LOCUS & 3D STRUCTURE MAP',
    int_observed: 'CONFIRMED LABORATORY OBSERVATION',
    int_inferred: 'CLINICAL INFERENCE & INTERPRETATION',
    int_boundary: 'PATHOGENICITY CLASS ≠ DIAGNOSIS',
    int_uncertainty: 'UNCERTAINTY & REQUIRED VERIFICATION',
    bc_workspace: 'GenCode® Workspace',
    bc_module_overview: 'Overview & Samples',
    tpl_zestaw11_short: 'Case Set 11: BRCA1 c.3607C>T',
    tpl_cftr_short: 'Case 2: CFTR (F508del)',
    btn_add_case_top: '+ New Case',
    anat_click_hint: 'Click a molecular node (1–3)',
    btn_switch_case: '↺ Switch / Add Clinical Case',
    active_case_subtitle:
      'Structured with progressive disclosure (Level 1: Essential Findings & Pedigree → Level 2: Interpretation & Cascade → Level 3: Provenance & 3D).',
    tab_clinical: 'Clinical View (MD)',
    tab_research: 'Research View (NGS / 3D)',
    tab_patient: 'Patient-Friendly View',
    btn_print: 'Print / PDF',
    patient_badge: 'PATIENT COMMUNICATION — PLAIN & ACCESSIBLE MEDICAL LANGUAGE',
    patient_badge_self: 'YOUR RESULT IN PLAIN WORDS',
    patient_what_it_means_title: '💡 What does this result mean for you and your family?',
    patient_family_note_title: '👨‍👩‍👧‍👦 Explaining family inheritance & diagnostic uncertainty',
    patient_steps_title: '✅ Most important next steps to discuss with your clinician',
    step_pedigree_badge: 'GENOMIC & PEDIGREE VISUALIZATION',
    card_pedigree_title: 'Interactive Genetic Pedigree (Click any family member to inspect)',
    ped_mode_color: 'Clinical Color',
    ped_mode_bw: 'Classic Exam B&W',
    btn_export_svg: 'Download SVG',
    insp_pheno_label: 'Phenotype & clinical history',
    insp_geno_label: 'Genetic status & risk',
    insp_rec_label: 'Diagnostic recommendation',
    lvl2_banner_title:
      'Genotype–Phenotype Interpretation, What-If Cascade Simulator & Family Management Matrix',
    lvl2_banner_sub:
      'Click to expand or collapse detailed clinical justification, scenario simulation, and family member testing protocol.',
    lvl3_banner_title:
      'Molecular Annotations (HGVS / GRCh38 / gnomAD v4.1), 3D Protein Domains & Database Provenance',
    lvl3_banner_sub:
      'Designed for molecular pathologists, bioinformaticians, and quality audit trails (ClinVar IDs, UniProt/AlphaFold 3D, database versions).',
    pro_variant_card_title: 'Molecular Variant Characterization',
    pro_case_prompt_label: 'Original clinical case description (Source text)',
    pro_science_card_title: 'Population & 3D Structural Annotation',
    step_q2_badge: 'CLINICAL INTERPRETATION • GENOTYPE–PHENOTYPE',
    card_q2_title: 'Is there a genetically determined disease in this family?',
    step_sim_badge: 'CLINICAL DECISION SIMULATOR',
    card_sim_title: 'What-If Cascade Simulator',
    sim_desc:
      'Switch the scenario (inherited or de novo variant) to see how the testing plan and relatives\' risk change:',
    sim_btn_germline: 'Scenario A: Variant inherited from a parent',
    sim_btn_somatic: 'Scenario B: De novo variant',
    step_q3_badge: 'FAMILY DIAGNOSTIC MANAGEMENT PLAN',
    card_q3_title: 'Detailed diagnostic recommendations for each family member',
    filter_all: 'All Members',
    filter_urgent: 'Step 1 (first)',
    filter_cascade: 'Step 2–3 (Cascade)',
    filter_cyto: 'Step 4 / Extended',
    th_member: 'Family Member',
    th_status: 'Clinical Status',
    th_priority: 'Priority',
    th_test: 'Recommended Diagnostic Action',
    th_rationale: 'Pathogenetic Rationale'
  }
};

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
    if (!useAi) { status.textContent = dict.ai_off_hint; status.classList.remove('is-warn'); return; }
    const code = input.value.trim();
    if (!code) { status.textContent = dict.ai_code_hint; status.classList.remove('is-warn'); return; }
    const info = await aiRemaining(code);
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
        ? (this.lang === 'pl' ? 'Analiza AI w toku… (do 1–2 min)' : 'AI analysis running… (up to 1–2 min)')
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
        const recoverable = aiErr instanceof AiProxyError && ['upstream', 'bad_output', 'truncated', 'empty_output', 'blocked', 'busy', 'network', 'limit', 'overloaded', 'timeout'].includes(aiErr.code);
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
      if (aiFallback) {
        analyzedCase.aiFallback = aiFallback;
        const ip = (analyzedCase.integrityAndProvenance ||= {});
        const prev = ip.uncertaintyNote || {};
        const plN = `Silnik AI nie odpowiedział poprawnie (${aiFallback}) — raport przygotowały reguły aplikacji i sprawdzenie baz na żywo, bez opisu AI.`;
        const enN = `The AI engine did not answer correctly (${aiFallback}) — this report was prepared by the app's rules and the live database check, without the AI write-up.`;
        ip.uncertaintyNote = { pl: `${plN} ${prev.pl || ''}`.trim(), en: `${enN} ${prev.en || ''}`.trim() };
      }
      if (sourceText && !analyzedCase.rawText?.pl) analyzedCase.rawText = { pl: sourceText, en: sourceText };
      await this.runLiveLookup(analyzedCase, runBtnLabel);
      // the reviewer panel is paid per use — it runs only from its button in the evidence card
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

  /** "Where to go": NFZ genetic clinics for the chosen voivodeship, loaded only after the button is pressed. */
  initClinics() {
    const btn = document.getElementById('btn-show-clinics');
    const panel = document.getElementById('gc-clinics-panel');
    const sel = document.getElementById('gc-clinics-province');
    const out = document.getElementById('gc-clinics-list');
    if (!btn || !panel || !sel || !out || btn.dataset.ready) return;
    btn.dataset.ready = '1';
    for (const [code, name] of PROVINCES) sel.insertAdjacentHTML('beforeend', `<option value="${code}">${name}</option>`);
    btn.addEventListener('click', () => {
      const open = panel.hidden;
      panel.hidden = !open;
      btn.setAttribute('aria-expanded', String(open));
      if (open) sel.focus();
    });
    sel.addEventListener('change', () => this.renderClinics());
  }

  /** Draws the clinic list for the chosen voivodeship (also again after a language switch, from the cache). */
  async renderClinics() {
    const sel = document.getElementById('gc-clinics-province');
    const out = document.getElementById('gc-clinics-list');
    if (!sel || !out) return;
    const pl = this.lang === 'pl';
    if (!sel.value) { out.innerHTML = ''; return; }
    out.textContent = pl ? 'Pobieranie danych z NFZ… (do kilkunastu sekund)' : 'Loading NFZ data… (up to 15–20 seconds)';
    try {
      const list = await fetchClinics(sel.value);
      if (!list.length) { out.textContent = pl ? 'NFZ nie podaje poradni genetycznych w tym województwie — sprawdź województwo sąsiednie.' : 'The NFZ lists no genetic clinics in this voivodeship — check a neighbouring one.'; return; }
      const e = escapeHtml;
      const note = pl
        ? `<p class="gc-clinics-note">${list.length} ${list.length === 1 ? 'poradnia' : list.length % 10 >= 2 && list.length % 10 <= 4 && (list.length % 100 < 12 || list.length % 100 > 14) ? 'poradnie' : 'poradni'}, od najkrótszego średniego czasu oczekiwania. „Średni czas” to dane NFZ dla pacjentów w stanie stabilnym — przy pilnej sprawie lekarz może wpisać na skierowaniu „pilne”; warto też zapytać o termin z listy rezerwowej.</p>`
        : `<p class="gc-clinics-note">${list.length} clinic(s), shortest average wait first. The “average wait” is NFZ data for stable patients — for an urgent case the doctor can mark the referral “urgent”; also ask about cancellations.</p>`;
      out.innerHTML = note + `<ul>${list.map((k) => {
        const map = Number.isFinite(k.lat) && Number.isFinite(k.lon) ? `https://www.openstreetmap.org/?mlat=${k.lat}&mlon=${k.lon}#map=17/${k.lat}/${k.lon}` : '';
        const wait = k.waitDays != null ? `${pl ? 'średni czas oczekiwania' : 'average wait'}: ~${k.waitDays} ${pl ? 'dni' : 'days'}${k.updated ? ` (NFZ, ${e(k.updated)})` : ''}` : (pl ? 'czas oczekiwania: brak danych NFZ' : 'waiting time: no NFZ data');
        const phone = k.tel ? `<a class="gc-clinic-link" href="tel:${e(k.tel.href)}">☎ ${e(k.tel.text)}</a>` : k.phone ? `☎ ${e(k.phone)}` : '';
        const mapLink = map ? `<a class="gc-clinic-link" href="${e(map)}" target="_blank" rel="noopener" aria-label="${pl ? 'Mapa' : 'Map'}: ${e(k.provider)}">🗺 ${pl ? 'mapa' : 'map'}</a>` : '';
        return `<li><b>${e(k.provider)}</b>${k.children ? ` <span class="gc-clinic-kids">${pl ? 'dla dzieci' : 'for children'}</span>` : ''}
          <div>${e(k.address)}, ${e(k.town)}</div>
          <div class="gc-clinic-actions">${phone}${mapLink}</div>
          <div class="gc-ev-muted">${wait}</div></li>`;
      }).join('')}</ul>`;
    } catch (err) {
      out.textContent = pl ? 'Nie udało się pobrać danych z NFZ. Spróbuj ponownie albo zadzwoń na infolinię NFZ: 800 190 590.' : 'Could not load NFZ data. Try again or call the NFZ hotline: 800 190 590.';
    }
  }

  /** Built-in demo cases may carry authored HTML; everything else (uploaded, AI, links) is escaped. */
  htmlOf(t) {
    return CASES_DATA[this.activeCase?.id] ? String(t ?? '') : escapeHtml(t);
  }

  /**
   * Overview tiles for cases that do not carry their own telemetry (AI-written cases, older saved cases):
   * every value comes from the case itself (database check, inheritance, family plan) — nothing invented.
   */
  telemetryDefaults(c) {
    const both = (pl, en) => ({ pl, en });
    const live = c.live || {};
    const sci = c.scienceAnalysis || {};
    const v = c.variant || {};
    const inhPl = String(c.inheritanceMode?.pl || '').split(' — ')[0];
    const inhEn = String(c.inheritanceMode?.en || c.inheritanceMode?.pl || '').split(' — ')[0];
    const af = sci.gnomad?.globalAF;
    const cond1 = live.kind === 'cnv'
      ? { title: both('Częstość w populacji', 'Population frequency'), sub: both('CNV — gnomAD-SV nie jest sprawdzany', 'CNV — gnomAD-SV not checked'), val: 'n/d', unit: '' }
      : af && !/nie|do weryfik|not/i.test(String(af))
        ? { title: both('Częstość gnomAD v4', 'gnomAD v4 frequency'), sub: both('populacja ogólna', 'general population'), val: String(af).split(' ')[0], unit: 'AF' }
        : { title: both('Częstość w populacji', 'Population frequency'), sub: both('nie sprawdzono', 'not checked'), val: 'n/d', unit: '' };
    const step1 = (c.pedigreeMembers || []).find((m) => m.priority === 'step1' && !m.proband) || (c.pedigreeMembers || []).find((m) => !m.proband);
    const stepPl = step1?.testMethod?.pl || c.patientReport?.simpleSteps?.pl?.[0] || '';
    // English only when it really is English (AI cases copy the Polish text into "en" until translated)
    const realEn = (en, pl) => (en && en !== pl && !/[ąćęłńóśźż]/i.test(en) ? en : '');
    const stepEn = realEn(step1?.testMethod?.en, step1?.testMethod?.pl) || realEn(c.patientReport?.simpleSteps?.en?.[0], c.patientReport?.simpleSteps?.pl?.[0]);
    const firstSentence = (t) => (String(t || '').match(/^.*?[.!?](\s|$)/) || [String(t || '')])[0].trim();
    return {
      condHeading: both('Parametry wariantu i rodziny', 'Variant & family parameters'),
      cond1,
      widePill: { title: both('Model dziedziczenia i plan dla rodziny', 'Inheritance model & family plan'), sub: both(inhPl || 'do ustalenia', inhEn || 'to be determined'), pill: both('KROK 1: KONSULTACJA GENETYCZNA', 'STEP 1: GENETIC COUNSELLING') },
      gauge: { title: both('Ryzyko dla krewnych', 'Risk for relatives'), sub: both('krewni I stopnia', 'first-degree relatives'), target: both(stepPl ? firstSentence(stepPl).replace(/^Krok \d+:\s*/, '') : 'plan ustala lekarz genetyk', stepEn ? firstSentence(stepEn).replace(/^Step \d+:\s*/, '') : 'plan set by the clinical geneticist') },
      actionBanner: {
        title: both('Następny krok: omówienie wyniku w poradni genetycznej', 'Next step: discuss the result at a genetic counselling clinic'),
        desc: both(firstSentence(c.q2Analysis?.verdictBanner?.pl) || 'Wynik wymaga omówienia z lekarzem genetykiem.', firstSentence(realEn(c.q2Analysis?.verdictBanner?.en, c.q2Analysis?.verdictBanner?.pl)) || 'The result needs to be discussed with a clinical geneticist.'),
        cta: both('Przejdź do raportu i rodowodu ↓', 'Go to the report and pedigree ↓')
      },
      card3sub: v.sampleSource?.pl ? both(v.sampleSource.pl, v.sampleSource.en || v.sampleSource.pl) : both('Materiał: nie podano w wyniku', 'Sample: not stated in the report')
    };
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
    const c = this.activeCase;
    if (!c) return;
    // Never borrow another case's telemetry: missing fields are shown as "—", not demo values
    const t0 = c.dashboardTelemetry || {};
    const v = c.variant || {};
    const pl = this.lang === 'pl';
    const ND = '—';
    // fill what the case does not provide (AI cases have no overview data of their own)
    const D = CASES_DATA[c.id] ? {} : this.telemetryDefaults(c);
    const has = (x) => x && (typeof x !== 'object' || Object.values(x).some((y) => y !== undefined && y !== null && y !== '' && y !== '—'));
    const pickObj = (a, b) => {
      if (!has(a)) return b;
      if (!b || typeof a !== 'object') return a;
      const out = { ...b };
      for (const [k, val] of Object.entries(a)) if (has(val)) out[k] = val;
      return out;
    };
    const t = { ...t0 };
    for (const k of ['condHeading', 'cond1', 'widePill', 'gauge', 'actionBanner']) if (D[k]) t[k] = pickObj(t0[k], D[k]);
    if (D.card3sub && !has(t0.card3?.sub)) t.card3 = { ...(t0.card3 || {}), sub: D.card3sub };

    const setTxt = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.textContent = val === undefined || val === null || val === '' ? ND : this.lang === 'en' ? toEn(val) : val;
    };
    const pick = (obj) => (typeof obj === 'object' && obj !== null ? obj[this.lang] || obj.pl : obj);

    setTxt('mydna-sample-code', [t.caseCode, t.sampleId].filter(Boolean).join(' • '));
    setTxt('mydna-qc-pill', pick(t.qcStatus));
    setTxt('mydna-greeting-title', c.title?.[this.lang] || '');
    // the full inheritance sentence is in the evidence card; elsewhere only its short form (no 4× repetition)
    const inhShort = String(c.inheritanceMode?.[this.lang] || c.inheritanceMode?.pl || '').split(' — ')[0];
    setTxt('mydna-greeting-sub', `${c.category?.[this.lang] || ''} • ${inhShort}`);

    setTxt('vital-1-title', pick(t.card1?.title) || (pl ? 'Gen / Locus' : 'Gene / Locus'));
    setTxt('vital-1-sub', t.card1?.sub || [v.gene, v.hgvs_c].filter(Boolean).join(' • '));
    setTxt('vital-1-val', t.card1?.badgeVal || v.gene);
    setTxt('vital-1-unit', t.card1?.badgeUnit || ' ');

    setTxt('vital-2-title', pick(t.card2?.title) || (pl ? 'Klasyfikacja ACMG' : 'ACMG Classification'));
    setTxt('vital-2-sub', t.card2?.sub || (pl ? 'do weryfikacji' : 'to verify'));
    setTxt('vital-2-val', t.card2?.badgeVal);
    setTxt('vital-2-unit', t.card2?.badgeUnit || ' ');

    setTxt('vital-3-title', pick(t.card3?.title) || (pl ? 'Materiał / pochodzenie' : 'Sample / origin'));
    setTxt('vital-3-sub', pick(t.card3?.sub));
    setTxt('vital-3-val', t.card3?.badgeVal || v.germlineLikelihood);
    setTxt('vital-3-unit', t.card3?.badgeUnit || ' ');

    setTxt('conditions-heading', pick(t.condHeading));
    setTxt('conditions-subcount', pick(t.condSubcount));

    setTxt('cond-1-title', pick(t.cond1?.title));
    setTxt('cond-1-sub', pick(t.cond1?.sub));
    setTxt('cond-1-val', t.cond1?.val);
    setTxt('cond-1-unit', pick(t.cond1?.unit));

    setTxt('cond-2-title', pick(t.cond2?.title));
    setTxt('cond-2-sub', pick(t.cond2?.sub));
    setTxt('cond-2-val', t.cond2?.val);
    setTxt('cond-2-unit', pick(t.cond2?.unit));

    const setRulerTick = (rulerId, activeIdx = 5) => {
      const ruler = document.getElementById(rulerId);
      if (!ruler) return;
      const spans = ruler.querySelectorAll('span');
      spans.forEach((s, idx) => {
        s.classList.toggle('active', idx + 1 === activeIdx);
      });
    };
    setRulerTick('cond-1-ruler', t.cond1?.activeTick || 2);
    setRulerTick('cond-2-ruler', t.cond2?.activeTick || 7);

    setTxt('cond-sleep-title', pick(t.widePill?.title));
    setTxt('cond-sleep-sub', String(pick(t.widePill?.sub) || '').split(' — ')[0]);
    setTxt('cond-sleep-pill', pick(t.widePill?.pill));

    setTxt('cond-act-title', pick(t.gauge?.title));
    setTxt('cond-act-sub', pick(t.gauge?.sub));
    setTxt('cond-act-val', t.gauge?.val);
    setTxt('cond-act-unit', pick(t.gauge?.unit));
    setTxt('cond-act-target', pick(t.gauge?.target));

    const arcEl = document.getElementById('mydna-activity-arc');
    if (arcEl && t.gauge?.dashArray) {
      arcEl.setAttribute('stroke-dasharray', t.gauge.dashArray);
    }

    // Locus / domain mini-map labels (case-defined, defaults restored otherwise)
    const lm = t.locusMap || {};
    ['d1', 'd2', 'd3', 's1', 's2'].forEach((k) => setTxt('lm-' + k, lm[k] ? pick(lm[k]) : ND));
    setTxt('relax-banner-title', pick(t.actionBanner?.title));
    setTxt('relax-banner-desc', pick(t.actionBanner?.desc));
    setTxt('btn-relax-action', pick(t.actionBanner?.cta));

    // Update 3D Anatomical Hotspots
    if (!Array.isArray(t.hotspots) || !t.hotspots.length) {
      setTxt('anatomy-card-title', v.gene ? `${pl ? 'Locus' : 'Locus'} — ${v.gene}` : ND);
      setTxt('anatomy-card-sub', ND);
      setTxt('anatomy-card-locus', v.genomic_grch38);
    } else {
      t.hotspots.forEach((hData, idx) => {
        const btn = document.getElementById(`hotspot-${idx + 1}`);
        if (!btn) return;
        btn.style.top = hData.top;
        btn.style.left = hData.left;
        const hTitle = pick(hData.title);
        const hSub = pick(hData.sub);
        btn.setAttribute('data-hotspot-title', hTitle);
        btn.setAttribute('data-hotspot-sub', hSub);
        btn.setAttribute('data-hotspot-locus', hData.locus || '');
        if (idx === 0) {
          document.querySelectorAll('.mydna-hotspot').forEach((el) => el.classList.remove('active'));
          btn.classList.add('active');
          setTxt('anatomy-card-title', hTitle);
          setTxt('anatomy-card-sub', hSub);
          setTxt('anatomy-card-locus', hData.locus || '');
        }
      });
    }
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
    this.renderPedigree();
    if (this.selectedMemberId) {
      this.selectPedigreeMember(this.selectedMemberId);
    }
    this.renderProfessionalView();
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

  /** One card at the top: variant, ClinVar, gnomAD, predictors, OMIM, inheritance, ACMG — each with where it came from. */
  renderEvidenceSummary() {
    if (this._reviewOK === undefined) {
      this._reviewOK = null;
      reviewAvailable().then((ok) => { this._reviewOK = ok; if (ok) this.renderEvidenceSummary(); }).catch(() => { this._reviewOK = false; });
    }
    const box = document.getElementById('gc-evidence');
    const c = this.activeCase;
    if (!box) return;
    if (!c || CASES_DATA[c.id]) { box.hidden = true; box.innerHTML = ''; return; } // demo cases keep their own layout
    const pl = this.lang === 'pl';
    const esc = escapeHtml;
    const TAGS = {
      db: [pl ? 'z bazy' : 'database', 'db'],
      lab: [pl ? 'z wyniku' : 'from report', 'lab'],
      ai: ['AI', 'ai'],
      inferred: [pl ? 'wywnioskowane' : 'inferred', 'inf'],
      none: [pl ? 'brak danych' : 'no data', 'none']
    };
    const tag = (k) => `<span class="gc-src gc-src-${TAGS[k][1]}">${TAGS[k][0]}</span>`;
    const v = c.variant || {};
    const sci = c.scienceAnalysis || {};
    const live = c.live || {};
    const checked = live.kind === 'small' || live.kind === 'cnv';
    const fromText = c.analysisSource === 'ai' ? 'ai' : 'lab';
    const rows = [];
    const row = (label, html, k) => rows.push(`<div class="gc-ev-row"><div class="gc-ev-k">${label}</div><div class="gc-ev-v">${html}</div><div class="gc-ev-s">${tag(k)}</div></div>`);

    // HGVS check (VariantValidator)
    const vvBadge = (h) => {
      if (!h) return '';
      if (h.status === 'valid') return `<div class="gc-vv gc-vv-ok">✓ ${pl ? 'zapis zgodny z sekwencją referencyjną' : 'matches reference'} (${esc(h.source || 'VariantValidator')})${h.protein ? ` • ${esc(String(h.protein).split(':').pop())}` : ''}</div>`;
      if (h.status === 'corrected') return `<div class="gc-vv gc-vv-warn">⚠ ${pl ? 'zapis znormalizowany' : 'normalised'}: ${esc(h.input.split(':').pop())} → <b>${esc(h.normalized.split(':').pop())}</b>${h.protein ? ` • ${esc(h.protein.split(':').pop())}` : ''}</div>`;
      if (h.status === 'invalid') return `<div class="gc-vv gc-vv-bad">✗ ${pl ? 'błędny zapis — nie zgadza się z sekwencją referencyjną' : 'invalid notation'}: ${esc(h.reason)} (${esc(h.source || 'VariantValidator')}). ${pl ? 'Porównaj z oryginałem wyniku (literówka / OCR); dane z baz mogą dotyczyć innego wariantu.' : 'Check the original report.'}</div>`;
      return `<div class="gc-ev-muted">${pl ? 'VariantValidator: nie sprawdzono' : 'VariantValidator: not checked'}</div>`;
    };
    const vvP = (h) => (h && h.proteinMismatch ? `<div class="gc-vv gc-vv-warn">⚠ ${pl ? 'białko w wyniku' : 'protein in report'} ${esc(h.labProtein)} ≠ ${pl ? 'przewidywane' : 'predicted'} ${esc(h.protein.split(':').pop())}</div>` : '');
    const vvList = Array.isArray(sci.variants) ? sci.variants : [];

    // Variant
    const placeholder = (x) => !x || x === '—' || /^Gen \/ Locus$|nieodczytany|Wariant z opisu/i.test(x);
    const varTxt = [v.gene, v.hgvs_c, v.hgvs_p].filter((x) => !placeholder(x)).join(' ') || (pl ? 'nie znaleziono wariantu w opisie' : 'no variant found in the text');
    // the transcript field comes from the AI, which sometimes adds a genome build the report never gave;
    // the build shown is the one in the position field (set by the live check: given or inferred)
    const noBuild = (x) => String(x || '').replace(/\s*[(\[]\s*(GRCh3[78]|hg19|hg38)\s*[)\]]/gi, '').trim();
    const digits = (x) => String(x || '').replace(/[^0-9]/g, '');
    const trTxt = v.transcript && v.transcript !== '—' ? noBuild(v.transcript) : '';
    const posTxt = v.genomic_grch38 && v.genomic_grch38 !== '—' ? v.genomic_grch38 : '';
    const sameSpot = trTxt && posTxt && digits(trTxt) && digits(posTxt).startsWith(digits(trTxt).slice(0, 14));
    const where = [sameSpot ? '' : trTxt, posTxt].filter(Boolean).join(' • ');
    row(pl ? 'Wariant' : 'Variant', `<b>${esc(varTxt || '—')}</b>${v.germlineLikelihood ? ` <span class="gc-ev-muted">• ${esc(v.germlineLikelihood)}</span>` : ''}${where ? `<div class="gc-ev-muted">${esc(where)}${checked && live.vep ? ` ${tag('db')}` : ''}</div>` : ''}${vvBadge(vvList[0]?.hgvsCheck)}${vvP(vvList[0]?.hgvsCheck)}`, vvList[0]?.hgvsCheck?.status === 'invalid' ? 'none' : fromText);

    // ClinVar
    const cv = sci.clinvar || {};
    const cvUrl = /^https:\/\/www\.ncbi\.nlm\.nih\.gov\/clinvar\/variation\/\d+\/$/.test(cv.url || '') ? cv.url : '';
    const cvId = cv.variationId && cv.variationId !== '—' ? (cvUrl ? `<a href="${cvUrl}" target="_blank" rel="noopener">${esc(cv.variationId)}</a>` : esc(cv.variationId)) : '';
    const stars = (String(cv.stars || '').match(/★+/) || [''])[0];
    // CNV: overlapping ClinVar entries are other people's results — distribution, no bold class, no stars
    if (checked && live.kind === 'cnv') {
      const [main, note] = String(this.lang === 'en' ? toEn(cv.significance || '—') : cv.significance || '—').split(' — ');
      row('ClinVar', `${esc(main)}${note ? `<div class="gc-ev-muted">${esc(note)}</div>` : ''}`, 'db');
    } else
    row('ClinVar', checked ? `<b>${esc(String(cv.significance || '—').split(' — ')[0])}</b> ${stars ? `<span class="gc-ev-stars">${stars}</span>` : ''} ${cvId}` : `<span class="gc-ev-muted">${esc(cv.significance || (pl ? 'nie sprawdzono' : 'not checked'))}</span>`, checked && cvId ? 'db' : checked ? 'db' : 'none');

    // further variants (each checked on its own)
    const vs = Array.isArray(sci.variants) ? sci.variants : [];
    if (vs.length > 1) {
      for (const x of vs.slice(1)) {
        const xUrl = /^https:\/\/www\.ncbi\.nlm\.nih\.gov\/clinvar\/variation\/\d+\/$/.test(x.clinvar?.url || '') ? x.clinvar.url : '';
        const xId = x.clinvar ? (xUrl ? `<a href="${xUrl}" target="_blank" rel="noopener">${esc(x.clinvar.accession)}</a>` : esc(x.clinvar.accession)) : '';
        row(
          `${pl ? 'Wariant' : 'Variant'} ${x.n}`,
          `<b>${esc([x.gene, x.hgvsc, x.hgvsp].filter(Boolean).join(' '))}</b>${x.error ? ` <span class="gc-ev-muted">(${pl ? 'nie rozpoznano w VEP' : 'not recognised by VEP'})</span>` : ''}` +
            `<div>ClinVar: ${x.clinvar ? `<b>${esc(x.clinvar.classification)}</b> ${'★'.repeat(x.clinvar.stars || 0)} ${xId}` : `<span class="gc-ev-muted">${pl ? 'nie znaleziono' : 'not found'}</span>`}` +
            `${x.gnomadAF ? ` · gnomAD: <b>${esc(x.gnomadAF)}</b>${x.hom ? ` (${pl ? 'homozygoty' : 'homozygotes'}: ${x.hom})` : ''}` : ''}</div>` +
            (x.ambiguous ? `<div class="gc-ev-warn">${pl ? 'gen niejasny — sprawdź w wyniku' : 'gene unclear — check the report'}</div>` : '') +
            vvBadge(x.hgvsCheck) + vvP(x.hgvsCheck),
          x.clinvar || x.vcf ? 'db' : fromText
        );
      }
    }
    if (c.compoundHet) {
      const ch = c.compoundHet;
      const phaseTxt = ch.phase === 'trans' ? (pl ? 'w trans — złożona heterozygota (z opisu)' : 'in trans — compound heterozygous (from report)')
        : ch.phase === 'cis' ? (pl ? 'w cis — ten sam allel (z opisu)' : 'in cis — same allele (from report)')
        : (pl ? 'faza nieznana — cis czy trans rozstrzyga badanie rodziców' : 'phase unknown — test the parents');
      row(pl ? 'Układ wariantów' : 'Phase', `<b>${esc(ch.gene)}: ${esc(ch.variants.join(' + '))}</b><div class="${ch.phase === 'unknown' ? 'gc-ev-warn' : 'gc-ev-muted'}">${phaseTxt}</div>`, ch.phase === 'unknown' ? 'none' : 'lab');
    }

    // gnomAD
    const gn = sci.gnomad || {};
    if (live.kind !== 'cnv') row('gnomAD v4', checked && gn.globalAF ? `<b>${esc(gn.globalAF)}</b>` : `<span class="gc-ev-muted">${pl ? 'nie sprawdzono' : 'not checked'}</span>`, checked && live.gnomad ? 'db' : 'none');

    // Predictors
    const pr = sci.predictors;
    if (pr && Array.isArray(pr.rows) && pr.rows.length) {
      const pick = pr.rows.filter((r) => /REVEL|AlphaMissense|SpliceAI|CADD/.test(r.name)).slice(0, 4);
      row(pl ? 'Predyktory' : 'Predictors', pick.map((r) => `${esc(r.name.replace(' (phred)', '').replace(' (maks. Δ)', ''))} <b>${esc(r.value)}</b>${r.code ? ` <span class="gc-pred-${r.code === 'PP3' ? 'pp3' : 'bp4'}">${esc(r.code)}</span>` : ''}`).join(' · ') + (pr.lof ? `<div class="gc-ev-muted">${pl ? 'wariant LoF — predyktory missense nie dotyczą' : 'LoF variant — missense predictors do not apply'}</div>` : ''), 'db');
    }

    // OMIM
    if (Array.isArray(sci.omim) && sci.omim.length) {
      const seen = new Set();
      const items = [];
      for (const r of sci.omim) for (const ph of r.phenotypes || []) {
        if (seen.has(ph.mim)) continue;
        seen.add(ph.mim);
        items.push(`${/^\d{6}$/.test(ph.mim) ? `<a href="https://omim.org/entry/${ph.mim}" target="_blank" rel="noopener">#${ph.mim}</a>` : ''} ${esc(ph.name)}${ph.inheritancePl ? ` <span class="gc-ev-muted">(${esc(pl ? ph.inheritancePl : ph.inheritanceEn)})</span>` : ''}`);
      }
      if (items.length || checked) row('OMIM', items.length ? items.slice(0, 4).join('<br>') + (items.length > 4 ? `<div class="gc-ev-muted">+${items.length - 4} ${pl ? 'więcej w Poziomie 3' : 'more in Level 3'}</div>` : '') : `<span class="gc-ev-muted">${pl ? 'brak chorób przypisanych do genu' : 'no linked diseases'}</span>`, 'db');
    }

    // ClinGen (expert-panel curations: gene-disease validity, dosage sensitivity)
    const cgx = sci.clingen;
    if (cgx && (Object.keys(cgx.genes || {}).length || (cgx.regions || []).length || sci.clingenCnvNote)) {
      const HI = { 3: pl ? 'wystarczające' : 'sufficient', 2: pl ? 'pewne' : 'some', 1: pl ? 'mało' : 'little', 0: pl ? 'brak' : 'none', 30: 'AR', 40: pl ? 'mało prawdopodobna' : 'unlikely' };
      const clsCol = (k) => (/Definitive|Strong/.test(k) ? 'gc-cg-strong' : /Moderate/.test(k) ? 'gc-cg-mod' : 'gc-cg-weak');
      const lines = [];
      const isCnv = live.kind === 'cnv';
      // CNV: region + conclusion first, then only genes that matter for dosage (max 5)
      if (isCnv) {
        for (const r of (cgx.regions || []).slice(0, 2)) lines.push(`<b>${esc(r.name)}</b> <span class="gc-ev-muted">(${esc(r.id)}${r.overlap != null ? `, ${pl ? 'pokrycie' : 'overlap'} ${r.overlap}%` : ''}) HI: ${esc(HI[r.hi] ?? '—')} • TS: ${esc(HI[r.ts] ?? '—')}</span>`);
        if (sci.clingenCnvNote) lines.push(`<span class="gc-ev-muted">${esc(sci.clingenCnvNote)}</span>`);
      }
      const geneEntries = Object.entries(cgx.genes || {}).filter(([, e]) => !isCnv || (e.dosage && [2, 3, 30].includes(e.dosage.hi)) || (e.dosage && [2, 3].includes(e.dosage.ts))).slice(0, isCnv ? 5 : 10);
      for (const [g, e] of geneEntries) {
        const vals = (e.validity || []).slice(0, 4).map((v) => `${esc(v.d)} <span class="gc-ev-muted">(${esc(v.moi)})</span> <span class="gc-cg ${clsCol(v.cls)}">${esc(v.cls)}</span>`);
        const dose = e.dosage && live.kind === 'cnv' ? ` <span class="gc-ev-muted">HI: ${esc(HI[e.dosage.hi] ?? '—')} • TS: ${esc(HI[e.dosage.ts] ?? '—')}</span>` : '';
        if (vals.length || dose) lines.push(`<b>${esc(g)}</b>: ${vals.join('; ') || (pl ? 'brak kuracji związku z chorobą' : 'no validity curation')}${dose}`);
      }
      if (!isCnv) {
        for (const r of (cgx.regions || []).slice(0, 3)) lines.push(`<b>${esc(r.name)}</b> <span class="gc-ev-muted">(${esc(r.id)}) HI: ${esc(HI[r.hi] ?? '—')} • TS: ${esc(HI[r.ts] ?? '—')}</span>`);
      }
      row('ClinGen', `${lines.join('<br>') || '—'}<div class="gc-ev-muted">${pl ? 'kopia danych z' : 'snapshot'} ${esc(cgx.created || '')} • <a href="https://search.clinicalgenome.org" target="_blank" rel="noopener">clinicalgenome.org</a></div>`, 'db');
    }

    // Inheritance
    const src = c.inheritanceSource;
    const inhKind = src === 'omim' || src === 'omim-mixed' || src === 'ai+omim' || src === 'clingen' ? 'db' : src === 'ai' || (!src && c.analysisSource === 'ai') ? 'ai' : 'inferred';
    const conflict = c.inheritanceConflict ? `<div class="gc-ev-warn">${pl ? `Uwaga: AI podała ${esc(c.inheritanceConflict.ai)}, a bazy: ${esc(c.inheritanceConflict.omim)} — przyjęto dane z baz, sprawdź opis AI.` : `AI said ${esc(c.inheritanceConflict.ai)}, OMIM says ${esc(c.inheritanceConflict.omim)} — OMIM used.`}</div>` : '';
    row(pl ? 'Dziedziczenie' : 'Inheritance', `<b>${esc(c.inheritanceMode?.[this.lang] || c.inheritanceMode?.pl || '—')}</b>${inhKind === 'inferred' ? `<div class="gc-ev-muted">${pl ? 'wywnioskowane ze słów w opisie — sprawdź w wyniku lub OMIM' : 'guessed from words in the text — verify'}</div>` : ''}${conflict}`, src === 'ai+omim' ? 'ai' : inhKind);

    // ACMG
    const cls = v.classification?.[this.lang] || v.classification?.pl || '';
    const unclassified = !cls || /niesklasyfik|not classified/i.test(cls);
    row('ACMG', unclassified ? `<span class="gc-ev-muted">${pl ? 'przyjmij klasyfikację z wyniku laboratorium (GenCode jej nie liczy)' : 'take the classification from the lab report'}</span>` : esc(cls), unclassified ? 'none' : fromText);

    // Independent review (Claude Opus 5.5)
    const rv = c.review;
    let reviewHtml = '';
    if (rv && !rv.error) {
      const VV = { zgodny: [pl ? 'zgodny z bazami' : 'consistent', 'ok'], uwagi: [pl ? 'są uwagi' : 'issues', 'warn'], istotne_bledy: [pl ? 'istotne błędy' : 'serious errors', 'bad'] };
      const S = { wysoka: 'bad', srednia: 'warn', niska: 'low' };
      const order = { wysoka: 0, srednia: 1, niska: 2 };
      const issuesHtml = (list) => (list.length ? `<ul class="gc-rev-list">${[...list].sort((a, b) => (order[a.severity] ?? 3) - (order[b.severity] ?? 3)).map((i) => `<li class="gc-rv-${S[i.severity] || 'low'}"><b>${esc(i.where)}</b>: ${esc(i.claim)}<div class="gc-ev-muted">${pl ? 'Fakty' : 'Facts'}: ${esc(i.evidence)}</div><div>${pl ? 'Poprawka' : 'Fix'}: ${esc(i.fix)}</div></li>`).join('')}</ul>` : '');
      const verdictChip = (v) => { const x = VV[v] || [esc(v || '—'), 'warn']; return `<span class="gc-rev-verdict gc-rv-${x[1]}">${x[0]}</span>`; };
      const meta = `<span class="gc-ev-muted">${esc(rv.at || '')}${rv.cached ? (pl ? ' • z pamięci (bez opłaty)' : ' • cached (free)') : rv.costUsd ? ` • ${pl ? 'koszt ok.' : 'cost approx.'} ${rv.costUsd.toFixed(2)} USD` : ''}${rv.stale ? (pl ? ' • nieaktualna — bazy sprawdzono ponownie' : ' • stale') : ''}</span>`;
      const ERR = { no_credits: pl ? 'brak środków na koncie Anthropic — doładuj w console.anthropic.com → Billing' : 'no Anthropic credits', bad_key: pl ? 'nieprawidłowy klucz Anthropic' : 'invalid Anthropic key', rate_limited: pl ? 'limit zapytań — spróbuj za chwilę' : 'rate limited', overloaded: pl ? 'Anthropic chwilowo przeciążony — spróbuj za chwilę' : 'overloaded' };
      const body = Array.isArray(rv.panel)
        ? rv.panel.map((p) => `<details class="gc-rev-role" ${p.verdict && p.verdict !== 'zgodny' ? 'open' : ''}><summary><b>${esc(p.name)}</b> ${p.error ? `<span class="gc-ev-warn">${esc(ERR[p.error] || `${pl ? 'błąd' : 'error'} (${p.error})`)}</span>` : `${verdictChip(p.verdict)} <span class="gc-ev-muted">${p.issues.length} ${pl ? 'uwag' : 'issues'}</span>`}</summary>${p.error ? '' : `<div>${esc(p.summary)}</div>${issuesHtml(p.issues)}`}</details>`).join('')
        : `<div>${esc(rv.summary)}</div>${issuesHtml(rv.issues || [])}`;
      reviewHtml = `<div class="gc-rev">
        <div class="gc-rev-head"><b>${Array.isArray(rv.panel) ? (pl ? 'Panel recenzentów' : 'Review panel') : (pl ? 'Recenzja' : 'Review')}: Claude Opus 5.5</b> ${verdictChip(rv.verdict)} ${meta}</div>
        ${body}
        <div class="gc-ev-muted">${pl ? 'Recenzja AI porównuje raport z danymi z baz; nie zastępuje oceny lekarza.' : 'AI review against database facts; not a clinical opinion.'}</div>
      </div>`;
    } else if (rv && rv.error) {
      const RE = {
        no_code: pl ? 'recenzja wymaga kodu dostępu AI — wpisz go w oknie „Dodaj wynik badania” i wykonaj analizę AI' : 'the review needs the AI access code',
        bad_code: pl ? 'nieprawidłowy kod dostępu' : 'invalid access code',
        review_limit: pl ? 'dzienny limit recenzji wykorzystany — spróbuj jutro' : 'daily review limit reached',
        code_check_not_configured: pl ? 'worker recenzji nie ma skonfigurowanego sprawdzania kodu (instrukcja: worker/README.md)' : 'review worker: code check not configured'
      };
      reviewHtml = `<div class="gc-rev"><span class="gc-ev-warn">${pl ? 'Recenzja nie powiodła się' : 'Review failed'}: ${esc(RE[rv.error] || rv.error)}.</span></div>`;
    }
    const canReview = this._reviewOK === true && !CASES_DATA[c.id];

    const when = live.checkedAt ? `${pl ? 'Bazy sprawdzone na żywo' : 'Databases checked live'}: ${esc(live.checkedAt)}` : (pl ? 'Nie sprawdzono w bazach' : 'Not checked in databases');
    box.innerHTML = `
      <div class="gc-ev-head">
        <h2 id="gc-evidence-title">${pl ? 'Podsumowanie dowodów' : 'Evidence summary'}</h2>
        <span class="gc-ev-when">${when}</span>
      </div>
      <div class="gc-ev-legend">${tag('db')} ${pl ? 'baza danych (na żywo)' : 'live database'} · ${tag('lab')} ${pl ? 'tekst wyniku' : 'report text'} · ${tag('ai')} ${pl ? 'napisane przez AI' : 'written by AI'} · ${tag('inferred')} ${pl ? 'wywnioskowane z opisu' : 'inferred from the text'}</div>${!pl && c.analysisSource === 'ai' && Object.keys(collectUntranslated(c)).length ? `<div class="gc-ev-warn">The narrative of this report (patient text, information sheet, reasoning) was written by the AI in Polish and is shown as written; database data, labels and the family plan are in English.</div>` : ''}
      <div class="gc-ev-rows">${rows.join('')}</div>
      ${reviewHtml}
      <div class="gc-ev-actions">
        ${canReview ? `<button type="button" class="btn-outline-pill" data-ev="review" title="${pl ? 'Trzech recenzentów AI (płatne, ok. 0,10–0,30 USD za przypadek; powtórka tego samego raportu bez opłaty)' : 'Three AI reviewers (paid, ~0.10–0.30 USD per case)'}">🔍 ${rv && !rv.error ? (pl ? 'Powtórz recenzję (panel Opus)' : 'Review again (Opus panel)') : (pl ? 'Panel recenzentów: Claude Opus 5.5' : 'Review panel: Claude Opus 5.5')}</button>` : ''}
        <button type="button" class="btn-outline-pill" data-ev="details">${pl ? 'Szczegóły dowodów (Poziom 3) ↓' : 'Evidence details (Level 3) ↓'}</button>
        ${!CASES_DATA[c.id] && c.analysisSource === 'ai' && aiProxyEnabled() && Object.keys(collectUntranslated(c)).length ? `<button type="button" class="btn-outline-pill" data-ev="translate" title="${pl ? 'Tłumaczenie tekstów AI na angielski (zużywa 1 analizę z dziennego limitu)' : 'AI translation of the Polish texts (uses 1 analysis from the daily limit)'}">🌐 ${pl ? 'Przetłumacz na angielski (AI)' : 'Translate to English (AI)'}</button>` : ''}
        ${CASES_DATA[c.id] || this.role !== 'clinician' ? '' : `<button type="button" class="btn-outline-pill" data-ev="share">🔗 ${pl ? 'Udostępnij pacjentowi' : 'Share with patient'}</button>`}
        <button type="button" class="btn-outline-pill" data-ev="print">🖨️ ${pl ? 'Drukuj / PDF' : 'Print / PDF'}</button>
        ${CASES_DATA[c.id] ? '' : `<button type="button" class="btn-outline-pill" data-ev="recheck">🔄 ${pl ? 'Sprawdź w bazach' : 'Check databases'}</button>`}
      </div>`;
    box.hidden = false;
    box.querySelector('[data-ev="details"]')?.addEventListener('click', () => {
      this.setLevel3Expanded(true);
      document.getElementById('level3-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    box.querySelector('[data-ev="recheck"]')?.addEventListener('click', () => document.getElementById('btn-live-check')?.click());
    box.querySelector('[data-ev="share"]')?.addEventListener('click', () => document.getElementById('btn-share-patient')?.click());
    box.querySelector('[data-ev="print"]')?.addEventListener('click', () => document.getElementById('btn-print-report')?.click());
    box.querySelector('[data-ev="translate"]')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      if (btn.disabled) return;
      let code = '';
      try { code = localStorage.getItem(AI_CODE_KEY) || ''; } catch (err) { /* storage blocked */ }
      if (!code) { btn.textContent = pl ? 'Brak zapisanego kodu AI — wykonaj najpierw analizę AI' : 'No saved AI code — run an AI analysis first'; return; }
      btn.disabled = true;
      btn.textContent = pl ? 'Tłumaczenie… (do 1–2 min)' : 'Translating… (up to 1–2 min)';
      try {
        await translateCaseToEnglish(c, code);
        if (this.onCaseAnalyzed && !CASES_DATA[c.id]) this.onCaseAnalyzed(c); // save + re-render
        else this.renderActiveCase();
        // show the result at once: switch the report to English (PL / EN switch in the top bar goes back)
        this.setLanguage('en');
        const head = document.getElementById('gc-evidence');
        if (head) head.insertAdjacentHTML('afterbegin', '<div class="gc-ev-ok" role="status">✓ The report has been translated into English. Use PL / EN in the top bar to switch languages.</div>');
      } catch (err) {
        btn.disabled = false;
        btn.textContent = `${pl ? 'Tłumaczenie nie powiodło się' : 'Translation failed'} (${err.code || 'error'})`;
      }
    });
    box.querySelector('[data-ev="review"]')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      if (btn.disabled) return;
      // paid per use: the cost is confirmed at the moment of the decision, not shown on the card all the time
      if (!window.confirm(pl ? 'Panel trzech recenzentów AI (Claude Opus) kosztuje ok. 0,10–0,30 USD za przypadek (powtórka tego samego raportu jest bezpłatna). Uruchomić recenzję?' : 'The three-reviewer AI panel (Claude Opus) costs about USD 0.10–0.30 per case (repeating the same report is free). Run the review?')) return;
      btn.disabled = true;
      btn.textContent = pl ? 'Recenzja w toku… (do 1–2 min)' : 'Reviewing… (up to 1–2 min)';
      c.review = await requestReview(c);
      if (this.onCaseAnalyzed && !CASES_DATA[c.id]) this.onCaseAnalyzed(c); // save + re-render
      else this.renderEvidenceSummary();
    });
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
