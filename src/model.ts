import type { Entry, Settings } from './types.js';

const DAY_MS = 86_400_000;
const MAX_HORIZON_DAYS = 52 * 7;
type Profile = Pick<Settings, 'age' | 'height' | 'sex' | 'activity' | 'maintenance'>;

/** Parse an ISO calendar date as UTC midnight, avoiding local DST shifts. */
function parseDate(date: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new RangeError(`Invalid ISO date: ${date}`);
  const parsed = new Date(`${date}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new RangeError(`Invalid ISO date: ${date}`);
  }
  return parsed;
}

export function todayISO(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function addDays(date: string, days: number): string {
  if (!Number.isInteger(days)) throw new RangeError('days must be an integer');
  const result = parseDate(date);
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().slice(0, 10);
}

/** Monday=0 through Sunday=6. */
export function weekday(date: string): number {
  return (parseDate(date).getUTCDay() + 6) % 7;
}

export function caloriesForDay(settings: Settings, date: string): number {
  const day = weekday(date);
  if (settings.strategy === 'constant') return settings.baseCalories;
  if (settings.strategy === 'refeed') {
    return settings.refeedDays.includes(day) ? settings.refeedCalories : settings.baseCalories;
  }
  // The seven custom values are indexed Monday=0 through Sunday=6, like refeedDays.
  return settings.customCalories[day] ?? settings.baseCalories;
}

/** Mifflin-St Jeor resting energy estimate, kcal/day. */
export function restingEnergy(settings: Profile, weight: number): number {
  const sexConstant = settings.sex === 'male' ? 5 : -161;
  return 10 * weight + 6.25 * settings.height - 5 * settings.age + sexConstant;
}

/** Manual maintenance is anchored at anchorWeight and follows the equation's 10 kcal/kg slope. */
export function maintenanceEnergy(settings: Profile, weight: number, anchorWeight: number): number {
  return settings.maintenance !== null
    ? settings.maintenance + 10 * (weight - anchorWeight)
    : restingEnergy(settings, weight) * settings.activity;
}

/** Mean of observed measurements in each point's trailing seven calendar days (inclusive). */
export function rollingTrend(entries: Entry[]): Entry[] {
  const sorted = entries
    .map((entry) => ({ ...entry, stamp: parseDate(entry.date).getTime() }))
    .sort((a, b) => a.stamp - b.stamp);
  return sorted.map((entry, index) => {
    const min = entry.stamp - 6 * DAY_MS;
    let sum = 0;
    let count = 0;
    for (let i = index; i >= 0 && sorted[i]!.stamp >= min; i -= 1) {
      sum += sorted[i]!.weight;
      count += 1;
    }
    return { date: entry.date, weight: sum / count };
  });
}

export function weekOverWeek(entries: Entry[], current: Entry): number | undefined {
  const first = addDays(current.date, -13);
  const last = addDays(current.date, -7);
  const previous = entries.filter((entry) => entry.date >= first && entry.date <= last);
  if (!previous.length) return undefined;
  const average = previous.reduce((total, entry) => total + entry.weight, 0) / previous.length;
  return current.weight - average;
}

/** Daily energy-balance projection using a rough 7,700 kcal/kg conversion. */
export function forecast(settings: Settings, start: Entry): Entry[] {
  const horizon = Number.isFinite(settings.horizonWeeks) ? Math.floor(settings.horizonWeeks * 7) : 0;
  if (!Number.isFinite(start.weight) || start.weight < 20 || start.weight > 500 || horizon < 0 || horizon > MAX_HORIZON_DAYS) return [];
  parseDate(start.date);
  const points: Entry[] = [{ date: start.date, weight: start.weight }];
  let weight = start.weight;
  for (let day = 0; day < horizon; day += 1) {
    const date = addDays(start.date, day);
    const tdee = maintenanceEnergy(settings, weight, start.weight);
    const intake = caloriesForDay(settings, date);
    // The intake on this date changes weight on the following date.
    const nextWeight = weight + (intake - tdee) / 7_700;
    if (tdee <= 0 || !Number.isFinite(nextWeight) || nextWeight < 20 || nextWeight > 500) break;
    weight = nextWeight;
    points.push({ date: addDays(date, 1), weight });
  }
  return points;
}

/** Return the first point crossing the goal from the initial point in its direction. */
export function goalReached(settings: Settings, points: Entry[]): string | null {
  if (points.length === 0) return null;
  const start = points[0]!;
  if (start.weight === settings.goalWeight) return start.date;
  const losing = settings.goalWeight < start.weight;
  for (const point of points.slice(1)) {
    if ((losing && point.weight <= settings.goalWeight) || (!losing && point.weight >= settings.goalWeight)) return point.date;
  }
  return null;
}


export function averageCalories(settings: Settings, date: string): number {
  let total = 0;
  for (let day = 0; day < 7; day += 1) total += caloriesForDay(settings, addDays(date, day));
  return total / 7;
}

export function compareStrategies(settings: Settings, today: string, startWeight?: number) {
  const evaluationDate = settings.goalDate ?? addDays(today, settings.horizonWeeks * 7);
  const strategies: Settings['strategy'][] = ['constant', 'refeed', 'custom'];
  return strategies.map((strategy) => {
    const plan = { ...settings, strategy };
    const points = startWeight === undefined ? [] : forecast(plan, { date: today, weight: startWeight });
    return {
      strategy,
      calories: averageCalories(plan, today),
      goal: goalReached(plan, points),
      weight: points.find((point) => point.date === evaluationDate)?.weight,
    };
  });
}
