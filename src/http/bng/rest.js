import { Router } from 'express';
import { BngError } from '../../domain/errors.js';
import * as catalog from '../../application/catalog.js';
import * as monitoring from '../../application/monitoring.js';
import * as graphs from '../../application/graphs.js';
import { sendJson } from '../json.js';
import { str } from './params.js';
import * as present from './presenters.js';

// Rutas REST del BNG que no usan `?action=`: /olts, /health y las graficas.

export const rest = Router();

const png = (res, buffer) => res.set('Cache-Control', 'no-store').type('image/png').send(buffer);
const period = (q) => str(q.period) || 'day';

/** [VIVO] `GET /olts` es REST puro, sin `?action=`. */
rest.get('/olts', async (_req, res) => {
  const [rows, plans] = await Promise.all([catalog.listOlts(), catalog.listPlans()]);
  sendJson(res, 200, present.olts(rows, plans.length));
});

rest.get('/health', async (req, res) => {
  const area = str(req.query.area);
  present.checkArea(area);
  sendJson(res, 200, present.health(await monitoring.healthSnapshot(), area));
});

// `oltport` va antes que `:target` para no confundirse con un nombre de interfaz.
rest.get('/graph/oltport', async (req, res) => png(res, await graphs.portGraph({ olt: str(req.query.olt), port: str(req.query.port), period: period(req.query) })));
rest.get('/graph/:target', async (req, res) => png(res, await graphs.targetGraph(req.params.target, { period: period(req.query) })));
rest.get('/services/:id/graph', async (req, res) =>
  png(res, await graphs.serviceGraph(req.params.id, { period: period(req.query), source: str(req.query.source) || 'router' })),
);

/** [VIVO] Una ruta inexistente (o `/api` sin accion) responde 404 con este texto. */
export function noSuchPath() {
  throw new BngError(404, 'no such API path (GET / lists them)');
}
