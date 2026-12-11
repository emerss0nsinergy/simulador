import { Router } from 'express';
import * as store from './store.js';
import * as clock from './clock.js';
import { readerRoutes } from './readers.js';

export const rest = Router();
rest.use(readerRoutes);

/** [VIVO] `GET /olts` es REST puro, sin `?action=`. */
rest.get('/olts', async (_req, res) => {
  const [rows, plans] = await Promise.all([store.listOlts(), store.listPlans()]);
  const stamp = (d) => clock.stamp(d);
  const olts = rows.map((o) => ({
    name: o.name,
    vendor: o.vendor,
    product: o.product,
    protocol: o.protocol,
    host: o.host,
    svlan: o.svlan,
    iptv_vlan: o.iptv_vlan,
    comment: o.comment,
    added: stamp(o.added),
    updated: stamp(o.updated),
    has_pass: o.has_pass,
    readonly: o.readonly,
    operator: o.operator,
    ...o.extra,
  }));
  res.json({ ok: true, code: 200, count: olts.length, olts, plans: plans.length });
});

/** [VIVO] Una ruta inexistente responde 200 con el resumen de uso, no 404; el adaptador del ERP lo convierte en 502. */
export function usageSummary(req, res) {
  res.status(200).json({
    api: 'DTVSOL Router API (simulator)',
    simulated: true,
    note: `La ruta ${req.method} ${req.path} no esta implementada en el simulador.`,
  });
}
