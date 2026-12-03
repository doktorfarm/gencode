/**
 * GenCode® — Cloudflare Worker "gencode-omim"
 * Keeps the OMIM (and optional NCBI) API keys on the server; the website never sees them.
 *
 * Secrets (Cloudflare → Workers & Pages → gencode-omim → Settings → Variables and Secrets):
 *   OMIM_API_KEY   – required for /omim   (https://omim.org/api)
 *   NCBI_API_KEY   – optional for /ncbi   (https://www.ncbi.nlm.nih.gov/account/ → API Key Management)
 *   ANTHROPIC_API_KEY – optional for /review (https://console.anthropic.com → API Keys) — Claude Opus 5.5 as reviewer
 *   REVIEW_EFFORT     – optional plain variable: low | medium (default) | high — reviewer thinking depth vs cost
 * Optional plain variable:
 *   ALLOWED_ORIGINS – comma-separated list added to the defaults (https://doktorfarm.github.io, https://gencode.pages.dev)
 *
 * Endpoints
 *   GET /health                         → { omim, ncbi, allowed } — allowed: may this page use the data endpoints?
 *   GET /omim?mim=237450,219700         → [{ mim, title, inheritance, onset, synopsis: [{ section, items[] }] }]
 *   GET /ncbi/esearch.fcgi?db=clinvar&… → pass-through to NCBI E-utilities (db: clinvar | omim | gene | medgen)
 *   GET /ncbi/esummary.fcgi?db=clinvar&…
 *   POST /review  { report, facts, roles? } → { verdict, summary, issues[] } or, with roles
 *                 (kliniczny | laboratoryjny | pacjent), { panel: [ {role, name, verdict, summary, issues[]} ] } — Claude Opus 5.5 checks the AI-written
 *                                          report against the database facts (cached 30 days per identical input)
 *   POST /revise  { report, facts } → { verdict, summary, changes[], revised } — Claude Opus 5.5 reviews the report from the three
 *                 perspectives at once AND returns the corrected texts (the app shows the corrected report; cached 30 days)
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

/* ---------------- /review — Claude Opus 5.5 as an independent reviewer ---------------- */
const REVIEW_MODEL = 'claude-opus-5-5';
const REVIEW_TTL = 30 * 24 * 3600;
const REVIEW_MAX_BYTES = 120000;
const REVIEW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['verdict', 'summary', 'issues'],
  properties: {
    verdict: { type: 'string', enum: ['zgodny', 'uwagi', 'istotne_bledy'] },
    summary: { type: 'string' },
    issues: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['severity', 'where', 'claim', 'evidence', 'fix'],
        properties: {
          severity: { type: 'string', enum: ['wysoka', 'srednia', 'niska'] },
          where: { type: 'string' },
          claim: { type: 'string' },
          evidence: { type: 'string' },
          fix: { type: 'string' }
        }
      }
    }
  }
};
const REVIEW_SYSTEM = `Jesteś niezależnym recenzentem raportów z genetyki klinicznej w aplikacji GenCode (narzędzie edukacyjne, nie diagnostyczne).
Dostajesz dwie części w JSON:
- "facts": dane sprawdzone na żywo w bazach (Ensembl VEP, ClinVar, gnomAD, OMIM/Monarch, predyktory in silico) oraz informacje, skąd pochodzą (z bazy / z wyniku laboratorium / wywnioskowane).
- "report": teksty napisane przez inny model AI (Gemini) albo przez reguły aplikacji: klasyfikacja, wniosek, uzasadnienie, zalecenia, opis dla pacjenta, rodowód.

Twoje zadanie: wskaż miejsca, w których "report" nie zgadza się z "facts" albo twierdzi więcej, niż fakty uzasadniają. Zwłaszcza:
1. sprzeczność z faktami: inny gen, wariant, białko, klasyfikacja ClinVar, sposób dziedziczenia (OMIM), częstość, zygotyczność, faza wariantów;
2. twierdzenia bez pokrycia: przypisana klasa ACMG bez kryteriów, rozpoznanie choroby, liczby ryzyka, zalecenia leczenia lub nadzoru nieoparte na faktach;
3. raport dla pacjenta: nadmierna pewność, straszenie, obietnice, brak informacji, że wynik omawia lekarz genetyk;
4. pominięte zastrzeżenia, które są w faktach (np. nieznana faza cis/trans, wywnioskowany genom referencyjny, wariant nieodnaleziony w ClinVar);
5. dane osobowe w tekście (imię i nazwisko, PESEL, adres).

Zasady:
- Oceniaj wyłącznie na podstawie dostarczonych danych. Nie dopisuj faktów z pamięci; jeśli czegoś nie da się sprawdzić w "facts", nie zgłaszaj tego jako błędu (możesz zgłosić jako "niska" z dopiskiem, że to niesprawdzalne).
- Nie zgłaszaj stylu ani drobnej redakcji. Każda uwaga musi wskazać konkretne zdanie lub pole ("where"), cytat lub streszczenie twierdzenia ("claim"), fakt, z którym się nie zgadza ("evidence"), i propozycję poprawki ("fix").
- "wysoka" = mogłoby wprowadzić w błąd klinicznie; "srednia" = nieprecyzyjne lub bez pokrycia; "niska" = drobne.
- verdict: "zgodny" gdy brak uwag średnich i wysokich, "uwagi" gdy są średnie, "istotne_bledy" gdy jest choć jedna wysoka.
- Pisz po polsku, zwięźle. summary: 1–2 zdania.`;

