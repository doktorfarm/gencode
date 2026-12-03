/**
 * GenCode® — the open case in tabs (clinician and research view): Wynik · Rodzina · Co dalej · Literatura ·
 * Dla pacjenta · Szczegóły techniczne. One part of the report at a time, each with one sentence saying what is in it.
 * The patient view (and a patient link) keeps the single page. Printing shows every part (CSS).
 * Sections are tagged here (data-gc-tab), so the page markup stays as it was.
 */
export const CASE_TABS = [
  { id: 'result', pl: 'Wynik', en: 'Result', hintPl: 'Co wykazało badanie, skąd to wiadomo (bazy, laboratorium, AI) i czego jeszcze nie wiadomo.', hintEn: 'What the test found, where each fact comes from (databases, laboratory, AI) and what is still unknown.', sel: ['#gc-evidence', '.mydna-bento-stage', '#integrity-grid'] },
  { id: 'family', pl: 'Rodzina', en: 'Family', hintPl: 'Rodowód, ryzyko dla krewnych i kogo zbadać — w jakiej kolejności i jaką metodą.', hintEn: 'Pedigree, risk for relatives and whom to test — in which order and how.', sel: ['#pedigree-anchor', '#level2-section'] },
  { id: 'plan', pl: 'Co dalej', en: 'Next steps', hintPl: 'Zalecenia poradni na dalsze postępowanie, każde z podstawą w wytycznych.', hintEn: 'The clinic’s follow-up plan, each step with the guideline it rests on.', sel: ['#gc-clinic-plan'] },
  { id: 'lit', pl: 'Literatura', en: 'Literature', hintPl: 'PubMed (tylko badania u ludzi): nowe doniesienia, opisy przypadków, przeglądy i metaanalizy, najczęściej cytowane, wytyczne — albo własne wyszukiwanie.', hintEn: 'PubMed (human studies only): new reports, case reports, reviews and meta-analyses, most cited, guidelines — or your own search.', sel: ['#gc-pubs'] },
  { id: 'patient', pl: 'Dla pacjenta', en: 'For the patient', hintPl: 'Tak zobaczy wynik pacjent: prosty język i karta informacyjna do wydruku lub udostępnienia.', hintEn: 'What the patient will see: plain language and the information sheet to print or share.', sel: ['#patient-report-section', '#patient-card-section'] },
  { id: 'details', pl: 'Szczegóły techniczne', en: 'Technical details', hintPl: 'Pełne dane źródłowe wariantu i białka (dla genetyka i laboratorium).', hintEn: 'Full source data on the variant and protein (for the geneticist and the laboratory).', sel: ['#level3-section'] }
];

let actions = null;
/** The share / print / delete buttons of the report bar (found once: the tab bar is redrawn). */
function actionButtons() {
  actions ||= ['btn-share-patient', 'btn-print-report', 'btn-delete-case'].map((id) => document.getElementById(id)).filter(Boolean);
  return actions;
}

const ICON = {
  result: '<rect x="5" y="4" width="14" height="17" rx="2.5"/><path d="M9 3h6v3H9z"/><path d="m9 14 2 2 4-4"/>',
  family: '<circle cx="9" cy="8" r="3"/><path d="M3.5 20c0-3.2 2.6-5 5.5-5s5.5 1.8 5.5 5"/><circle cx="17" cy="9" r="2.4"/><path d="M16.5 14.6c2.6.2 4.3 2 4.3 4.9"/>',
  plan: '<path d="M10 6h10M10 12h10M10 18h10"/><path d="m3.5 6 1.5 1.5L7.5 5M3.5 12l1.5 1.5 2.5-2.5M3.5 18l1.5 1.5 2.5-2.5"/>',
  lit: '<path d="M5 4.5A1.5 1.5 0 0 1 6.5 3H19v15H6.5A1.5 1.5 0 0 0 5 19.5z"/><path d="M5 19.5A1.5 1.5 0 0 0 6.5 21H19M9 7h6"/>',
  patient: '<circle cx="12" cy="8" r="3.6"/><path d="M4.5 20.5c0-3.8 3.4-5.8 7.5-5.8s7.5 2 7.5 5.8"/>',
  details: '<path d="M8 3c0 5 8 6.5 8 11.5 0 3-1.5 4.8-1.5 6.5M16 3c0 5-8 6.5-8 11.5 0 3 1.5 4.8 1.5 6.5"/><path d="M9 7h6M9 17h6"/>',
};
const icon = (id) => `<svg class="gc-ct-ico" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[id] || ''}</svg>`;

const tabOf = (el) => el?.closest?.('[data-gc-tab]')?.dataset.gcTab || null;
const isOn = () => document.body.classList.contains('gc-tabbed');

