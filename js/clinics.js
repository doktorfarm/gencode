/**
 * GenCode® — "Where to go": genetic counselling clinics contracted by the NFZ, fetched live from the official
 * NFZ waiting-times API (Informator o Terminach Leczenia, api.nfz.gov.pl). Nothing is hard-coded or invented:
 * name, address, phone and the average waiting time come from the NFZ. Only the chosen voivodeship code is sent.
 */

const API = 'https://api.nfz.gov.pl/app-itl-api/queues';

// NFZ voivodeship codes (01–16)
export const PROVINCES = [
  ['01', 'dolnośląskie'], ['02', 'kujawsko-pomorskie'], ['03', 'lubelskie'], ['04', 'lubuskie'],
  ['05', 'łódzkie'], ['06', 'małopolskie'], ['07', 'mazowieckie'], ['08', 'opolskie'],
  ['09', 'podkarpackie'], ['10', 'podlaskie'], ['11', 'pomorskie'], ['12', 'śląskie'],
  ['13', 'świętokrzyskie'], ['14', 'warmińsko-mazurskie'], ['15', 'wielkopolskie'], ['16', 'zachodniopomorskie']
];

const cache = new Map();

/** "SZPITAL UNIWERSYTECKI NR 1 IM. DR. ANTONIEGO JURASZA" → "Szpital Uniwersytecki Nr 1 im. dr. Antoniego Jurasza" */
export function niceCase(t) {
  const small = new Set(['im.', 'i', 'w', 'z', 'na', 'dla', 'oraz', 'sp.', 'o.', 'z.', 'dr.', 'prof.', 'św.', 'ul.']);
  return String(t || '')
    .replace(/(^|[\s(])(IM|DR|PROF|ŚW|UL)\.(?=\p{L})/giu, '$1$2. ') // "IM.MARII" → "IM. MARII"
    .split(/(\s+|-)/)
    .map((W, i) => {
      if (/^\s+$|^-$/.test(W)) return W;
      // keep acronyms without vowels (SPSK, CZD), Roman numerals (VII) and web addresses
      if (/^[A-ZĄĆĘŁŃÓŚŹŻ]{2,5}$/.test(W) && !/[AEIOUYĄĘÓ]/.test(W) && W !== 'NR') return W;
      if (/^[IVX]{2,5}$/.test(W)) return W;
      if (/^(?:WWW\.|HTTPS?:)/i.test(W)) return W.toLowerCase();
      const w = W.toLowerCase();
      return i > 0 && small.has(w) ? w : w.replace(/^(["„'(]*)(\p{L})/u, (m, q, ch) => q + ch.toUpperCase());
    })
    .join('')
    .replace(/(^|[\s(])(\p{Lu})\.(\p{Ll})/gu, (m, pre, ini, ch) => `${pre}${ini}.${ch.toUpperCase()}`) // initials: I.Romanowskiej
    .replace(/\bSp\. Z O\. ?O\./gi, 'sp. z o.o.')
    .replace(/^Ul\. /, 'ul. ')
    .replace(/\bIm\.\s*(?=\p{Lu})/gu, 'im. ')
    .replace(/(\p{Ll})-(?=\p{Lu}\p{Ll}{3,} Instytut)/gu, '$1 – ')
    .replace(/\b(Nzoz|Spzoz|Sp ?Zoz|Zoz|Mswia|Ii|Iii|Iv|Vi|Ue|Pim)\b/g, (m) => ({ Mswia: 'MSWiA', 'Sp Zoz': 'SP ZOZ', 'Spzoz': 'SPZOZ' }[m] || m.toUpperCase()));
}

/** Polish phone → { href: "+48224608000", text: "+48 22 460 80 00" }; null when it is not a usable number. */
export function normalizePhone(raw) {
  let d = String(raw || '').split(/[,;/]| lub | wew/i)[0].replace(/[^\d+]/g, '');
  if (d.startsWith('+48')) d = d.slice(3);
  else if (d.startsWith('0048')) d = d.slice(4);
  else if (d.startsWith('48') && d.length === 11) d = d.slice(2);
  if (d.length === 10 && d.startsWith('0')) d = d.slice(1); // old trunk prefix: 022 …
  if (!/^\d{9}$/.test(d)) return null;
  const mobile = /^(45|50|51|53|57|60|66|69|72|73|78|79|88)/.test(d); // Polish mobile prefixes; the rest are area codes
  const text = mobile ? `+48 ${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}` : `+48 ${d.slice(0, 2)} ${d.slice(2, 5)} ${d.slice(5, 7)} ${d.slice(7)}`;
  return { href: `+48${d}`, text };
}

/** Clinics for one voivodeship (deduplicated by provider + address), sorted by town. */
export async function fetchClinics(province, { signal } = {}) {
  if (!/^(0[1-9]|1[0-6])$/.test(province)) throw new Error('province');
  if (cache.has(province)) return cache.get(province);
  const rows = [];
  for (let page = 1; page <= 4; page++) {
    const q = new URLSearchParams({ page: String(page), limit: '25', format: 'json', case: '1', benefit: 'PORADNIA GENETYCZNA', province, 'api-version': '1.3' });
    const r = await fetch(`${API}?${q}`, { signal });
    if (!r.ok) throw new Error(`nfz_${r.status}`);
    const j = await r.json();
    rows.push(...(j.data || []));
    if (!j.links?.next) break;
  }
  const seen = new Set();
  const list = [];
  for (const d of rows) {
    const a = d.attributes || {};
    if (!/PORADNIA GENETYCZNA/i.test(a.benefit || '')) continue; // counselling clinics only (not lab 'BADANIA GENETYCZNE')
    const key = `${a['provider-code'] || a.provider}|${a.address}|${a.benefit}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const st = a.statistics?.['provider-data'] || {};
    list.push({
      provider: niceCase(a.provider),
      place: niceCase(a.place),
      children: /DZIECI/i.test(a.benefit || ''),
      address: niceCase(a.address),
      town: niceCase(a.locality),
      phone: String(a.phone || '').trim(),
      tel: normalizePhone(a.phone),
      waitDays: st['average-period'] != null && st['average-period'] !== '' && Number.isFinite(+st['average-period']) ? +st['average-period'] : null,
      updated: st.update || '',
      lat: a.latitude,
      lon: a.longitude
    });
  }
  // shortest average wait first (no NFZ figure → at the end), then by town
  list.sort((x, y) => (x.waitDays ?? 1e9) - (y.waitDays ?? 1e9) || x.town.localeCompare(y.town, 'pl') || x.provider.localeCompare(y.provider, 'pl'));
  cache.set(province, list);
  return list;
}
