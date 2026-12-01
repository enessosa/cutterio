import { mountChart } from './chart.js';
import {
  addDays, caloriesForRate, estimateExpenditure, estimateFluctuation, forecast, KCAL_PER_KG, maintenanceAt, MIN_CALORIES,
  rollingTrend, simulateReadings, TDEE_PER_KG, todayISO, weekOverWeek, weights,
} from './model.js';
import type { Entry, ImportResult, Settings, State } from './types.js';

function element<T extends HTMLElement = HTMLElement>(id: string): T {
  const match = document.getElementById(id);
  if (!match) throw new Error(`Missing element: ${id}`);
  return match as T;
}
function field<T extends HTMLInputElement | HTMLSelectElement = HTMLInputElement>(form: HTMLFormElement, name: string): T {
  const match = form.elements.namedItem(name);
  if (!match) throw new Error(`Missing field: ${name}`);
  return match as T;
}
function text(id: string, value: string): void {
  element(id).textContent = value;
}
function status(id: string, message: string, error = false): void {
  const target = element(id);
  target.textContent = message;
  target.toggleAttribute('data-error', error);
}

const oneDecimal = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const signedDecimal = new Intl.NumberFormat('de-DE', { signDisplay: 'exceptZero', minimumFractionDigits: 1, maximumFractionDigits: 2 });
const signedInteger = new Intl.NumberFormat('de-DE', { signDisplay: 'exceptZero', maximumFractionDigits: 0 });
const integer = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 0 });
const longDate = new Intl.DateTimeFormat('de-DE', { dateStyle: 'long', timeZone: 'UTC' });
const shortDate = new Intl.DateTimeFormat('de-DE', { day: 'numeric', month: 'short', year: '2-digit', timeZone: 'UTC' });
const dateObject = (date: string) => new Date(`${date}T00:00:00Z`);
const kg = (weight: number) => `${oneDecimal.format(weight)} kg`;
const kcal = (value: number) => `${integer.format(Math.round(value / 10) * 10)} kcal`;
const pageSize = 10;

const planForm = element<HTMLFormElement>('plan-form');
const entryForm = element<HTMLFormElement>('entry-form');
const importForm = element<HTMLFormElement>('import-form');
const backupFile = field(importForm, 'backup');
const entryDate = field(entryForm, 'date');
const entryWeight = field(entryForm, 'weight');
const entryCalories = field(entryForm, 'calories');
const chartRange = element<HTMLSelectElement>('chart-range');
const logBody = element<HTMLTableSectionElement>('log-body');
const drawChart = mountChart(element<HTMLCanvasElement>('weight-chart'), element('chart-details'));

let today = todayISO();
let state: State = { settings: null, entries: [] };
let ready = false;
let busy = false;
let logPage = 0;
let planDirty = false;
let entryDateEdited = false;
let editingEntryDate: string | null = null;

function updateCalendar(): void {
  text('today-label', longDate.format(dateObject(today)));
  element('today-label').setAttribute('datetime', today);
  entryDate.max = today;
}

/** Keep the date field and "today" correct when a tab stays open past midnight. */
function syncToday(): void {
  const next = todayISO();
  if (next === today) return;
  const followToday = !entryDateEdited && entryDate.value === today;
  today = next;
  updateCalendar();
  if (followToday) {
    entryDate.value = today;
    fillEntry();
  }
  if (ready) renderDashboard();
}

function entryFor(date: string): Entry | undefined {
  return state.entries.find((entry) => entry.date === date);
}

/** Show the stored values of the selected day so weight and calories can be added at different times. */
function fillEntry(): void {
  const entry = entryFor(entryDate.value);
  entryWeight.value = entry?.weight == null ? '' : String(entry.weight);
  entryCalories.value = entry?.calories == null ? '' : String(entry.calories);
  updateEntryMode(entry);
}

