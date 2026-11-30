import { mountChart } from './chart.js';
import { addDays, averageCalories, caloriesForDay, compareStrategies, forecast, goalReached, maintenanceEnergy, restingEnergy, rollingTrend, todayISO, weekday, weekOverWeek } from './model.js';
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

let today = todayISO();
const names = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];
const weightFormat = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const changeFormat = new Intl.NumberFormat('de-DE', {
  signDisplay: 'exceptZero', minimumFractionDigits: 1, maximumFractionDigits: 1,
});
const calorieFormat = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 0 });
const longDate = new Intl.DateTimeFormat('de-DE', { dateStyle: 'long', timeZone: 'UTC' });
const shortDate = new Intl.DateTimeFormat('de-DE', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const dateObject = (date: string) => new Date(`${date}T00:00:00Z`);
const kg = (weight: number) => `${weightFormat.format(weight)} kg`;
const pageSize = 10;
const planForm = element<HTMLFormElement>('plan-form');
const entryForm = element<HTMLFormElement>('entry-form');
const importForm = element<HTMLFormElement>('import-form');
const backupFile = field(importForm, 'backup');
const entryDate = field(entryForm, 'date');
const entryWeight = field(entryForm, 'weight');
const strategyField = field<HTMLSelectElement>(planForm, 'strategy');
const chartRange = element<HTMLSelectElement>('chart-range');
const logBody = element<HTMLTableSectionElement>('log-body');
const drawChart = mountChart(element<HTMLCanvasElement>('weight-chart'), element('chart-details'));

let state: State = { settings: null, entries: [] };
let ready = false;
let busy = false;
let planDirty = false;
let editingDate: string | null = null;
let entryDateEdited = false;
let logPage = 0;

const refeedInputs = names.map((name, day) => {
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.className = 'sr-only';
  input.checked = day >= 5;
  input.setAttribute('aria-label', name);
  const label = document.createElement('label');
  label.append(input, name.slice(0, 2));
  element('refeed-days').append(label);
  return input;
});

const customInputs = names.map((name) => {
  const input = document.createElement('input');
  input.type = 'number';
  input.min = '1000';
  input.max = '10000';
  input.required = true;
  input.inputMode = 'numeric';
  const label = document.createElement('label');
  label.append(name, input);
  element('custom-fields').append(label);
  return input;
});

const todayLabel = element<HTMLTimeElement>('today-label');
const weekdayDate = new Intl.DateTimeFormat('de-DE', {
  weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC',
});

function updateCalendar(): void {
  todayLabel.dateTime = today;
  todayLabel.textContent = weekdayDate.format(dateObject(today));
  entryDate.max = today;
  if (!editingDate && !entryDateEdited) entryDate.value = today;
}

function syncToday(): void {
  const localDate = todayISO();
  if (localDate === today) return;
  today = localDate;
  updateCalendar();
  if (ready) renderDashboard();
}

function status(id: string, message: string, error = false): void {
  const output = element(id);
  output.textContent = message;
  output.toggleAttribute('data-error', error);
}

function syncStrategy(): void {
  const refeed = strategyField.value === 'refeed';
  const custom = strategyField.value === 'custom';
  element('base-fields').hidden = custom;
  element('refeed-fields').hidden = !refeed;
  element('custom-fields').hidden = !custom;
  const base = field(planForm, 'baseCalories');
  base.disabled = custom;
  element('base-label').firstChild!.textContent = refeed ? 'Kalorien an übrigen Tagen' : 'Kalorien pro Tag';
  field(planForm, 'refeedCalories').disabled = !refeed;
  for (const input of refeedInputs) input.disabled = !refeed;
  for (const input of customInputs) input.disabled = !custom;
}

function validNumber(input: HTMLInputElement): number | undefined {
  return input.validity.valid && input.value !== '' ? input.valueAsNumber : undefined;
}

function readProfile() {
  const age = validNumber(field(planForm, 'age'));
  const height = validNumber(field(planForm, 'height'));
  const activity = validNumber(field(planForm, 'activity'));
  const sex = field<HTMLSelectElement>(planForm, 'sex').value;
  const maintenance = field(planForm, 'maintenance');
  if (age === undefined || height === undefined || activity === undefined || !maintenance.validity.valid) return null;
  if (sex !== 'female' && sex !== 'male') return null;
  return { age, height, sex, activity, maintenance: validNumber(maintenance) ?? null } as const;
}

function readPlan(): Settings | null {
  const profile = readProfile();
  if (!profile || Array.from(planForm.elements).some((item) =>
    (item instanceof HTMLInputElement || item instanceof HTMLSelectElement) && item.willValidate && !item.validity.valid)) return null;
  const strategy = strategyField.value as Settings['strategy'];
  const fallback = customInputs.find((input) => input.value)?.valueAsNumber ?? 2000;
  const baseCalories = validNumber(field(planForm, 'baseCalories')) ?? fallback;
  return {
    ...profile,
    goalWeight: field(planForm, 'goalWeight').valueAsNumber,
    goalDate: field(planForm, 'goalDate').value || null,
    horizonWeeks: field(planForm, 'horizonWeeks').valueAsNumber,
    strategy,
    baseCalories,
    refeedCalories: validNumber(field(planForm, 'refeedCalories')) ?? baseCalories,
    refeedDays: refeedInputs.flatMap((input, day) => input.checked ? [day] : []),
    customCalories: customInputs.map((input) => validNumber(input) ?? baseCalories),
  };
}

function fillPlan(settings: Settings): void {
  const { refeedDays, customCalories, ...values } = settings;
  for (const [name, value] of Object.entries(values)) field(planForm, name).value = String(value ?? '');
  refeedInputs.forEach((input, day) => { input.checked = refeedDays.includes(day); });
  customInputs.forEach((input, day) => { input.value = String(customCalories[day]); });
}

function renderSchedule(settings: Settings | null): void {
  const list = element('schedule-list');
  element('schedule-empty').hidden = settings !== null;
  list.hidden = settings === null;
  list.replaceChildren();
  if (!settings) return;
  for (let offset = 0; offset < 7; offset += 1) {
    const date = addDays(today, offset);
    const item = document.createElement('li');
    const label = document.createElement('span');
    const calories = document.createElement('strong');
    label.className = offset ? 'schedule-label' : 'schedule-label is-today';
    label.textContent = offset ? `${names[weekday(date)]}, ${shortDate.format(dateObject(date))}` : 'Heute';
    calories.textContent = calorieFormat.format(caloriesForDay(settings, date));
    item.append(label);
    if (settings.strategy === 'refeed' && settings.refeedDays.includes(weekday(date))) {
      const refeed = document.createElement('small');
      refeed.textContent = 'Refeed';
      item.append(refeed);
    }
    item.append(calories);
    list.append(item);
  }
}

function renderComparison(settings: Settings | null, startWeight?: number): void {
  const panel = element<HTMLDetailsElement>('strategy-comparison');
  panel.hidden = !settings;
  if (!settings || !panel.open) return;
  const body = element<HTMLTableSectionElement>('comparison-body');
  body.replaceChildren();
  text('comparison-weight', settings.goalDate ? 'Am Zieldatum' : `Nach ${settings.horizonWeeks} Wo.`);
  const names: Record<Settings['strategy'], string> = { constant: 'Konstant', refeed: 'Refeed', custom: 'Individuell' };
  for (const result of compareStrategies(settings, today, startWeight)) {
    const row = body.insertRow();
    const label = document.createElement('th');
    label.scope = 'row';
    label.textContent = names[result.strategy];
    if (result.strategy === settings.strategy) {
      label.setAttribute('aria-current', 'true');
      label.title = 'Aktive Strategie';
    }
    row.append(label);
    row.insertCell().textContent = calorieFormat.format(result.calories);
    const goal = row.insertCell();
    goal.textContent = result.goal ? (result.goal === today ? 'Heute' : shortDate.format(dateObject(result.goal))) : '—';
    if (result.goal) goal.title = longDate.format(dateObject(result.goal));
    row.insertCell().textContent = result.weight === undefined ? '—' : kg(result.weight);
  }
  element('comparison-no-weight').hidden = startWeight !== undefined;
}

function renderDashboard(): void {
  const entries = state.entries.filter((entry) => entry.date <= today);
  const trend = rollingTrend(entries);
  const latest = entries.at(-1);
  const latestTrend = trend.at(-1);
  const draft = planDirty ? readPlan() : null;
  const settings = draft ?? state.settings;
  const projected = settings && latestTrend ? forecast(settings, { date: today, weight: latestTrend.weight }) : [];
  const goal = settings ? goalReached(settings, projected) : null;

  text('latest-value', latest ? kg(latest.weight) : '—');
  text('latest-note', latest ? longDate.format(dateObject(latest.date)) : 'Noch kein Eintrag');
  text('trend-value', latestTrend ? kg(latestTrend.weight) : '—');
  const weeklyChange = latestTrend ? weekOverWeek(entries, latestTrend) : undefined;
  text('trend-note', weeklyChange === undefined ? 'Ø der jüngsten Messungen'
    : `${changeFormat.format(weeklyChange)} kg zur Woche davor`);
  text('goal-value', settings ? kg(settings.goalWeight) : '—');
  text('goal-note', settings?.goalDate ? `Zieldatum ${shortDate.format(dateObject(settings.goalDate))}` : settings ? 'Ohne Zieldatum' : 'Noch kein Ziel');
  element('preview-label').hidden = draft === null;

  text('calorie-value', settings ? `${calorieFormat.format(averageCalories(settings, today))} kcal` : '—');

  const profile = readProfile();
  const measured = latestTrend?.weight;
  let energy = 'Für die Berechnung ist eine Gewichtsmessung nötig.';
  if (measured !== undefined) {
    energy = 'Ergänze dein Profil für die Bedarfsberechnung.';
    if (profile) {
      const rest = restingEnergy(profile, measured);
      const total = maintenanceEnergy(profile, measured, measured);
      energy = rest > 0 && total > 0
        ? `Ruhebedarf ca. ${calorieFormat.format(rest)} kcal · Gesamtbedarf ca. ${calorieFormat.format(total)} kcal pro Tag`
        : 'Aus diesen Werten lässt sich kein sinnvoller Bedarf schätzen.';
    }
  }
  text('energy-result', energy);

  let caption = 'Mit einem Kalorienplan erscheint hier deine Prognose.';
  if (settings) {
    if (!latestTrend) caption = 'Trage dein Gewicht ein, um die Prognose zu starten.';
    else if (goal) caption = goal === today ? 'Dein Trend liegt bereits beim Zielgewicht.' : `Geschätzter Zieltermin am ${longDate.format(dateObject(goal))}.`;
    else if (projected.length < settings.horizonWeeks * 7 + 1) caption = 'Die Prognose endet vorzeitig an der Modellgrenze.';
    else caption = `Zielgewicht im gewählten Zeitraum von ${settings.horizonWeeks} Wochen voraussichtlich nicht erreicht.`;
  }
  text('forecast-caption', caption);
  const deadline = element('deadline-result');
  deadline.hidden = !settings?.goalDate;
  if (settings?.goalDate) {
    const date = settings.goalDate;
    const estimate = projected.find((entry) => entry.date === date);
    const label = longDate.format(dateObject(date));
    deadline.textContent = date < today ? `Das Zieldatum (${label}) liegt in der Vergangenheit.`
      : estimate ? `Am Zieldatum (${label}) geschätzt ${kg(estimate.weight)}.`
      : projected.length ? `Das Zieldatum (${label}) liegt außerhalb der aktuellen Prognose.`
      : `Dein Zieldatum ist der ${label}.`;
  }

  const days = Number(chartRange.value);
  const from = days ? addDays(today, 1 - days) : '';
  drawChart({
    entries: entries.filter((entry) => entry.date >= from),
    trend: trend.filter((entry) => entry.date >= from),
    projected,
    goalWeight: settings?.goalWeight ?? null,
    goalDate: settings?.goalDate ?? null,
    today,
  });
  renderSchedule(settings);
  renderComparison(settings, latestTrend?.weight);
}

function resetEntry(): void {
  editingDate = null;
  entryDateEdited = false;
  entryDate.readOnly = false;
  entryDate.value = today;
  entryWeight.value = '';
  element('cancel-edit').hidden = true;
  text('entry-submit', 'Eintrag speichern');
}

function editEntry(entry: Entry): void {
  editingDate = entry.date;
  entryDate.value = entry.date;
  entryDate.readOnly = true;
  entryWeight.value = String(entry.weight);
  element('cancel-edit').hidden = false;
  text('entry-submit', 'Änderung speichern');
  status('entry-status', '');
  entryWeight.focus();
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
  const pages = Math.ceil(count / pageSize);
  logPage = Math.max(0, Math.min(logPage, pages - 1));
  element('log-empty').hidden = count > 0;
  element('log-table').hidden = count === 0;
  element('log-pages').hidden = pages <= 1;
  element<HTMLButtonElement>('log-newer').disabled = logPage === 0;
  element<HTMLButtonElement>('log-older').disabled = logPage >= pages - 1;
  text('log-position', `${logPage + 1} / ${pages}`);
  text('entry-count', count ? `${count} ${count === 1 ? 'Eintrag' : 'Einträge'}` : '');
  logBody.replaceChildren();
  const offset = logPage * pageSize;
  for (const entry of [...state.entries].reverse().slice(offset, offset + pageSize)) {
    const row = logBody.insertRow();
    const date = longDate.format(dateObject(entry.date));
    row.insertCell().textContent = date;
    row.insertCell().textContent = kg(entry.weight);
    const edit = rowButton('Bearbeiten', `Eintrag vom ${date} bearbeiten`, () => {
      if (!busy) editEntry(entry);
    });
    const remove = rowButton('Löschen', `Eintrag vom ${date} löschen`, () => {
      if (busy || !window.confirm(`Eintrag vom ${date} löschen?`)) return;
      void mutate('log-status', `/api/entries/${entry.date}`, 'DELETE', undefined, 'Eintrag gelöscht.', () => {
        if (editingDate === entry.date) resetEntry();
      });
    });
    remove.classList.add('delete');
    row.insertCell().append(edit, remove);
  }
}

function setBusy(next: boolean): void {
  busy = next;
  entryDate.disabled = busy;
  entryWeight.disabled = busy;
  element<HTMLButtonElement>('cancel-edit').disabled = busy;
  element<HTMLButtonElement>('entry-submit').disabled = busy || !ready;
  element<HTMLButtonElement>('plan-submit').disabled = busy || !ready;
  element<HTMLButtonElement>('import-submit').disabled = busy || !ready;
  backupFile.disabled = busy;
}

async function request<T extends object = State>(path: string, method = 'GET', body?: BodyInit): Promise<T> {
  const response = await fetch(path, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body });
  const result = await response.json() as T | { error: string };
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
    const count = result.addedEntries;
    const message = count === 1 ? '1 Messung ergänzt.' : `${count} Messungen ergänzt.`;
    return result.addedPlan ? `${message} Kalorienplan übernommen.` : message;
  });
});

