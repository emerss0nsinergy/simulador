import { pool } from '../db.js';

// Rastros del simulador: historial de cambios por servicio, bitacora de peticiones del ERP y siembras.

const RETAIN_LOG_ROWS = 50000;
let logged = 0;

export async function addEvent(c, serviceId, action, origen, antes, despues) {
  await c.query(
    'INSERT INTO service_events (service_id, action, origen, antes, despues) VALUES ($1,$2,$3,$4,$5)',
    [serviceId, action, origen, antes ? JSON.stringify(antes) : null, despues ? JSON.stringify(despues) : null],
  );
}

export async function listEvents({ serviceId, since, limit }) {
  const params = [];
  const where = [];
  if (serviceId) { params.push(serviceId); where.push(`service_id = $${params.length}`); }
  if (since) { params.push(since); where.push(`at >= $${params.length}`); }
  params.push(limit);
  const { rows } = await pool.query(
    `SELECT * FROM service_events ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT $${params.length}`,
    params,
  );
  return rows;
}

/** Guarda una peticion y, cada 500, recorta la bitacora a las ultimas `RETAIN_LOG_ROWS`. */
export async function logRequest({ method, path, action, params, status, ms }) {
  await pool.query('INSERT INTO request_log (method, path, action, params, status, ms) VALUES ($1,$2,$3,$4,$5,$6)', [
    method, path, action, JSON.stringify(params), status, ms,
  ]);
  if (++logged % 500 === 0) {
    await pool.query('DELETE FROM request_log WHERE id < (SELECT MAX(id) FROM request_log) - $1', [RETAIN_LOG_ROWS]);
  }
}

export async function listRequests({ action, limit }) {
  const { rows } = await pool.query(
    `SELECT id, at, method, path, action, params, status, ms FROM request_log
      ${action ? 'WHERE action = $2' : ''} ORDER BY id DESC LIMIT $1`,
    action ? [limit, action] : [limit],
  );
  return rows;
}

export const countRequests = () => pool.query('SELECT count(*)::int AS n FROM request_log').then((r) => r.rows[0].n);

// ── Siembras ──────────────────────────────────────────────────────────────

export const latestSeedRun = () => pool.query('SELECT * FROM seed_runs ORDER BY id DESC LIMIT 1').then((r) => r.rows[0] ?? null);

export const insertSeedRun = (c, { origen, perfil, semilla, huella, resumen }) =>
  c.query('INSERT INTO seed_runs (origen, perfil, semilla, huella, conteos) VALUES ($1,$2,$3,$4,$5)', [
    origen, perfil, semilla, huella, JSON.stringify(resumen),
  ]);

export async function listExpected({ contract, caso, limit }) {
  const where = [];
  const params = [];
  if (contract) { params.push(contract); where.push(`contrato_numero = $${params.length}`); }
  if (caso) { params.push(caso); where.push(`caso = $${params.length}`); }
  params.push(limit);
  const { rows } = await pool.query(
    `SELECT * FROM seed_cases ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY contrato_numero LIMIT $${params.length}`,
    params,
  );
  return rows;
}

export const countSeedCases = () =>
  pool.query('SELECT caso, count(*)::int AS n FROM seed_cases GROUP BY caso ORDER BY caso').then((r) => r.rows);
