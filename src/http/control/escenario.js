import { Router } from 'express';
import * as simulation from '../../application/simulation.js';
import { runSeed } from '../../application/seeding.js';
import { limitOf } from './views.js';

// Estado general, reloj, banderas, siembra y consultas de rastro.
export const escenario = Router();

escenario.get('/estado', async (_req, res) => res.json({ ok: true, ...(await simulation.estado()) }));

escenario.post('/reset', async (req, res) => {
  await simulation.resetScenario({ ...req.query, ...req.body });
  res.json({ ok: true });
});

escenario.post('/sembrar', async (req, res) => res.json({ ok: true, ...(await runSeed(req.body ?? {})) }));

escenario.post('/reloj', async (req, res) => res.json({ ok: true, ...(await simulation.controlClock(req.body ?? {})) }));
escenario.post('/config', async (req, res) => res.json({ ok: true, config: await simulation.configure(req.body) }));
escenario.post('/pausa', async (_req, res) => res.json({ ok: true, config: await simulation.setPaused(true) }));
escenario.post('/reanudar', async (_req, res) => res.json({ ok: true, config: await simulation.setPaused(false) }));

escenario.get('/bitacora', async (req, res) => {
  const peticiones = await simulation.bitacora({ action: req.query.accion || undefined, limit: limitOf(req.query.limit) });
  res.json({ ok: true, count: peticiones.length, peticiones });
});

escenario.get('/esperado', async (req, res) => {
  const esperado = await simulation.esperado({ contract: req.query.contrato, caso: req.query.caso, limit: limitOf(req.query.limit) });
  res.json({ ok: true, count: esperado.length, esperado });
});

escenario.get('/eventos', async (req, res) => {
  const eventos = await simulation.eventos({ servicio: req.query.servicio, desde: req.query.desde, limit: limitOf(req.query.limit) });
  res.json({ ok: true, count: eventos.length, eventos });
});
