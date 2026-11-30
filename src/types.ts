export interface Entry {
  date: string;
  weight: number;
}

export interface Settings {
  goalWeight: number;
  goalDate: string | null;
  age: number;
  height: number;
  sex: 'female' | 'male';
  activity: number;
  maintenance: number | null;
  strategy: 'constant' | 'refeed' | 'custom';
  baseCalories: number;
  refeedCalories: number;
  refeedDays: number[];
  customCalories: number[];
  horizonWeeks: number;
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
