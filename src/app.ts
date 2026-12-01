import { mountChart } from './chart.js';
import { addDays, aggregatePeriod, caloriesForRate, dailyEntries, dayOf, estimateExpenditure, estimateFluctuation, forecast, goalBounds, KCAL_PER_KG, maintenanceAt, MIN_CALORIES, nowLocalMinute, periodBounds, rollingTrend, shiftPeriod, timeOfDayAnalysis, timeOfDayComparison, todayISO, weekOverWeek, weights, type ChartBucket, type Period } from './model.js';
import type { ImportResult, Measurement, Settings, State } from './types.js';
const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const field = (form: HTMLFormElement, name: string) => form.elements.namedItem(name) as HTMLInputElement;
const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const num = (value: number, digits = 0) => new Intl.NumberFormat('de-DE', { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
const kg = (value: number) => `${num(value, 1)} kg`;
const kcal = (value: number) => `${num(value)} kcal`;
const date = (value: string) => new Intl.DateTimeFormat('de-DE', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(value.slice(0, 10) + 'T00:00:00Z'));
const dayLabel = (value: string) => value === todayISO() ? 'Heute' : value === addDays(todayISO(), -1) ? 'Gestern' : new Intl.DateTimeFormat('de-DE', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(value + 'T00:00:00Z'));
const paths = {
  weight: '<rect x="3.5" y="3.5" width="17" height="17" rx="5"/><path d="M8.2 10.2a5 5 0 0 1 7.6 0"/><path d="m12 11.5 1.6-2.4"/>',
  calories: '<path d="M12 21c-3.9 0-6.5-2.7-6.5-6.2 0-3.4 2.4-5.4 3.6-8.3.4 1.6 1.3 2.7 2.4 3.2C11.8 6.6 13.3 4.3 15.4 3c-.3 2.8.8 4.6 2 6.4 1 1.5 1.6 3 1.6 5.2 0 3.6-2.9 6.4-7 6.4Z"/>',
  energy: '<path d="M13.2 3 5.5 13.4h6l-.9 7.6 7.9-10.6h-6.1L13.2 3Z"/>',
  goal: '<path d="M5.5 21V4"/><path d="M5.5 4.5h11.2l-2.3 3.8 2.3 3.8H5.5"/>',
};
const icon = (kind: keyof typeof paths) => `<svg viewBox="0 0 24 24" aria-hidden="true">${paths[kind]}</svg>`;
const category = (kind: keyof typeof paths, label: string) => `<span class="category">${icon(kind)}${label}</span>`;
const stat = (label: string, value: string) => `<div class="stat-row"><span>${label}</span><strong>${value}</strong></div>`;
const content = el('content');
const sheet = el<HTMLDialogElement>('sheet');
const form = el<HTMLFormElement>('measurement-form');
let state: State = { settings: null, measurements: [] };
let ready = false, busy = false;
let editing: Measurement | null = null;
let period: Period = 'W', anchor = todayISO();
let disposeChart = () => {};
let planDraft: Settings | null = null;
let returnFocus: HTMLElement | null = null;
function route() { const name = location.hash.slice(1); return ['gewicht', 'kalorien', 'auswertung', 'plan'].includes(name) ? name : 'uebersicht'; }
function model(plan = planDraft ?? state.settings) {
  const entries = dailyEntries(state.measurements), points = weights(entries), trend = rollingTrend(points), current = trend.at(-1);
  const energy = estimateExpenditure(entries, plan, todayISO());
  const prediction = plan && current && energy.tdee !== null ? forecast(plan, energy.tdee, { date: todayISO(), weight: current.weight }, true) : null;
  return { entries, points, trend, current, energy, prediction, plan };
}
function goalText() { const { prediction } = model(); return prediction ? prediction.goalDate ? `Voraussichtlich ${date(prediction.goalDate)}` : 'Mit diesem Plan innerhalb der Prognose nicht erreichbar' : 'Mit Plan und Gewicht entsteht deine Prognose'; }
function sampleTime(item?: Measurement) { return !item ? 'Noch keine Daten' : dayOf(item.at) === todayISO() ? item.timeKnown ? item.at.slice(11) : 'Uhrzeit unbekannt' : dayLabel(dayOf(item.at)); }
function summary() {
  const { current, energy, plan } = model();
  const latest = state.measurements.filter((m) => m.kind === 'weight').at(-1);
  const meals = state.measurements.filter((m) => m.kind === 'calories' && dayOf(m.at) === todayISO());
  const calories = meals.reduce((sum, m) => sum + m.value, 0);
  content.innerHTML = `${!state.measurements.length ? `<section class="card onboarding"><h2>Ein kleiner Eintrag.<br>Ein klareres Bild.</h2><p>Füge deine erste Messung hinzu. Mit der Zeit erkennst du deinen Rhythmus – über einzelne Zahlen hinaus.</p><button class="primary" id="first">Füge deine erste Messung hinzu</button></section>` : ''}
    <div class="summary-grid"><a class="card card-link weight" href="#gewicht"><div class="card-head">${category('weight', 'Gewicht')}<span class="stamp">${sampleTime(latest)} ›</span></div><div class="value">${latest ? num(latest.value, 1) : '—'} <span class="unit">kg</span></div><div class="summary-bottom"><div class="caption">7-Tage-Trend<br><strong>${current ? kg(current.weight) : 'Dein Verlauf beginnt hier'}</strong></div><svg id="spark" class="spark" viewBox="0 0 120 48" role="img" aria-label="Gewichtstrend der letzten sieben Tage"></svg></div></a>
    <a class="card card-link calories" href="#kalorien"><div class="card-head">${category('calories', 'Kalorien heute')}<span class="stamp">${sampleTime(meals.at(-1))} ›</span></div><div class="value">${meals.length ? num(calories) : '—'} <span class="unit">kcal</span></div><div class="progress"><span id="calorie-progress"></span></div><p class="caption">${plan ? `von ${kcal(plan.targetCalories)} Tagesziel${meals.length && calories > plan.targetCalories ? ' · Ziel überschritten' : ''}` : 'Lege dein Tagesziel im Plan fest'}</p></a>
    <a class="card card-link energy" href="#auswertung"><div class="card-head">${category('energy', 'Erhaltungsbedarf')}<span class="stamp">Schätzung ›</span></div><div class="value">${energy.tdee === null ? '—' : num(energy.tdee)} <span class="unit">kcal / Tag</span></div><p class="caption">${energy.tdee === null ? 'Dein Profil und deine Messungen ergänzen das Bild' : `${num(energy.confidence * 100)} % aus deinen Daten · ${energy.confidence >= 1 ? 'volle Datengrundlage' : 'vorläufige Schätzung'}`}</p></a>
    <a class="card card-link goal" href="#plan"><div class="card-head">${category('goal', 'Dein Ziel')}<span class="stamp">Plan ›</span></div><div class="value">${plan ? num(plan.goalWeight, 1) : '—'} <span class="unit">kg</span></div><p class="caption">${goalText()}</p></a></div>`;
  el('first')?.addEventListener('click', () => openSheet());
  el('calorie-progress').style.width = `${plan ? Math.min(100, calories / plan.targetCalories * 100) : 0}%`;
  el('calorie-progress').classList.toggle('over', Boolean(plan && calories > plan.targetCalories));
  const trend = model().trend.filter((p) => p.date >= addDays(todayISO(), -6));
  if (trend.length) {
    const low = Math.min(...trend.map((p) => p.weight)), high = Math.max(...trend.map((p) => p.weight));
    const points = trend.map((p, i) => `${4 + i / Math.max(1, trend.length - 1) * 112},${40 - (p.weight - low) / Math.max(.2, high - low) * 32}`).join(' ');
    const lastX = 4 + (trend.length - 1) / Math.max(1, trend.length - 1) * 112, lastY = 40 - (trend.at(-1)!.weight - low) / Math.max(.2, high - low) * 32;
    el('spark').innerHTML = `<defs><linearGradient id="spark-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="currentColor" stop-opacity=".22"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs><polygon points="4,46 ${points} ${lastX},46" fill="url(#spark-fill)" stroke="none"/><polyline points="${points}"/><circle cx="${lastX}" cy="${lastY}" r="3.5" fill="currentColor" stroke="var(--glass-solid)" stroke-width="2"/>`;
  }
}
function detail(kind: Measurement['kind']) {
  const { trend, prediction, points, current, plan } = model();
  const goalWindow = goalBounds(points[0]?.date, todayISO(), prediction?.goalDate ?? null);
  if (period === 'Ziel' && (kind !== 'weight' || !goalWindow)) period = 'W';
  if (kind === 'calories' && anchor > todayISO()) anchor = todayISO();
  const bounds = period === 'Ziel' ? goalWindow! : periodBounds(period, anchor);
  const { start, end } = bounds;
  const buckets = aggregatePeriod(state.measurements, kind, period, anchor, bounds);
  const inPeriod = state.measurements.filter((m) => m.kind === kind && m.at >= start && m.at < end).sort((a, b) => b.at.localeCompare(a.at) || b.id - a.id);
  const daily = dailyEntries(inPeriod);
  const value = kind === 'weight' ? daily.reduce((s, d) => s + d.weight!, 0) / daily.length : daily.reduce((s, d) => s + d.calories!, 0) / (period === 'T' ? 1 : daily.length);
  const change = current ? weekOverWeek(points, current) : undefined;
  const week = dailyEntries(state.measurements.filter((m) => m.kind === 'calories' && dayOf(m.at) > addDays(todayISO(), -7) && dayOf(m.at) < todayISO()));
  const weekAverage = week.length ? week.reduce((s, d) => s + d.calories!, 0) / week.length : null;
  const calorieHighlight = weekAverage === null ? 'Sobald du ein paar Tage erfasst hast, vergleicht Cutterio deinen Schnitt mit deinem Tagesziel.' : plan ? `In den letzten 7 Tagen hast du im Schnitt ${kcal(weekAverage)} gegessen – ${kcal(Math.abs(weekAverage - plan.targetCalories))} ${weekAverage > plan.targetCalories ? 'über' : 'unter'} deinem Ziel.` : `In den letzten 7 Tagen hast du im Schnitt ${kcal(weekAverage)} gegessen.`;
  const highlight = kind === 'weight' ? change === undefined ? 'Mit Messungen aus zwei Wochen kannst du deinen aktuellen Trend mit der Vorwoche vergleichen.' : `Dein 7-Tage-Trend ist gegenüber der Vorwoche um ${kg(Math.abs(change))} ${change < 0 ? 'gesunken' : 'gestiegen'}.` : calorieHighlight;
  content.innerHTML = `<section class="card chart-card ${kind}"><div class="segments" role="group" aria-label="Zeitraum">${(kind === 'weight' ? ['T', 'W', 'M', '6M', 'J', 'Ziel'] : ['T', 'W', 'M', '6M', 'J']).map((p, i) => `<button data-period="${p}" ${p === 'Ziel' && !goalWindow ? 'disabled aria-describedby="goal-hint"' : ''} aria-label="${['Tag', '7 Tage', '30 Tage', '182 Tage', '365 Tage', 'Bis zum Ziel'][i]}" aria-pressed="${p === period}">${p}</button>`).join('')}</div>${kind === 'weight' && !goalWindow ? '<p class="caption" id="goal-hint">Zielansicht benötigt einen Plan mit erreichbarer Prognose.</p>' : ''}<div class="metric-label" id="metric-label"></div><div class="value" id="metric-value"></div><p class="caption" id="metric-span"></p><div class="period-nav"><button id="previous" aria-label="Einen Schritt zurück" ${period === 'Ziel' ? 'disabled' : ''}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14 6-6 6 6 6"/></svg></button><p>${date(start)}${period === 'T' ? anchor.length > 10 ? ` · ${start.slice(11)} – ${date(end)} ${end.slice(11)}` : '' : ` – ${date(addDays(end, -1))}`}</p><button id="next" aria-label="Einen Schritt vor" ${period === 'Ziel' || kind === 'calories' && anchor >= todayISO() ? 'disabled' : ''}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m10 6 6 6-6 6"/></svg></button></div><canvas class="chart" id="chart" tabindex="0" role="img" aria-label="${kind === 'weight' ? 'Gewichtsverlauf' : 'Kalorienverlauf'}, ziehen oder mit Pfeiltasten verschieben, Bild auf und ab für ganze Zeiträume" aria-describedby="chart-callout"></canvas><p class="chart-callout" id="chart-callout" aria-live="polite"></p>${kind === 'weight' && period !== 'T' ? '<div class="legend"><span class="key-trend">7-Tage-Trend</span><span class="key-forecast">Prognose</span><span class="key-goal">Ziel</span></div>' : ''}${period === 'T' && inPeriod.some((m) => !m.timeKnown) ? '<p class="caption">Messungen ohne bekannte Uhrzeit zählen im Gesamtwert und stehen unten in der Liste.</p>' : ''}</section><section class="card highlight ${kind}"><div class="category">${icon(kind)}Highlight</div><p>${highlight}</p></section><h2 class="section-title">Alle Daten anzeigen <span class="unit">${inPeriod.length}</span></h2><div id="records"></div>`;
  const updateMetric = (b: ChartBucket | null) => {
    el('metric-label').textContent = b ? kind === 'weight' ? 'MESSWERT / MITTELWERT' : 'GESAMT' : kind === 'weight' ? 'DURCHSCHNITT' : period === 'T' ? 'GESAMT' : 'Ø PRO ERFASSTEM TAG';
    el('metric-value').textContent = b ? kind === 'weight' ? kg(b.value) : kcal(b.value) : daily.length ? kind === 'weight' ? kg(value) : kcal(value) : '—';
    el('metric-span').textContent = b ? `${date(b.at)}${period === 'T' ? ` · ${b.at.slice(11)}` : ['6M', 'J'].includes(period) ? ` – ${date(addDays(b.end, -1))}` : ''}` : kind === 'weight' && inPeriod.length ? `Spanne ${kg(Math.min(...inPeriod.map((m) => m.value)))} – ${kg(Math.max(...inPeriod.map((m) => m.value)))}` : `${daily.length} erfasste ${daily.length === 1 ? 'Tag' : 'Tage'}`;
  };
  updateMetric(null);
  const settle = (next: string, focus = 'chart') => { anchor = kind === 'calories' && next > todayISO() ? todayISO() : next; render(); el(focus).focus({ preventScroll: true }); };
  disposeChart = mountChart(el<HTMLCanvasElement>('chart'), el('chart-callout'), { kind, period, anchor, bounds, measurements: state.measurements, goalDate: prediction?.goalDate, buckets, trend, projected: prediction?.points, goal: plan?.goalWeight, band: plan?.fluctuation ?? estimateFluctuation(points, todayISO()) ?? .5 }, updateMetric, settle);
  content.querySelectorAll<HTMLButtonElement>('[data-period]').forEach((button) => button.addEventListener('click', () => { period = button.dataset.period as Period; anchor = dayOf(anchor); render(); content.querySelector<HTMLButtonElement>(`[data-period="${period}"]`)?.focus(); }));
  el('previous').onclick = () => { settle(shiftPeriod(period, anchor, -1, 'bucket'), 'previous'); };
  el('next').onclick = () => { settle(shiftPeriod(period, anchor, 1, 'bucket'), 'next'); };
  const records = el('records');
  if (!inPeriod.length) records.innerHTML = '<section class="card"><p>Keine Messungen in diesem Zeitraum.</p></section>';
  let day = '', group: HTMLElement;
  let shown = 0;
  const more = document.createElement('button'); more.textContent = 'Weitere anzeigen';
  const appendRecords = () => {
  const batch = inPeriod.slice(shown, shown + 30);
  for (const item of batch) {
    if (day !== dayOf(item.at)) { day = dayOf(item.at); const label = document.createElement('h3'); label.className = 'group-label'; label.textContent = dayLabel(day); group = document.createElement('div'); group.className = 'list'; records.append(label, group); }
    const row = document.createElement('button'); row.className = 'data-row'; row.innerHTML = `<span>${kind === 'weight' ? kg(item.value) : kcal(item.value)} · ${item.timeKnown ? item.at.slice(11) : 'Uhrzeit unbekannt'}${item.note ? `<small>${escape(item.note)}</small>` : ''}</span><span class="chevron" aria-hidden="true">›</span>`; row.setAttribute('aria-label', `${row.textContent} · ${date(item.at)} bearbeiten`); row.onclick = () => openSheet(item); group!.append(row);
  }
  shown += batch.length;
  more.hidden = shown >= inPeriod.length;
  records.append(more);
  };
  more.onclick = appendRecords;
  appendRecords();
}
function analysis() {
  const analysis = timeOfDayAnalysis(state.measurements), { energy, points } = model();
  const comparison = timeOfDayComparison(analysis.buckets);
  const conclusion = comparison.kind === 'comparison' ? `Zwischen ${comparison.high.label} Uhr wiegst du im Schnitt ${kg(comparison.difference)} mehr als zwischen ${comparison.low.label} Uhr, jeweils relativ zum Trend.` : `Für den Vergleich fehlen noch mindestens ${comparison.needed} Messungen mit Uhrzeit. Erfasse sie zu unterschiedlichen Tageszeiten, sodass mindestens zwei Zeitfenster jeweils drei Messungen enthalten.`;
  const spread = analysis.intradaySpread;
  const hour = (value: number) => `${String(Math.floor(Math.round(value * 60) / 60) % 24).padStart(2, '0')}:${String(Math.round(value * 60) % 60).padStart(2, '0')} Uhr`;
  const fluctuation = estimateFluctuation(points, todayISO());
  content.innerHTML = `<section class="card weight"><div class="card-head">${category('weight', 'Tagesrhythmus')}</div><h2 class="section-title">Gewicht nach Tageszeit</h2><p class="caption">Abweichung vom 7-Tage-Trend · kg</p><div id="time-chart"></div><p>${conclusion}</p><p class="caption">Punkt: Mittelwert · Strich: ± Standardabweichung · n: Messungen (ab 3 pro Zeitfenster).</p></section>
    <section class="card weight"><h2>Schwankung innerhalb eines Tages</h2><div class="value">${spread ? kg(spread.meanSpread) : '—'}</div><p class="caption">Durchschnittliche Spanne${spread ? ` · ${spread.days} Tage mit mehreren Messungen` : ' · Erfasse mindestens zwei Gewichte an einem Tag mit bekannter Uhrzeit.'}</p>${spread ? stat('Typisches Minimum', hour(spread.minHour)) + stat('Typisches Maximum', hour(spread.maxHour)) : ''}</section>

    <section class="card"><h2>Schwankung</h2><div class="value">${fluctuation === null ? '—' : `± ${kg(fluctuation)}`}</div><p class="caption">${fluctuation === null ? `Benötigt acht Tage mit Gewicht innerhalb der letzten 60 Tage. Noch ${Math.max(0, 8 - points.filter((p) => p.date >= addDays(todayISO(), -59)).length)} Tage fehlen.` : 'Typische Abweichung der Tagesgewichte vom Trend in den letzten 60 Tagen.'}</p></section>
    <section class="card energy">${category('energy', 'Bedarf')}<h2 class="section-title">Dein geschätzter Verbrauch</h2>${stat('Verwendete Schätzung', energy.tdee === null ? '—' : kcal(energy.tdee))}${stat('Aus deinen Daten', energy.observed === null ? 'Noch zu wenig Daten' : kcal(energy.observed))}${stat('Profilformel', energy.formula === null ? 'Profil ergänzen' : kcal(energy.formula))}${stat('Datenanteil / Konfidenz', `${num(energy.confidence * 100)} %`)}<p class="caption">${energy.calorieDays} Kalorientage in den letzten 28 Tagen. Mindestens 7 Kalorientage und 4 Gewichtstage über 10 Tage für die beobachtete Schätzung; volle Datengewichtung ab 21 Kalorientagen und 21 Tagen Messspanne. Vollständig erfasste Mahlzeiten verbessern die Aussagekraft.</p></section>
    <section class="card exports"><h2>Deine Daten</h2><a href="/api/export.csv" download>Als CSV exportieren</a><a href="/api/export" download>Backup (JSON)</a><details><summary>Backup importieren</summary><p class="caption">Ergänzt Messungen ohne identische Art, Wert und Uhrzeit. Ein vorhandener Plan bleibt erhalten.</p><form id="import-form"><label for="backup">Cutterio-Backup</label><input id="backup" type="file" accept=".json,application/json" required><button class="primary" type="submit">Importieren</button></form></details></section>`;
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg'); svg.setAttribute('viewBox', '0 0 360 250'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', 'Mittlere Gewichtsabweichung mit Standardabweichung nach Tageszeit'); svg.style.width = '100%'; svg.style.height = 'auto';
  const scale = Math.max(.5, ...analysis.buckets.map((b) => Math.abs(b.meanDeviation ?? 0) + (b.sd ?? 0)));
  svg.innerHTML = `<path d="M15 110H350" stroke="var(--muted)" stroke-dasharray="2 5" opacity=".6"/>${analysis.buckets.map((b, i) => { const x = 35 + i * 58, y = 110 - (b.meanDeviation ?? 0) / scale * 70, sd = (b.sd ?? 0) / scale * 70; return `${b.meanDeviation === null ? '' : `<path d="M${x} ${y - sd}V${y + sd}m-6 0h12M${x - 6} ${y - sd}h12" stroke="var(--weight)" stroke-width="2" stroke-linecap="round" opacity=".55"/><circle cx="${x}" cy="${y}" r="6" fill="var(--weight)" stroke="var(--glass-solid)" stroke-width="2"/>`}<text x="${x}" y="205" text-anchor="middle" fill="var(--muted)" stroke="none" font-size="16">${b.label}</text><text x="${x}" y="230" text-anchor="middle" fill="var(--muted)" stroke="none" font-size="15">n=${b.count}</text><text x="${x}" y="20" text-anchor="middle" fill="var(--weight)" stroke="none" font-size="16">${b.meanDeviation === null ? '—' : num(b.meanDeviation, 1)}</text>`; }).join('')}`;
  el('time-chart').append(svg);
  el('import-form').onsubmit = (event) => { event.preventDefault(); const file = el<HTMLInputElement>('backup').files?.[0]; if (file) void mutate(async () => { const result = await request<ImportResult>('/api/import', 'POST', file); state = result.state; return `${result.addedMeasurements} Messungen ergänzt.${result.addedPlan ? ' Plan übernommen.' : ''}`; }); };
}
function planScreen() {
  const input = (label: string, name: string, min: number, max: number, step = '1', placeholder = '') => `<label>${label}<input name="${name}" type="${['activity', 'fluctuation'].includes(name) ? 'text' : 'number'}" min="${min}" max="${max}" step="${step}" inputmode="decimal" ${name === 'fluctuation' ? '' : 'required'} placeholder="${placeholder}"></label>`;
  content.innerHTML = `<form id="plan-form"><h2 class="section-title">Dein Ziel</h2><div class="form-group">${input('Zielgewicht · kg', 'goalWeight', 20, 500, '.1')}${input('Kalorienziel · kcal', 'targetCalories', 800, 10000)}</div><h2 class="section-title">Dein Profil</h2><div class="form-group">${input('Alter · Jahre', 'age', 18, 120)}${input('Größe · cm', 'height', 100, 250, '.1')}<label>Geschlecht<select name="sex" required><option value="">Auswählen</option><option value="female">Weiblich</option><option value="male">Männlich</option></select></label>${input('Aktivität · Faktor', 'activity', 1, 3, '.01', '1,4')}${input('Schwankung · kg', 'fluctuation', 0, 3, '.05', 'Automatisch')}</div><p class="caption">Aktivität: 1,2 kaum Bewegung · 1,4 Büro mit etwas Sport · 1,6 aktiv. Geschlecht bestimmt die Profilformel. Schwankung: leer = aus deinen Messungen, sonst ± 0–3 kg für die Prognosefläche.</p><button class="primary" type="submit">Plan speichern</button><p id="plan-status" role="status" class="caption"></p></form><div id="plan-results"></div>`;
  const planForm = el<HTMLFormElement>('plan-form');
  const saved = planDraft ?? state.settings;
  if (saved) for (const [name, value] of Object.entries(saved)) field(planForm, name).value = value === null ? '' : ['activity', 'fluctuation'].includes(name) ? String(value).replace('.', ',') : String(value);
  const read = (): Settings | null => {
    for (const name of ['activity', 'fluctuation']) {
      const input = field(planForm, name), raw = input.value.trim(), value = Number(raw.replace(',', '.'));
      const valid = name === 'fluctuation' && raw === '' || /^\d+(?:[.,]\d+)?$/.test(raw) && Number.isFinite(value) && value >= (name === 'activity' ? 1 : 0) && value <= 3;
      input.setCustomValidity(valid ? '' : 'Bitte eine gültige Zahl zwischen ' + (name === 'activity' ? '1' : '0') + ' und 3 eingeben.');
    }
    if (!planForm.checkValidity()) return null;
    return { goalWeight: field(planForm, 'goalWeight').valueAsNumber, targetCalories: field(planForm, 'targetCalories').valueAsNumber, age: field(planForm, 'age').valueAsNumber, height: field(planForm, 'height').valueAsNumber, activity: Number(field(planForm, 'activity').value.trim().replace(',', '.')), sex: field(planForm, 'sex').value as Settings['sex'], fluctuation: field(planForm, 'fluctuation').value.trim() === '' ? null : Number(field(planForm, 'fluctuation').value.trim().replace(',', '.')) };
  };
  planForm.oninput = () => { const draft = read(); if (draft) { planDraft = draft; planResults(); } el('plan-status').textContent = draft ? 'Vorschau · noch nicht gespeichert' : 'Bitte alle Felder gültig ausfüllen.'; };
  planForm.onsubmit = (event) => { event.preventDefault(); const settings = read(); if (settings) void mutate(async () => { state = await request('/api/settings', 'PUT', JSON.stringify(settings)); planDraft = null; return 'Plan gespeichert.'; }); };
  planResults();
}
function planResults() {
  const { plan, current, energy, prediction } = model();
  let html = `<h2 class="section-title">Dein Weg zum Ziel</h2><section class="card plan">${category('goal', 'Prognose')}<h2 class="section-title">${goalText()}</h2>`;
  if (plan && current && energy.tdee !== null && prediction) {
    const rate = (plan.targetCalories - energy.tdee) * 7 / KCAL_PER_KG;
    const constant = forecast(plan, energy.tdee, { date: todayISO(), weight: current.weight }, false);
    html += stat('Geplante Änderung / Woche', kg(rate)) + stat('Für −0,5 kg / Woche', kcal(Math.max(MIN_CALORIES, caloriesForRate(energy.tdee, -.5)))) + stat('Erhaltungsbedarf am Ziel', kcal(maintenanceAt(energy.tdee, current.weight, plan.goalWeight)));
    html += `<p class="caption">Ohne Anpassung: ${constant.goalDate ? `Ziel etwa ${date(constant.goalDate)}` : 'Ziel innerhalb der Prognose nicht erreichbar'}.${Math.abs(rate) > current.weight * .01 ? ' Mehr als 1 % Körpergewicht pro Woche ist sehr schnell.' : ''}</p></section><h2 class="section-title">Kalorien anpassen</h2><section class="card">${stat('Jetzt', kcal(plan.targetCalories))}`;
    let previous = plan.targetCalories;
    for (const step of prediction.adjustments) { html += stat(`${date(step.date)} · ${kg(step.weight)}<br><span class="muted">${step.calories - previous > 0 ? '+' : ''}${num(step.calories - previous)} kcal</span>`, kcal(step.calories)); previous = step.calories; }
    if (!prediction.adjustments.length) html += `<p class="caption">${prediction.goalDate ? 'Bis zum Ziel ist keine Anpassung nötig.' : 'Keine sinnvolle Anpassung für diesen Plan berechnet. Prüfe Kalorienziel und Bedarf.'}</p>`;
    if (prediction.hitFloor) html += `<p class="caption">Die Untergrenze von ${kcal(MIN_CALORIES)} wurde erreicht.</p>`;
  }
  html += '<p class="caption">Modellschätzung: Der Bedarf verändert sich um etwa 22 kcal pro kg. Anpassungen erfolgen in 50-kcal-Schritten bei 100 kcal Abweichung. Neue Messungen aktualisieren die Prognose.</p></section>';
  el('plan-results').innerHTML = html;
}
function render() {
  if (!ready) return;
  disposeChart(); disposeChart = () => {};
  const page = route();
  el('title').textContent = { uebersicht: 'Übersicht', gewicht: 'Gewicht', kalorien: 'Kalorien', auswertung: 'Auswertung', plan: 'Plan' }[page]!;
  el('eyebrow').textContent = page === 'uebersicht' ? new Intl.DateTimeFormat('de-DE', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date()) : page === 'auswertung' ? 'Tagesrhythmus & Daten' : page === 'plan' ? 'Ziel & Profil' : '';
  el('eyebrow').hidden = ['gewicht', 'kalorien'].includes(page);
  el('back').hidden = !['gewicht', 'kalorien'].includes(page);
  document.title = `Cutterio · ${el('title').textContent}`;
  document.querySelectorAll<HTMLElement>('[data-tab]').forEach((tab) => { const active = tab.dataset.tab === (['gewicht', 'kalorien'].includes(page) ? 'uebersicht' : page); if (active) tab.setAttribute('aria-current', 'page'); else tab.removeAttribute('aria-current'); });
  if (page === 'uebersicht') summary(); else if (page === 'gewicht' || page === 'kalorien') detail(page === 'gewicht' ? 'weight' : 'calories'); else if (page === 'auswertung') analysis(); else planScreen();
}
async function request<T = State>(path: string, method = 'GET', body?: BodyInit): Promise<T> {
  let response: Response;
  try { response = await fetch(path, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body }); } catch { throw new Error('Der Cutterio-Server ist nicht erreichbar. Bitte versuche es erneut.'); }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? 'Die Anfrage ist fehlgeschlagen.');
  return result as T;
}
async function mutate(action: () => Promise<string>, inSheet = false) {
  if (busy || !ready) return;
  busy = true;
  const target = el(inSheet ? 'sheet-status' : 'notice'); target.textContent = ''; target.classList.remove('error');
  document.querySelectorAll<HTMLButtonElement>('button[type=submit], #delete, #add, #cancel').forEach((button) => { button.disabled = true; });
  try { const message = await action(); if (inSheet) sheet.close(); render(); el('notice').textContent = message; } catch (error) { target.textContent = error instanceof Error ? error.message : 'Speichern fehlgeschlagen.'; target.classList.add('error'); }
  finally { busy = false; document.querySelectorAll<HTMLButtonElement>('button[type=submit], #delete, #add, #cancel').forEach((button) => { button.disabled = false; }); }
}
function openSheet(item?: Measurement) {
  if (!ready || busy) return;
  returnFocus = document.activeElement as HTMLElement; editing = item ?? null; form.reset();
  field(form, 'kind').value = item?.kind ?? (route() === 'kalorien' ? 'calories' : 'weight');
  field(form, 'value').value = item ? String(item.value).replace('.', ',') : '';
  field(form, 'at').max = nowLocalMinute(); field(form, 'at').value = item?.at ?? nowLocalMinute(); field(form, 'note').value = item?.note ?? '';
  el('sheet-title').textContent = item ? 'Messung bearbeiten' : 'Daten hinzufügen'; el('save').textContent = item ? 'Speichern' : 'Hinzufügen'; el('delete').hidden = !item;
  el('sheet-status').textContent = ''; el('sheet-hint').textContent = item && !item.timeKnown ? 'Uhrzeit unbekannt. Die angezeigte Zeit ist ein Platzhalter; erst eine Zeitänderung macht sie bekannt.' : 'Jeder neue Eintrag wird als eigene Messung gespeichert.';
  updateKind(); sheet.showModal(); field(form, 'value').focus();
}
function updateKind() { const weight = field(form, 'kind').value === 'weight'; el('value-label').textContent = weight ? 'Gewicht in kg' : 'Kalorien in kcal'; field(form, 'value').inputMode = weight ? 'decimal' : 'numeric'; field(form, 'value').placeholder = weight ? '87,8' : '450'; }
field(form, 'kind').onchange = updateKind;
el('add').onclick = () => openSheet(); el('cancel').onclick = () => sheet.close();
sheet.addEventListener('cancel', (event) => { if (busy) event.preventDefault(); });
sheet.addEventListener('close', () => { if (returnFocus?.isConnected) returnFocus.focus(); else el('add').focus(); });
form.onsubmit = (event) => {
  event.preventDefault();
  field(form, 'at').max = nowLocalMinute();
  if (!form.reportValidity()) return;
  const raw = field(form, 'value').value.trim(), value = Number(raw.replace(',', '.'));
  const kind = field(form, 'kind').value as Measurement['kind'];
  if (!/^\d+(?:[.,]\d+)?$/.test(raw) || !Number.isFinite(value) || (kind === 'weight' ? value < 20 || value > 500 : !Number.isInteger(value) || value < 0 || value > 15000)) { el('sheet-status').textContent = kind === 'weight' ? 'Bitte ein Gewicht zwischen 20 und 500 kg eingeben.' : 'Bitte ganze Kalorien zwischen 0 und 15.000 eingeben.'; return; }
  const at = field(form, 'at').value;
  const body = { kind, value, at, note: field(form, 'note').value.trim() || null, tzOffset: editing?.at === at ? editing.tzOffset : -new Date().getTimezoneOffset() };
  void mutate(async () => { state = await request(editing ? `/api/measurements/${editing.id}` : '/api/measurements', editing ? 'PUT' : 'POST', JSON.stringify(body)); return editing ? 'Messung aktualisiert.' : 'Messung hinzugefügt.'; }, true);
};
el('delete').onclick = () => { if (!editing || !confirm('Diese Messung endgültig löschen?')) return; void mutate(async () => { state = await request(`/api/measurements/${editing!.id}`, 'DELETE'); return 'Messung gelöscht.'; }, true); };
async function load() {
  content.setAttribute('aria-busy', 'true');
  try { state = await request('/api/state'); ready = true; el<HTMLButtonElement>('add').disabled = false; render(); }
  catch (error) { content.innerHTML = '<section class="card"><h2>Gerade nicht erreichbar</h2><p id="load-error" role="alert"></p><button class="primary" id="retry">Erneut versuchen</button></section>'; el('load-error').textContent = error instanceof Error ? error.message : 'Daten konnten nicht geladen werden.'; el('retry').onclick = () => { void load(); }; }
  finally { content.setAttribute('aria-busy', 'false'); }
}
window.addEventListener('hashchange', () => { anchor = todayISO(); render(); window.scrollTo(0, 0); el('title').focus({ preventScroll: true }); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && ready && !busy && !sheet.open && route() !== 'plan') void load(); });
void load();

let calendarDay = todayISO();
window.setInterval(() => {
  const next = todayISO();
  if (next !== calendarDay && ready && !busy && !sheet.open && route() !== 'plan') {
    if (anchor === calendarDay) anchor = next;
    calendarDay = next;
    render();
  }
}, 30_000);
