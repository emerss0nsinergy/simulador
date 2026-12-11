import { Router } from 'express';
import * as clock from '../../domain/clock.js';
import * as catalog from '../../application/catalog.js';

// OLT, planes y ONT sin registrar.
export const catalogo = Router();

catalogo.get('/olts', async (_req, res) => res.json({ ok: true, olts: await catalog.oltsWithUsage() }));
catalogo.post('/olts', async (req, res) => res.status(201).json({ ok: true, olt: await catalog.createOlt(req.body) }));
catalogo.patch('/olts/:name', async (req, res) => res.json({ ok: true, olt: await catalog.editOlt(req.params.name, req.body) }));
catalogo.delete('/olts/:name', async (req, res) => {
  await catalog.removeOlt(req.params.name);
  res.json({ ok: true });
});

catalogo.get('/planes', async (_req, res) => res.json({ ok: true, planes: await catalog.plansWithUsage() }));
catalogo.post('/planes', async (req, res) => {
  const input = { name: String(req.body?.name ?? '').trim(), down: Number(req.body?.down_mbps), up: Number(req.body?.up_mbps), comment: req.body?.comment ? String(req.body.comment) : null };
  catalog.checkPlanInput(input);
  res.status(201).json({ ok: true, plan: await catalog.addPlan(input) });
});
catalogo.delete('/planes/:name', async (req, res) => {
  await catalog.removePlan(req.params.name);
  res.json({ ok: true });
});

catalogo.get('/ont', async (req, res) => {
  const rows = await catalog.listUnregistered(req.query.olt || undefined);
  res.json({ ok: true, count: rows.length, onts: rows.map((r) => ({ ...r, seen_at: clock.stamp(r.seen_at) })) });
});
catalogo.post('/ont', async (req, res) => res.json({ ok: true, sn: await catalog.addUnregistered(req.body ?? {}) }));
catalogo.delete('/ont/:olt/:sn', async (req, res) => {
  await catalog.removeUnregistered(req.params.olt, req.params.sn);
  res.json({ ok: true });
});
