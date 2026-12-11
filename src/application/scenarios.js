import { tx } from '../infrastructure/db.js';
import * as services from '../infrastructure/repositories/services.js';
import * as olts from '../infrastructure/repositories/olts.js';
import * as ponRepo from '../infrastructure/repositories/pons.js';
import { BngError } from '../domain/errors.js';

// Caidas de red simuladas: dejan servicios sin enlace con una marca (`outage`) para poder restaurarlos despues.
// Lo que el ERP ve cambia solo: `health` (ports_dark, offline_causes), `alerts`/`doctor` y el `live` de cada servicio.

async function needOlt(c, name) {
  const olt = await olts.getOlt(name, c);
  if (!olt) throw new BngError(404, `No existe la OLT '${name}'`);
  return olt;
}

/** Apaga un PON: todas sus ONT en linea quedan sin enlace (corte de fibra). */
export const ponDown = ({ olt, pon }) =>
  tx(async (c) => {
    await needOlt(c, olt);
    if (!(await ponRepo.ponExists(c, olt, pon))) throw new BngError(404, `La OLT ${olt} no tiene el PON '${pon}'`);
    return { afectados: await services.markOffline(c, 'pon', { olt, pon }) };
  });

/** Corte de energia de una OLT: no responde y todas sus ONT quedan sin enlace. */
export const oltDown = ({ olt }) =>
  tx(async (c) => {
    await needOlt(c, olt);
    const afectados = await services.markOffline(c, 'olt', { olt });
    await olts.updateOlt(olt, { up: false }, c);
    return { afectados };
  });

/** `count` ONT en linea al azar (opcionalmente de una OLT) pierden el enlace. */
export const ontsOffline = ({ count, olt = null }) =>
  tx(async (c) => {
    if (!Number.isInteger(count) || count < 1 || count > 5000) throw new BngError(400, "'count' debe ser un entero entre 1 y 5000");
    if (olt) await needOlt(c, olt);
    const ids = await services.pickOnlineIds(c, count, olt);
    return { afectados: ids.length ? await services.markOffline(c, 'ont', { olt, ids }) : 0 };
  });

/** Restaura lo caido: una OLT (y su PON, si se indica) o todo el escenario. */
export const restore = ({ olt = null, pon = null } = {}) =>
  tx(async (c) => {
    if (olt) await needOlt(c, olt);
    const restaurados = await services.clearOutage(c, { olt, pon });
    if (!pon) for (const o of olt ? [await olts.getOlt(olt, c)] : await olts.listOlts(c)) if (!o.up) await olts.updateOlt(o.name, { up: true }, c);
    return { restaurados };
  });

export async function summary() {
  const [outages, oltRows] = await Promise.all([services.outageSummary(), olts.listOlts()]);
  return { caidas: outages, olts_sin_respuesta: oltRows.filter((o) => !o.up).map((o) => o.name) };
}
