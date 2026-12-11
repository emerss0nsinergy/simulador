import { pool } from '../infrastructure/db.js';
import * as services from '../infrastructure/repositories/services.js';
import * as history from '../infrastructure/repositories/history.js';
import { notify } from '../infrastructure/events.js';

// Cambios que el BNG hace solo con el paso del tiempo: suspender lo vencido y devolver las ONT reiniciadas.

export async function sweep(c = pool) {
  const expired = await services.sweepExpired(c);
  for (const id of expired) await history.addEvent(c, id, 'expires-suspend', 'reloj', { state: 'active' }, { state: 'suspended' });
  const rebooted = await services.sweepReboots(c);
  for (const id of rebooted) await history.addEvent(c, id, 'ont-reboot-end', 'reloj', { online: false }, { online: true });
  return { expired: expired.length, rebooted: rebooted.length };
}

/** Barrido periodico: sin el, un vencimiento o un reinicio solo se notaria cuando alguien consulta. */
export function startScheduler(everyMs = 5000) {
  const timer = setInterval(async () => {
    try {
      const r = await sweep();
      if (r.expired || r.rebooted) notify('reloj', { mutante: true });
    } catch {
      /* la base puede estar reiniciando: el siguiente ciclo reintenta */
    }
  }, everyMs);
  timer.unref();
  return timer;
}
