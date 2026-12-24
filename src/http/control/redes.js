import { Router } from 'express';
import * as networks from '../../application/networks.js';
import * as poolTools from '../../application/poolTools.js';
import { onChange } from '../../infrastructure/events.js';

// Pools de IP, interfaces y el flujo SSE de avisos para el panel.
export const redes = Router();

redes.get('/redes', async (_req, res) => res.json({ ok: true, redes: await networks.pools() }));
redes.get('/interfaces', async (_req, res) => res.json({ ok: true, interfaces: await networks.interfaces() }));

// Pools agotados y puertos inutilizables, para probar el 507 y el 409 del alta (solo existen en el simulador).
redes.post('/redes/llenar', async (req, res) => res.json({ ok: true, ...(await poolTools.fillPon({ olt: req.body?.olt, pon: req.body?.pon, dejarLibres: req.body?.dejar_libres })) }));
redes.post('/redes/liberar-relleno', async (req, res) => res.json({ ok: true, ...(await poolTools.releaseFill({ olt: req.body?.olt, pon: req.body?.pon })) }));
redes.post('/redes/bloquear', async (req, res) => res.json({ ok: true, ...(await poolTools.setBlocked({ olt: req.body?.olt, pon: req.body?.pon, blocked: req.body?.blocked })) }));

/** Flujo SSE: avisa "algo cambio" (peticiones del ERP y cambios de control); el panel vuelve a leer lo que muestra. */
redes.get('/stream', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  res.write('retry: 3000\nevent: hola\ndata: {}\n\n');
  const off = onChange((e) => res.write(`event: cambio\ndata: ${JSON.stringify(e)}\n\n`));
  const beat = setInterval(() => res.write(': latido\n\n'), 20000);
  req.on('close', () => { off(); clearInterval(beat); });
});
