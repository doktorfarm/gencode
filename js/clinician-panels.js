/**
 * GenCode® — clinician-only panels: "Zalecenia poradni — dalsze postępowanie" and "Publikacje (PubMed)".
 * Both are hidden in the patient view (CSS: body[data-role="patient"], body[data-audience="patient"]).
 */
import { clinicPlan, caseTopic, GUIDELINES } from './clinic-plan.js?v=202612031554';
import { PUB_TABS, fetchPublications, pubmedSearchUrl } from './publications.js?v=202612031554';
import { escapeHtml as esc } from './sanitize.js?v=202612031554';

const TAB_LABEL = {
  newest: ['Najnowsze', 'Newest'],
  cited: ['Najczęściej cytowane', 'Most cited'],
  treatment: ['Leczenie i postępowanie', 'Treatment & management'],
  guidelines: ['Wytyczne i GeneReviews', 'Guidelines & GeneReviews']
};

/** Draws the follow-up plan for the open case. */
export function renderClinicPlan(app) {
  const box = document.getElementById('gc-clinic-plan');
  const list = document.getElementById('gc-clinic-plan-list');
  const c = app.activeCase;
  if (!box || !list) return;
  if (!c || !c.live?.kind) { box.hidden = true; return; }
  const en = app.lang === 'en';
  const plan = clinicPlan(c);
  const basis = (keys) => keys.map((k) => {
    if (k === 'genereviews' || k === 'pubmed') return `<a href="#gc-pubs" class="gc-cp-src" data-pubs-tab="${k === 'genereviews' ? 'guidelines' : 'treatment'}">${k === 'genereviews' ? 'GeneReviews' : en ? 'guidelines (PubMed)' : 'wytyczne (PubMed)'}</a>`;
    const g = GUIDELINES[k];
    return g ? `<a class="gc-cp-src" href="https://pubmed.ncbi.nlm.nih.gov/${g.pmid}/" target="_blank" rel="noopener" title="${esc(g.cite)}">${esc(g.short)}</a>` : '';
  }).filter(Boolean).join(' · ');
  list.innerHTML = plan.items.map((it) => `<li><span>${esc(en ? it.en : it.pl)}</span>${it.basis.length ? `<small class="gc-cp-basis">${en ? 'Basis' : 'Podstawa'}: ${basis(it.basis)}</small>` : ''}</li>`).join('')
    + (plan.labRecommendation ? `<li class="gc-cp-lab"><span>${en ? 'Laboratory recommendation (from the report)' : 'Zalecenie laboratorium (z wyniku)'}: ${esc(plan.labRecommendation)}</span></li>` : '');
  list.querySelectorAll('[data-pubs-tab]').forEach((a) => a.addEventListener('click', () => loadPubs(app, a.dataset.pubsTab)));
  box.hidden = false;
}

/** Resets the publications panel for a newly opened case (nothing is fetched until the doctor asks). */
export function resetPubs(app) {
  const box = document.getElementById('gc-pubs');
  if (!box) return;
  const c = app.activeCase;
  const topic = c ? caseTopic(c) : { gene: '', disease: '' };
  const en = app.lang === 'en';
  const has = Boolean(c?.live?.kind && (topic.gene || topic.disease));
  box.hidden = !has;
  if (!has) return;
  const tabs = document.getElementById('gc-pubs-tabs');
  tabs.innerHTML = PUB_TABS.map((t) => `<button type="button" class="mode-pill" data-tab="${t}" role="tab" aria-selected="false">${TAB_LABEL[t][en ? 1 : 0]}</button>`).join('');
  tabs.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => loadPubs(app, b.dataset.tab)));
  document.getElementById('gc-pubs-topic').textContent = [topic.gene, topic.disease].filter(Boolean).join(' · ');
  const out = document.getElementById('gc-pubs-list');
  out.innerHTML = `<p class="gc-pubs-note">${en ? 'Choose a tab to search PubMed. Only the gene and disease name are sent — no patient data.' : 'Wybierz zakładkę, aby wyszukać w PubMed. Wysyłana jest tylko nazwa genu i choroby — bez danych pacjenta.'}</p>`;
  app.pubsTab = null;
}

