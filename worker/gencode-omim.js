/**
 * GenCode® — Cloudflare Worker "gencode-omim"
 * Keeps the OMIM (and optional NCBI) API keys on the server; the website never sees them.
 *
 * Secrets (Cloudflare → Workers & Pages → gencode-omim → Settings → Variables and Secrets):
 *   OMIM_API_KEY   – required for /omim   (https://omim.org/api)
 *   NCBI_API_KEY   – optional for /ncbi   (https://www.ncbi.nlm.nih.gov/account/ → API Key Management)
 * Optional plain variable:
 *   ALLOWED_ORIGINS – comma-separated list added to the defaults (https://doktorfarm.github.io, https://gencode.pages.dev)
 *
 * Endpoints
 *   GET /health                         → { omim, ncbi, allowed } — allowed: may this page use the data endpoints?
 *   GET /omim?mim=237450,219700         → [{ mim, title, inheritance, onset, synopsis: [{ section, items[] }] }]
 *   GET /ncbi/esearch.fcgi?db=clinvar&… → pass-through to NCBI E-utilities (db: clinvar | omim | gene | medgen)
 *   GET /ncbi/esummary.fcgi?db=clinvar&…
 *
 * Responses are cached at the Cloudflare edge (OMIM 7 days, NCBI 1 day) to stay well inside OMIM/NCBI limits.
 */

const DEFAULT_ORIGINS = ['https://doktorfarm.github.io', 'https://gencode.pages.dev'];
const OMIM_TTL = 7 * 24 * 3600;
const NCBI_TTL = 24 * 3600;
const NCBI_DBS = new Set(['clinvar', 'omim', 'gene', 'medgen']);
const NCBI_TOOLS = new Set(['esearch.fcgi', 'esummary.fcgi', 'elink.fcgi']);
const NCBI_PARAMS = new Set(['db', 'term', 'id', 'retmode', 'retmax', 'retstart', 'dbfrom', 'linkname', 'cmd']);

const SKIP_KEYS = new Set([
  'mimNumber', 'preferredTitle', 'oldFormat', 'contributors', 'creationDate', 'editHistory',
  'epochCreated', 'dateCreated', 'epochUpdated', 'dateUpdated', 'inheritance', 'molecularBasis'
]);

function allowedOrigins(env) {
  return (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean).concat(DEFAULT_ORIGINS);
}
function originOk(origin, env) {
  if (!origin) return false;
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return true; // local development
  return allowedOrigins(env).includes(origin);
}
function json(body, status, origin, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'access-control-allow-origin': origin || 'null',
      vary: 'Origin',
      ...extra
    }
  });
}

