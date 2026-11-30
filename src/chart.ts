import type { Point } from './types.js';

interface ChartData {
  entries: Point[];
  trend: Point[];
  projected: Point[];
  /** Simulated daily readings around the projection. */
  simulated: Point[];
  /** Half-width of the fluctuation band around the projection in kg. */
  band: number;
  goalWeight: number | null;
  goalDate: string | null;
  today: string;
}

interface ChartDay {
  time: number;
  weight?: number;
  trend?: number;
  projected?: number;
  simulated?: number;
}

const dayMs = 86_400_000;
const axisDate = new Intl.DateTimeFormat('de-DE', { day: '2-digit', month: '2-digit', timeZone: 'UTC' });
const yearDate = new Intl.DateTimeFormat('de-DE', { month: '2-digit', year: '2-digit', timeZone: 'UTC' });
const fullDate = new Intl.DateTimeFormat('de-DE', { dateStyle: 'medium', timeZone: 'UTC' });
const weightLabel = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const timeOf = (date: string) => Date.parse(`${date}T00:00:00Z`);

export function mountChart(canvas: HTMLCanvasElement, details: HTMLElement): (data: ChartData) => void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return () => { details.textContent = 'Das Diagramm ist in diesem Browser nicht verfügbar.'; };

  const theme = getComputedStyle(canvas);
  const colors = {
    ink: theme.getPropertyValue('--ink'),
    muted: theme.getPropertyValue('--muted'),
    grid: theme.getPropertyValue('--line'),
    raw: theme.getPropertyValue('--measurement'),
    trend: theme.getPropertyValue('--green'),
    forecast: theme.getPropertyValue('--projection'),
    goal: theme.getPropertyValue('--orange'),
  };

  let data: ChartData = { entries: [], trend: [], projected: [], simulated: [], band: 0, goalWeight: null, goalDate: null, today: '' };
  let days: ChartDay[] = [];
  let selection: number | null = null;
  let timeAtX: (x: number) => number = () => 0;

  function render(): void {
    if (!ctx) return;
    const { width, height } = canvas.getBoundingClientRect();
    if (width < 1 || height < 1) return;
    const scale = window.devicePixelRatio || 1;
    const pixelWidth = Math.round(width * scale);
    const pixelHeight = Math.round(height * scale);
    if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
    if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.font = '12px system-ui, sans-serif';
    ctx.fillStyle = colors.muted;
    ctx.textBaseline = 'middle';

    const left = 55;
    const right = width - 18;
    const top = 27;
    const bottom = height - 31;
    const today = timeOf(data.today);
    const first = days.at(0)?.time ?? today - 6 * dayMs;
    const last = days.at(-1)?.time ?? today;
    const horizontalPadding = Math.max(dayMs, (3 * dayMs - (last - first)) / 2);
    const minX = Math.min(first, today) - horizontalPadding;
    const maxX = Math.max(last, today) + horizontalPadding;
    const x = (time: number) => left + (time - minX) / (maxX - minX) * (right - left);
    timeAtX = (px) => minX + (px - left) / (right - left) * (maxX - minX);

    let minWeight = data.goalWeight ?? Infinity;
    let maxWeight = data.goalWeight ?? -Infinity;
    for (const day of days) {
      const band = day.projected === undefined ? [] : [day.projected - data.band, day.projected + data.band];
      for (const weight of [day.weight, day.trend, day.projected, day.simulated, ...band]) {
        if (weight !== undefined) {
          minWeight = Math.min(minWeight, weight);
          maxWeight = Math.max(maxWeight, weight);
        }
      }
    }
    const empty = days.length === 0;
    const padding = Math.max(0.75, (maxWeight - minWeight) * 0.12);
    const minY = empty ? 0 : minWeight - padding;
    const maxY = empty ? 1 : maxWeight + padding;
    const y = (weight: number) => bottom - (weight - minY) / (maxY - minY) * (bottom - top);

    function line(x1: number, y1: number, x2: number, y2: number, color: string, dash: number[] = []): void {
      if (!ctx) return;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.setLineDash(dash);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    ctx.textAlign = 'right';
    if (!empty) ctx.fillText('kg', left - 8, 10);
    for (let tick = 0; tick <= 4; tick += 1) {
      const row = top + (bottom - top) * tick / 4;
      line(left, row, right, row, colors.grid);
      if (!empty) ctx.fillText(`${weightLabel.format(maxY - tick * (maxY - minY) / 4)}`, left - 8, row);
    }

    if (empty) {
      const message = 'Hier erscheint dein Gewichtsverlauf.';
      ctx.textAlign = 'center';
      ctx.fillStyle = colors.muted;
      ctx.fillText(message, width / 2, (top + bottom) / 2, width - 25);
      details.textContent = 'Keine Messungen im gewählten Zeitraum.';
      return;
    }

    const tickCount = Math.max(2, Math.floor((right - left) / 85));
    const step = Math.max(dayMs, Math.ceil((maxX - minX) / dayMs / tickCount) * dayMs);
    const dateFormat = maxX - minX > 315 * dayMs ? yearDate : axisDate;
    ctx.textAlign = 'center';
    ctx.fillStyle = colors.muted;
    for (let tick = Math.ceil(minX / step) * step; tick <= maxX; tick += step) {
      const col = x(tick);
      line(col, top, col, bottom, colors.grid);
      ctx.fillText(dateFormat.format(tick), col, bottom + 16);
    }

    if (data.goalWeight !== null) {
      const row = y(data.goalWeight);
      line(left, row, right, row, colors.goal, [5, 4]);
      ctx.fillStyle = colors.goal;
      ctx.textAlign = 'right';
      ctx.fillText(`Ziel ${weightLabel.format(data.goalWeight)} kg`, right - 4, row - 9);
    }

    function marker(date: number, label: string, color: string, labelY: number): void {
      if (!ctx || date < minX || date > maxX) return;
      const col = x(date);
      line(col, top, col, bottom, color, [2, 4]);
      ctx.textAlign = col > right - 52 ? 'right' : 'left';
      ctx.fillStyle = color;
      ctx.fillText(label, col > right - 52 ? col - 4 : col + 4, labelY);
    }
    marker(today, 'Heute', colors.muted, 10);
    if (data.goalDate) marker(timeOf(data.goalDate), 'Ziel erreicht', colors.goal, 24);

    function draw(entries: Point[], stroke: string, size: number, dash: number[] = []): void {
      if (!ctx || !entries.length) return;
      ctx.strokeStyle = stroke;
      ctx.lineWidth = size;
      ctx.lineJoin = 'round';
      ctx.setLineDash(dash);
      ctx.beginPath();
      entries.forEach((entry, index) => {
        const col = x(timeOf(entry.date));
        const row = y(entry.weight);
        if (index === 0) ctx.moveTo(col, row);
        else ctx.lineTo(col, row);
      });
      ctx.stroke();
      ctx.setLineDash([]);
    }

    draw(data.entries, colors.raw, 1);
    ctx.fillStyle = colors.raw;
    for (const { date, weight } of data.entries) {
      ctx.beginPath();
      ctx.arc(x(timeOf(date)), y(weight), 2.8, 0, Math.PI * 2);
      ctx.fill();
    }
    draw(data.trend, colors.trend, 2.5);
    if (data.band > 0 && data.projected.length > 1) {
      ctx.beginPath();
      data.projected.forEach((point, i) => {
        const col = x(timeOf(point.date));
        if (i === 0) ctx.moveTo(col, y(point.weight + data.band));
        else ctx.lineTo(col, y(point.weight + data.band));
      });
      for (const point of [...data.projected].reverse()) ctx.lineTo(x(timeOf(point.date)), y(point.weight - data.band));
      ctx.closePath();
      ctx.globalAlpha = 0.13;
      ctx.fillStyle = colors.forecast;
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    ctx.globalAlpha = 0.55;
    draw(data.simulated, colors.forecast, 1);
    ctx.fillStyle = colors.forecast;
    for (const { date, weight } of data.simulated) {
      ctx.beginPath();
      ctx.arc(x(timeOf(date)), y(weight), 1.8, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    draw(data.projected, colors.forecast, 2.5, [6, 4]);

    const selected = selection === null ? undefined : days[selection];
    if (!selected) {
      details.textContent = 'Wähle einen Punkt per Zeiger oder Pfeiltasten.';
      return;
    }
    const col = x(selected.time);
    line(col, top, col, bottom, colors.ink, [2, 3]);
    const labels = [fullDate.format(selected.time)];
    for (const [label, weight, color] of [
      ['Messung', selected.weight, colors.raw],
      ['Trend', selected.trend, colors.trend],
      ['Prognose', selected.projected, colors.forecast],
      ['Simuliert', selected.simulated, colors.forecast],
    ] as const) {
      if (weight === undefined) continue;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(col, y(weight), 3.2, 0, Math.PI * 2);
      ctx.fill();
      labels.push(`${label} ${weightLabel.format(weight)} kg`);
    }
    details.textContent = labels.join(' · ');
  }

  function pointerSelect(event: PointerEvent): void {
    if (days.length === 0) return;
    const time = timeAtX(event.clientX - canvas.getBoundingClientRect().left);
    let next = 0;
    for (let index = 1; index < days.length; index += 1) {
      if (Math.abs(days[index].time - time) < Math.abs(days[next].time - time)) next = index;
    }
    if (next === selection) return;
    selection = next;
    render();
  }

  canvas.addEventListener('pointermove', (event) => {
    if (event.pointerType === 'mouse') pointerSelect(event);
  });
  canvas.addEventListener('pointerdown', pointerSelect);
  canvas.addEventListener('keydown', (event) => {
    if (days.length === 0 || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    switch (event.key) {
      case 'Home': selection = 0; break;
      case 'End': selection = days.length - 1; break;
      case 'ArrowLeft': selection = Math.max(0, (selection ?? days.length) - 1); break;
      case 'ArrowRight': selection = Math.min(days.length - 1, (selection ?? -1) + 1); break;
    }
    render();
  });
  new ResizeObserver(render).observe(canvas);

  return (next: ChartData) => {
    data = next;
    const index = new Map<number, ChartDay>();
    for (const [key, entries] of [['weight', data.entries], ['trend', data.trend], ['projected', data.projected], ['simulated', data.simulated]] as const) {
      for (const entry of entries) {
        const time = timeOf(entry.date);
        const point = index.get(time) ?? { time };
        point[key] = entry.weight;
        index.set(time, point);
      }
    }
    days = [...index.values()].sort((a, b) => a.time - b.time);
    selection = null;
    render();
  };
}
