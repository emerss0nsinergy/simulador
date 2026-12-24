import { createHash } from 'node:crypto';
import { tx } from '../infrastructure/db.js';
import * as services from '../infrastructure/repositories/services.js';
import * as olts from '../infrastructure/repositories/olts.js';
import * as plans from '../infrastructure/repositories/plans.js';
import * as ponRepo from '../infrastructure/repositories/pons.js';
import * as history from '../infrastructure/repositories/history.js';
import { BngError } from '../domain/errors.js';
import { chassisOf, ponProblem } from '../domain/chassis.js';
import { fillPlan } from '../domain/topology.js';
import { createManualService } from './manualServices.js';

// Herramientas para probar pools agotados y puertos inutilizables (no existen en el BNG real).

export const FILL_CASO = 'RELLENO';

/** SN sintetico y estable por posicion: la misma ranura siempre recibe el mismo serial. */
const fillSn = (olt, pon, ontId) => `HWTC${createHash('sha1').update(`${olt}|${pon}|${ontId}`).digest('hex').slice(0, 8).toUpperCase()}`;

/** Ocupa las ranuras libres de un PON con servicios marcados como relleno, dejando `dejarLibres` sin ocupar. */
export async function fillPon({ olt, pon, dejarLibres = 0 }) {
  const oltRow = await olts.getOlt(String(olt ?? ''));
  if (!oltRow) throw new BngError(404, `No existe la OLT '${olt ?? ''}'`);
  const problem = ponProblem(chassisOf(oltRow), String(pon ?? ''));
  if (problem) throw new BngError(400, problem);

  const cheapest = (await plans.listPlans()).sort((a, b) => a.down_mbps - b.down_mbps)[0];
  if (!cheapest) throw new BngError(400, 'No hay planes: cree uno antes de llenar un PON');

  const leave = Number(dejarLibres ?? 0);
  const { taken, size } = await tx(async (c) => {
    const row = await ponRepo.lockPon(c, olt, pon);
    return { taken: await services.ontIdsOf(c, olt, pon), size: row.pool_size };
  });
  if (!Number.isInteger(leave) || leave < 0 || leave > size) throw new BngError(400, `'dejar_libres' debe ser un entero entre 0 y ${size}`);

  const ids = fillPlan(taken, size, leave);
  for (const ontId of ids) {
    await createManualService(
      { sn: fillSn(olt, pon, ontId), olt, pon, ont_id: ontId, plan: cheapest.name, name: `Relleno ${pon} #${ontId}`, comment: 'Relleno del simulador', state: 'active', online: true },
      { caso: FILL_CASO },
    );
  }
  return { creados: ids.length, libres: size - taken.length - ids.length };
}

/** Borra el relleno (de un PON, de una OLT o todo) y deja las ranuras libres. */
export const releaseFill = ({ olt, pon } = {}) =>
  tx(async (c) => {
    const rows = await services.fillRows(c, { caso: FILL_CASO, olt, pon });
    for (const row of rows) {
      await services.deleteService(c, row.id);
      await history.addEvent(c, row.id, 'manual-delete', 'control', { state: row.state, olt: row.olt, pon: row.pon }, null);
    }
    return { liberados: rows.length };
  });

/** Marca un PON como inutilizable (el `service-add` del ERP responde 409) o lo habilita. */
export async function setBlocked({ olt, pon, blocked }) {
  const row = await ponRepo.setBlocked(String(olt ?? ''), String(pon ?? ''), Boolean(blocked));
  if (!row) throw new BngError(404, `La OLT ${olt ?? ''} no tiene el PON '${pon ?? ''}' (se crea con su primer servicio)`);
  return { olt: row.olt, pon: row.port, blocked: row.blocked };
}
