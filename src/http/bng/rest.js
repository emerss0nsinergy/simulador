import { Router } from 'express';
import { BngError } from '../../domain/errors.js';
import * as catalog from '../../application/catalog.js';
import * as monitoring from '../../application/monitoring.js';
import * as graphs from '../../application/graphs.js';
import { str } from './params.js';
import * as present from './presenters.js';

// Rutas REST del BNG que no usan `?action=`: /olts, /health y las graficas.

export const rest = Router();

const png = (res, buffer) => res.set('Cache-Control', 'no-store').type('image/png').send(buffer);
const period = (q) => str(q.period) || 'day';

/** [VIVO] `GET /olts` es REST puro, sin `?action=`. */
rest.get('/olts', async (_req, res) => {
  const [rows, plans] = await Promise.all([catalog.listOlts(), catalog.listPlans()]);
  res.json(present.olts(rows, plans.length));
});

rest.get('/health', async (req, res) => {
  const area = str(req.query.area);
  if (area && !present.HEALTH_AREAS.includes(area)) throw new BngError(400, `Unknown area '${area}'`);
  res.json(present.health(await monitoring.healthSnapshot(), area));
});

// `oltport` va antes que `:target` para no confundirse con un nombre de interfaz.
rest.get('/graph/oltport', async (req, res) => png(res, await graphs.portGraph({ olt: str(req.query.olt), port: str(req.query.port), period: period(req.query) })));
rest.get('/graph/:target', async (req, res) => png(res, await graphs.targetGraph(req.params.target, { period: period(req.query) })));
rest.get('/services/:id/graph', async (req, res) =>
  png(res, await graphs.serviceGraph(req.params.id, { period: period(req.query), source: str(req.query.source) || 'router' })),
);

/** [VIVO] Una ruta inexistente responde 200 con el resumen de uso, no 404; el adaptador del ERP lo convierte en 502. */
export function usageSummary(req, res) {
  res.status(200).json({
    api: 'DTVSOL Router API (simulator)',
    simulated: true,
    note: `La ruta ${req.method} ${req.path} no esta implementada en el simulador.`,
  });
}
