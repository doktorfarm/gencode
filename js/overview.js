/**
 * GenCode® — kafelki przeglądu nad raportem (wariant, klasyfikacja, materiał, dziedziczenie, ryzyko, następny krok).
 */
import { CASES_DATA } from '../data/cases.js?v=202612022013';
import { toEnWhole as toEn } from './report-en.js?v=202612022013';

/**
 * Overview tiles for cases that do not carry their own telemetry (AI-written cases, older saved cases):
 * every value comes from the case itself (database check, inheritance, family plan) — nothing invented.
 */
export function telemetryDefaults(app, c) {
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

export function renderDashboardTelemetry(app) {
  const c = app.activeCase;
  if (!c) return;
  // Never borrow another case's telemetry: missing fields are shown as "—", not demo values
  const t0 = c.dashboardTelemetry || {};
  const v = c.variant || {};
  const pl = app.lang === 'pl';
  const ND = '—';
  // fill what the case does not provide (AI cases have no overview data of their own)
  const D = CASES_DATA[c.id] ? {} : app.telemetryDefaults(c);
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
    if (el) el.textContent = val === undefined || val === null || val === '' ? ND : app.lang === 'en' ? toEn(val) : val;
  };
  const pick = (obj) => (typeof obj === 'object' && obj !== null ? obj[app.lang] || obj.pl : obj);

  setTxt('mydna-sample-code', [t.caseCode, t.sampleId].filter(Boolean).join(' • '));
  setTxt('mydna-qc-pill', pick(t.qcStatus));
  setTxt('mydna-greeting-title', c.title?.[app.lang] || '');
  // the full inheritance sentence is in the evidence card; elsewhere only its short form (no 4× repetition)
  const inhShort = String(c.inheritanceMode?.[app.lang] || c.inheritanceMode?.pl || '').split(' — ')[0];
  setTxt('mydna-greeting-sub', `${c.category?.[app.lang] || ''} • ${inhShort}`);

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
