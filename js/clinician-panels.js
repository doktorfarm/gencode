/**
 * GenCode® — clinician-only panels: "Zalecenia poradni — dalsze postępowanie" and "Publikacje (PubMed)".
 * Both are hidden in the patient view (CSS: body[data-role="patient"], body[data-audience="patient"]).
 */
import { clinicPlan, caseTopic, GUIDELINES } from './clinic-plan.js?v=202612031629';
import { PUB_TABS, PUB_SORTS, DEFAULT_SORT, fetchPublications, fetchAbstract, pubmedSearchUrl, typeLabel, cleanTerms } from './publications.js?v=202612031629';
import { redactPersonalData } from './file-intake.js?v=202612031629';
import { escapeHtml as esc } from './sanitize.js?v=202612031629';

const TAB_LABEL = {
  newest: ['Nowe doniesienia', 'New reports'],
  cases: ['Opisy przypadków', 'Case reports'],
  reviews: ['Przeglądy i metaanalizy', 'Reviews & meta-analyses'],
  cited: ['Najczęściej cytowane', 'Most cited'],
  treatment: ['Leczenie i nadzór', 'Treatment & surveillance'],
  guidelines: ['Wytyczne i GeneReviews', 'Guidelines & GeneReviews'],
  search: ['Twoje wyszukiwanie', 'Your search']
};
const SORT_LABEL = { date: ['Najnowsze', 'Newest'], cited: ['Najczęściej cytowane', 'Most cited'], relevance: ['Najtrafniejsze', 'Most relevant'] };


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

/** Builds the publications panel for the open case. keep=true (language switch) keeps the chosen category and reloads it. */
export function resetPubs(app, keep = false) {
  const box = document.getElementById('gc-pubs');
  if (!box) return;
  const c = app.activeCase;
  const topic = c ? caseTopic(c) : { gene: '', disease: '' };
  const en = app.lang === 'en';
  const L = (pair) => pair[en ? 1 : 0];
  const has = Boolean(c?.live?.kind && (topic.gene || topic.disease));
  box.hidden = !has;
  if (!has) return;
  if (!keep) { app.pubsTab = null; app.pubsSort = null; app.pubsTerms = ''; app.pubsScoped = true; }
  const ctx = [topic.gene, topic.disease].filter(Boolean).join(' · ');
  document.getElementById('gc-pubs-topic').textContent = ctx;
  const search = document.getElementById('gc-pubs-search');
  search.innerHTML = `<form class="gc-pubs-form" role="search">
      <label class="gc-pubs-input"><span class="gc-sr-only">${en ? 'Search PubMed' : 'Przeszukaj PubMed'}</span>
        <input type="search" name="q" maxlength="200" autocomplete="off" placeholder="${en ? 'Search PubMed, e.g. breast surveillance, mTOR inhibitor, children' : 'Przeszukaj PubMed, np. breast surveillance, mTOR inhibitor, children'}" value="${esc(app.pubsTerms || '')}"></label>
      <button type="submit" class="btn-accent-pill">${en ? 'Search PubMed' : 'Przeszukaj PubMed'}</button>
      <label class="gc-pubs-scope"><input type="checkbox" name="scoped" ${app.pubsScoped !== false ? 'checked' : ''}> ${en ? 'only for' : 'tylko dla'}: <b>${esc(ctx)}</b></label>
    </form>
    <p class="gc-pubs-privacy">${en ? 'Do not type patient data — the words go to PubMed (NCBI).' : 'Nie wpisuj danych pacjenta — wpisane słowa trafiają do PubMed (NCBI).'}</p>`;
  search.querySelector('form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const f = ev.currentTarget;
    const raw = f.q.value;
    const terms = cleanTerms(raw);
    const warn = search.querySelector('.gc-pubs-privacy');
    if (!terms) { f.q.focus(); return; }
    // personal data never leaves the page: a PESEL, phone, e-mail or a labelled name blocks the search
    if (redactPersonalData(raw).text !== raw || /\b\d{11}\b|@/.test(raw)) {
      warn.classList.add('is-warn');
      warn.textContent = en ? 'This looks like personal data — remove it, then search again.' : 'To wygląda na dane osobowe — usuń je i wyszukaj ponownie.';
      return;
    }
    warn.classList.remove('is-warn');
    app.pubsTerms = terms;
    app.pubsScoped = f.scoped.checked;
    loadPubs(app, 'search', DEFAULT_SORT.search);
  });
  const tabs = document.getElementById('gc-pubs-tabs');
  const cats = PUB_TABS.filter((t) => t !== 'search' || app.pubsTerms);
  tabs.innerHTML = cats.map((t) => `<button type="button" class="mode-pill" data-tab="${t}" role="tab" aria-selected="false">${L(TAB_LABEL[t])}</button>`).join('');
  tabs.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => loadPubs(app, b.dataset.tab, DEFAULT_SORT[b.dataset.tab])));
  const sort = document.getElementById('gc-pubs-sort');
  sort.innerHTML = `<span>${en ? 'Order' : 'Kolejność'}:</span>` + PUB_SORTS.map((s) => `<button type="button" class="gc-sort-btn" data-sort="${s}" aria-pressed="false">${L(SORT_LABEL[s])}</button>`).join('');
  sort.querySelectorAll('[data-sort]').forEach((b) => b.addEventListener('click', () => app.pubsTab && loadPubs(app, app.pubsTab, b.dataset.sort)));
  sort.hidden = true;
  const out = document.getElementById('gc-pubs-list');
  if (keep && app.pubsTab) { loadPubs(app, app.pubsTab, app.pubsSort); return; }
  out.innerHTML = `<p class="gc-pubs-note">${en ? 'Choose a category or type your own search. Only the gene and disease name (and your words) are sent — no patient data.' : 'Wybierz kategorię albo wpisz własne wyszukiwanie. Wysyłana jest tylko nazwa genu i choroby (oraz wpisane słowa) — bez danych pacjenta.'}</p>`;
}

