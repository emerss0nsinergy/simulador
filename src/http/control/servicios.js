import { Router } from 'express';
import { canonicalGponSn } from '../../domain/sn.js';
import { createManualService, deleteManualService, patchManualService, searchServices } from '../../application/manualServices.js';
import { controlView, limitOf } from './views.js';

export const servicios = Router();

servicios.get('/servicios', async (req, res) => {
  const filter = {
    olt: req.query.olt || undefined, state: req.query.estado || undefined, contract: req.query.contrato || undefined,
    q: req.query.q || undefined, sn: req.query.sn ? canonicalGponSn(req.query.sn) : undefined,
  };
  const limit = limitOf(req.query.limit);
  const offset = Math.max(Number.parseInt(req.query.offset ?? '', 10) || 0, 0);
  const { rows, total } = await searchServices(filter, { limit, offset });
  res.json({ ok: true, total, count: rows.length, offset, services: rows.map(controlView) });
});

servicios.post('/servicios', async (req, res) => {
  res.status(201).json({ ok: true, service: controlView(await createManualService(req.body ?? {})) });
});

servicios.delete('/servicios/:id', async (req, res) => {
  res.json({ ok: true, deleted: await deleteManualService(req.params.id) });
});

/** Cambia un servicio por fuera del ERP (para provocar deriva o degradar la senal optica). */
servicios.post('/servicio/:id', async (req, res) => {
  res.json({ ok: true, service: controlView(await patchManualService(req.params.id, req.body ?? {})) });
});
