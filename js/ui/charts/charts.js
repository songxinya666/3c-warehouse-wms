/**
 * charts.js — 自研 canvas 小图表（line / bar / donut），支持高 DPI
 * 零依赖，离线可用
 */

const DPR = () => Math.min(window.devicePixelRatio || 1, 2);

const CSS = typeof getComputedStyle === 'function'
  ? getComputedStyle(document.documentElement)
  : { getPropertyValue: () => '' };

const token = (name, fallback) => (CSS.getPropertyValue(name) || '').trim() || fallback;

const COLORS = {
  text: token('--c-text-2', '#5b6779') || '#5b6779',
  text3: token('--c-text-3', '#98a2b3') || '#98a2b3',
  border: token('--c-border', '#e3e8ef') || '#e3e8ef',
  primary: token('--c-primary', '#1f3a5f') || '#1f3a5f',
  success: token('--c-success', '#15803d') || '#15803d',
  warn: token('--c-warn', '#b47100') || '#b47100',
  danger: token('--c-danger', '#c8342b') || '#c8342b',
  freeze: token('--c-freeze', '#6b46c1') || '#6b46c1',
};

export const PALETTE = ['#2a5d8f', '#2e7d43', '#a86500', '#6b46c1', '#c0392f', '#0e7490', '#8a6d1d', '#6d4aa8'];

function setup(canvas, height) {
  const dpr = DPR();
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(rect.width || canvas.parentElement?.clientWidth || 400, 120);
  const h = height || Math.max(rect.height || canvas.parentElement?.clientHeight || 200, 100);
  canvas.width = Math.floor(w * dpr);
  canvas.height = Math.floor(h * dpr);
  canvas.style.width = w + 'px';
  canvas.style.height = h + 'px';
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h };
}

function niceMax(v) {
  if (v <= 0) return 10;
  const exp = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / exp;
  const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
  return step * exp;
}

function drawAxis(ctx, pad, w, h, labels, yMax, yFmt) {
  const plotW = w - pad.l - pad.r;
  const plotH = h - pad.t - pad.b;
  ctx.font = '10px system-ui, sans-serif';
  ctx.textBaseline = 'middle';
  const lines = 4;
  for (let i = 0; i <= lines; i += 1) {
    const y = pad.t + (plotH * i) / lines;
    ctx.beginPath();
    ctx.strokeStyle = i === lines ? COLORS.border : '#eef1f5';
    ctx.lineWidth = 1;
    ctx.moveTo(pad.l, y + .5);
    ctx.lineTo(pad.l + plotW, y + .5);
    ctx.stroke();
    const val = yMax * (1 - i / lines);
    ctx.fillStyle = COLORS.text3;
    ctx.textAlign = 'right';
    ctx.fillText(yFmt ? yFmt(val) : Math.round(val), pad.l - 6, y);
  }
  if (labels && labels.length) {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = COLORS.text3;
    const step = Math.ceil(labels.length / 8);
    labels.forEach((lb, i) => {
      if (i % step !== 0 && i !== labels.length - 1) return;
      const x = pad.l + (plotW * (labels.length === 1 ? 0.5 : i / (labels.length - 1)));
      ctx.fillText(lb, x, pad.t + plotH + 6);
    });
  }
  return { plotW, plotH };
}

/** 折线图 */
export function lineChart(canvas, { labels = [], series = [], height = 200, yFmt = null } = {}) {
  const { ctx, w, h } = setup(canvas, height);
  const pad = { l: 40, r: 10, t: 10, b: 22 };
  const allVals = series.flatMap(s => s.data.map(v => Number(v) || 0));
  const yMax = niceMax(Math.max(...allVals, 0) * 1.15 || 10);
  const { plotW, plotH } = drawAxis(ctx, pad, w, h, labels, yMax, yFmt);

  series.forEach(s => {
    const pts = s.data.map((v, i) => [
      pad.l + (labels.length <= 1 ? plotW / 2 : (plotW * i) / (labels.length - 1)),
      pad.t + plotH * (1 - (Number(v) || 0) / yMax),
    ]);
    // 面积
    if (s.area !== false) {
      const grad = ctx.createLinearGradient(0, pad.t, 0, pad.t + plotH);
      grad.addColorStop(0, hexA(s.color || COLORS.primary, .18));
      grad.addColorStop(1, hexA(s.color || COLORS.primary, 0));
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pad.t + plotH);
      pts.forEach(([x, y]) => ctx.lineTo(x, y));
      ctx.lineTo(pts[pts.length - 1][0], pad.t + plotH);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();
    }
    ctx.beginPath();
    ctx.strokeStyle = s.color || COLORS.primary;
    ctx.lineWidth = 1.8;
    ctx.lineJoin = 'round';
    pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.stroke();
    ctx.fillStyle = s.color || COLORS.primary;
    pts.forEach(([x, y]) => {
      ctx.beginPath();
      ctx.arc(x, y, 2.2, 0, Math.PI * 2);
      ctx.fill();
    });
  });
  return { yMax };
}