/** "Autosomal recessive {SNOMEDCT:258211005} {UMLS C0441748 HP:0000007}" → "Autosomal recessive" */
const clean = (t) => String(t || '').replace(/\s*\{[^}]*\}/g, '').replace(/\s+/g, ' ').trim();
/** "headAndNeckEyes" → "Head and neck – eyes" */
function sectionName(key) {
  const words = key.replace(/([A-Z])/g, ' $1').toLowerCase().trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function shapeEntry(entry) {
  const cs = entry.clinicalSynopsis || {};
  const synopsis = [];
  for (const [k, v] of Object.entries(cs)) {
    if (SKIP_KEYS.has(k) || k.endsWith('Exists') || typeof v !== 'string') continue;
    const items = v.split(';').map(clean).filter(Boolean).slice(0, 15);
    if (items.length) synopsis.push({ section: sectionName(k), items });
  }
  const onsetSection = synopsis.find((s) => /^Miscellaneous/.test(s.section));
  return {
    mim: String(entry.mimNumber),
    title: clean(entry.titles?.preferredTitle).split(';')[0],
    inheritance: clean(cs.inheritance).split(';').map(clean).filter(Boolean),
    onset: onsetSection ? onsetSection.items.filter((i) => /onset/i.test(i)).slice(0, 3) : [],
    synopsis: synopsis.slice(0, 25)
  };
}

async function cached(request, ctx, ttl, produce) {
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const key = new Request(new URL(request.url).toString(), { method: 'GET' });
  if (cache) {
    const hit = await cache.match(key);
    if (hit) return hit;
  }
  const res = await produce();
  if (cache && res.ok) {
    const copy = new Response(res.body, res);
    copy.headers.set('cache-control', `public, max-age=${ttl}`);
    ctx?.waitUntil?.(cache.put(key, copy.clone()));
    return copy;
  }
  return res;
}

async function handleOmim(url, env) {
  if (!env.OMIM_API_KEY) return { status: 503, body: { error: 'omim_not_configured' } };
  const mims = [...new Set((url.searchParams.get('mim') || '').split(',').map((s) => s.trim()).filter((s) => /^\d{6}$/.test(s)))].slice(0, 20);
  if (!mims.length) return { status: 400, body: { error: 'mim_required' } };
  const api = new URL('https://api.omim.org/api/entry');
  api.searchParams.set('mimNumber', mims.join(','));
  api.searchParams.append('include', 'clinicalSynopsis');
  api.searchParams.set('format', 'json');
  const r = await fetch(api, { headers: { ApiKey: env.OMIM_API_KEY, accept: 'application/json' } });
  if (!r.ok) return { status: 502, body: { error: 'omim_upstream', status: r.status } };
  const j = await r.json();
  const list = (j.omim?.entryList || []).map((e) => shapeEntry(e.entry || {}));
  return { status: 200, body: list };
}

async function handleNcbi(url, env) {
  const tool = url.pathname.replace(/^\/ncbi\//, '');
  if (!NCBI_TOOLS.has(tool)) return { status: 404, body: { error: 'unknown_tool' } };
  const db = url.searchParams.get('db') || url.searchParams.get('dbfrom');
  if (!NCBI_DBS.has(db)) return { status: 400, body: { error: 'db_not_allowed' } };
  const up = new URL(`https://eutils.ncbi.nlm.nih.gov/entrez/eutils/${tool}`);
  for (const [k, v] of url.searchParams) if (NCBI_PARAMS.has(k)) up.searchParams.set(k, v.slice(0, 2000));
  up.searchParams.set('retmode', 'json');
  up.searchParams.set('tool', 'gencode');
  if (env.NCBI_API_KEY) up.searchParams.set('api_key', env.NCBI_API_KEY);
  const r = await fetch(up);
  return { status: r.status, body: await r.json().catch(() => ({ error: 'ncbi_bad_json' })) };
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const origin = request.headers.get('origin');
    const okOrigin = originOk(origin, env);

    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: okOrigin ? 204 : 403,
        headers: okOrigin ? { 'access-control-allow-origin': origin, 'access-control-allow-methods': 'GET', 'access-control-max-age': '86400', vary: 'Origin' } : {}
      });
    }
    if (request.method !== 'GET') return json({ error: 'method' }, 405, okOrigin ? origin : null);
    if (url.pathname === '/health') {
      return json({ omim: Boolean(env.OMIM_API_KEY), ncbi: Boolean(env.NCBI_API_KEY), allowed: okOrigin }, 200, okOrigin ? origin : origin || null);
    }
    // Data endpoints answer only to the GenCode website (and localhost for development)
    if (!okOrigin) return json({ error: 'origin_not_allowed' }, 403, null);

    try {
      if (url.pathname === '/omim') {
        const res = await cached(request, ctx, OMIM_TTL, async () => {
          const out = await handleOmim(url, env);
          return json(out.body, out.status, origin);
        });
        return withOrigin(res, origin);
      }
      if (url.pathname.startsWith('/ncbi/')) {
        const res = await cached(request, ctx, NCBI_TTL, async () => {
          const out = await handleNcbi(url, env);
          return json(out.body, out.status, origin);
        });
        return withOrigin(res, origin);
      }
      return json({ error: 'not_found' }, 404, origin);
    } catch (e) {
      return json({ error: 'worker_error', message: String(e && e.message || e).slice(0, 200) }, 500, origin);
    }
  }
};

/** Cached responses may carry another allowed origin's header — always answer with the caller's. */
function withOrigin(res, origin) {
  const r = new Response(res.body, res);
  r.headers.set('access-control-allow-origin', origin);
  r.headers.set('vary', 'Origin');
  return r;
}
