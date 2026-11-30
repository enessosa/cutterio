import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addDays, caloriesForRate, daysBetween, estimateExpenditure, forecast, formulaTdee, KCAL_PER_KG,
  estimateFluctuation, MIN_CALORIES, rollingTrend, simulateReadings, TDEE_PER_KG, weekOverWeek, weights,
} from '../dist/src/model.js';

const profile = { age: 30, height: 170, sex: 'female', activity: 1.5 };

/** Daily entries from start for n days, weight falling linearly by kgPerDay. */
function series(start, n, startWeight, kgPerDay, calories) {
  return Array.from({ length: n }, (_, i) => ({ date: addDays(start, i), weight: startWeight + kgPerDay * i, calories }));
}

test('calendar helpers use ISO dates', () => {
  assert.equal(addDays('2024-03-10', 1), '2024-03-11');
  assert.equal(addDays('2024-01-01', -1), '2023-12-31');
  assert.equal(daysBetween('2024-02-28', '2024-03-01'), 2);
  assert.throws(() => addDays('2024-02-30', 1), RangeError);
});

test('rolling trend averages the inclusive seven-day window and skips calorie-only days', () => {
  const points = weights([
    { date: '2024-01-01', weight: 80, calories: null },
    { date: '2024-01-02', weight: null, calories: 1800 },
    { date: '2024-01-04', weight: 76, calories: null },
    { date: '2024-01-10', weight: 75, calories: 2000 },
  ]);
  assert.equal(points.length, 3);
  assert.deepEqual(rollingTrend(points).map((point) => point.weight), [80, 78, 75.5]);
  assert.equal(weekOverWeek(points, { date: '2024-01-10', weight: 75.5 }), 75.5 - 80);
});

test('formula uses Mifflin-St Jeor times activity', () => {
  assert.equal(formulaTdee(profile, 70), (700 + 1062.5 - 150 - 161) * 1.5);
});

test('expenditure falls back to the formula without enough calorie logs', () => {
  const entries = series('2024-01-01', 20, 80, -0.05, null);
  const result = estimateExpenditure(entries, profile, '2024-01-20');
  assert.equal(result.observed, null);
  assert.equal(result.confidence, 0);
  assert.equal(result.tdee, result.formula);
});

test('expenditure is derived from intake and weight change once data covers three weeks', () => {
  // 2000 kcal/day while losing 0.5 kg/week means 2000 + 550 = 2550 kcal/day expenditure.
  const entries = series('2024-01-01', 28, 85, -0.5 / 7, 2000);
  const result = estimateExpenditure(entries, profile, '2024-01-28');
  assert.ok(Math.abs(result.observed - 2550) < 1, String(result.observed));
  assert.equal(result.confidence, 1);
  assert.equal(result.tdee, result.observed);
  assert.ok(Math.abs(result.weeklyChange + 0.5) < 1e-9);
  // Entries after "today" and before the window are ignored.
  const withNoise = [{ date: '2023-11-01', weight: 120, calories: 5000 }, ...entries];
  assert.equal(estimateExpenditure(withNoise, profile, '2024-01-28').observed, result.observed);
});

test('partial data blends observed and formula values', () => {
  const entries = series('2024-01-01', 14, 85, -0.5 / 7, 2000);
  const result = estimateExpenditure(entries, profile, '2024-01-14');
  assert.ok(result.confidence > 0 && result.confidence < 1);
  assert.ok(result.tdee > Math.min(result.observed, result.formula) && result.tdee < Math.max(result.observed, result.formula));
});

test('without adjustments the deficit shrinks and the weight levels off', () => {
  const plan = { goalWeight: 65, targetCalories: 2300 };
  const result = forecast(plan, 2500, { date: '2024-01-01', weight: 80 }, false);
  assert.equal(result.goalDate, null);
  // Approaches the equilibrium where 2500 + 22 * (w - 80) = 2300, but never passes it.
  const last = result.points.at(-1).weight;
  assert.ok(last > 80 - 200 / TDEE_PER_KG && last < 80 - 150 / TDEE_PER_KG, String(last));
  assert.equal(result.adjustments.length, 0);
});

