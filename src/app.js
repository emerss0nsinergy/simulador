import { timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { config } from './config.js';
import { pool } from './db.js';
import { actions, NOT_IMPLEMENTED } from './actions.js';
import { control } from './control.js';
import { rest, usageSummary } from './rest.js';
import { BngError, errorBody } from './errors.js';
import { getFlags } from './store.js';

const RETAIN_LOG_ROWS = 50000;
let logged = 0;

/** Pausa: corta la conexion sin responder (como un BNG caido) salvo para /__sim. */
function pause(req, res, next) {
  if (getFlags().pausado && !req.path.startsWith('/__sim')) return req.socket.destroy();
  next();
}

/** Bitacora de lo que el ERP pide al simulador (la llave viaja en header, nunca se guarda). */
function requestLog(req, res, next) {
  if (req.path.startsWith('/__sim')) return next();
  const started = Date.now();
  res.on('finish', () => {
    const params = { ...req.query };
    delete params.api_key;
    pool
      .query('INSERT INTO request_log (method, path, action, params, status, ms) VALUES ($1,$2,$3,$4,$5,$6)', [
        req.method, req.path, String(params.action ?? '') || null, JSON.stringify(params), res.statusCode, Date.now() - started,
      ])
      .then(() => {
        if (++logged % 500 === 0) {
          return pool.query('DELETE FROM request_log WHERE id < (SELECT MAX(id) FROM request_log) - $1', [RETAIN_LOG_ROWS]);
        }
      })
      .catch(() => {});
  });
  next();
}

function auth(req, res, next) {
  const given = Buffer.from(String(req.get('x-api-key') ?? ''));
  const expected = Buffer.from(config.apiKey);
  if (given.length === expected.length && timingSafeEqual(given, expected)) return next();
  res.status(401).json({ ok: false, code: 401, error: 'Unauthorized' });
}

async function api(req, res) {
  const raw = req.query.action;
  const action = String((Array.isArray(raw) ? raw[0] : raw) ?? '').trim();
  if (!action) return usageSummary(req, res);
  if (actions[action]) return res.json(await actions[action](req.query));
  if (NOT_IMPLEMENTED.has(action)) throw new BngError(501, `Action '${action}' is not implemented by the simulator`);
  throw new BngError(400, `Unknown action '${action}'`);
}

// eslint-disable-next-line no-unused-vars
function errorHandler(err, _req, res, _next) {
  if (err instanceof BngError) return res.status(err.code).json(errorBody(err));
  if (err?.type === 'entity.parse.failed') return res.status(400).json({ ok: false, code: 400, error: 'JSON invalido' });
  console.error(err);
  res.status(500).json({ ok: false, code: 500, error: `Simulator error: ${err?.message ?? 'unknown'}` });
}

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  // El panel es estatico y publico (no expone datos); sus llamadas a /__sim si llevan la llave.
  app.use('/panel', express.static(fileURLToPath(new URL('../public', import.meta.url))));
  app.get('/', (_req, res) => res.redirect('/panel/'));
  app.use(pause, requestLog, auth);
  app.use('/__sim', control);
  app.get('/api', api);
  app.use(rest);
  app.use(usageSummary);
  app.use(errorHandler);
  return app;
}
