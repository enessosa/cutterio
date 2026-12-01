/** Internal daily aggregate: mean weight and summed calories; at least one is set. */
export interface Entry {
  date: string;
  weight: number | null;
  calories: number | null;
}

export interface Measurement {
  id: number;
  kind: 'weight' | 'calories';
  value: number;
  /** Device-local wall clock, without timezone conversion. */
  at: string;
  tzOffset: number | null;
  timeKnown: boolean;
  note: string | null;
  createdAt: string;
}

export interface Point {
  date: string;
  weight: number;
}

export interface Settings {
  goalWeight: number;
  targetCalories: number;
  age: number;
  height: number;
  sex: 'female' | 'male';
  activity: number;
  /** Daily scale fluctuation in kg for the simulation; null = estimated from the data. */
  fluctuation: number | null;
}

export interface State {
  settings: Settings | null;
  measurements: Measurement[];
}

export interface ImportResult {
  state: State;
  addedMeasurements: number;
  addedPlan: boolean;
}
