import { type ChartBucket, type Period, periodBounds } from './model.js';
import type { Point } from './types.js';
export interface ChartData {
  kind: 'weight' | 'calories'; period: Period; anchor: string; buckets: ChartBucket[];
  trend?: Point[]; projected?: Point[]; goal?: number; band?: number;
}
const stamp = (at: string) => Date.parse(at.length === 10 ? `${at}T00:00:00Z` : `${at}:00Z`);
const number = (n: number) => new Intl.NumberFormat('de-DE', { maximumFractionDigits: 1 }).format(n);
const date = (at: string) => new Intl.DateTimeFormat('de-DE', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(stamp(at));
/** Each mount owns its observers and listeners; dispose before replacing its DOM. */
export function mountChart(canvas: HTMLCanvasElement, details: HTMLElement, data: ChartData, select: (bucket: ChartBucket | null) => void): () => void {
  const ctx = canvas.getContext('2d');
  if (!ctx) { details.textContent = 'Diagramm nicht verfügbar. Alle Werte stehen unten.'; return () => {}; }
  let selected = -1;
  let positions: number[] = [];
  const media = matchMedia('(prefers-color-scheme: dark)');
  function draw() {
    if (!ctx) return;
    const { width, height } = canvas.getBoundingClientRect();
    if (!width || !height) return;
    const dpr = devicePixelRatio || 1;
    canvas.width = Math.round(width * dpr); canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const css = getComputedStyle(canvas);
    const color = (name: string) => css.getPropertyValue(`--${name}`).trim();
    const accent = color(data.kind);
    const { start, end } = periodBounds(data.period, data.anchor);
    const lo = stamp(start), hi = stamp(end);
    const visible = (points: Point[] = []) => points.filter((p) => stamp(p.date) >= lo && stamp(p.date) < hi);
    const showCurves = data.kind === 'weight' && data.period !== 'T';
    const trend = showCurves ? visible(data.trend) : [], projected = showCurves ? visible(data.projected) : [];
    const values = data.buckets.flatMap((b) => [b.min, b.max, b.value]);
    values.push(...trend.map((p) => p.weight), ...projected.flatMap((p) => [p.weight - (data.band ?? 0), p.weight + (data.band ?? 0)]));
    const scale = chartScale(values, data.kind);
    const { min, max, ticks } = scale;
    ctx.font = '12px -apple-system, BlinkMacSystemFont, sans-serif';
    const left = Math.ceil(Math.max(...ticks.map((v) => ctx.measureText(number(v)).width))) + 12;
    const right = width - 12, top = 24, bottom = height - 34;
    const x = (n: number) => left + (n - lo) / (hi - lo) * (right - left);
    const y = (n: number) => bottom - (n - min) / (max - min) * (bottom - top);
    const line = (x1: number, y1: number, x2: number, y2: number, stroke: string, dash: number[] = []) => {
      ctx.strokeStyle = stroke; ctx.setLineDash(dash); ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); ctx.setLineDash([]);
    };
    ctx.font = '12px -apple-system, BlinkMacSystemFont, sans-serif'; ctx.textAlign = 'right';
    for (const value of ticks) {
      ctx.lineWidth = .5; line(left, y(value), right, y(value), color('line'));
      ctx.fillStyle = color('muted'); ctx.fillText(number(value), left - 6, y(value) + 4);
    }
    ctx.textAlign = 'center';
    for (let i = 0; i <= 4; i++) {
      ctx.textAlign = i === 0 ? 'left' : i === 4 ? 'right' : 'center';
      const t = lo + (hi - lo) * i / 4;
      ctx.fillText(data.period === 'T' ? `${i * 6}` : date(new Date(Math.min(t, hi - 86400000)).toISOString().slice(0, 10)), x(t), bottom + 24);
    }
    positions = data.buckets.map((b) => x(data.period === 'T' ? stamp(b.at) : (stamp(b.at) + Math.min(stamp(b.end), hi)) / 2));
    data.buckets.forEach((b, i) => {
      const col = positions[i];
      ctx.fillStyle = accent; ctx.strokeStyle = accent;
      if (data.kind === 'calories') {
        const barWidth = data.period === 'T' ? 7 : Math.max(3, Math.min(24, (x(Math.min(stamp(b.end), hi)) - x(stamp(b.at))) * .65));
        ctx.globalAlpha = selected === -1 || selected === i ? .9 : .35;
        ctx.beginPath(); ctx.roundRect(col - barWidth / 2, y(b.value), barWidth, Math.max(2, bottom - y(b.value)), 3); ctx.fill(); ctx.globalAlpha = 1;
      } else {
        ctx.lineWidth = data.period === 'T' ? 1 : 5;
        line(col, y(b.min), col, y(b.max), accent);
        ctx.beginPath(); ctx.arc(col, y(b.value), 3.5, 0, Math.PI * 2); ctx.fill();
      }
    });
    const curve = (points: Point[], stroke: string, dash: number[]) => {
      ctx.strokeStyle = stroke; ctx.lineWidth = 2; ctx.setLineDash(dash); ctx.beginPath();
      points.forEach((p, i) => { const col = x(stamp(p.date) + 43200000); if (i) ctx.lineTo(col, y(p.weight)); else ctx.moveTo(col, y(p.weight)); }); ctx.stroke(); ctx.setLineDash([]);
    };
    if (data.kind === 'weight' && data.period !== 'T') {
      if (projected.length && data.band) {
        ctx.fillStyle = color('plan'); ctx.globalAlpha = .08; ctx.beginPath();
        projected.forEach((p, i) => { if (i) ctx.lineTo(x(stamp(p.date) + 43200000), y(p.weight + data.band!)); else ctx.moveTo(x(stamp(p.date) + 43200000), y(p.weight + data.band!)); });
        [...projected].reverse().forEach((p) => ctx.lineTo(x(stamp(p.date) + 43200000), y(p.weight - data.band!))); ctx.closePath(); ctx.fill(); ctx.globalAlpha = 1;
      }
      curve(trend, accent, []); curve(projected, color('plan'), [5, 4]);
      if (data.goal !== undefined) {
        if (data.goal >= min && data.goal <= max) { ctx.lineWidth = 1; line(left, y(data.goal), right, y(data.goal), color('plan'), [2, 4]); }
        else {
          ctx.textAlign = 'right'; ctx.fillStyle = color('plan');
          ctx.fillText(`Ziel ${number(data.goal)} kg ${data.goal < min ? '↓' : '↑'}`, right, data.goal < min ? bottom - 6 : top + 12);
        }
      }
    }
    if (selected >= 0) {
      const b = data.buckets[selected]; ctx.lineWidth = 1; line(positions[selected], top, positions[selected], bottom, color('ink'));
      details.textContent = `${data.period === 'T' ? b.at.slice(11) + ' Uhr' : date(b.at)} · ${number(b.value)} ${data.kind === 'weight' ? 'kg' : 'kcal'}${b.count > 1 ? ` · ${b.count} Messungen` : ''}${data.kind === 'weight' && b.min !== b.max ? ` · Spanne ${number(b.min)}–${number(b.max)} kg` : ''}`;
    } else details.textContent = data.buckets.length ? 'Werte ansehen: berühren oder Pfeiltasten.' : 'Keine Messungen mit passender Zeit in diesem Zeitraum.';
  }
  const pick = (index: number) => { selected = index; select(data.buckets[index] ?? null); draw(); };
  const pointer = (event: PointerEvent) => {
    if (!positions.length) return;
    const px = event.clientX - canvas.getBoundingClientRect().left;
    pick(positions.reduce((best, col, i) => Math.abs(col - px) < Math.abs(positions[best] - px) ? i : best, 0));
  };
  const key = (event: KeyboardEvent) => {
    if (event.key === 'Escape') { pick(-1); return; }
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key) || !data.buckets.length) return;
    event.preventDefault();
    pick(event.key === 'Home' ? 0 : event.key === 'End' ? data.buckets.length - 1 : Math.max(0, Math.min(data.buckets.length - 1, selected + (event.key === 'ArrowRight' ? 1 : -1))));
  };
  const leave = () => pick(-1);
  canvas.addEventListener('pointerdown', pointer); canvas.addEventListener('pointermove', pointer); canvas.addEventListener('pointerleave', leave); canvas.addEventListener('keydown', key);
  const observer = new ResizeObserver(draw); observer.observe(canvas); media.addEventListener('change', draw); draw();
  return () => { observer.disconnect(); media.removeEventListener('change', draw); canvas.removeEventListener('pointerdown', pointer); canvas.removeEventListener('pointermove', pointer); canvas.removeEventListener('pointerleave', leave); canvas.removeEventListener('keydown', key); };
}

/** Padded data extent with rounded ticks; goals deliberately do not affect it. */
export function chartScale(values: readonly number[], kind: ChartData['kind']) {
  const low = values.length ? Math.min(...values) : 0;
  const high = values.length ? Math.max(...values) : 1;
  const padding = kind === 'weight' ? Math.max(.2, (high - low) * .1) : Math.max(100, high * .1);
  const lower = kind === 'calories' ? 0 : low - padding;
  const upper = high + padding;
  const target = Math.max(kind === 'weight' ? .5 : 1, (upper - lower) / 5);
  const magnitude = 10 ** Math.floor(Math.log10(target));
  const step = [1, 2, 5, 10].find((factor) => factor * magnitude >= target)! * magnitude;
  const min = Math.floor(lower / step) * step, max = Math.ceil(upper / step) * step;
  const ticks = Array.from({ length: Math.round((max - min) / step) + 1 }, (_, i) => Number((min + i * step).toFixed(1)));
  return { min, max, ticks };
}
