import type { Entry, Point, Settings } from './types.js';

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