let seq = 0;
/** Loads one category of publications in the chosen order (cached per query). */
export async function loadPubs(app, tab, sort) {
  const c = app.activeCase;
  const out = document.getElementById('gc-pubs-list');
  if (!c || !out || !PUB_TABS.includes(tab)) return;
  if (tab === 'search' && !app.pubsTerms) return;
  const en = app.lang === 'en';
  sort = PUB_SORTS.includes(sort) ? sort : app.pubsTab === tab && app.pubsSort ? app.pubsSort : DEFAULT_SORT[tab];
  app.pubsTab = tab;
  app.pubsSort = sort;
  const tabs = document.getElementById('gc-pubs-tabs');
  if (tab === 'search' && !tabs.querySelector('[data-tab="search"]')) {
    tabs.insertAdjacentHTML('beforeend', `<button type="button" class="mode-pill" data-tab="search" role="tab" aria-selected="false">${TAB_LABEL.search[en ? 1 : 0]}</button>`);
    tabs.lastElementChild.addEventListener('click', () => loadPubs(app, 'search', DEFAULT_SORT.search));
  }
  tabs.querySelectorAll('[data-tab]').forEach((b) => {
    const on = b.dataset.tab === tab;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
  });
  const sortBox = document.getElementById('gc-pubs-sort');
  sortBox.hidden = false;
  sortBox.querySelectorAll('[data-sort]').forEach((b) => {
    const on = b.dataset.sort === sort;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  });
  const my = ++seq;
  out.innerHTML = `<p class="gc-pubs-note">${en ? 'Searching PubMed…' : 'Wyszukiwanie w PubMed…'}</p>`;
  try {
    const r = await fetchPublications(tab, caseTopic(c), { sort, terms: app.pubsTerms, scoped: app.pubsScoped !== false });
    if (my !== seq) return;
    const more = r.query ? `<a href="${esc(pubmedSearchUrl(r.query, sort))}" target="_blank" rel="noopener">${en ? 'Open the full search in PubMed' : 'Otwórz pełne wyszukiwanie w PubMed'} (${r.total.toLocaleString(en ? 'en' : 'pl')})</a>` : '';
    if (!r.items.length) { out.innerHTML = `<p class="gc-pubs-note">${en ? 'No publications found for this query.' : 'Brak publikacji dla tego zapytania.'} ${more}</p>`; return; }
    const head = sort === 'cited' && !r.citesOk
      ? (en ? 'Citation counts are unavailable right now (NIH iCite did not answer) — shown by relevance.' : 'Liczby cytowań są teraz niedostępne (NIH iCite nie odpowiada) — pokazano według trafności.')
      : sort === 'cited'
      ? (en ? 'Ranked by citation count (NIH iCite) among the 200 most relevant PubMed records.' : 'Według liczby cytowań (NIH iCite) spośród 200 najtrafniejszych rekordów PubMed.')
      : sort === 'date' ? (en ? 'Newest first.' : 'Od najnowszych.') : (en ? 'Most relevant first.' : 'Od najtrafniejszych.');
    out.innerHTML = `<p class="gc-pubs-note"><b>${en ? 'Human studies only.' : 'Tylko badania u ludzi.'}</b> ${head} ${more}</p><ol class="gc-pubs-ol">${r.items.map((p) => `<li>
      <a href="${esc(p.url)}" target="_blank" rel="noopener" class="gc-pub-title">${esc(p.title)}</a>
      <div class="gc-pub-meta">${p.types.map((t) => `<span class="gc-pub-type">${esc(typeLabel(t, en))}</span>`).join('')}${esc([p.authors, p.source, p.year].filter(Boolean).join(' · '))} · PMID ${esc(p.pmid)}${p.cited != null ? ` · <b>${en ? 'citations' : 'cytowania'}: ${p.cited}</b>` : ''}</div>
      <details class="gc-pub-abs" data-pmid="${esc(p.pmid)}"><summary>${en ? 'Abstract' : 'Streszczenie'}</summary><div class="gc-pub-abs-body"></div></details>
    </li>`).join('')}</ol>`;
    out.querySelectorAll('.gc-pub-abs').forEach((d) => d.addEventListener('toggle', async () => {
      const body = d.querySelector('.gc-pub-abs-body');
      if (!d.open || body.dataset.done) return;
      body.textContent = en ? 'Loading…' : 'Wczytywanie…';
      try {
        const t = await fetchAbstract(d.dataset.pmid);
        body.textContent = t || (en ? 'No abstract in PubMed.' : 'Brak streszczenia w PubMed.');
        body.dataset.done = '1';
      } catch (e) {
        body.textContent = en ? 'PubMed did not answer — try again.' : 'PubMed nie odpowiada — spróbuj ponownie.';
      }
    }));
  } catch (e) {
    if (my !== seq) return;
    out.innerHTML = `<p class="gc-pubs-note">${en ? 'PubMed did not answer — try again in a moment.' : 'PubMed nie odpowiada — spróbuj za chwilę.'}</p>`;
  }
}