function updateEntryMode(entry = entryFor(entryDate.value)): void {
  text('entry-title', editingEntryDate ? 'Eintrag bearbeiten' : 'Tag eintragen');
  text('entry-submit', editingEntryDate ? 'Änderungen speichern' : entry ? 'Tag aktualisieren' : 'Speichern');
  element<HTMLButtonElement>('entry-cancel').hidden = editingEntryDate === null;
}

function resetEntry(): void {
  editingEntryDate = null;
  entryDateEdited = false;
  entryDate.value = today;
  fillEntry();
}

function readNumber(input: HTMLInputElement): number | null | undefined {
  if (input.value.trim() === '') return input.validity.badInput ? undefined : null;
  const value = input.valueAsNumber;
  return input.checkValidity() && Number.isFinite(value) ? value : undefined;
}

function readPlan(): Settings | null {
  if (!planForm.checkValidity()) return null;
  return {
    goalWeight: field(planForm, 'goalWeight').valueAsNumber,
    targetCalories: field(planForm, 'targetCalories').valueAsNumber,
    age: field(planForm, 'age').valueAsNumber,
    height: field(planForm, 'height').valueAsNumber,
    sex: field<HTMLSelectElement>(planForm, 'sex').value as Settings['sex'],
    activity: field(planForm, 'activity').valueAsNumber,
    fluctuation: field(planForm, 'fluctuation').value === '' ? null : field(planForm, 'fluctuation').valueAsNumber,
  };
}

function fillPlan(settings: Settings): void {
  for (const [name, value] of Object.entries(settings)) field(planForm, name).value = value === null ? '' : String(value);
}

function syncSavedPlan(): void {
  if (planDirty || !state.settings) return;
  fillPlan(state.settings);
}

