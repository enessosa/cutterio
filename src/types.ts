/** One logged day. At least one of weight and calories is set. */
export interface Entry {
  date: string;
  weight: number | null;
  calories: number | null;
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
  entries: Entry[];
}

export interface ImportResult {
  state: State;
  addedEntries: number;
  addedPlan: boolean;
}