let seq = 0;
/** Loads one tab of publications (cached per query). */
export async function loadPubs(app, tab) {
  const c = app.activeCase;
  const out = document.getElementById('gc-pubs-list');
  if (!c || !out || !PUB_TABS.includes(tab)) return;
  const en = app.lang === 'en';
  app.pubsTab = tab;
  document.querySelectorAll('#gc-pubs-tabs [data-tab]').forEach((b) => {
    const on = b.dataset.tab === tab;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
  });
  const my = ++seq;
  out.innerHTML = `<p class="gc-pubs-note">${en ? 'Searching PubMed…' : 'Wyszukiwanie w PubMed…'}</p>`;
  try {
    const r = await fetchPublications(tab, caseTopic(c));
    if (my !== seq) return;
    const more = r.query ? `<a href="${esc(pubmedSearchUrl(r.query, tab))}" target="_blank" rel="noopener">${en ? 'Open the full search in PubMed' : 'Otwórz pełne wyszukiwanie w PubMed'} (${r.total})</a>` : '';
    if (!r.items.length) { out.innerHTML = `<p class="gc-pubs-note">${en ? 'No publications found for this query.' : 'Brak publikacji dla tego zapytania.'} ${more}</p>`; return; }
    const head = tab === 'cited'
      ? (en ? 'Ranked by citation count (NIH iCite) among the 200 most relevant PubMed records.' : 'Według liczby cytowań (NIH iCite) spośród 200 najtrafniejszych rekordów PubMed.')
      : tab === 'newest' ? (en ? 'Newest first.' : 'Od najnowszych.') : (en ? 'Most relevant first.' : 'Od najtrafniejszych.');
    out.innerHTML = `<p class="gc-pubs-note">${head} ${more}</p><ol class="gc-pubs-ol">${r.items.map((p) => `<li>
      <a href="${esc(p.url)}" target="_blank" rel="noopener" class="gc-pub-title">${esc(p.title)}</a>
      <div class="gc-pub-meta">${esc([p.authors, p.source, p.year].filter(Boolean).join(' · '))} · PMID ${esc(p.pmid)}${p.cited != null ? ` · ${en ? 'citations' : 'cytowania'}: ${p.cited}` : ''}${p.types.length ? ` · <span class="gc-pub-type">${esc(p.types.join(', '))}</span>` : ''}</div>
    </li>`).join('')}</ol>`;
  } catch (e) {
    if (my !== seq) return;
    out.innerHTML = `<p class="gc-pubs-note">${en ? 'PubMed did not answer — try again in a moment.' : 'PubMed nie odpowiada — spróbuj za chwilę.'}</p>`;
  }
}

// ---------------------------------------------------------------------------------------------
// Sticky list of the report sections (clinician / research view). Links to sections that are
// hidden for the open case are left out; Level 2 / Level 3 open when their link is used.
const SECTIONS = [
  ['overview-pedestal-section', 'Dowody', 'Evidence'],
  ['integrity-grid', 'Wnioski', 'Findings'],
  ['gc-clinic-plan', 'Zalecenia poradni', 'Clinic plan'],
  ['pedigree-anchor', 'Rodowód', 'Pedigree'],
  ['level2-section', 'Interpretacja i plan rodziny', 'Interpretation & family plan', 2],
  ['gc-pubs', 'Publikacje', 'Publications'],
  ['level3-section', 'Dowody źródłowe', 'Source evidence', 3],
  ['patient-report-section', 'Dla pacjenta', 'For the patient']
];

const shown = (el) => el && !el.hidden && getComputedStyle(el).display !== 'none';

/** Fills the section list and the patient-materials divider for the open case. */
export function renderSectionNav(app) {
  const nav = document.getElementById('gc-section-nav');
  if (!nav) return;
  const en = app.lang === 'en';
  const div = document.getElementById('gc-patient-divider');
  if (div) div.textContent = en ? 'Patient materials — what the patient will see' : 'Materiały dla pacjenta — to zobaczy pacjent';
  nav.setAttribute('aria-label', en ? 'Report sections' : 'Sekcje raportu');
  // Level 2 / 3 may be collapsed: their link is kept (it opens them); other hidden sections are left out
  const items = SECTIONS.filter(([id, , , lvl]) => { const el = document.getElementById(id); return el && (lvl || !el.hidden); });
  nav.innerHTML = items.map(([id, p, e, lvl]) => `<a href="#${id}"${lvl ? ` data-level="${lvl}"` : ''}>${en ? e : p}</a>`).join('');
  nav.hidden = !app.activeCase || items.length < 3;
  nav.querySelectorAll('a').forEach((a) => a.addEventListener('click', (ev) => {
    const lvl = a.dataset.level;
    if (lvl === '2') app.setLevel2Expanded?.(true);
    if (lvl === '3') { app.setLevel2Expanded?.(true); app.setLevel3Expanded?.(true); }
    const target = document.getElementById(a.getAttribute('href').slice(1));
    if (!target) return;
    ev.preventDefault();
    // after a level opens its content is laid out on the next frame
    setTimeout(() => target.scrollIntoView({ behavior: 'smooth', block: 'start' }), 30);
    history.replaceState(null, '', a.getAttribute('href'));
  }));
  markActive();
  if (!navBound) {
    navBound = true;
    let ticking = false;
    window.addEventListener('scroll', () => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(() => { ticking = false; markActive(); });
    }, { passive: true });
  }
}
let navBound = false;

function markActive() {
  const nav = document.getElementById('gc-section-nav');
  if (!nav || nav.hidden) return;
  let current = null;
  for (const a of nav.querySelectorAll('a')) {
    const el = document.getElementById(a.getAttribute('href').slice(1));
    if (shown(el) && el.getBoundingClientRect().top < 160) current = a;
  }
  nav.querySelectorAll('a').forEach((a) => {
    const on = a === current;
    a.classList.toggle('active', on);
    if (on) a.setAttribute('aria-current', 'true'); else a.removeAttribute('aria-current');
  });
  // keep the active link visible in the horizontally scrolling list (phones)
  if (current && nav.scrollWidth > nav.clientWidth) {
    const l = current.offsetLeft - nav.scrollLeft;
    if (l < 0 || l + current.offsetWidth > nav.clientWidth) nav.scrollLeft = current.offsetLeft - 12;
  }
}
