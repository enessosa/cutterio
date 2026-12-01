import { type ChartBucket, type Period, type Bounds, aggregatePeriod, periodBounds, shiftPeriod, snapBuckets, todayISO } from './model.js';
import type { Measurement, Point } from './types.js';
export interface ChartData {
  kind: 'weight' | 'calories'; period: Period; anchor: string; buckets: ChartBucket[];
  bounds: Bounds; measurements: Measurement[]; goalDate?: string | null; trend?: Point[]; projected?: Point[]; goal?: number; band?: number;
}
const stamp = (at: string) => Date.parse(at.length === 10 ? `${at}T00:00:00Z` : `${at}:00Z`);
const number = (n: number) => new Intl.NumberFormat('de-DE', { maximumFractionDigits: 1 }).format(n);
/** Accepts #rgb/#rrggbb or rgb()/rgba() from CSS variables. */
function withAlpha(colour: string, alpha: number): string {
  const hex = colour.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    const h = hex[1].length === 3 ? [...hex[1]].map((c) => c + c).join('') : hex[1];
    return `rgba(${parseInt(h.slice(0, 2), 16)},${parseInt(h.slice(2, 4), 16)},${parseInt(h.slice(4, 6), 16)},${alpha})`;
  }
  const rgb = colour.match(/^rgba?\(([^,]+),([^,]+),([^,)]+)/);
  return rgb ? `rgba(${rgb[1]},${rgb[2]},${rgb[3]},${alpha})` : colour;
}
const date = (at: string) => new Intl.DateTimeFormat('de-DE', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(stamp(at));
/** Each mount owns its observers and listeners; dispose before replacing its DOM. */
export function mountChart(canvas: HTMLCanvasElement, details: HTMLElement, data: ChartData, select: (bucket: ChartBucket | null) => void, settle: (anchor: string) => void): () => void {
  const ctx = canvas.getContext('2d');
  if (!ctx) { details.textContent = 'Diagramm nicht verfügbar. Alle Werte stehen unten.'; return () => {}; }
  let selected = -1;
  let offset = 0, plotWidth = 1, frame = 0, hold = 0, completion = 0;
  let gesture: { id: number; x: number; y: number; time: number; lastX: number; lastTime: number; velocity: number; dragging: boolean } | null = null;
  const baseLo = stamp(data.bounds.start), baseHi = stamp(data.bounds.end), duration = baseHi - baseLo;
  const clamp = (value: number) => data.kind === 'calories' ? Math.min(value, stamp(periodBounds(data.period, todayISO()).end) - baseHi) : value;
  let buckets = data.buckets;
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
    const lo = baseLo + offset, hi = baseHi + offset;
    buckets = offset === 0 ? data.buckets : aggregatePeriod(data.measurements, data.kind, data.period, data.anchor, {
      start: new Date(lo).toISOString().slice(0, data.period === 'T' ? 16 : 10),
      end: new Date(hi).toISOString().slice(0, data.period === 'T' ? 16 : 10),
    });
    const visible = (points: Point[] = []) => points.filter((p) => stamp(p.date) >= lo && stamp(p.date) < hi);
    const showCurves = data.kind === 'weight' && data.period !== 'T';
    const trend = showCurves ? visible(data.trend) : [], projected = showCurves ? visible(data.projected) : [];
    const values = buckets.flatMap((b) => [b.min, b.max, b.value]);
    values.push(...trend.map((p) => p.weight), ...projected.flatMap((p) => [p.weight - (data.band ?? 0), p.weight + (data.band ?? 0)]));
    if (data.period === 'Ziel' && data.goal !== undefined) values.push(data.goal);
    const scale = chartScale(values, data.kind);
    const { min, max, ticks } = scale;
    ctx.font = '12px -apple-system, BlinkMacSystemFont, sans-serif';
    const left = Math.ceil(Math.max(...ticks.map((v) => ctx.measureText(number(v)).width))) + 12;
    const right = width - 12, top = 24, bottom = height - 34;
    plotWidth = right - left;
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
    // X labels: evenly spaced, clamped inside the plot, skipped when they would collide.
    const labels = [0, 4, 2, 1, 3].map((i) => {
      const t = lo + (hi - lo) * i / 4;
      const text = data.period === 'T' ? `${new Date(t).getUTCHours()}:00` : date(new Date(Math.min(t, hi - 86400000)).toISOString().slice(0, 10));
      const w = ctx.measureText(text).width;
      return { text, w, start: Math.min(Math.max(x(t) - w / 2, left), right - w) };
    });
    // First and last always win; middle labels only where they fit.
    const placed: typeof labels = [];
    for (const label of labels) {
      if (placed.some((p) => label.start < p.start + p.w + 12 && p.start < label.start + label.w + 12)) continue;
      placed.push(label); ctx.textAlign = 'left'; ctx.fillText(label.text, label.start, bottom + 22);
    }
    positions = buckets.map((b) => x(data.period === 'T' ? stamp(b.at) : (stamp(b.at) + Math.min(stamp(b.end), hi)) / 2));
    ctx.save(); ctx.beginPath(); ctx.rect(left, top, right - left, bottom - top); ctx.clip();
    const today = stamp(todayISO()) + 86400000;
    if (data.kind === 'weight' && data.period !== 'T' && today > lo && today < hi && (data.projected?.length ?? 0) > 1) {
      ctx.fillStyle = color('ink'); ctx.globalAlpha = .035; ctx.fillRect(x(today), top, right - x(today), bottom - top); ctx.globalAlpha = 1;
      ctx.lineWidth = 1; line(x(today), top, x(today), bottom, color('muted'), [1, 3]);
    }
    const slot = buckets.length > 1 ? Math.abs(positions[1] - positions[0]) : plotWidth;
    buckets.forEach((b, i) => {
      const col = positions[i];
      ctx.fillStyle = accent; ctx.strokeStyle = accent; ctx.lineCap = 'round';
      if (data.kind === 'calories') {
        const barWidth = data.period === 'T' ? 7 : Math.max(3, Math.min(24, (x(Math.min(stamp(b.end), hi)) - x(stamp(b.at))) * .65));
        ctx.globalAlpha = selected === -1 || selected === i ? .9 : .35;
        const fill = ctx.createLinearGradient(0, y(b.value), 0, bottom); fill.addColorStop(0, accent); fill.addColorStop(1, withAlpha(accent, .45)); ctx.fillStyle = fill;
        ctx.beginPath(); ctx.roundRect(col - barWidth / 2, y(b.value), barWidth, Math.max(2, bottom - y(b.value)), [Math.min(6, barWidth / 2), Math.min(6, barWidth / 2), 2, 2]); ctx.fill(); ctx.globalAlpha = 1;
      } else {
        const faded = selected !== -1 && selected !== i;
        if (data.period !== 'T' && slot < 7) {
          // Dense views: light dots, the trend line carries the story.
          ctx.globalAlpha = faded ? .2 : .45; ctx.beginPath(); ctx.arc(col, y(b.value), 2, 0, Math.PI * 2); ctx.fill(); ctx.globalAlpha = 1;
          return;
        }
        ctx.globalAlpha = faded ? .3 : 1;
        if (data.period !== 'T' && b.max - b.min > 0.05) {
          ctx.globalAlpha *= .4; ctx.lineWidth = Math.min(8, Math.max(4, slot * .38));
          line(col, y(b.min), col, y(b.max), accent); ctx.globalAlpha = faded ? .3 : 1;
        }
        ctx.beginPath(); ctx.arc(col, y(b.value), data.period === 'T' ? 5 : 3.5, 0, Math.PI * 2); ctx.fill();
        ctx.lineWidth = 1.5; ctx.strokeStyle = color('glass-solid'); ctx.stroke(); ctx.globalAlpha = 1;
      }
    });
    const curve = (points: Point[], stroke: string, dash: number[]) => {
      ctx.strokeStyle = stroke; ctx.lineWidth = 2.5; ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.setLineDash(dash); ctx.beginPath();
      points.forEach((p, i) => { const col = x(stamp(p.date) + 43200000); if (i) ctx.lineTo(col, y(p.weight)); else ctx.moveTo(col, y(p.weight)); }); ctx.stroke(); ctx.setLineDash([]);
    };
    if (data.kind === 'weight' && data.period !== 'T') {
      if (projected.length && data.band) {
        ctx.fillStyle = color('plan'); ctx.globalAlpha = .14; ctx.beginPath();
        projected.forEach((p, i) => { if (i) ctx.lineTo(x(stamp(p.date) + 43200000), y(p.weight + data.band!)); else ctx.moveTo(x(stamp(p.date) + 43200000), y(p.weight + data.band!)); });
        [...projected].reverse().forEach((p) => ctx.lineTo(x(stamp(p.date) + 43200000), y(p.weight - data.band!))); ctx.closePath(); ctx.fill(); ctx.globalAlpha = 1;
      }
      if (trend.length) {
        const fill = ctx.createLinearGradient(0, top, 0, bottom); fill.addColorStop(0, withAlpha(accent, .22)); fill.addColorStop(1, withAlpha(accent, 0));
        ctx.fillStyle = fill; ctx.beginPath(); ctx.moveTo(x(stamp(trend[0].date) + 43200000), bottom);
        trend.forEach((p) => ctx.lineTo(x(stamp(p.date) + 43200000), y(p.weight)));
        ctx.lineTo(x(stamp(trend.at(-1)!.date) + 43200000), bottom); ctx.closePath(); ctx.fill();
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
    ctx.restore();
    if (data.period === 'Ziel' && data.goalDate) { ctx.textAlign = 'right'; ctx.fillStyle = color('plan'); ctx.fillText(`Ziel · ${date(data.goalDate)}`, right, 14); }
    if (selected >= 0 && buckets[selected]) {
      const b = buckets[selected]; ctx.lineWidth = 1; line(positions[selected], top, positions[selected], bottom, color('muted'), [3, 3]);
      details.textContent = `${data.period === 'T' ? b.at.slice(11) + ' Uhr' : date(b.at)} · ${number(b.value)} ${data.kind === 'weight' ? 'kg' : 'kcal'}${b.count > 1 ? ` · ${b.count} Messungen` : ''}${data.kind === 'weight' && b.min !== b.max ? ` · Spanne ${number(b.min)}–${number(b.max)} kg` : ''}`;
    } else details.textContent = !buckets.length ? 'Keine Messungen in diesem Zeitraum.' : data.period === 'Ziel' ? 'Tippen zeigt einzelne Werte.' : 'Wischen zum Blättern · Tippen für Werte';
  }
  const pick = (index: number) => { selected = index; select(buckets[index] ?? null); draw(); };
  const pointer = (event: PointerEvent) => {
    if (!positions.length) return;
    const px = event.clientX - canvas.getBoundingClientRect().left;
    pick(positions.reduce((best, col, i) => Math.abs(col - px) < Math.abs(positions[best] - px) ? i : best, 0));
  };
  const animate = (next: string) => {
    const target = clamp(stamp(periodBounds(data.period, next).start) - baseLo);
    const from = offset, start = performance.now();
    const finish = () => { clearTimeout(completion); cancelAnimationFrame(frame); settle(next); };
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) { finish(); return; }
    // Hidden/throttled documents may pause animation frames; always commit the window.
    completion = window.setTimeout(finish, 230);
    const tick = (now: number) => {
      const progress = matchMedia('(prefers-reduced-motion: reduce)').matches ? 1 : Math.min(1, (now - start) / 180);
      offset = from + (target - from) * (1 - (1 - progress) ** 3); draw();
      if (progress < 1) frame = requestAnimationFrame(tick); else finish();
    };
    cancelAnimationFrame(frame); frame = requestAnimationFrame(tick);
  };
  const down = (event: PointerEvent) => {
    if (!event.isPrimary || event.button !== 0 || frame) return;
    gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, time: performance.now(), lastX: event.clientX, lastTime: performance.now(), velocity: 0, dragging: false };
    canvas.setPointerCapture(event.pointerId);
    hold = window.setTimeout(() => { if (gesture && !gesture.dragging) pointer(event); }, 350);
  };
  const move = (event: PointerEvent) => {
    if (!gesture || gesture.id !== event.pointerId) return;
    const dx = event.clientX - gesture.x, dy = event.clientY - gesture.y;
    if (!gesture.dragging && Math.abs(dy) > 8 && Math.abs(dy) > Math.abs(dx)) { cancel(); return; }
    if (!gesture.dragging && Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy) && data.period !== 'Ziel') {
      gesture.dragging = true; clearTimeout(hold); selected = -1; select(null); canvas.classList.add('dragging');
    }
    const now = performance.now();
    if (now > gesture.lastTime) gesture.velocity = (event.clientX - gesture.lastX) / (now - gesture.lastTime);
    gesture.lastX = event.clientX; gesture.lastTime = now;
    if (gesture.dragging) { offset = clamp(-dx / plotWidth * duration); draw(); }
  };
  const cancel = () => {
    clearTimeout(hold); const id = gesture?.id; gesture = null; canvas.classList.remove('dragging');
    if (id !== undefined && canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
    offset = 0; pick(-1);
  };
  const up = (event: PointerEvent) => {
    if (!gesture || gesture.id !== event.pointerId) return;
    const g = gesture; gesture = null; clearTimeout(hold); canvas.classList.remove('dragging');
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    if (!g.dragging) { pointer(event); return; }
    const flick = performance.now() - g.lastTime < 100 && Math.abs(g.velocity) > .55;
    const steps = flick ? (g.velocity < 0 ? 1 : -1) : snapBuckets(data.period, offset / 86400000);
    let next = shiftPeriod(data.period, data.anchor, steps, flick ? 'period' : 'bucket');
    if (data.kind === 'calories' && next > todayISO()) next = todayISO();
    animate(next);
  };
  const key = (event: KeyboardEvent) => {
    if (event.key === 'Escape') { cancel(); return; }
    if (event.key === 'Home' || event.key === 'End') { event.preventDefault(); pick(event.key === 'Home' ? 0 : buckets.length - 1); return; }
    if (!['ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown'].includes(event.key) || data.period === 'Ziel' || frame) return;
    event.preventDefault(); selected = -1; select(null);
    let next = shiftPeriod(data.period, data.anchor, ['ArrowLeft', 'PageUp'].includes(event.key) ? -1 : 1, event.key.startsWith('Page') ? 'period' : 'bucket');
    if (data.kind === 'calories' && next > todayISO()) next = todayISO();
    animate(next);
  };
  canvas.addEventListener('pointerdown', down); canvas.addEventListener('pointermove', move); canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', cancel); canvas.addEventListener('lostpointercapture', cancelLost); canvas.addEventListener('keydown', key);
  function cancelLost() { if (gesture) cancel(); }
  const observer = new ResizeObserver(draw); observer.observe(canvas); media.addEventListener('change', draw); draw();
  return () => { clearTimeout(completion); cancelAnimationFrame(frame); clearTimeout(hold); observer.disconnect(); media.removeEventListener('change', draw); canvas.removeEventListener('pointerdown', down); canvas.removeEventListener('pointermove', move); canvas.removeEventListener('pointerup', up); canvas.removeEventListener('pointercancel', cancel); canvas.removeEventListener('lostpointercapture', cancelLost); canvas.removeEventListener('keydown', key); };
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
