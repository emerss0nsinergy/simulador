import { createHash } from 'node:crypto';

// Trafico simulado para las graficas. Determinista por semilla y hora: la misma grafica da lo mismo si se pide dos veces.

/** Duracion de la ventana de cada periodo, en segundos. [DOC] hour|day|week|month|year; quarter y 2years solo OLT. */
export const PERIODS = { hour: 3600, day: 86400, week: 604800, month: 2592000, year: 31536000, quarter: 7776000, '2years': 63072000 };

/** Segundos sin muestras tras crear el servicio: el BNG responde 404 hasta que el colector tenga datos. */
export const MIN_SAMPLE_AGE_S = 300;

const unit = (text) => parseInt(createHash('sha1').update(text).digest('hex').slice(0, 6), 16) / 0xffffff;

/** Curva diaria con pico por la noche (hora de Colombia, UTC-5). */
const diurnal = (ms) => {
  const hour = (((ms / 3600000 - 5) % 24) + 24) % 24;
  return Math.min(1, Math.max(0.12, 0.55 + 0.45 * Math.sin(((hour - 14) / 24) * 2 * Math.PI)));
};

/**
 * Serie de `points` muestras que terminan en `at`. `rx` baja y `tx` sube (en Mbps). `createdAt` deja sin datos
 * (null) lo anterior a la creacion; `online=false` deja en cero el ultimo tramo.
 */
export function seriesFor(seed, { period, at, createdAt = null, online = true, points = 150, peak = null }) {
  const span = (PERIODS[period] ?? PERIODS.day) * 1000;
  const end = new Date(at).getTime();
  const base = peak ?? 8 + unit(`peak|${seed}`) * 52;
  const rx = [];
  const tx = [];
  for (let i = 0; i < points; i++) {
    const t = end - span + (span * (i + 1)) / points;
    if (createdAt && t < new Date(createdAt).getTime()) { rx.push(null); tx.push(null); continue; }
    const down = online || i < points * 0.9 ? base * diurnal(t) * (0.7 + 0.3 * unit(`${seed}|${Math.floor(t / (span / points))}`)) : 0;
    rx.push(down);
    tx.push(down * 0.2);
  }
  return { rx, tx };
}

/** Suma varias series (grafica de una interfaz o de un puerto PON). */
export function sumSeries(list, points) {
  const rx = Array.from({ length: points }, (_, i) => list.reduce((s, x) => s + (x.rx[i] ?? 0), 0));
  const tx = Array.from({ length: points }, (_, i) => list.reduce((s, x) => s + (x.tx[i] ?? 0), 0));
  return { rx, tx };
}
