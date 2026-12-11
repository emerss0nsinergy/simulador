import { BngError } from '../../domain/errors.js';

// Lectura del query string del BNG: cada helper devuelve un valor tipado o lanza 400 con el texto del BNG.

const first = (v) => (Array.isArray(v) ? v[0] : v);

export const str = (v) => {
  const x = first(v);
  return x == null ? '' : String(x).trim();
};

export const need = (q, key) => {
  const v = str(q[key]);
  if (!v) throw new BngError(400, `Missing parameter '${key}'`);
  return v;
};

export const intParam = (q, key) => {
  const s = str(q[key]);
  if (!s) return null;
  const n = Number(s);
  if (!Number.isInteger(n) || n <= 0) throw new BngError(400, `Invalid parameter '${key}'`);
  return n;
};

export const bool = (v) => ['1', 'true', 'yes'].includes(str(v).toLowerCase());

/** Plan por nombre (`plan`) o por velocidades (`down_mbps` + `up_mbps`). */
export const planSpec = (q) => ({ name: str(q.plan), down: intParam(q, 'down_mbps'), up: intParam(q, 'up_mbps') });
