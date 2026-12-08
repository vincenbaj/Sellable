export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Parse API strings like "1234.5" into numbers; returns null for missing / invalid values. */
export function toNum(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

export function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

/** Minimal concurrency limiter (like p-limit). */
export function pLimit(concurrency) {
  let active = 0;
  const queue = [];
  const next = () => {
    if (active >= concurrency || queue.length === 0) return;
    active++;
    const { fn, resolve, reject } = queue.shift();
    Promise.resolve()
      .then(fn)
      .then(resolve, reject)
      .finally(() => {
        active--;
        next();
      });
  };
  return (fn) =>
    new Promise((resolve, reject) => {
      queue.push({ fn, resolve, reject });
      next();
    });
}

export const shortAddr = (a) => (a ? `${a.slice(0, 4)}…${a.slice(-4)}` : '');

export const isSolanaAddress = (s) => typeof s === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);

/** Decimals that keep ~4 significant digits for small numbers. */
function smallDecimals(a) {
  return Math.min(12, Math.max(2, -Math.floor(Math.log10(a)) + 3));
}

export function fmtUsd(v) {
  if (v == null || !Number.isFinite(v)) return 'n/a';
  if (v === 0) return '$0';
  const sign = v < 0 ? '-' : '';
  const a = Math.abs(v);
  if (a >= 1e9) return `${sign}$${(a / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${sign}$${(a / 1e6).toFixed(2)}M`;
  if (a >= 1000) return `${sign}$${Math.round(a).toLocaleString('en-US')}`;
  if (a >= 1) return `${sign}$${a.toFixed(2)}`;
  return `${sign}$${a.toFixed(smallDecimals(a))}`;
}

export function fmtPct(v, digits = 1) {
  if (v == null || !Number.isFinite(v)) return 'n/a';
  return `${v.toFixed(digits)}%`;
}

// Share of a position: whole percents, except below 1% where rounding to "0%" would hide the real figure.
export function fmtSharePct(v) {
  if (v == null || !Number.isFinite(v)) return 'n/a';
  if (v > 0 && v < 1) return `${Number(v.toPrecision(2))}%`;
  return `${v.toFixed(0)}%`;
}

export function fmtAmount(v) {
  if (v == null || !Number.isFinite(v)) return 'n/a';
  const a = Math.abs(v);
  if (a >= 1000) return Math.round(v).toLocaleString('en-US');
  if (a >= 1) return v.toFixed(2);
  if (a === 0) return '0';
  return v.toFixed(smallDecimals(a));
}

export function fmtDays(v) {
  if (v == null || !Number.isFinite(v)) return 'n/a';
  const hours = v * 24;
  if (hours < 1) return 'under 1 hour';
  if (v < 1) return `${hours.toFixed(1)} hours`;
  if (v < 10) return `${v.toFixed(1)} days`;
  if (v < 365) return `${Math.round(v)} days`;
  return `${(v / 365).toFixed(1)} years`;
}

export function pctDrop(before, after) {
  if (!(before > 0) || after == null) return 0;
  return ((before - after) / before) * 100;
}

export function daysSince(iso, now = Date.now()) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  return (now - t) / 86_400_000;
}
