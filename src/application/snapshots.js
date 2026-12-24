import { tx } from '../infrastructure/db.js';
import * as clock from '../domain/clock.js';
import * as repo from '../infrastructure/repositories/snapshots.js';
import * as settings from '../infrastructure/repositories/settings.js';
import { BngError } from '../domain/errors.js';
import { AUTO_NAME, LOG_TABLE, MAX_MANUAL, SNAPSHOT_TABLES, isValidName, restorable } from '../domain/snapshot.js';

// Instantaneas del estado del simulador (no existen en el BNG real): guardar un punto fijo y volver a el.
// Se guarda el escenario (OLT, PON, planes, servicios, ONT libres, historial, casos, reglas de fallo, ids dados de baja),
// el reloj virtual y las banderas. La bitacora de peticiones solo si se pide. `pausado` nunca se restaura.

const view = (m) => ({
  nombre: m.name,
  etiqueta: m.label,
  creada: m.created,
  instante_virtual: clock.stamp(m.virtual_at),
  congelada: Boolean(m.clock?.frozen),
  conteos: m.counts,
  automatica: m.auto,
});

export async function list() {
  return (await repo.listMeta()).map(view);
}

/** Guarda el estado actual con `nombre`; `reemplazar` sobrescribe una existente y `incluirBitacora` copia `request_log`. */
export async function save({ nombre, etiqueta = null, reemplazar = false, incluirBitacora = false, auto = false }) {
  if (!isValidName(nombre)) throw new BngError(400, "El nombre debe tener 2 a 40 caracteres: minusculas, numeros y guion bajo");
  if (!auto && nombre === AUTO_NAME) throw new BngError(400, `El nombre '${AUTO_NAME}' esta reservado para la copia automatica`);
  const tables = incluirBitacora ? [...SNAPSHOT_TABLES, LOG_TABLE] : SNAPSHOT_TABLES;
  return tx(async (c) => {
    const existing = await repo.getMeta(c, nombre);
    if (existing && !reemplazar && !auto) throw new BngError(409, `Ya existe la instantanea '${nombre}'`);
    if (!existing && !auto && (await repo.countManual(c)) >= MAX_MANUAL) {
      throw new BngError(409, `Hay ${MAX_MANUAL} instantaneas: elimine alguna antes de guardar otra`);
    }
    if (existing) {
      await repo.dropSchema(c, nombre);
      await repo.deleteMeta(c, nombre);
    }
    await repo.copyTables(c, nombre, tables);
    const meta = {
      name: nombre,
      label: etiqueta ? String(etiqueta).trim().slice(0, 120) || null : null,
      virtualAt: clock.now(),
      clock: { frozen: Boolean(clock.getState().frozenAt) },
      flags: settings.getFlags(),
      sequences: await repo.readSequences(c, tables),
      counts: await repo.countRows(c, tables),
      auto,
    };
    await repo.insertMeta(c, meta);
    return view({ ...meta, created: new Date(), virtual_at: meta.virtualAt });
  });
}

/** Antes de reemplazar el escenario (sembrar o reiniciar) deja una copia para deshacer; sin servicios no hay nada que perder. */
export async function saveAuto() {
  if (!(await repo.hasServices())) return null;
  return save({ nombre: AUTO_NAME, etiqueta: 'Antes de sembrar o reiniciar el escenario', auto: true });
}

/** Devuelve el simulador al estado de la instantanea: escenario, reloj y banderas (menos `pausado`). */
export async function restore(nombre) {
  const meta = await tx(async (c) => {
    const found = await repo.getMeta(c, nombre);
    if (!found) throw new BngError(404, `No existe la instantanea '${nombre}'`);
    const tables = restorable(await repo.tablesIn(c, nombre));
    await repo.restoreTables(c, nombre, tables);
    await repo.writeSequences(c, found.sequences);
    return found;
  });
  const at = new Date(meta.virtual_at);
  // Congelada: queda en ese instante. Corriendo: sigue desde ese instante, no salta a la hora real de hoy.
  clock.setState(meta.clock?.frozen ? { frozenAt: at.toISOString(), offsetMs: 0 } : { frozenAt: null, offsetMs: at.getTime() - Date.now() });
  await settings.saveClock();
  const { estricto_autofind: strict, latencia_olt_ms: latency } = meta.flags ?? {};
  await settings.setFlags({ estricto_autofind: strict, latencia_olt_ms: latency });
  return { ...view(meta), reloj: { ...clock.getState(), ahora: clock.stamp() } };
}

export async function remove(nombre) {
  await tx(async (c) => {
    if (!(await repo.getMeta(c, nombre))) throw new BngError(404, `No existe la instantanea '${nombre}'`);
    await repo.dropSchema(c, nombre);
    await repo.deleteMeta(c, nombre);
  });
}
