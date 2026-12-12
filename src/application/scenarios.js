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

export const ONT_CAUSES = ['energia', 'configuracion', 'danada'];

/** Una ONT concreta deja de recibir servicio (sin energia, desconfigurada o danada): sin enlace, sin trafico y sin responder. */
export const ontDown = ({ id, causa }) =>
  tx(async (c) => {
    if (!ONT_CAUSES.includes(causa)) throw new BngError(400, `'causa' debe ser ${ONT_CAUSES.join(', ')}`);
    if (!id) throw new BngError(400, "'id' del servicio es obligatorio");
    const row = await services.findService(c, id, { forUpdate: true });
    if (!row) throw new BngError(404, `No existe el servicio '${id}'`);
    if (row.state !== 'active') throw new BngError(409, 'El servicio no esta activo');
    if (row.outage || !row.online) throw new BngError(409, 'La ONT ya esta sin enlace');
    return { afectados: await services.markOffline(c, `ont-${causa}`, { ids: [row.id] }) };
  });

/** Restaura lo caido: una ONT, una OLT (y su PON, si se indica) o todo el escenario. */
export const restore = ({ olt = null, pon = null, id = null } = {}) =>
  tx(async (c) => {
    if (id) return { restaurados: await services.clearOutage(c, { id }) };
    if (olt) await needOlt(c, olt);
    const restaurados = await services.clearOutage(c, { olt, pon });
    if (!pon) for (const o of olt ? [await olts.getOlt(olt, c)] : await olts.listOlts(c)) if (!o.up) await olts.updateOlt(o.name, { up: true }, c);
    return { restaurados };
  });

export async function summary() {
  const [outages, onts, oltRows] = await Promise.all([services.outageSummary(), services.ontOutages(), olts.listOlts()]);
  return { caidas: outages, onts, olts_sin_respuesta: oltRows.filter((o) => !o.up).map((o) => o.name) };
}