/** Tags the sections once and wires the anchors / scroll helpers that point into a closed tab. */
export function initCaseTabs(app) {
  for (const t of CASE_TABS) for (const s of t.sel) document.querySelectorAll(s).forEach((el) => { el.dataset.gcTab = t.id; });
  // anything that scrolls to a section in another tab (buttons, links, older code) opens that tab first
  const native = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function (...args) {
    const t = isOn() && tabOf(this);
    if (t && t !== app.caseTab) showCaseTab(app, t, { scroll: false });
    return native.apply(this, args);
  };
  document.addEventListener('click', (ev) => {
    const a = ev.target.closest?.('a[href^="#"]');
    if (!a || !isOn()) return;
    const el = document.getElementById(a.getAttribute('href').slice(1));
    const t = tabOf(el);
    if (t && t !== app.caseTab) showCaseTab(app, t, { scroll: false });
  }, true);
}

/** Draws the tab bar for the open case (also after a language change). */
export function renderCaseTabs(app) {
  const nav = document.getElementById('gc-case-tabs');
  if (!nav) return;
  const c = app.activeCase;
  const en = app.lang === 'en';
  const on = Boolean(c) && app.audienceMode !== 'patient' && app.role !== 'patient';
  document.body.classList.toggle('gc-tabbed', on);
  nav.hidden = !on;
  if (!on) return;
  // a tab whose sections are all empty for this case (e.g. no clinic plan for a demo case) is left out
  const avail = CASE_TABS.filter((t) => t.sel.some((s) => [...document.querySelectorAll(s)].some((el) => !el.hidden)) || t.id === 'details');
  if (!avail.some((t) => t.id === app.caseTab)) app.caseTab = 'result';
  const v = c.variant || {};
  const label = [v.gene, v.hgvs_c].filter(Boolean).join(' ') || (en ? c.title?.en : c.title?.pl) || '';
  nav.setAttribute('aria-label', en ? 'Parts of the report' : 'Części raportu');
  nav.innerHTML = `<div class="gc-ct-row">
      <span class="gc-ct-case" title="${escAttr(en ? c.title?.en : c.title?.pl)}"><small>${en ? 'Case' : 'Przypadek'}</small>${escHtml(label)}</span>
      <div class="gc-ct-tabs" role="tablist">${avail.map((t, i) => `<button type="button" role="tab" id="gc-ct-${t.id}" data-tab="${t.id}" aria-selected="false"><span class="gc-ct-num">${i + 1}</span>${icon(t.id)}<span class="gc-ct-lbl">${en ? t.en : t.pl}</span></button>`).join('')}</div>
      <div class="gc-ct-actions"></div>
    </div>
    <p class="gc-ct-hint" aria-live="polite"></p>`;
  // report actions live on the tab bar (they keep their own handlers): share, print, delete
  const acts = nav.querySelector('.gc-ct-actions');
  for (const b of actionButtons()) acts.append(b);
  nav.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => showCaseTab(app, b.dataset.tab)));
  nav.querySelector('.gc-ct-tabs').addEventListener('keydown', (ev) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(ev.key)) return;
    const bs = [...nav.querySelectorAll('[data-tab]')];
    const i = bs.indexOf(document.activeElement);
    if (i < 0) return;
    const n = bs[(i + (ev.key === 'ArrowRight' ? 1 : bs.length - 1)) % bs.length];
    n.focus();
    showCaseTab(app, n.dataset.tab);
  });
  showCaseTab(app, app.caseTab, { scroll: false });
}

/** Opens one tab. */
export function showCaseTab(app, id, { scroll = true } = {}) {
  const t = CASE_TABS.find((x) => x.id === id) || CASE_TABS[0];
  app.caseTab = t.id;
  document.body.dataset.gcTab = t.id;
  const en = app.lang === 'en';
  const nav = document.getElementById('gc-case-tabs');
  nav?.querySelectorAll('[data-tab]').forEach((b) => {
    const sel = b.dataset.tab === t.id;
    b.classList.toggle('active', sel);
    b.setAttribute('aria-selected', String(sel));
    b.tabIndex = sel ? 0 : -1;
  });
  const hint = nav?.querySelector('.gc-ct-hint');
  if (hint) hint.textContent = en ? t.hintEn : t.hintPl;
  // the levels that used to be opened by hand open with their tab
  if (t.id === 'family') app.setLevel2Expanded?.(true);
  if (t.id === 'details') app.setLevel3Expanded?.(true);
  if (t.id === 'patient' && app.activeCase?.patientCard) app.setPatientCardExpanded?.(true);
  if (scroll && nav) {
    const top = document.getElementById('overview-pedestal-section');
    const y = (top?.getBoundingClientRect().top || 0) + window.scrollY - nav.offsetHeight - 24;
    if (window.scrollY > y) window.scrollTo({ top: Math.max(0, y), behavior: 'auto' });
  }
}

function escHtml(s) { return String(s || '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch])); }
const escAttr = escHtml;