function renderDashboard(): void {
  const plan = readPlan() ?? state.settings;
  const points = weights(state.entries);
  const trend = rollingTrend(points);
  const current = trend.at(-1);
  const energy = estimateExpenditure(state.entries, plan, today);
  const tdee = energy.tdee;

  // Trend
  if (current) {
    text('trend-value', kg(current.weight));
    const change = weekOverWeek(points, current);
    text('trend-note', change === undefined ? `Stand ${shortDate.format(dateObject(current.date))}` : `${signedDecimal.format(change)} kg zur Vorwoche`);
  } else {
    text('trend-value', '—');
    text('trend-note', 'Noch keine Messung');
  }

  // Expenditure
  text('tdee-value', tdee === null ? '—' : kcal(tdee));
  text('tdee-note', tdee === null ? 'Profil oder 7 Tage Kalorien eintragen'
    : energy.confidence >= 1 ? 'aus deinen Daten'
    : energy.confidence > 0 ? `${Math.round(energy.confidence * 100)} % aus deinen Daten`
    : 'Formel – trag Kalorien ein');
  text('energy-formula', energy.formula === null ? '—' : kcal(energy.formula));
  text('energy-observed', energy.observed === null ? `${energy.calorieDays}/7 Tage` : kcal(energy.observed));
  text('energy-used', tdee === null ? '—' : kcal(tdee));
  const notes: string[] = [];
  if (energy.averageCalories !== null) notes.push(`Ø eingetragen (28 Tage): ${kcal(energy.averageCalories)} an ${energy.calorieDays} Tagen.`);
  if (energy.weeklyChange !== null) notes.push(`Gewicht: ${signedDecimal.format(energy.weeklyChange)} kg pro Woche.`);
  if (energy.observed === null) notes.push('Für den Bedarf aus deinen Daten braucht es mindestens 7 Tage Kalorien und 4 Messungen über 10 Tage.');
  text('energy-note', notes.join(' '));

  // Plan, forecast and adjustments
  const adjustList = element('adjust-list');
  adjustList.replaceChildren();
  const adjustNote: string[] = [];
  let projected = current ? [{ date: today, weight: current.weight }] : [];
  let goalDate: string | null = null;
  const hint = element('rate-hint');
  hint.textContent = '';

  if (plan && tdee !== null) {
    const weekly = ((plan.targetCalories - tdee) * 7) / KCAL_PER_KG;
    const half = Math.max(MIN_CALORIES, caloriesForRate(tdee, -0.5));
    hint.textContent = `Bei ${kcal(plan.targetCalories)}: ${signedDecimal.format(weekly)} kg pro Woche. Für -0,5 kg pro Woche: ca. ${kcal(half)}.`;
  }

  if (plan) {
    text('goal-value', kg(plan.goalWeight));
    text('calorie-value', kcal(plan.targetCalories));
    text('calorie-note', tdee === null ? 'Bedarf noch unbekannt' : `${signedInteger.format(Math.round((plan.targetCalories - tdee) / 10) * 10)} kcal zum Bedarf`);
  } else {
    text('goal-value', '—');
    text('calorie-value', '—');
    text('calorie-note', 'Noch kein Plan');
  }

  if (plan && current && tdee !== null) {
    const start = { date: today, weight: current.weight };
    const adjusted = forecast(plan, tdee, start, true);
    const constant = forecast(plan, tdee, start, false);
    projected = adjusted.points;
    goalDate = adjusted.goalDate;
    const direction = Math.sign(plan.goalWeight - current.weight);
    const balance = plan.targetCalories - tdee;

    text('goal-note', direction === 0 ? 'erreicht'
      : goalDate ? `ca. ${shortDate.format(dateObject(goalDate))}`
      : 'mit diesem Plan nicht erreichbar');

    const item = (label: string, value: string, note = '') => {
      const li = document.createElement('li');
      const span = document.createElement('span');
      span.className = 'schedule-label';
      span.textContent = label;
      const strong = document.createElement('strong');
      strong.textContent = value;
      li.append(span);
      if (note) {
        const small = document.createElement('small');
        small.textContent = note;
        li.append(small);
      }
      li.append(strong);
      adjustList.append(li);
      return li;
    };

    if (direction !== 0 && Math.sign(balance) !== direction) {
      adjustNote.push(direction < 0
        ? `Mit ${kcal(plan.targetCalories)} nimmst du nicht ab. Für -0,5 kg pro Woche: ca. ${kcal(Math.max(MIN_CALORIES, caloriesForRate(tdee, -0.5)))}.`
        : `Mit ${kcal(plan.targetCalories)} nimmst du nicht zu.`);
    } else if (direction !== 0) {
      item('Jetzt', kcal(plan.targetCalories)).classList.add('is-today');
      let previous = plan.targetCalories;
      const shown = adjusted.adjustments.slice(0, 8);
      for (const step of shown) {
        const li = item(`ab ${shortDate.format(dateObject(step.date))} · ${kg(step.weight)}`, kcal(step.calories), signedInteger.format(step.calories - previous));
        if (step.calories === MIN_CALORIES) li.classList.add('is-floor');
        previous = step.calories;
      }
      if (adjusted.adjustments.length > shown.length) adjustNote.push(`Danach folgen ${adjusted.adjustments.length - shown.length} weitere Anpassungen.`);
      if (goalDate) item(`Am Ziel · ${shortDate.format(dateObject(goalDate))}`, kcal(maintenanceAt(tdee, current.weight, plan.goalWeight)), 'Erhalt');
      const next = adjusted.adjustments[0];
      if (next) {
        adjustNote.push(`Dein Bedarf sinkt mit dem Gewicht. Senke die Kalorien ab ${longDate.format(dateObject(next.date))} (bei etwa ${kg(next.weight)}) auf ${kcal(next.calories)}, damit das Tempo gleich bleibt.`);
      } else if (goalDate) {
        adjustNote.push('Bis zum Ziel ist keine Anpassung nötig.');
      }
      if (adjusted.hitFloor) adjustNote.push(`Die Untergrenze von ${kcal(MIN_CALORIES)} ist erreicht – mehr Bewegung statt weniger Essen.`);
      if (direction < 0 && -balance * 7 / KCAL_PER_KG > current.weight * 0.01) {
        adjustNote.push('Mehr als 1 % Körpergewicht pro Woche ist sehr schnell.');
      }
      if (constant.goalDate && goalDate && constant.goalDate !== goalDate) {
        adjustNote.push(`Ohne Anpassung: Ziel ca. ${longDate.format(dateObject(constant.goalDate))}.`);
      } else if (!constant.goalDate) {
        adjustNote.push(`Ohne Anpassung pendelt sich dein Gewicht bei ca. ${kg(current.weight + balance / TDEE_PER_KG)} ein.`);
      }
    }
    text('forecast-caption', goalDate
      ? `Prognose mit Anpassungen: ${kg(plan.goalWeight)} um den ${longDate.format(dateObject(goalDate))}.`
      : 'Mit diesem Plan erreicht die Prognose dein Ziel nicht.');
  } else {
    text('goal-note', plan ? 'Prognose braucht Messung und Bedarf' : 'Noch kein Ziel');
    text('forecast-caption', 'Mit Plan und Gewichtsmessung erscheint hier deine Prognose.');
  }
  adjustList.hidden = adjustList.childElementCount === 0;
  element('adjust-empty').hidden = !adjustList.hidden || adjustNote.length > 0;
  element('adjust-note').hidden = adjustNote.length === 0;
  text('adjust-note', adjustNote.join(' '));

  const measured = estimateFluctuation(points, today);
  const amplitude = plan?.fluctuation ?? measured ?? 0.5;
  const simulated = simulateReadings(projected, amplitude);
  text('fluctuation-caption', projected.length > 1
    ? `Simulierte Waagenwerte mit ±${oneDecimal.format(amplitude)} kg Schwankung (${plan?.fluctuation != null ? 'eigener Wert' : measured !== null ? 'aus deinen Messungen' : 'Standardwert, ab 8 Messungen aus deinen Daten'}). Echte Werte springen so um den Trend – entscheidend ist die gestrichelte Linie.`
    : '');

  const days = Number(chartRange.value);
  const from = days ? addDays(today, 1 - days) : '';
  const until = days ? addDays(today, days) : '9999-12-31';
  drawChart({
    entries: points.filter((point) => point.date >= from),
    trend: trend.filter((point) => point.date >= from),
    projected: projected.filter((point) => point.date <= until),
    simulated: simulated.filter((point) => point.date <= until),
    band: projected.length > 1 ? amplitude : 0,
    goalWeight: plan?.goalWeight ?? null,
    goalDate: goalDate && goalDate <= until ? goalDate : null,
    today,
  });
}