/** 柱状图（支持两组对比） */
export function barChart(canvas, { labels = [], series = [], height = 200, yFmt = null } = {}) {
  const { ctx, w, h } = setup(canvas, height);
  const pad = { l: 40, r: 10, t: 10, b: 22 };
  const allVals = series.flatMap(s => s.data.map(v => Number(v) || 0));
  const yMax = niceMax(Math.max(...allVals, 0) * 1.15 || 10);
  const { plotW, plotH } = drawAxis(ctx, pad, w, h, labels, yMax, yFmt);

  const groupW = plotW / Math.max(labels.length, 1);
  const barW = Math.min(groupW / (series.length + 0.8), 26);

  labels.forEach((lb, i) => {
    const gx = pad.l + groupW * i + groupW / 2;
    series.forEach((s, si) => {
      const v = Number(s.data[i]) || 0;
      const bh = (v / yMax) * plotH;
      const x = gx - (series.length * barW) / 2 + si * barW;
      const y = pad.t + plotH - bh;
      ctx.fillStyle = s.color || PALETTE[si % PALETTE.length];
      roundRect(ctx, x + 1, y, barW - 2, Math.max(bh, v > 0 ? 1.5 : 0), 2);
      ctx.fill();
    });
  });
  return { yMax };
}

/** 环形图 */
export function donutChart(canvas, { items = [], height = 180, centerLabel = '', centerValue = '' } = {}) {
  const { ctx, w, h } = setup(canvas, height);
  const cx = w / 2;
  const cy = h / 2;
  const r = Math.min(w, h) / 2 - 6;
  const inner = r * 0.62;
  const total = items.reduce((a, x) => a + (Number(x.value) || 0), 0);

  if (!total) {
    ctx.beginPath();
    ctx.arc(cx, cy, (r + inner) / 2, 0, Math.PI * 2);
    ctx.strokeStyle = '#eef1f5';
    ctx.lineWidth = r - inner;
    ctx.stroke();
  } else {
    let start = -Math.PI / 2;
    items.forEach((it, i) => {
      const v = Number(it.value) || 0;
      if (!v) return;
      const ang = (v / total) * Math.PI * 2;
      ctx.beginPath();
      ctx.arc(cx, cy, (r + inner) / 2, start, start + ang);
      ctx.strokeStyle = it.color || PALETTE[i % PALETTE.length];
      ctx.lineWidth = r - inner;
      ctx.stroke();
      start += ang;
    });
  }

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  if (centerValue !== '') {
    ctx.fillStyle = COLORS.text;
    ctx.font = '600 18px system-ui, sans-serif';
    ctx.fillText(String(centerValue), cx, cy - 6);
  }
  if (centerLabel) {
    ctx.fillStyle = COLORS.text3;
    ctx.font = '10px system-ui, sans-serif';
    ctx.fillText(centerLabel, cx, cy + 12);
  }
  return { total };
}

/** 水平进度环（PDA 用） */
export function ring(canvas, { pct = 0, height = 60, label = '' } = {}) {
  const { ctx, w, h } = setup(canvas, height);
  const cx = w / 2;
  const cy = h / 2;
  const r = Math.min(w, h) / 2 - 5;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.strokeStyle = '#eef1f5';
  ctx.lineWidth = 6;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, pct));
  ctx.strokeStyle = COLORS.primary;
  ctx.lineWidth = 6;
  ctx.lineCap = 'round';
  ctx.stroke();
  if (label) {
    ctx.fillStyle = COLORS.text;
    ctx.font = '600 12px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, cx, cy);
  }
}

/* ============================ 工具 ============================ */

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function hexA(hex, alpha) {
  const h = hex.replace('#', '');
  const n = h.length === 3 ? h.split('').map(c => c + c).join('') : h;
  const r = parseInt(n.slice(0, 2), 16);
  const g = parseInt(n.slice(2, 4), 16);
  const b = parseInt(n.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}

export { COLORS, hexA, roundRect };
