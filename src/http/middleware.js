import { timingSafeEqual } from 'node:crypto';
import { config } from '../config.js';
import { BngError, DropConnection, errorBody } from '../domain/errors.js';
import { getFlags } from '../infrastructure/repositories/settings.js';
import * as history from '../infrastructure/repositories/history.js';
import { notify } from '../infrastructure/events.js';
import { applyFaults } from '../application/faults.js';
import { serviceView } from './bng/presenters.js';
import { sendJson } from './json.js';

/** Pausa: corta la conexion sin responder (como un BNG caido) salvo para /__sim. */
export function pause(req, res, next) {
  if (getFlags().pausado && !req.path.startsWith('/__sim')) return req.socket.destroy();
  next();
}

/** Acciones del BNG que modifican estado (todas viajan por GET /api). */
const WRITERS = /^(service-(add|set|del|suspend|resume)|plan-(add|del)|vlan-add|add|delete|set-plan|set-expires|suspend|resume|olt-ont-reboot)$/;
const isWriter = (method, action) => method !== 'GET' || WRITERS.test(action ?? '');

/** Bitacora de lo que el ERP pide al simulador (la llave viaja en header, nunca se guarda) y aviso al panel. */
export function requestLog(req, res, next) {
  if (req.path.startsWith('/__sim')) return next();
  const started = Date.now();
  res.on('finish', () => {
    const params = { ...req.query };
    delete params.api_key;
    const action = String(params.action ?? '') || null;
    history
      .logRequest({ method: req.method, path: req.path, action, params, status: res.statusCode, ms: Date.now() - started })
      // Despues de guardar la fila, para que el panel que relee la bitacora ya la vea.
      .then(() => notify('peticion', { accion: action ?? req.path, mutante: isWriter(req.method, action) && res.statusCode < 400 }))
      .catch(() => {});
  });
  next();
}

export function auth(req, res, next) {
  const given = Buffer.from(String(req.get('x-api-key') ?? ''));
  const expected = Buffer.from(config.apiKey);
  if (given.length === expected.length && timingSafeEqual(given, expected)) return next();
  res.status(401).json({ ok: false, code: 401, error: 'Unauthorized' });
}

/** Nombre con el que las reglas de fallo conocen una peticion: la accion, o el nombre de la ruta REST. */
function actionOf(req) {
  const raw = req.query.action;
  const action = String((Array.isArray(raw) ? raw[0] : raw) ?? '').trim();
  if (action) return action;
  if (req.path === '/olts') return 'olts';
  if (req.path === '/health') return 'health';
  if (req.path.startsWith('/graph/')) return 'graph';
  if (/^\/services\/[^/]+\/graph$/.test(req.path)) return 'service-graph';
  return 'api';
}

/** Reglas de fallo globales (sin OLT); las de una OLT se aplican al abrir sesion en ella. */
export async function faultInjection(req, res, next) {
  try {
    await applyFaults({ action: actionOf(req) });
    next();
  } catch (err) {
    next(err);
  }
}

// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, _next) {
  if (err instanceof DropConnection) return req.socket.destroy();
  if (err instanceof BngError) {
    const body = errorBody(err);
    if (body.service) body.service = serviceView(body.service); // el conflicto de service-add trae el servicio existente
    return sendJson(res, err.code, body);
  }
  if (err?.type === 'entity.parse.failed') return sendJson(res, 400, { ok: false, code: 400, error: 'JSON invalido' });
  console.error(err);
  sendJson(res, 500, { ok: false, code: 500, error: `Simulator error: ${err?.message ?? 'unknown'}` });
}
