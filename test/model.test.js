import test from 'node:test';
import assert from 'node:assert/strict';
import {
  dailyEntries, dayOf, nowLocalMinute, timeOfDayAnalysis, addDays, caloriesForRate, daysBetween, estimateExpenditure, forecast, formulaTdee, KCAL_PER_KG,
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

function measurement(kind, value, at, timeKnown = true) {
  return { id: 1, kind, value, at, timeKnown, tzOffset: null, note: null, createdAt: '2024-01-01T00:00:00Z' };
}

test('daily aggregation averages weight and sums meals, preserving null and zero', () => {
  const items = [measurement('calories', 0, '2024-01-03T08:00'), measurement('weight', 82, '2024-01-01T20:00'),
    measurement('weight', 80, '2024-01-01T08:00'), measurement('calories', 400, '2024-01-01T08:00'),
    measurement('calories', 600, '2024-01-01T12:00'), measurement('weight', 79, '2024-01-02T08:00', false)];
  const original = JSON.stringify(items);
  assert.deepEqual(dailyEntries(items), [
    { date: '2024-01-01', weight: 81, calories: 1000 },
    { date: '2024-01-02', weight: 79, calories: null },
    { date: '2024-01-03', weight: null, calories: 0 },
  ]);
  assert.equal(JSON.stringify(items), original);
  assert.deepEqual(dailyEntries([]), []);
  assert.equal(dayOf('2024-01-01T23:59'), '2024-01-01');
  assert.equal(nowLocalMinute(new Date(2024, 0, 2, 3, 4, 59)), '2024-01-02T03:04');
});

test('time analysis uses daily rolling means, known times, hourly buckets and sample SD', () => {
  const items = Array.from({ length: 3 }, (_, i) => [
    measurement('weight', 79, `${addDays('2024-01-01', i)}T08:30`),
    measurement('weight', 81, `${addDays('2024-01-01', i)}T21:00`),
  ]).flat();
  items.push(measurement('weight', 80, '2024-01-02T12:00', false));
  const result = timeOfDayAnalysis(items.reverse());
  assert.deepEqual(result.hours[8], { hour: 8, count: 3, meanDeviation: -1, sd: 0 });
  assert.equal(result.buckets[5].meanDeviation, 1);
  assert.equal(result.buckets[2].count, 0);
  assert.equal(result.buckets[2].sd, null);
  assert.deepEqual(result.intradaySpread, { days: 3, meanSpread: 2, minHour: 8.5, maxHour: 21 });
  assert.equal(timeOfDayAnalysis(items.slice(0, 1)).intradaySpread, null);
  assert.equal(timeOfDayAnalysis(items.slice(0, 1)).hours[21].meanDeviation, null);
  const changing = [measurement('weight', 80, '2024-01-01T08:00'), measurement('weight', 82, '2024-01-07T08:00'), measurement('weight', 84, '2024-01-08T08:00')];
  const stats = timeOfDayAnalysis(changing).hours[8];
  assert.equal(stats.meanDeviation, 2 / 3); // residuals 0, 1, 1: Jan 1 falls out on Jan 8
  assert.ok(Math.abs(stats.sd - Math.sqrt(1 / 3)) < 1e-10);
});

test('time bucket boundaries cover all hours including the overnight bucket', () => {
  const items = ['03:59', '04:00', '08:00', '11:00', '14:00', '17:00', '21:00', '00:00'].map((time) => measurement('weight', 80, `2024-01-01T${time}`));
  assert.deepEqual(timeOfDayAnalysis(items).buckets.map((bucket) => bucket.count), [1, 1, 1, 1, 1, 3]);
  assert.equal(timeOfDayAnalysis([]).intradaySpread, null);
});

test('rolling windows retain exact spans across leap days and DST', async () => {
  const { periodBounds, shiftPeriod, snapBuckets, goalBounds } = await import('../dist/src/model.js');
  for (const [period, span] of [['T', 1], ['W', 7], ['M', 30], ['6M', 182], ['J', 365]]) {
    for (const anchor of ['2024-02-29', '2024-03-31', '2025-01-03']) {
      const bounds = periodBounds(period, anchor);
      assert.equal(bounds.end, addDays(anchor, 1));
      assert.equal(daysBetween(bounds.start, bounds.end), span);
      assert.equal(shiftPeriod(period, anchor, -1), addDays(anchor, -span));
    }
  }
  assert.equal(shiftPeriod('W', '2024-03-31', -1, 'bucket'), '2024-03-30');
  assert.equal(shiftPeriod('6M', '2024-03-31', 1, 'bucket'), '2024-04-07');
  assert.equal(shiftPeriod('J', '2024-03-31', -1, 'bucket'), '2024-02-29');
  assert.equal(shiftPeriod('T', '2024-03-31', -1, 'bucket'), '2024-03-30T23:00');
  assert.deepEqual(periodBounds('T', '2024-03-30T23:00'), { start: '2024-03-30T23:00', end: '2024-03-31T23:00' });
  assert.equal(snapBuckets('W', 1.6), 2);
  assert.equal(snapBuckets('M', -1.6), -2);
  assert.equal(snapBuckets('6M', 10), 1);
  assert.equal(snapBuckets('J', 60), 2);
  assert.equal(snapBuckets('T', 2.2 / 24), 2);
  assert.equal(goalBounds(undefined, '2024-03-31', '2024-06-01'), null);
  assert.equal(goalBounds('2024-01-01', '2024-03-31', null), null);
  assert.deepEqual(goalBounds('2023-01-01', '2024-03-31', '2024-06-01'), { start: '2024-01-02', end: '2024-06-04' });
  assert.deepEqual(goalBounds('2024-03-01', '2024-03-31', '2024-06-01'), { start: '2024-03-01', end: '2024-06-04' });
});

test('chart buckets preserve individual minutes, unknown-time semantics and daily weighting', async () => {
  const { aggregatePeriod } = await import('../dist/src/model.js');
  const items = [measurement('weight', 80, '2024-01-01T08:00'), measurement('weight', 82, '2024-01-01T08:00'), measurement('weight', 90, '2024-01-02T12:00', false), measurement('calories', 0, '2024-01-01T10:00'), measurement('calories', 500, '2024-01-01T12:00'), measurement('calories', 800, '2024-02-01T12:00')];
  const original = JSON.stringify(items);
  assert.equal(aggregatePeriod(items, 'weight', 'T', '2024-01-01').length, 2);
  assert.deepEqual(aggregatePeriod(items, 'weight', 'T', '2024-01-02'), []);
  const daily = aggregatePeriod(items, 'weight', 'W', '2024-01-07');
  assert.equal(daily[0].value, 81); assert.equal(daily[0].min, 80); assert.equal(daily[0].max, 82);
  assert.equal(daily[1].value, 90);
  assert.equal(aggregatePeriod(items, 'weight', 'J', '2024-01-31')[0].value, 85.5);
  assert.equal(aggregatePeriod(items, 'calories', 'M', '2024-01-01')[0].value, 500);
  assert.equal(aggregatePeriod(items, 'calories', 'T', '2024-01-01')[0].value, 0);
  assert.deepEqual(aggregatePeriod([], 'weight', 'J', '2024-01-01'), []);
  assert.equal(JSON.stringify(items), original);
});

test('weekly six-month aggregates clip the first bucket to the period boundary', async () => {
  const { aggregatePeriod } = await import('../dist/src/model.js');
  const buckets = aggregatePeriod([measurement('weight', 80, '2024-02-01T08:00'), measurement('weight', 82, '2024-02-04T20:00'), measurement('weight', 90, '2024-01-31T08:00')], 'weight', '6M', '2024-07-31');
  assert.equal(buckets.length, 1);
  assert.equal(buckets[0].at, '2024-02-01');
  assert.equal(buckets[0].end, '2024-02-05');
  assert.equal(buckets[0].value, 81);
});

test('time comparison chooses populated extremes including overnight and ignores sparse extremes', async () => {
  const { timeOfDayComparison } = await import('../dist/src/model.js');
  const buckets = [
    { label: '04–08', count: 34, meanDeviation: -.4 },
    { label: '08–11', count: 3, meanDeviation: 0 },
    { label: '17–21', count: 0, meanDeviation: null },
    { label: '21–04', count: 37, meanDeviation: .4 },
    { label: '11–14', count: 2, meanDeviation: 2 },
  ];
  const original = JSON.stringify(buckets);
  const result = timeOfDayComparison(buckets);
  assert.equal(result.kind, 'comparison');
  assert.equal(result.low.label, '04–08');
  assert.equal(result.high.label, '21–04');
  assert.equal(result.difference, .8);
  assert.equal(JSON.stringify(buckets), original);
  assert.deepEqual(timeOfDayComparison([]), { kind: 'empty', needed: 6 });
  assert.deepEqual(timeOfDayComparison([buckets[0], buckets[2], buckets[4]]), { kind: 'empty', needed: 1 });
  assert.deepEqual(timeOfDayComparison([{ label: '04–08', count: 2, meanDeviation: null }, { label: '21–04', count: 1, meanDeviation: null }]), { kind: 'empty', needed: 3 });
  assert.equal(timeOfDayComparison([buckets[0], { ...buckets[3], meanDeviation: -.4 }]).difference, 0);
});

test('chart scales fit measured weights and use rounded readable calorie ticks', async () => {
  const { chartScale } = await import('../dist/src/chart.js');
  const weight = chartScale([87.2, 87.8, 88.1], 'weight');
  assert.ok(weight.min < 87.2 && weight.min > 85);
  assert.ok(weight.max > 88.1 && weight.max < 90);
  assert.ok(weight.ticks.every((v) => Number.isInteger(v * 10)));
  const calories = chartScale([2242], 'calories');
  assert.deepEqual(calories.ticks, [0, 500, 1000, 1500, 2000, 2500]);
  for (const kind of ['weight', 'calories']) {
    for (const values of [[], [0], [80, 80]]) {
      const scale = chartScale(values, kind);
      assert.ok(scale.max > scale.min);
      assert.ok(scale.ticks.every(Number.isFinite));
    }
  }
});

test('aggregation clips both edges and goal windows include readable history', async () => {
  const { aggregatePeriod, goalBounds } = await import('../dist/src/model.js');
  const items = [measurement('weight', 80, '2024-01-01T08:00'), measurement('weight', 82, '2024-03-31T20:00')];
  const bounds = goalBounds('2024-01-01', '2024-03-31', '2024-06-01');
  assert.equal(aggregatePeriod(items, 'weight', 'Ziel', '2024-03-31', bounds).length, 1);
  const bucket = aggregatePeriod(items, 'weight', 'J', '2024-03-31').at(-1);
  assert.equal(bucket.end, '2024-04-01');
  assert.equal(aggregatePeriod(items, 'weight', 'T', '2024-03-31T21:00').length, 0);
});
