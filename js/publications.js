/**
 * GenCode® — publications for the clinician: PubMed (NCBI E-utilities) + citation counts from NIH iCite.
 * Only the gene symbol, the disease name and the words the doctor types are sent — never patient data.
 *   newest     → "Nowe doniesienia": everything with an abstract, newest first
 *   cases      → case reports
 *   reviews    → reviews, systematic reviews and meta-analyses
 *   cited      → most cited (top 200 PubMed matches by relevance, ranked by iCite)
 *   treatment  → therapy / management / surveillance papers of the last 10 years
 *   guidelines → practice guidelines, consensus statements, recommendations and the GeneReviews chapter
 *   search     → the doctor's own words (optionally within the gene / disease)
 * Every category can be sorted: newest first ('date'), most cited ('cited') or most relevant ('relevance').
 */
const EUTILS = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils';
const ICITE = 'https://icite.od.nih.gov/api/pubs';

export const PUB_TABS = ['newest', 'cases', 'reviews', 'cited', 'treatment', 'guidelines', 'search'];
export const PUB_SORTS = ['date', 'cited', 'relevance'];
/** Default order of each category. */
export const DEFAULT_SORT = { newest: 'date', cases: 'date', reviews: 'date', cited: 'cited', treatment: 'relevance', guidelines: 'relevance', search: 'date' };

