import { Router } from 'express';
import * as networks from '../../application/networks.js';
import { onChange } from '../../infrastructure/events.js';

// Pools de IP, interfaces y el flujo SSE de avisos para el panel.
export const redes = Router();

redes.get('/redes', async (_req, res) => res.json({ ok: true, redes: await networks.pools() }));
redes.get('/interfaces', async (_req, res) => res.json({ ok: true, interfaces: await networks.interfaces() }));

/** Flujo SSE: avisa "algo cambio" (peticiones del ERP y cambios de control); el panel vuelve a leer lo que muestra. */
redes.get('/stream', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  res.write('retry: 3000\nevent: hola\ndata: {}\n\n');
  const off = onChange((e) => res.write(`event: cambio\ndata: ${JSON.stringify(e)}\n\n`));
  const beat = setInterval(() => res.write(': latido\n\n'), 20000);
  req.on('close', () => { off(); clearInterval(beat); });
});