function rowButton(label: string, description: string, action: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'plain';
  button.textContent = label;
  button.setAttribute('aria-label', description);
  button.addEventListener('click', action);
  return button;
}

function renderLog(): void {
  const count = state.entries.length;
  const pages = Math.max(1, Math.ceil(count / pageSize));
  logPage = Math.max(0, Math.min(logPage, pages - 1));
  element('log-empty').hidden = count > 0;
  element('log-table').hidden = count === 0;
  element('log-pages').hidden = pages <= 1;
  element<HTMLButtonElement>('log-newer').disabled = logPage === 0;
  element<HTMLButtonElement>('log-older').disabled = logPage >= pages - 1;
  text('log-position', `${logPage + 1} / ${pages}`);
  text('entry-count', count ? `${count} ${count === 1 ? 'Tag' : 'Tage'}` : '');
  logBody.replaceChildren();
  const offset = logPage * pageSize;
  for (const entry of [...state.entries].reverse().slice(offset, offset + pageSize)) {
    const row = logBody.insertRow();
    const date = longDate.format(dateObject(entry.date));
    row.insertCell().textContent = date;
    row.insertCell().textContent = entry.weight === null ? '—' : kg(entry.weight);
    row.insertCell().textContent = entry.calories === null ? '—' : `${integer.format(entry.calories)} kcal`;
    const edit = rowButton('Bearbeiten', `Eintrag vom ${date} bearbeiten`, () => {
      if (busy) return;
      editingEntryDate = entry.date;
      entryDateEdited = true;
      entryDate.value = entry.date;
      fillEntry();
      status('entry-status', '');
      location.hash = 'verlauf';
      entryForm.scrollIntoView({ block: 'center' });
      (entry.weight === null ? entryWeight : entryCalories).focus({ preventScroll: true });
    });
    const remove = rowButton('Löschen', `Eintrag vom ${date} löschen`, () => {
      if (busy || !window.confirm(`Eintrag vom ${date} löschen?`)) return;
      void mutate('log-status', `/api/entries/${entry.date}`, 'DELETE', undefined, 'Eintrag gelöscht.', () => {
        if (entryDate.value === entry.date) fillEntry();
      });
    });
    remove.classList.add('delete');
    row.insertCell().append(edit, remove);
  }
}

