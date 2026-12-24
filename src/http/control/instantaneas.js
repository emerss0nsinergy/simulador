import { Router } from 'express';
import * as snapshots from '../../application/snapshots.js';

// Instantaneas del estado del simulador (solo existen aqui, no en el BNG real).
export const instantaneas = Router();

const flag = (v) => v === true || ['1', 'true', 'yes'].includes(String(v ?? '').toLowerCase());

instantaneas.get('/instantaneas', async (_req, res) => res.json({ ok: true, instantaneas: await snapshots.list() }));

instantaneas.post('/instantaneas', async (req, res) => {
  const b = req.body ?? {};
  const instantanea = await snapshots.save({ nombre: b.nombre, etiqueta: b.etiqueta, reemplazar: flag(b.reemplazar), incluirBitacora: flag(b.incluir_bitacora) });
  res.status(201).json({ ok: true, instantanea });
});

instantaneas.post('/instantaneas/:nombre/restaurar', async (req, res) => res.json({ ok: true, restaurada: await snapshots.restore(req.params.nombre) }));

instantaneas.delete('/instantaneas/:nombre', async (req, res) => {
  await snapshots.remove(req.params.nombre);
  res.json({ ok: true });
});
