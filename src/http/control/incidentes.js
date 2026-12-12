import { Router } from 'express';
import * as faults from '../../application/faults.js';
import * as scenarios from '../../application/scenarios.js';

// Fallos del BNG (reglas) e incidentes de red (caidas de PON, OLT y ONT).
export const incidentes = Router();

incidentes.get('/fallas', async (_req, res) => res.json({ ok: true, fallas: await faults.listFaults() }));
incidentes.post('/fallas', async (req, res) => res.status(201).json({ ok: true, falla: await faults.createFault(req.body) }));
incidentes.patch('/fallas/:id', async (req, res) => {
  res.json({ ok: true, falla: await faults.toggleFault(Number(req.params.id), req.body?.enabled !== false) });
});
incidentes.delete('/fallas/:id', async (req, res) => {
  await faults.removeFault(Number(req.params.id));
  res.json({ ok: true });
});

incidentes.get('/incidentes', async (_req, res) => res.json({ ok: true, ...(await scenarios.summary()) }));
incidentes.post('/incidentes/pon-caido', async (req, res) => res.json({ ok: true, ...(await scenarios.ponDown(req.body ?? {})) }));
incidentes.post('/incidentes/olt-caida', async (req, res) => res.json({ ok: true, ...(await scenarios.oltDown(req.body ?? {})) }));
incidentes.post('/incidentes/onts-sin-enlace', async (req, res) => {
  const { count, olt } = req.body ?? {};
  res.json({ ok: true, ...(await scenarios.ontsOffline({ count: Number(count), olt: olt || null })) });
});
incidentes.post('/incidentes/ont-sin-servicio', async (req, res) => res.json({ ok: true, ...(await scenarios.ontDown(req.body ?? {})) }));
incidentes.post('/incidentes/restaurar', async (req, res) => {
  res.json({ ok: true, ...(await scenarios.restore({ olt: req.body?.olt || null, pon: req.body?.pon || null, id: req.body?.id || null })) });
});
