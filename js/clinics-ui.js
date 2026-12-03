/**
 * GenCode® — „Gdzie się zgłosić”: przycisk, wybór województwa i lista poradni NFZ (dane z clinics.js).
 */
import { PROVINCES, fetchClinics } from './clinics.js?v=202612030756';
import { escapeHtml } from './sanitize.js?v=202612030756';

/** "Where to go": NFZ genetic clinics for the chosen voivodeship, loaded only after the button is pressed. */
export function initClinics(app) {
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
  sel.addEventListener('change', () => app.renderClinics());
}

/** Draws the clinic list for the chosen voivodeship (also again after a language switch, from the cache). */
export async function renderClinics(app) {
  const sel = document.getElementById('gc-clinics-province');
  const out = document.getElementById('gc-clinics-list');
  if (!sel || !out) return;
  const pl = app.lang === 'pl';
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