function setBusy(next: boolean): void {
  busy = next;
  for (const input of [entryDate, entryWeight, entryCalories, backupFile]) input.disabled = busy;
  for (const id of ['entry-submit', 'entry-cancel', 'plan-submit', 'import-submit']) element<HTMLButtonElement>(id).disabled = busy || !ready;
}

async function request<T extends object = State>(path: string, method = 'GET', body?: BodyInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body });
  } catch {
    throw new Error('Der Cutterio-Server ist nicht erreichbar.');
  }
  let result: T | { error: string };
  try {
    result = await response.json() as T | { error: string };
  } catch {
    throw new Error(`Unerwartete Antwort vom Server (${response.status}).`);
  }
  if (!response.ok || 'error' in result) throw new Error('error' in result ? String(result.error) : 'Die Anfrage ist fehlgeschlagen.');
  return result;
}

async function writeState(statusId: string, write: () => Promise<string>): Promise<void> {
  if (!ready || busy) return;
  setBusy(true);
  status(statusId, '');
  try {
    const success = await write();
    syncSavedPlan();
    renderDashboard();
    renderLog();
    status(statusId, success);
  } catch (error) {
    status(statusId, error instanceof Error ? error.message : 'Speichern fehlgeschlagen.', true);
  } finally {
    setBusy(false);
  }
}

function mutate(statusId: string, path: string, method: 'PUT' | 'DELETE', body: Entry | Settings | undefined, success: string, onSaved: () => void): Promise<void> {
  return writeState(statusId, async () => {
    state = await request(path, method, body ? JSON.stringify(body) : undefined);
    onSaved();
    return success;
  });
}

importForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const file = backupFile.files?.[0];
  if (!file) return;
  void writeState('import-status', async () => {
    const result = await request<ImportResult>('/api/import', 'POST', file);
    state = result.state;
    logPage = 0;
    importForm.reset();
    fillEntry();
    const count = result.addedEntries;
    const message = count === 1 ? '1 Tag ergänzt.' : `${count} Tage ergänzt.`;
    return result.addedPlan ? `${message} Plan übernommen.` : message;
  });
});

entryDate.addEventListener('change', () => {
  entryDateEdited = entryDate.value !== today;
  status('entry-status', '');
  if (editingEntryDate) updateEntryMode();
  else if (entryDate.value) fillEntry();
});

element('entry-cancel').addEventListener('click', resetEntry);

