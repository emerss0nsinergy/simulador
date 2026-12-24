import { Router } from 'express';
import { BngError } from '../../domain/errors.js';
import { sendJson } from '../json.js';
import { actions, NOT_IMPLEMENTED } from './actions.js';
import { rest, noSuchPath } from './rest.js';
import { UNKNOWN_ACTION_BODY } from './unknownAction.js';
import { faultInjection } from '../middleware.js';

// API que imita al BNG: `GET /api?action=...` mas las rutas REST. Los fallos inyectables se aplican a todo lo de aqui.

export const bng = Router();
bng.use(faultInjection);

bng.get('/api', async (req, res) => {
  const raw = req.query.action;
  const action = String((Array.isArray(raw) ? raw[0] : raw) ?? '').trim();
  if (!action) return noSuchPath();
  if (actions[action]) {
    const body = await actions[action](req.query);
    // `code` del cuerpo es el HTTP del BNG: 201 en un alta nueva, 200 en lo demas.
    return sendJson(res, body?.code >= 200 && body.code < 300 ? body.code : 200, body);
  }
  if (NOT_IMPLEMENTED.has(action)) throw new BngError(501, `Action '${action}' is not implemented by the simulator`);
  throw new BngError(400, UNKNOWN_ACTION_BODY.error, { actions: UNKNOWN_ACTION_BODY.actions }, 'bare');
});

bng.use(rest);
bng.use(() => noSuchPath());