test('adjustments keep the planned deficit and tell when to lower calories', () => {
  const plan = { goalWeight: 70, targetCalories: 2000 };
  const result = forecast(plan, 2500, { date: '2024-01-01', weight: 80 }, true);
  assert.ok(result.goalDate);
  assert.ok(result.adjustments.length >= 1);
  const first = result.adjustments[0];
  // 100 kcal of drift at 22 kcal/kg happens after about 4.5 kg.
  assert.ok(first.weight < 80 - 100 / TDEE_PER_KG + 0.1 && first.weight > 80 - 100 / TDEE_PER_KG - 0.2, String(first.weight));
  assert.equal(first.calories, 1900);
  assert.ok(result.adjustments.every((step, i, all) => i === 0 || step.calories < all[i - 1].calories));
  // The deficit stays between 400 and 500 kcal: 10 kg take 154 to 193 days.
  const days = daysBetween('2024-01-01', result.goalDate);
  assert.ok(days > (10 * KCAL_PER_KG) / 500 && days < (10 * KCAL_PER_KG) / 400, String(days));
});

test('adjustments never go below the minimum and gaining plans raise calories', () => {
  const low = forecast({ goalWeight: 50, targetCalories: 1250 }, 1750, { date: '2024-01-01', weight: 70 }, true);
  assert.ok(low.hitFloor);
  assert.ok(low.adjustments.every((step) => step.calories >= MIN_CALORIES));
  const gain = forecast({ goalWeight: 75, targetCalories: 2800 }, 2500, { date: '2024-01-01', weight: 65 }, true);
  assert.ok(gain.goalDate);
  assert.ok(gain.adjustments.every((step) => step.calories > 2800));
});

test('plans moving away from the goal never reach it', () => {
  const result = forecast({ goalWeight: 70, targetCalories: 2600 }, 2500, { date: '2024-01-01', weight: 80 }, true);
  assert.equal(result.goalDate, null);
  assert.equal(result.adjustments.length, 0);
  assert.equal(forecast({ goalWeight: 80, targetCalories: 2000 }, 2500, { date: '2024-01-01', weight: 80 }, true).goalDate, '2024-01-01');
});

test('calories for a target rate', () => {
  assert.equal(caloriesForRate(2500, -0.5), 1950);
});

test('fluctuation is the spread of measurements around their trend', () => {
  const flat = Array.from({ length: 20 }, (_, i) => ({ date: addDays('2024-01-01', i), weight: 80 }));
  assert.equal(estimateFluctuation(flat.slice(0, 7), '2024-01-20'), null);
  assert.equal(estimateFluctuation(flat, '2024-01-20'), 0.1);
  const noisy = flat.map((point, i) => ({ ...point, weight: 80 + (i % 2 ? 0.6 : -0.6) }));
  const sd = estimateFluctuation(noisy, '2024-01-20');
  assert.ok(sd > 0.4 && sd < 0.8, String(sd));
});

test('simulated readings swing around the projection, reproducibly', () => {
  const projected = Array.from({ length: 400 }, (_, i) => ({ date: addDays('2024-01-01', i), weight: 80 - i * 0.05 }));
  const a = simulateReadings(projected, 0.5);
  assert.deepEqual(a, simulateReadings(projected, 0.5));
  assert.equal(a[0].weight, 80);
  const residuals = a.map((point, i) => point.weight - projected[i].weight);
  const sd = Math.sqrt(residuals.reduce((sum, r) => sum + r * r, 0) / residuals.length);
  assert.ok(sd > 0.35 && sd < 0.65, String(sd));
  assert.ok(residuals.some((r) => r > 0) && residuals.some((r) => r < 0));
  assert.deepEqual(simulateReadings(projected, 0), projected);
});