entryForm.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!ready || busy) return;
  syncToday();
  const date = entryDate.value;
  if (!date || !entryDate.checkValidity()) return status('entry-status', 'Bitte ein Datum bis heute wählen.', true);
  const weight = readNumber(entryWeight);
  const calories = readNumber(entryCalories);
  if (weight === undefined) return status('entry-status', 'Gewicht muss zwischen 20 und 500 kg liegen.', true);
  if (calories === undefined) return status('entry-status', 'Kalorien müssen eine ganze Zahl zwischen 0 und 15.000 sein.', true);
  const existing = entryFor(date);
  if (weight === null && calories === null) {
    if (editingEntryDate && date !== editingEntryDate) return status('entry-status', 'Beim Verschieben muss mindestens ein Wert eingetragen sein.', true);
    if (!existing) return status('entry-status', 'Trag Gewicht, Kalorien oder beides ein.', true);
    if (!window.confirm(`Beide Werte sind leer. Eintrag vom ${longDate.format(dateObject(date))} löschen?`)) return;
    void mutate('entry-status', `/api/entries/${date}`, 'DELETE', undefined, 'Eintrag gelöscht.', resetEntry);
    return;
  }
  const path = editingEntryDate ? `/api/entries/${editingEntryDate}` : '/api/entries';
  const success = editingEntryDate ? 'Eintrag aktualisiert.' : existing ? 'Tag aktualisiert.' : 'Gespeichert.';
  void mutate('entry-status', path, 'PUT', { date, weight, calories }, success, () => {
    resetEntry();
    logPage = 0;
  });
});

planForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const settings = readPlan();
  if (!settings) return;
  void mutate('plan-status', '/api/settings', 'PUT', settings, 'Plan gespeichert.', () => { planDirty = false; });
});
planForm.addEventListener('input', () => {
  planDirty = true;
  status('plan-status', planForm.checkValidity() ? 'Vorschau – noch nicht gespeichert.' : 'Bitte alle Felder gültig ausfüllen.', !planForm.checkValidity());
  if (ready) renderDashboard();
});
chartRange.addEventListener('change', renderDashboard);
element('log-newer').addEventListener('click', () => { logPage -= 1; renderLog(); });
element('log-older').addEventListener('click', () => { logPage += 1; renderLog(); });

/** Pick up changes from other devices when the tab becomes visible again, without touching drafts. */
async function refreshVisible(): Promise<void> {
  syncToday();
  if (!ready || busy || document.hidden) return;
  const previous = state;
  try {
    const next = await request('/api/state');
    if (state !== previous || busy || JSON.stringify(next) === JSON.stringify(previous)) return;
    state = next;
    syncSavedPlan();
    renderDashboard();
    renderLog();
  } catch {
    // Keep the last loaded state until the server is reachable again.
  }
}

async function load(): Promise<void> {
  element('load-error').hidden = true;
  try {
    state = await request('/api/state');
    syncSavedPlan();
    if (entryWeight.value === '' && entryCalories.value === '') fillEntry();
    ready = true;
    setBusy(false);
    renderDashboard();
    renderLog();
  } catch (error) {
    text('load-error-text', error instanceof Error ? error.message : 'Die Daten konnten nicht geladen werden.');
    element('load-error').hidden = false;
  }
}

/** Hash routing: #verlauf (chart and entry), #plan, #eintraege. */
function showPage(): void {
  const pages = ['verlauf', 'plan', 'eintraege'];
  const name = location.hash.slice(1);
  const current = pages.includes(name) ? name : 'verlauf';
  for (const page of document.querySelectorAll<HTMLElement>('[data-page]')) page.hidden = page.dataset.page !== current;
  for (const link of document.querySelectorAll<HTMLElement>('[data-nav]')) {
    if (link.dataset.nav === current) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  document.title = `Cutterio · ${{ verlauf: 'Verlauf', plan: 'Plan', eintraege: 'Einträge' }[current]}`;
}
window.addEventListener('hashchange', () => { showPage(); window.scrollTo(0, 0); });
showPage();

element('reload').addEventListener('click', () => { void load(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) void refreshVisible(); });
window.addEventListener('pageshow', () => { void refreshVisible(); });
window.setInterval(syncToday, 30_000);
updateCalendar();
entryDate.value = today;
setBusy(false);
void load();