/* Panel of three reviewers: same rules, different focus. */
const REVIEW_ROLES = {
  kliniczny: {
    name: 'Genetyk kliniczny',
    focus: `TWOJA ROLA: specjalista genetyki klinicznej. Skup się na:
- czy wniosek kliniczny i nazwa choroby wynikają z wariantu i danych (ClinVar, ClinGen, OMIM), a nie są dopowiedziane;
- sposób dziedziczenia i jego zgodność z ClinGen/OMIM oraz z zygotycznością i fazą wariantów (cis/trans);
- ryzyko dla krewnych i plan badań kaskadowych (kogo badać, kolejność, badania predykcyjne u dzieci);
- spójność między wnioskiem, uzasadnieniem, rodowodem i zaleceniami.
Pomijaj szczegóły nomenklatury i styl tekstu dla pacjenta — zajmują się nimi inni recenzenci.`
  },
  laboratoryjny: {
    name: 'Diagnosta laboratoryjny',
    focus: `TWOJA ROLA: diagnosta laboratoryjny / genetyk molekularny. Skup się na:
- zapisie wariantu: HGVS c./p., transkrypt (MANE), genom referencyjny, wynik walidacji (VariantValidator / Ensembl);
- czy dane z ClinVar, gnomAD i predyktorów in silico są przytoczone poprawnie i bez nadinterpretacji (PP3/BP4 to dowód pomocniczy, nie klasyfikacja);
- CNV: koordynaty, genom referencyjny, pokrycie z rekordami ClinVar, wrażliwość na dawkę (ClinGen HI/TS);
- nieuzasadnione klasy ACMG lub kryteria podane bez dowodów; dobór metody potwierdzenia u krewnych (Sanger, MLPA, mikromacierz).
Pomijaj poradnictwo rodzinne i styl tekstu dla pacjenta — zajmują się nimi inni recenzenci.`
  },
  pacjent: {
    name: 'Komunikacja z pacjentem',
    focus: `TWOJA ROLA: specjalista komunikacji medycznej (poradnictwo genetyczne). Oceniaj WYŁĄCZNIE teksty przeznaczone dla pacjenta (report.patient) i ich zgodność z faktami:
- prosty, zrozumiały język bez żargonu lub z jego wyjaśnieniem;
- brak straszenia, brak nadmiernej pewności i obietnic; poprawne przedstawienie ryzyka (zwiększone ryzyko ≠ pewność choroby, nosicielstwo ≠ choroba);
- czy tekst nie zawiera danych osobowych;
- czy wyraźnie odsyła do lekarza genetyka i nie wygląda na rozpoznanie;
- czy kroki dla pacjenta i rodziny są wykonalne i zgodne z faktami.
Pomijaj szczegóły laboratoryjne i kliniczne — zajmują się nimi inni recenzenci.`
  }
};

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function runReview(env, ctx, payload, role) {
  const R = REVIEW_ROLES[role];
  const system = R ? `${REVIEW_SYSTEM}\n\n${R.focus}` : REVIEW_SYSTEM;
  // identical input + role → cached answer (no second bill)
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const key = new Request(`https://gencode-review.cache/${await sha256Hex(REVIEW_MODEL + (role || '') + payload)}`);
  if (cache) {
    const hit = await cache.match(key);
    if (hit) return { status: 200, body: { ...(await hit.json()), cached: true } };
  }
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': env.ANTHROPIC_API_KEY,
      'anthropic-version': '2026-10-21',
      'anthropic-beta': 'server-side-fallback-2026-07-01'
    },
    body: JSON.stringify({
      model: REVIEW_MODEL,
      max_tokens: 16000,
      fallbacks: 'default', // if the model declines on a safety classifier, the API reruns on a fallback model
      // effort "medium" (default on Opus 5.5): ~2–3× cheaper than "high"; enough for checking a report against facts
      output_config: { effort: env.REVIEW_EFFORT || 'medium', format: { type: 'json_schema', schema: REVIEW_SCHEMA } },
      system,
      messages: [{ role: 'user', content: `Zrecenzuj raport. Dane wejściowe (JSON):\n${payload}` }]
    })
  });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j) {
    const msg = String(j?.error?.message || '');
    const code = /credit balance|billing|purchase credits/i.test(msg) ? 'no_credits' : r.status === 401 ? 'bad_key' : r.status === 429 ? 'rate_limited' : r.status === 529 || r.status >= 500 ? 'overloaded' : 'anthropic_upstream';
    return { status: 502, body: { error: code, status: r.status, type: j?.error?.type || '', message: msg.slice(0, 160) } };
  }
  if (j.stop_reason === 'refusal') return { status: 422, body: { error: 'refusal', category: j.stop_details?.category || null } };
  if (j.stop_reason === 'max_tokens') return { status: 502, body: { error: 'truncated' } };
  const text = (j.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  let review;
  try {
    review = JSON.parse(text);
  } catch (e) {
    return { status: 502, body: { error: 'bad_output' } };
  }
  const out = { ...review, model: j.model || REVIEW_MODEL, usage: { input: j.usage?.input_tokens || 0, output: j.usage?.output_tokens || 0 } };
  if (cache) {
    ctx?.waitUntil?.(cache.put(key, new Response(JSON.stringify(out), { headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${REVIEW_TTL}` } })));
  }
  return { status: 200, body: out };
}

/* ---------------- /revise — review and correct in one step (before the report is shown) ---------------- */
const BI = { type: 'object', additionalProperties: false, required: ['pl', 'en'], properties: { pl: { type: 'string' }, en: { type: 'string' } } };
const BI_LIST = { type: 'object', additionalProperties: false, required: ['pl', 'en'], properties: { pl: { type: 'array', items: { type: 'string' } }, en: { type: 'array', items: { type: 'string' } } } };
const REVISE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['verdict', 'summary', 'changes', 'revised'],
  properties: {
    verdict: { type: 'string', enum: ['zgodny', 'uwagi', 'istotne_bledy'] },
    summary: { type: 'string' },
    changes: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['severity', 'perspective', 'where', 'before', 'after', 'reason'],
        properties: {
          severity: { type: 'string', enum: ['wysoka', 'srednia', 'niska'] },
          perspective: { type: 'string', enum: ['kliniczny', 'laboratoryjny', 'pacjent'] },
          where: { type: 'string' },
          before: { type: 'string' },
          after: { type: 'string' },
          reason: { type: 'string' }
        }
      }
    },
    revised: {
      type: 'object',
      additionalProperties: false,
      required: ['title', 'classification', 'clinicalConclusion', 'reasoning', 'observed', 'inferred', 'patientSummary', 'patientHeredity', 'patientSteps'],
      properties: {
        title: BI,
        classification: BI,
        clinicalConclusion: BI,
        reasoning: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['title', 'points'], properties: { title: BI, points: BI_LIST } } },
        observed: BI,
        inferred: BI,
        patientSummary: BI,
        patientHeredity: BI,
        patientSteps: BI_LIST
      }
    }
  }
};
const REVISE_SYSTEM = `${REVIEW_SYSTEM}

TRYB: RECENZJA I KOREKTA PRZED POKAZANIEM. Raport zobaczy lekarz dopiero po Twojej korekcie.
Oceniasz go jednocześnie z trzech perspektyw: genetyka klinicznego, diagnosty laboratoryjnego i specjalisty komunikacji z pacjentem.
Potem zwracasz POPRAWIONE teksty w "revised" — wszystkie pola, także te bez zmian (wtedy przepisz je dosłownie).

Zasady korekty:
- Poprawiaj tylko to, co jest błędne, bez pokrycia w "facts" / "fromLaboratoryReport" albo nadmiernie pewne. Nie przepisuj stylu; zachowaj strukturę, kolejność i długość (± 20%).
- Nie dodawaj faktów spoza danych wejściowych (żadnych nowych liczb, nazw zespołów, badań, identyfikatorów). Jeśli czegoś brakuje, napisz neutralnie, że ocenę przeprowadzi lekarz genetyk.
- Tytuł: nazywa wynik (gen, klasa, spektrum choroby), nie rozpoznanie — chyba że laboratorium w "fromLaboratoryReport" samo pisze o potwierdzeniu rozpoznania; wtedy przypisz to laboratorium.
- Klasyfikacja: "wg laboratorium" tylko gdy wynik ją podaje; w przeciwnym razie podaj klasę ClinVar z faktów (z gwiazdkami i numerem) albo napisz, że wynik jej nie podaje.
- Ryzyko w rodzinie: 50% dotyczy każdego dziecka nosiciela w AD; ryzyko rodzeństwa zależy od wyniku rodziców. O badaniu małoletnich decyduje lekarz genetyk.
- Teksty dla pacjenta: prosty język, terminy wyjaśnione w nawiasie, bez straszenia i bez pewności choroby, odesłanie do lekarza genetyka.
- Punkt zaczynający się od "Dane z baz (na żywo" przepisz bez zmian.
- "en": wierne tłumaczenie poprawionego "pl" na angielski (jeśli pole "en" było puste, przetłumacz "pl").
- "changes": jedna pozycja na każdą faktyczną zmianę (before = fragment przed, after = po, reason = fakt, który ją uzasadnia). Bez zmian = pusta lista i verdict "zgodny".
- verdict i summary opisują raport PRZED korektą.`;

async function runRevise(env, ctx, payload) {
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const key = new Request(`https://gencode-review.cache/revise/${await sha256Hex(REVIEW_MODEL + 'revise1' + payload)}`);
  if (cache) {
    const hit = await cache.match(key);
    if (hit) return { status: 200, body: { ...(await hit.json()), cached: true } };
  }
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': env.ANTHROPIC_API_KEY,
      'anthropic-version': '2026-10-21',
      'anthropic-beta': 'server-side-fallback-2026-07-01'
    },
    body: JSON.stringify({
      model: REVIEW_MODEL,
      max_tokens: 32000,
      fallbacks: 'default',
      output_config: { effort: env.REVIEW_EFFORT || 'medium', format: { type: 'json_schema', schema: REVISE_SCHEMA } },
      system: REVISE_SYSTEM,
      messages: [{ role: 'user', content: `Zrecenzuj i popraw raport. Dane wejściowe (JSON):\n${payload}` }]
    })
  });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j) {
    const msg = String(j?.error?.message || '');
    const code = /credit balance|billing|purchase credits/i.test(msg) ? 'no_credits' : r.status === 401 ? 'bad_key' : r.status === 429 ? 'rate_limited' : r.status === 529 || r.status >= 500 ? 'overloaded' : 'anthropic_upstream';
    return { status: 502, body: { error: code, status: r.status, message: msg.slice(0, 160) } };
  }
  if (j.stop_reason === 'refusal') return { status: 422, body: { error: 'refusal' } };
  if (j.stop_reason === 'max_tokens') return { status: 502, body: { error: 'truncated' } };
  const text = (j.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  let out;
  try {
    out = JSON.parse(text);
  } catch (e) {
    return { status: 502, body: { error: 'bad_output' } };
  }
  out = { ...out, model: j.model || REVIEW_MODEL, usage: { input: j.usage?.input_tokens || 0, output: j.usage?.output_tokens || 0 } };
  if (cache) ctx?.waitUntil?.(cache.put(key, new Response(JSON.stringify(out), { headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${REVIEW_TTL}` } })));
  return { status: 200, body: out };
}

/**
 * The review is paid per use, so it needs the same access code as the AI analysis.
 * Checked against (1) secret ACCESS_CODES on this worker, or (2) the gencode-ai worker through a
 * service binding named GENCODE_AI (Settings → Bindings → Service binding) — then no codes are copied.
 */
async function codeAllowed(code, env) {
  if (!code || code.length > 200) return false;
  if (env.ACCESS_CODES) return env.ACCESS_CODES.split(',').map((s) => s.trim()).filter(Boolean).includes(code);
  if (env.GENCODE_AI) {
    try {
      const r = await env.GENCODE_AI.fetch('https://gencode-ai/status', { method: 'POST', headers: { Origin: DEFAULT_ORIGINS[0], 'X-Access-Code': code } });
      return r.status === 200;
    } catch (e) { return false; }
  }
  return null; // not configured
}

async function handleReview(request, env, ctx, mode = 'review') {
  if (!env.ANTHROPIC_API_KEY) return { status: 503, body: { error: 'review_not_configured' } };
  const ok = await codeAllowed((request.headers.get('x-access-code') || '').trim(), env);
  if (ok === null) return { status: 503, body: { error: 'code_check_not_configured' } };
  if (!ok) return { status: 401, body: { error: 'bad_code' } };
  // optional daily cap on paid reviews (KV namespace bound as USAGE; REVIEW_DAILY_LIMIT, default 20)
  let counted = null;
  if (env.USAGE) {
    const key = `review:${new Date().toISOString().slice(0, 10)}`;
    const used = parseInt(await env.USAGE.get(key), 10) || 0;
    const limit = parseInt(env.REVIEW_DAILY_LIMIT, 10) || 20;
    if (used >= limit) return { status: 429, body: { error: 'review_limit', limit } };
    counted = { key, used };
  }
  const raw = await request.text();
  if (raw.length > REVIEW_MAX_BYTES) return { status: 413, body: { error: 'too_large' } };
  let input;
  try {
    input = JSON.parse(raw);
  } catch (e) {
    return { status: 400, body: { error: 'bad_json' } };
  }
  if (!input || typeof input.report !== 'object' || typeof input.facts !== 'object') return { status: 400, body: { error: 'report_and_facts_required' } };
  const payload = JSON.stringify({ facts: input.facts, report: input.report });
  if (mode === 'revise') {
    const rv = await runRevise(env, ctx, payload);
    if (counted && rv.status === 200 && !rv.body.cached) await env.USAGE.put(counted.key, String(counted.used + 1), { expirationTtl: 172800 });
    return rv;
  }
  // panel: { roles: ['kliniczny','laboratoryjny','pacjent'] } → three reviews in parallel
  if (Array.isArray(input.roles) && input.roles.length) {
    const roles = [...new Set(input.roles.filter((r) => REVIEW_ROLES[r]))].slice(0, 3);
    const results = await Promise.all(roles.map((role) => runReview(env, ctx, payload, role).then((o) => ({ role, name: REVIEW_ROLES[role].name, ...(o.status === 200 ? o.body : { error: o.body.error || 'failed', status: o.body.status, message: o.body.message || '' }) }))));
    if (counted && results.some((x) => !x.error && !x.cached)) await env.USAGE.put(counted.key, String(counted.used + 1), { expirationTtl: 172800 });
    return { status: 200, body: { panel: results, model: REVIEW_MODEL } };
  }
  const single = await runReview(env, ctx, payload, null);
  if (counted && single.status === 200 && !single.body.cached) await env.USAGE.put(counted.key, String(counted.used + 1), { expirationTtl: 172800 });
  return single;
}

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
        headers: okOrigin ? { 'access-control-allow-origin': origin, 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'content-type, x-access-code', 'access-control-max-age': '86400', vary: 'Origin' } : {}
      });
    }
    if (request.method === 'POST' && (url.pathname === '/review' || url.pathname === '/revise')) {
      if (!okOrigin) return json({ error: 'origin_not_allowed' }, 403, null);
      try {
        const out = await handleReview(request, env, ctx, url.pathname === '/revise' ? 'revise' : 'review');
        return json(out.body, out.status, origin);
      } catch (e) {
        return json({ error: 'worker_error', message: String((e && e.message) || e).slice(0, 200) }, 500, origin);
      }
    }
    if (request.method !== 'GET') return json({ error: 'method' }, 405, okOrigin ? origin : null);
    if (url.pathname === '/health') {
      return json({ omim: Boolean(env.OMIM_API_KEY), ncbi: Boolean(env.NCBI_API_KEY), review: Boolean(env.ANTHROPIC_API_KEY), revise: Boolean(env.ANTHROPIC_API_KEY), allowed: okOrigin }, 200, okOrigin ? origin : origin || null);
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