entryDate.addEventListener('input', () => { entryDateEdited = true; });
entryForm.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!ready || busy) return;
  syncToday();
  if (!editingDate && state.entries.some((entry) => entry.date === entryDate.value) &&
    !window.confirm('Für dieses Datum gibt es bereits einen Eintrag. Gewicht ersetzen?')) return;
  void mutate('entry-status', '/api/entries', 'PUT', {
    date: entryDate.value, weight: entryWeight.valueAsNumber,
  }, 'Eintrag gespeichert.', () => {
    resetEntry();
    logPage = 0;
  });
});

planForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const settings = readPlan();
  if (!settings) return;
  void mutate('plan-status', '/api/settings', 'PUT', settings, 'Plan gespeichert.', () => {
    planDirty = JSON.stringify(readPlan()) !== JSON.stringify(settings);
  });
});

planForm.addEventListener('input', () => {
  syncStrategy();
  planDirty = true;
  status('plan-status', '');
  if (ready) renderDashboard();
});
chartRange.addEventListener('change', renderDashboard);
element('strategy-comparison').addEventListener('toggle', () => {
  if (element<HTMLDetailsElement>('strategy-comparison').open) renderDashboard();
});
element('cancel-edit').addEventListener('click', () => { resetEntry(); status('entry-status', ''); });
element('log-newer').addEventListener('click', () => { logPage -= 1; renderLog(); });
element('log-older').addEventListener('click', () => { logPage += 1; renderLog(); });

function syncSavedPlan(): void {
  if (planDirty || !state.settings) return;
  fillPlan(state.settings);
  syncStrategy();
}

async function refreshVisible(): Promise<void> {
  syncToday();
  if (!ready || busy || document.hidden) return;
  const previous = state;
  try {
    const next = await request('/api/state');
    if (state !== previous || busy) return;
    if (JSON.stringify(next) === JSON.stringify(previous)) return;
    state = next;
    syncSavedPlan();
    renderDashboard();
    renderLog();
  } catch {
    // Keep the last successfully loaded state until the server can be reached.
  }
}

async function load(): Promise<void> {
  element('load-error').hidden = true;
  try {
    state = await request('/api/state');
    syncSavedPlan();
    renderDashboard();
    renderLog();
    ready = true;
    setBusy(false);
  } catch {
    element('load-error').hidden = false;
  }
}
element('reload').addEventListener('click', () => { void load(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) void refreshVisible(); });
window.addEventListener('pageshow', () => { void refreshVisible(); });
window.setInterval(syncToday, 30_000);
updateCalendar();
resetEntry();
syncStrategy();
void load();
