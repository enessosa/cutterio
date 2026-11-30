import test from 'node:test';
import assert from 'node:assert/strict';
import { addDays, caloriesForDay, compareStrategies, forecast, goalReached, maintenanceEnergy, restingEnergy, rollingTrend, weekday, weekOverWeek } from '../dist/src/model.js';

const settings = (overrides = {}) => ({
  goalWeight: 70, goalDate: null, age: 30, height: 170, sex: 'female', activity: 1.5,
  maintenance: null, strategy: 'constant', baseCalories: 2000, refeedCalories: 2500,
  refeedDays: [5, 6], customCalories: [], horizonWeeks: 1, ...overrides,
});

test('calendar helpers use ISO dates and Monday-based weekdays', () => {
  assert.equal(addDays('2024-03-10', 1), '2024-03-11');
  assert.equal(addDays('2024-01-01', -1), '2023-12-31');
  assert.equal(weekday('2024-06-03'), 0);
  assert.equal(weekday('2024-06-09'), 6);
});

test('calorie strategies select constant, weekday refeed and custom sequence', () => {
  assert.equal(caloriesForDay(settings(), '2024-06-03'), 2000);
  assert.equal(caloriesForDay(settings({ strategy: 'refeed' }), '2024-06-08'), 2500);
  assert.equal(caloriesForDay(settings({ strategy: 'refeed' }), '2024-06-07'), 2000);
  assert.equal(caloriesForDay(settings({ strategy: 'custom', customCalories: [1800, 1900, 2000, 2100, 2200, 2300, 2400] }), '2024-06-03'), 1800);
  assert.equal(caloriesForDay(settings({ strategy: 'custom', customCalories: [1800, 1900, 2000, 2100, 2200, 2300, 2400] }), '2024-06-09'), 2400);
});

test('sparse rolling trend uses only observed values in trailing seven days', () => {
  const result = rollingTrend([
    { date: '2024-01-01', weight: 80 }, { date: '2024-01-04', weight: 77 }, { date: '2024-01-10', weight: 74 }, { date: '2024-01-18', weight: 73 },
  ]);
  assert.deepEqual(result.map((x) => x.weight), [80, 78.5, 75.5, 73]);
});

test('Mifflin energy estimates and forecast apply intake to following day', () => {
  const s = settings({ maintenance: 2000, strategy: 'constant', baseCalories: 1230, horizonWeeks: 1 });
  assert.equal(restingEnergy(s, 70), 1451.5);
  assert.equal(maintenanceEnergy(s, 71, 70), 2010);
  const points = forecast(s, { date: '2024-01-01', weight: 70 });
  assert.equal(points.length, 8);
  assert.equal(points[0].weight, 70);
  assert.ok(Math.abs(points[1].weight - (70 - 770 / 7700)) < 1e-12);
});

test('goal crossing follows the direction from the starting point', () => {
  const s = settings({ goalWeight: 68 });
  assert.equal(goalReached(s, [{ date: '2024-01-01', weight: 70 }, { date: '2024-01-02', weight: 68 }]), '2024-01-02');
  assert.equal(goalReached(settings({ goalWeight: 70 }), [{ date: '2024-01-01', weight: 70 }]), '2024-01-01');
  assert.equal(goalReached(settings({ goalWeight: 75 }), [{ date: '2024-01-01', weight: 70 }, { date: '2024-01-02', weight: 74 }]), null);
});


test('compares the same deadline across calorie strategies', () => {
  const plan = settings({ maintenance: 2300, goalDate: '2024-06-07', baseCalories: 1800,
    refeedDays: [0, 1], refeedCalories: 2150, customCalories: Array(7).fill(2300) });
  const result = compareStrategies(plan, '2024-06-03', 80);
  assert.deepEqual(result.map((row) => row.calories), [1800, 1900, 2300]);
  assert.ok(result[0].weight < result[1].weight);
  assert.ok(result[1].weight < result[2].weight);
  assert.equal(result[2].weight, 80);
  assert.ok(compareStrategies(plan, '2024-06-03').every((row) => row.weight === undefined && row.goal === null));
});


test('compares the latest rolling mean with the preceding seven days', () => {
  const entries = [
    { date: '2024-06-01', weight: 96 },
    { date: '2024-06-02', weight: 85 },
    { date: '2024-06-08', weight: 83 },
    { date: '2024-06-09', weight: 82 },
    { date: '2024-06-15', weight: 80 },
  ];
  const current = rollingTrend(entries).at(-1);
  assert.equal(weekOverWeek(entries, current), -3);
  assert.equal(weekOverWeek(entries.slice(-2), current), undefined);
});
