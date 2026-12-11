import { Router } from 'express';
import { BngError } from '../../domain/errors.js';
import { actions, NOT_IMPLEMENTED } from './actions.js';
import { rest, usageSummary } from './rest.js';
import { faultInjection } from '../middleware.js';

// API que imita al BNG: `GET /api?action=...` mas las rutas REST. Los fallos inyectables se aplican a todo lo de aqui.

export const bng = Router();
bng.use(faultInjection);

bng.get('/api', async (req, res) => {
  const raw = req.query.action;
  const action = String((Array.isArray(raw) ? raw[0] : raw) ?? '').trim();
  if (!action) return usageSummary(req, res);
  if (actions[action]) return res.json(await actions[action](req.query));
  if (NOT_IMPLEMENTED.has(action)) throw new BngError(501, `Action '${action}' is not implemented by the simulator`);
  throw new BngError(400, `Unknown action '${action}'`);
});

bng.use(rest);
bng.use(usageSummary);
