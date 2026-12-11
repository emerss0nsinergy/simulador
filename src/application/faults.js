import * as repo from '../infrastructure/repositories/faults.js';
import * as olts from '../infrastructure/repositories/olts.js';
import { notify } from '../infrastructure/events.js';
import { BngError, DropConnection } from '../domain/errors.js';

// Fallos inyectables: el ERP pide una accion y el simulador responde un error, tarda o corta la conexion.

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const KINDS = new Set(['error', 'delay', 'drop']);

/**
 * Aplica las reglas que correspondan a `action`. Sin `olt` solo mira las globales (se llama al entrar la peticion);
 * con `olt` solo las de esa OLT (se llama al abrir la sesion en la OLT).
 */
export async function applyFaults({ action, olt = null }) {
  for (const rule of await repo.matchingFaults(action, olt)) {
    if (rule.probability < 100 && Math.random() * 100 >= rule.probability) continue;
    await repo.registerHit(rule.id);
    notify('falla', { mutante: true, accion: action });
    if (rule.delay_ms > 0) await sleep(rule.delay_ms);
    if (rule.kind === 'drop') throw new DropConnection();
    if (rule.kind === 'error') {
      const code = rule.code ?? 502;
      throw new BngError(code, rule.message || `Injected fault (${code})`);
    }
  }
}

export const listFaults = () => repo.listFaults();

const intIn = (value, min, max, label, fallback = null) => {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new BngError(400, `'${label}' debe ser un entero entre ${min} y ${max}`);
  return n;
};

export async function createFault(body = {}) {
  const action = String(body.action ?? '*').trim() || '*';
  if (!/^[\w*-]{1,40}$/.test(action)) throw new BngError(400, "'action' invalida (ej. service-add, health o *)");
  const kind = String(body.kind ?? 'error');
  if (!KINDS.has(kind)) throw new BngError(400, "'kind' debe ser error, delay o drop");
  const olt = String(body.olt ?? '').trim() || null;
  if (olt && !(await olts.getOlt(olt))) throw new BngError(404, `No OLT '${olt}'`);

  const delay_ms = intIn(body.delay_ms, 0, 180000, 'delay_ms', 0);
  if (kind === 'delay' && !delay_ms) throw new BngError(400, "'delay_ms' es obligatorio para kind delay");
  return repo.insertFault({
    action, olt, kind,
    code: kind === 'error' ? intIn(body.code, 400, 599, 'code', 502) : null,
    message: String(body.message ?? '').trim() || null,
    delay_ms,
    probability: intIn(body.probability, 1, 100, 'probability', 100),
    remaining: intIn(body.remaining, 1, 100000, 'remaining'),
  });
}

export async function toggleFault(id, enabled) {
  const row = await repo.setFaultEnabled(id, enabled);
  if (!row) throw new BngError(404, `No existe la regla ${id}`);
  return row;
}

export async function removeFault(id) {
  if (!(await repo.deleteFault(id))) throw new BngError(404, `No existe la regla ${id}`);
}
