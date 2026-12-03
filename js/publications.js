/**
 * GenCode® — publications for the clinician: PubMed (NCBI E-utilities) + citation counts from NIH iCite.
 * Only the gene symbol and the disease name are sent — never any patient data.
 *   newest     → PubMed sorted by publication date (with abstract)
 *   cited      → top 200 PubMed matches by relevance, ranked by iCite citation count
 *   treatment  → therapy / management / surveillance papers of the last 10 years
 *   guidelines → practice guidelines, consensus statements, recommendations and the GeneReviews chapter
 */
const EUTILS = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils';
const ICITE = 'https://icite.od.nih.gov/api/pubs';

export const PUB_TABS = ['newest', 'cited', 'treatment', 'guidelines'];

/** PubMed query for a tab ('' when there is nothing to search for). */
export function pubQuery(tab, { gene, disease }, year = new Date().getFullYear()) {
  if (!gene && !disease) return '';
  // a gene name alone also finds tumour (somatic) biology — keep the gene to its hereditary context
  const g = gene && `(${gene}[tiab] AND (germline[tiab] OR hereditary[tiab] OR inherited[tiab] OR syndrome[tiab] OR familial[tiab]))`;
  const d = disease && `"${disease}"[tiab]`;
  const core = g && d ? `(${d} OR ${g})` : g || d;
  if (tab === 'newest') return `${core} AND hasabstract`;
  if (tab === 'treatment') return `${core} AND (therapy[sh] OR treatment[tiab] OR therapeutic[tiab] OR management[tiab] OR surveillance[tiab]) AND ("${year - 10}"[dp] : "3000"[dp])`;
  if (tab === 'guidelines') return `${core} AND (guideline[pt] OR practice guideline[pt] OR consensus[ti] OR recommendation*[ti] OR GeneReviews[book])`;
  return core;
}

export const pubmedSearchUrl = (q, tab) => `https://pubmed.ncbi.nlm.nih.gov/?term=${encodeURIComponent(q)}${tab === 'newest' ? '&sort=date' : ''}`;

// NCBI allows 3 requests/s without a key: keep calls apart
let last = 0;
async function ncbi(path, signal) {
  const wait = Math.max(0, last + 380 - Date.now());
  last = Date.now() + wait;
  if (wait) await new Promise((r) => setTimeout(r, wait));
  const r = await fetch(`${EUTILS}/${path}`, { signal });
  if (!r.ok) throw new Error(`ncbi_${r.status}`);
  return r.json();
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
    types: (x.pubtype || []).filter((t) => /Guideline|Review|Meta-Analysis|Randomized|Consensus|Clinical Trial/i.test(t)),
    cited: cites[String(x.uid)] ?? null,
    url: `https://pubmed.ncbi.nlm.nih.gov/${x.uid}/`
  };
}

const cache = new Map();

/** Publications for one tab: { query, total, items }. */
export async function fetchPublications(tab, topic, { signal } = {}) {
  const query = pubQuery(tab, topic);
  if (!query) return { query: '', total: 0, items: [] };
  const key = `${tab}|${query}`;
  if (cache.has(key)) return cache.get(key);
  const cited = tab === 'cited';
  const sort = tab === 'newest' ? 'pub_date' : 'relevance';
  const s = await ncbi(`esearch.fcgi?db=pubmed&retmode=json&sort=${sort}&retmax=${cited ? 200 : 10}&term=${encodeURIComponent(query)}`, signal);
  const total = +s.esearchresult?.count || 0;
  let ids = s.esearchresult?.idlist || [];
  let cites = await citations(ids, signal);
  if (cited) ids = [...ids].sort((a, b) => (cites[b] ?? -1) - (cites[a] ?? -1)).slice(0, 10);
  let items = [];
  if (ids.length) {
    const j = await ncbi(`esummary.fcgi?db=pubmed&retmode=json&id=${ids.join(',')}`, signal);
    items = ids.map((id) => j.result?.[id]).filter(Boolean).map((x) => shapeSummary(x, cites));
  }
  const out = { query, total, items };
  cache.set(key, out);
  return out;
}