/** The words typed by the doctor, made safe for a PubMed query ('' when nothing usable is left). */
export function cleanTerms(t) {
  return String(t || '').replace(/[\u0000-\u001f<>{}\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
}

/**
 * Human studies only: drops records indexed as animal-only (MeSH) and, for the newest records that are not indexed yet,
 * titles about laboratory animals. Records about humans and animals together stay.
 */
export const HUMANS_ONLY = 'NOT (animals[mh] NOT humans[mh]) NOT (mice[ti] OR mouse[ti] OR murine[ti] OR rat[ti] OR rats[ti] OR zebrafish[ti] OR drosophila[ti] OR "C. elegans"[ti] OR canine[ti] OR porcine[ti] OR bovine[ti])';

/** PubMed query for a category ('' when there is nothing to search for), limited to human studies. */
export function pubQuery(tab, topic, year = new Date().getFullYear(), opts = {}) {
  const q = baseQuery(tab, topic, year, opts);
  return q ? `${q}${filterClause(opts.filters, year)} ${HUMANS_ONLY}` : '';
}

/**
 * The doctor's filters: { years: 1|5|10 (last N years), from, to (publication years), age: 'child'|'adult'|'aged',
 * lang: 'eng'|'pol', free: true (free full text) }. Unknown or out-of-range values are ignored.
 */
export function normFilters(f = {}, year = new Date().getFullYear()) {
  const y = (v) => { const n = parseInt(v, 10); return n >= 1900 && n <= year + 1 ? n : null; };
  let from = y(f.from), to = y(f.to);
  if ([1, 5, 10].includes(+f.years)) { from = year - +f.years + 1; to = null; }
  if (from && to && from > to) [from, to] = [to, from];
  return {
    from, to,
    age: ['child', 'adult', 'aged'].includes(f.age) ? f.age : null,
    lang: ['eng', 'pol'].includes(f.lang) ? f.lang : null,
    free: Boolean(f.free)
  };
}

const AGE = { child: 'child[mh]', adult: 'adult[mh]', aged: 'aged[mh]' };
function filterClause(f, year) {
  const n = normFilters(f, year);
  let out = '';
  if (n.from || n.to) out += ` AND ("${n.from || 1900}"[dp] : "${n.to || 3000}"[dp])`;
  if (n.age) out += ` AND ${AGE[n.age]}`;
  if (n.lang) out += ` AND ${n.lang === 'eng' ? 'english' : 'polish'}[la]`;
  if (n.free) out += ' AND free full text[sb]';
  return out;
}

function baseQuery(tab, { gene, disease }, year, { terms = '', scoped = true, filters } = {}) {
  // a gene name alone also finds tumour (somatic) biology — keep the gene to its hereditary context
  const g = gene && `(${gene}[ti] AND (germline[tiab] OR hereditary[tiab] OR inherited[tiab] OR syndrome[tiab] OR familial[tiab]))`;
  const d = disease && `"${disease}"[tiab]`;
  const core = g && d ? `(${d} OR ${g})` : g || d || '';
  if (tab === 'search') {
    const t = cleanTerms(terms);
    if (!t) return '';
    return scoped && core ? `(${t}) AND ${core}` : `(${t})`;
  }
  if (!core) return '';
  if (tab === 'newest') return `${core} AND hasabstract`;
  if (tab === 'cases') return `${core} AND (case reports[pt])`;
  if (tab === 'reviews') return `${core} AND (review[pt] OR systematic review[pt] OR meta-analysis[pt])`;
  if (tab === 'treatment') {
    // the built-in last-10-years window gives way to the doctor's own year filter
    const n = normFilters(filters, year);
    return `${core} AND (therapy[sh] OR treatment[tiab] OR therapeutic[tiab] OR management[tiab] OR surveillance[tiab])${n.from || n.to ? '' : ` AND ("${year - 10}"[dp] : "3000"[dp])`}`;
  }
  if (tab === 'guidelines') return `${core} AND (guideline[pt] OR practice guideline[pt] OR consensus[ti] OR recommendation*[ti] OR GeneReviews[book])`;
  return core;
}

export const pubmedSearchUrl = (q, sort) => `https://pubmed.ncbi.nlm.nih.gov/?term=${encodeURIComponent(q)}${sort === 'date' || sort === 'newest' ? '&sort=date' : ''}`;

// NCBI allows 3 requests/s without a key: keep calls apart
let last = 0;
async function ncbi(path, signal, as = 'json') {
  const wait = Math.max(0, last + 380 - Date.now());
  last = Date.now() + wait;
  if (wait) await new Promise((r) => setTimeout(r, wait));
  const r = await fetch(`${EUTILS}/${path}`, { signal });
  if (!r.ok) throw new Error(`ncbi_${r.status}`);
  return as === 'text' ? r.text() : r.json();
}

async function citations(pmids, signal) {
  if (!pmids.length) return {};
  try {
    const out = {};
    for (let i = 0; i < pmids.length; i += 200) {
      const r = await fetch(`${ICITE}?pmids=${pmids.slice(i, i + 200).join(',')}&fl=pmid,citation_count`, { signal });
      if (!r.ok) break;
      for (const d of (await r.json()).data || []) out[String(d.pmid)] = d.citation_count;
    }
    return out;
  } catch (e) {
    return {}; // counts are extra information — the list works without them
  }
}

const TYPE_PL = { 'Case Reports': 'Opis przypadku', 'Meta-Analysis': 'Metaanaliza', 'Systematic Review': 'Przegląd systematyczny', Review: 'Przegląd', 'Practice Guideline': 'Wytyczne', Guideline: 'Wytyczne', 'Consensus Development Conference': 'Konsensus', 'Randomized Controlled Trial': 'Badanie randomizowane', 'Clinical Trial': 'Badanie kliniczne' };
export const typeLabel = (t, en) => (en ? t : TYPE_PL[t] || t);

/** Shapes one esummary record. */
export function shapeSummary(x, cites = {}) {
  const au = (x.authors || []).filter((a) => a.authtype !== 'CollectiveName' || a.name);
  const first = au[0]?.name || x.sortfirstauthor || '';
  return {
    pmid: String(x.uid),
    title: String(x.title || x.booktitle || '').replace(/<[^>]+>/g, '').trim(),
    authors: first ? `${first}${au.length > 1 ? ' i wsp.' : ''}` : '',
    source: String(x.source || x.booktitle || ''),
    year: String(x.pubdate || x.epubdate || '').slice(0, 4),
    types: (x.pubtype || []).filter((t) => /Guideline|Review|Meta-Analysis|Randomized|Consensus|Clinical Trial|Case Reports/i.test(t)),
    cited: cites[String(x.uid)] ?? null,
    url: `https://pubmed.ncbi.nlm.nih.gov/${x.uid}/`
  };
}

const cache = new Map();

/** Publications for one category: { query, total, items, sort }. */
export async function fetchPublications(tab, topic, { signal, sort, terms = '', scoped = true, filters } = {}) {
  const query = pubQuery(tab, topic, undefined, { terms, scoped, filters });
  sort = PUB_SORTS.includes(sort) ? sort : DEFAULT_SORT[tab] || 'relevance';
  if (!query) return { query: '', total: 0, items: [], sort };
  const key = `${sort}|${query}`;
  if (cache.has(key)) return cache.get(key);
  const byCites = sort === 'cited';
  const s = await ncbi(`esearch.fcgi?db=pubmed&retmode=json&sort=${sort === 'date' ? 'pub_date' : 'relevance'}&retmax=${byCites ? 200 : 10}&term=${encodeURIComponent(query)}`, signal);
  const total = +s.esearchresult?.count || 0;
  let ids = s.esearchresult?.idlist || [];
  const cites = await citations(ids, signal);
  if (byCites) ids = [...ids].sort((a, b) => (cites[b] ?? -1) - (cites[a] ?? -1)).slice(0, 10);
  let items = [];
  if (ids.length) {
    const j = await ncbi(`esummary.fcgi?db=pubmed&retmode=json&id=${ids.join(',')}`, signal);
    items = ids.map((id) => j.result?.[id]).filter(Boolean).map((x) => shapeSummary(x, cites));
  }
  // no counts at all = iCite did not answer: say so instead of an order that only looks like 'most cited'
  const citesOk = Object.keys(cites).length > 0 || !ids.length;
  const out = { query, total, items, sort, citesOk };
  if (citesOk) cache.set(key, out);
  return out;
}

const abstracts = new Map();
/** Plain-text abstract of one article ('' when PubMed has none). */
export async function fetchAbstract(pmid) {
  const id = String(pmid).replace(/\D/g, '');
  if (!id) return '';
  if (abstracts.has(id)) return abstracts.get(id);
  const t = (await ncbi(`efetch.fcgi?db=pubmed&rettype=abstract&retmode=text&id=${id}`, undefined, 'text')).trim().slice(0, 6000);
  abstracts.set(id, t);
  return t;
}
