import type { Entry, Measurement, Point, Settings } from './types.js';

const DAY_MS = 86_400_000;
/** Rough energy content of body-weight change. */
export const KCAL_PER_KG = 7_700;
/** Drop in daily expenditure per kg lost (Hall et al., Lancet 2011: ~10 kcal/day per lb). */
export const TDEE_PER_KG = 22;
/** Daily calories may drift this far from the planned balance before an adjustment is suggested. */
export const ADJUST_THRESHOLD = 100;
export const MIN_CALORIES = 1_200;
/** Window of recent days used to estimate expenditure from logged data. */
export const ESTIMATE_DAYS = 28;
const MAX_FORECAST_DAYS = 2 * 365;

type Profile = Pick<Settings, 'age' | 'height' | 'sex' | 'activity'>;

/** Parse an ISO calendar date as UTC midnight, avoiding local DST shifts. */
function parseDate(date: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new RangeError(`Invalid ISO date: ${date}`);
  const parsed = new Date(`${date}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new RangeError(`Invalid ISO date: ${date}`);
  }
  return parsed.getTime();
}

export function todayISO(now = new Date()): string {
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

export function addDays(date: string, days: number): string {
  if (!Number.isInteger(days)) throw new RangeError('days must be an integer');
  return new Date(parseDate(date) + days * DAY_MS).toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((parseDate(to) - parseDate(from)) / DAY_MS);
}

/** Mifflin-St Jeor resting energy times activity factor, kcal/day. */
export function formulaTdee(profile: Profile, weight: number): number {
  const sexConstant = profile.sex === 'male' ? 5 : -161;
  return (10 * weight + 6.25 * profile.height - 5 * profile.age + sexConstant) * profile.activity;
}

export function weights(entries: Entry[]): Point[] {
  return entries
    .filter((entry): entry is Entry & { weight: number } => entry.weight !== null)
    .map(({ date, weight }) => ({ date, weight }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** Mean of the measurements in each point's trailing seven calendar days (inclusive). */
export function rollingTrend(points: Point[]): Point[] {
  const sorted = points.map((point) => ({ ...point, stamp: parseDate(point.date) })).sort((a, b) => a.stamp - b.stamp);
  return sorted.map((point, index) => {
    const min = point.stamp - 6 * DAY_MS;
    let sum = 0;
    let count = 0;
    for (let i = index; i >= 0 && sorted[i]!.stamp >= min; i -= 1) {
      sum += sorted[i]!.weight;
      count += 1;
    }
    return { date: point.date, weight: sum / count };
  });
}

/** Difference between the latest trend value and the mean of the measurements one week earlier. */
export function weekOverWeek(points: Point[], current: Point): number | undefined {
  const first = addDays(current.date, -13);
  const last = addDays(current.date, -7);
  const previous = points.filter((point) => point.date >= first && point.date <= last);
  if (!previous.length) return undefined;
  return current.weight - previous.reduce((total, point) => total + point.weight, 0) / previous.length;
}

/** Least-squares slope in kg/day. */
function slope(points: Point[]): number {
  const xs = points.map((point) => parseDate(point.date) / DAY_MS);
  const meanX = xs.reduce((a, b) => a + b, 0) / xs.length;
  const meanY = points.reduce((a, point) => a + point.weight, 0) / points.length;
  let numerator = 0;
  let denominator = 0;
  xs.forEach((x, i) => {
    numerator += (x - meanX) * (points[i]!.weight - meanY);
    denominator += (x - meanX) ** 2;
  });
  return denominator === 0 ? 0 : numerator / denominator;
}

export interface Expenditure {
  /** Best estimate in kcal/day, or null without enough data. */
  tdee: number | null;
  /** From logged calories and the weight change in the recent window. */
  observed: number | null;
  /** From the profile formula at the current weight. */
  formula: number | null;
  /** Weight of the observed value in the blend, 0..1. */
  confidence: number;
  calorieDays: number;
  averageCalories: number | null;
  /** Fitted weight change in kg per week. */
  weeklyChange: number | null;
}

/**
 * Estimate maintenance calories. Logged intake minus the energy stored or released by the fitted
 * weight change gives the observed expenditure; it is blended with the formula until there are
 * three weeks of calorie logs spanning three weeks of weigh-ins.
 */
export function estimateExpenditure(entries: Entry[], profile: Profile | null, today: string): Expenditure {
  const from = addDays(today, -(ESTIMATE_DAYS - 1));
  const recent = entries.filter((entry) => entry.date >= from && entry.date <= today);
  const calorieValues = recent.flatMap((entry) => entry.calories === null ? [] : [entry.calories]);
  const recentWeights = weights(recent);
  const allWeights = weights(entries.filter((entry) => entry.date <= today));
  const currentWeight = rollingTrend(allWeights).at(-1)?.weight;
  const formula = profile && currentWeight !== undefined ? formulaTdee(profile, currentWeight) : null;
  const averageCalories = calorieValues.length ? calorieValues.reduce((a, b) => a + b, 0) / calorieValues.length : null;

  const span = recentWeights.length > 1 ? daysBetween(recentWeights[0]!.date, recentWeights.at(-1)!.date) : 0;
  let observed: number | null = null;
  let weeklyChange: number | null = null;
  if (recentWeights.length >= 4 && span >= 10) weeklyChange = slope(recentWeights) * 7;
  if (averageCalories !== null && weeklyChange !== null && calorieValues.length >= 7) {
    const value = averageCalories - (weeklyChange / 7) * KCAL_PER_KG;
    // Implausible values come from water swings or incomplete logs; fall back to the formula then.
    if (value >= 800 && value <= 8_000) observed = value;
  }
  let confidence = observed === null ? 0 : Math.min(1, calorieValues.length / 21) * Math.min(1, span / 21);
  if (formula === null && observed !== null) confidence = 1;
  const tdee = observed !== null && formula !== null
    ? confidence * observed + (1 - confidence) * formula
    : observed ?? formula;
  return { tdee, observed, formula, confidence, calorieDays: calorieValues.length, averageCalories, weeklyChange };
}

export interface Adjustment {
  date: string;
  weight: number;
  calories: number;
  tdee: number;
}

export interface Forecast {
  /** Simulated trend weight per day, starting at the start point. */
  points: Point[];
  goalDate: string | null;
  /** Calorie changes that keep the planned deficit or surplus as expenditure follows weight. */
  adjustments: Adjustment[];
  /** True when the adjusted plan would need to go below MIN_CALORIES. */
  hitFloor: boolean;
}

/**
 * Simulate daily weight from a start trend weight. Expenditure follows weight by TDEE_PER_KG.
 * With adjust=true the intake is lowered (or raised) in 50 kcal steps whenever the planned
 * balance has drifted by ADJUST_THRESHOLD, otherwise it stays at targetCalories.
 */
export function forecast(settings: Pick<Settings, 'goalWeight' | 'targetCalories'>, tdee: number, start: Point, adjust: boolean): Forecast {
  const result: Forecast = { points: [{ ...start }], goalDate: null, adjustments: [], hitFloor: false };
  if (!(tdee > 0) || !Number.isFinite(start.weight)) return result;
  const direction = Math.sign(settings.goalWeight - start.weight);
  if (direction === 0) return { ...result, goalDate: start.date };
  const balance = settings.targetCalories - tdee;
  // A plan that moves away from the goal never reaches it and gets no adjustments.
  const towardsGoal = Math.sign(balance) === direction;
  let weight = start.weight;
  let calories = settings.targetCalories;
  for (let day = 0; day < MAX_FORECAST_DAYS; day += 1) {
    const date = addDays(start.date, day);
    const expenditure = tdee + TDEE_PER_KG * (weight - start.weight);
    if (adjust && towardsGoal && Math.abs(calories - expenditure - balance) >= ADJUST_THRESHOLD) {
      let next = Math.round((expenditure + balance) / 50) * 50;
      if (next < MIN_CALORIES) {
        next = MIN_CALORIES;
        result.hitFloor = true;
      }
      if (next !== calories) {
        calories = next;
        result.adjustments.push({ date, weight, calories, tdee: expenditure });
      }
    }
    weight += (calories - expenditure) / KCAL_PER_KG;
    if (weight < 20 || weight > 500) break;
    result.points.push({ date: addDays(date, 1), weight });
    if ((direction < 0 && weight <= settings.goalWeight) || (direction > 0 && weight >= settings.goalWeight)) {
      result.goalDate = addDays(date, 1);
      break;
    }
    // Without adjustments the weight converges; stop once it no longer moves meaningfully.
    if (Math.abs(calories - expenditure) < 5) break;
  }
  return result;
}

/** Maintenance calories at a given weight, extrapolated from the current estimate. */
export function maintenanceAt(tdee: number, currentWeight: number, weight: number): number {
  return tdee + TDEE_PER_KG * (weight - currentWeight);
}

/** Daily calories for a weekly weight change in kg (negative = loss). */
export function caloriesForRate(tdee: number, kgPerWeek: number): number {
  return tdee + (kgPerWeek * KCAL_PER_KG) / 7;
}

/**
 * Typical day-to-day deviation of measurements from their trend in kg (standard deviation over
 * the last 60 days), or null with fewer than eight weigh-ins.
 */
export function estimateFluctuation(points: Point[], today: string): number | null {
  const from = addDays(today, -59);
  const trend = rollingTrend(points);
  const residuals = points.flatMap((point, i) => point.date >= from && point.date <= today ? [point.weight - trend[i]!.weight] : []);
  if (residuals.length < 8) return null;
  const mean = residuals.reduce((a, b) => a + b, 0) / residuals.length;
  const sd = Math.sqrt(residuals.reduce((a, r) => a + (r - mean) ** 2, 0) / (residuals.length - 1));
  return Math.min(3, Math.max(0.1, sd));
}

/** Small deterministic PRNG so a simulation stays stable between renders. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * Plausible daily scale readings around a projected trend. Water and gut content make weight
 * swing; consecutive days are correlated, so the noise is an AR(1) process whose standard
 * deviation equals `amplitude`. The seed comes from the start date and amplitude.
 */
export function simulateReadings(projected: Point[], amplitude: number, correlation = 0.6): Point[] {
  if (!projected.length || !(amplitude > 0)) return projected.map((point) => ({ ...point }));
  const random = mulberry32(parseDate(projected[0]!.date) / DAY_MS + Math.round(amplitude * 1000) * 7919);
  const gaussian = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
  const innovation = amplitude * Math.sqrt(1 - correlation ** 2);
  let noise = 0;
  return projected.map((point, i) => {
    noise = i === 0 ? 0 : correlation * noise + innovation * gaussian();
    return { date: point.date, weight: point.weight + noise };
  });
}

/** Local wall-clock minute, deliberately without UTC conversion. */
export function nowLocalMinute(now = new Date()): string {
  return `${todayISO(now)}T${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}
export function dayOf(at: string): string { return at.slice(0, 10); }

/** Each day has equal trend weight: arithmetic mean of weights, SUM of meals. */
export function dailyEntries(measurements: readonly Measurement[]): Entry[] {
  const days = new Map<string, { weights: number[]; calories: number | null }>();
  for (const item of measurements) {
    const date = dayOf(item.at);
    const day = days.get(date) ?? { weights: [], calories: null };
    if (item.kind === 'weight') day.weights.push(item.value);
    else day.calories = (day.calories ?? 0) + item.value;
    days.set(date, day);
  }
  return [...days].sort(([a], [b]) => a.localeCompare(b)).map(([date, day]) => ({
    date, weight: day.weights.length ? mean(day.weights) : null, calories: day.calories,
  }));
}
function mean(values: number[]): number { return values.reduce((sum, value) => sum + value, 0) / values.length; }
export const TIME_BUCKETS = [
  { label: '04–08', start: 4, end: 8 }, { label: '08–11', start: 8, end: 11 },
  { label: '11–14', start: 11, end: 14 }, { label: '14–17', start: 14, end: 17 },
  { label: '17–21', start: 17, end: 21 }, { label: '21–04', start: 21, end: 4 },
] as const;
function hourOf(at: string): number { return Number(at.slice(11, 13)) + Number(at.slice(14, 16)) / 60; }
function bucketOf(at: string): number {
  const hour = hourOf(at);
  return TIME_BUCKETS.findIndex(({ start, end }) => start < end ? hour >= start && hour < end : hour >= start || hour < end);
}
function deviationStats(values: number[]) {
  const average = values.length >= 3 ? mean(values) : null;
  return { count: values.length, meanDeviation: average,
    sd: average === null ? null : Math.sqrt(values.reduce((sum, value) => sum + (value - average) ** 2, 0) / (values.length - 1)) };
}
/** Trailing seven calendar days of daily means, inclusive; sample SD, minimum three readings.
 * Unknown times contribute to daily trends but never to time buckets or intraday timing.
 * Tied extrema use the mean of their hours; days are then weighted equally.
 */
export function timeOfDayAnalysis(measurements: readonly Measurement[]) {
  const trend = new Map(rollingTrend(weights(dailyEntries(measurements))).map((point) => [point.date, point.weight]));
  const readings = measurements.filter((item) => item.kind === 'weight' && item.timeKnown);
  const buckets: number[][] = TIME_BUCKETS.map(() => []);
  const hours: number[][] = Array.from({ length: 24 }, () => []);
  const days = new Map<string, Measurement[]>();
  for (const item of readings) {
    const date = dayOf(item.at);
    const deviation = item.value - trend.get(date)!;
    buckets[bucketOf(item.at)].push(deviation);
    hours[Math.floor(hourOf(item.at))].push(deviation);
    const day = days.get(date) ?? [];
    day.push(item);
    days.set(date, day);
  }
  const spreads = [...days.values()].filter((day) => day.length >= 2).map((day) => {
    const min = Math.min(...day.map((item) => item.value));
    const max = Math.max(...day.map((item) => item.value));
    return { spread: max - min, minHour: mean(day.filter((item) => item.value === min).map((item) => hourOf(item.at))),
      maxHour: mean(day.filter((item) => item.value === max).map((item) => hourOf(item.at))) };
  });
  return {
    buckets: TIME_BUCKETS.map((bucket, i) => ({ ...bucket, ...deviationStats(buckets[i]) })),
    hours: hours.map((values, hour) => ({ hour, ...deviationStats(values) })),
    intradaySpread: spreads.length ? { days: spreads.length, meanSpread: mean(spreads.map((day) => day.spread)),
      minHour: mean(spreads.map((day) => day.minHour)), maxHour: mean(spreads.map((day) => day.maxHour)) } : null,
  };
}
/** Mean daily shares (0..1), equally weighted days. Unknown-time and zero-total days
 * are excluded entirely: a legacy daily total must not look like a noon meal.
 */
export function caloriesByHour(measurements: readonly Measurement[]) {
  const days = new Map<string, Measurement[]>();
  for (const item of measurements.filter((item) => item.kind === 'calories')) {
    const date = dayOf(item.at);
    const day = days.get(date) ?? [];
    day.push(item);
    days.set(date, day);
  }
  const shares = [...days.values()].filter((day) => day.every((item) => item.timeKnown)).flatMap((day) => {
    const total = day.reduce((sum, item) => sum + item.value, 0);
    if (total === 0) return [];
    const amounts = TIME_BUCKETS.map(() => 0);
    for (const item of day) amounts[bucketOf(item.at)] += item.value;
    return [amounts.map((amount) => amount / total)];
  });
  return TIME_BUCKETS.map((bucket, i) => ({ ...bucket, days: shares.length,
    share: shares.length ? mean(shares.map((day) => day[i])) : null }));
}

export type Period = 'T' | 'W' | 'M' | '6M' | 'J';
export interface ChartBucket { at: string; end: string; value: number; min: number; max: number; count: number }
/** Calendar periods, with exclusive end; UTC arithmetic preserves local calendar dates across DST. */
export function periodBounds(period: Period, anchor: string): { start: string; end: string } {
  const date = new Date(parseDate(anchor));
  const month = (delta: number) => new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + delta, 1)).toISOString().slice(0, 10);
  if (period === 'T') return { start: anchor, end: addDays(anchor, 1) };
  if (period === 'W') {
    const start = addDays(anchor, -((date.getUTCDay() + 6) % 7));
    return { start, end: addDays(start, 7) };
  }
  if (period === 'M') return { start: month(0), end: month(1) };
  if (period === '6M') return { start: month(-5), end: month(1) };
  return { start: `${date.getUTCFullYear()}-01-01`, end: `${date.getUTCFullYear() + 1}-01-01` };
}
export function shiftPeriod(period: Period, anchor: string, direction: number): string {
  const { start } = periodBounds(period, anchor);
  if (period === 'T' || period === 'W') return addDays(start, direction * (period === 'T' ? 1 : 7));
  const date = new Date(parseDate(anchor));
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + direction * (period === 'M' ? 1 : period === '6M' ? 6 : 12), 1)).toISOString().slice(0, 10);
}
/** Larger weight buckets average daily means, so frequent weighing never overweights a day. */
export function aggregatePeriod(measurements: readonly Measurement[], kind: Measurement['kind'], period: Period, anchor: string): ChartBucket[] {
  const { start, end } = periodBounds(period, anchor);
  const items = measurements.filter((m) => m.kind === kind && dayOf(m.at) >= start && dayOf(m.at) < end).sort((a, b) => a.at.localeCompare(b.at) || a.id - b.id);
  if (period === 'T') return items.filter((m) => m.timeKnown).map((m) => ({ at: m.at, end: m.at, value: m.value, min: m.value, max: m.value, count: 1 }));
  const groups = new Map<string, Measurement[]>();
  for (const item of items) {
    const day = dayOf(item.at);
    const key = period === 'J' ? day.slice(0, 7) + '-01' : period === '6M' ? periodBounds('W', day).start : day;
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return [...groups].map(([key, group]) => {
    const values = group.map((m) => m.value);
    const daily = dailyEntries(group);
    return { at: key < start ? start : key, end: period === 'J' ? periodBounds('M', key).end : addDays(key, period === '6M' ? 7 : 1),
      value: kind === 'weight' ? mean(daily.map((d) => d.weight!)) : values.reduce((a, b) => a + b, 0),
      min: Math.min(...values), max: Math.max(...values), count: group.length };
  });
}

/** Compare the extremes only among sufficiently populated time windows. */
export function timeOfDayComparison(buckets: readonly { label: string; count: number; meanDeviation: number | null }[]) {
  const eligible = buckets.filter((b): b is typeof b & { meanDeviation: number } => b.count >= 3 && b.meanDeviation !== null).sort((a, b) => a.meanDeviation - b.meanDeviation);
  if (eligible.length >= 2) {
    const low = eligible[0], high = eligible[eligible.length - 1];
    return { kind: 'comparison' as const, low, high, difference: high.meanDeviation - low.meanDeviation };
  }
  const deficits = buckets.map((b) => Math.max(0, 3 - b.count)).sort((a, b) => a - b);
  return { kind: 'empty' as const, needed: (deficits[0] ?? 3) + (deficits[1] ?? 3) };
}
