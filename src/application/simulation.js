import { pool, tx } from '../infrastructure/db.js';
import * as services from '../infrastructure/repositories/services.js';
import * as olts from '../infrastructure/repositories/olts.js';
import * as ponRepo from '../infrastructure/repositories/pons.js';
import * as history from '../infrastructure/repositories/history.js';
import * as settings from '../infrastructure/repositories/settings.js';
import * as clock from '../domain/clock.js';
import { BngError } from '../domain/errors.js';
import { ensureDefaults } from './catalog.js';
import { sweep } from './maintenance.js';
import { saveAuto } from './snapshots.js';

// Control del simulador mismo (no existe en el BNG real): estado general, reloj, banderas, reinicio y consultas de rastro.

const flag = (v) => v === true || ['1', 'true', 'yes'].includes(String(v ?? '').toLowerCase());
const UNITS = { ms: 1, s: 1000, m: 60000, h: 3600000, d: 86400000 };

export async function estado() {
  const [counts, oltRows, pons, run, requests] = await Promise.all([
    services.stateCounts(),
    olts.listOlts(),
    ponRepo.listPons(),
    history.latestSeedRun(),
    history.countRequests(),
  ]);
  return {
    reloj: { ...clock.getState(), ahora: clock.stamp() },
    config: settings.getFlags(),
    escenario: run,
    olts: oltRows.map((o) => ({ name: o.name, up: o.up, readonly: o.readonly, operator: o.operator })),
    pons: pons.length,
    servicios: counts,
    peticiones_registradas: requests,
  };
}

/** Vacia el escenario; con `todo` tambien PON, planes, OLT y reglas de fallo (y vuelve a crear los valores por defecto). */
export async function resetScenario(opts = {}) {
  await saveAuto();
  await tx(async (c) => {
    await services.resetScenario(c, { todo: flag(opts.todo), bitacora: flag(opts.bitacora) });
    if (flag(opts.todo)) await ensureDefaults(c);
  });
}

export async function controlClock({ accion, duracion }) {
  if (accion === 'congelar') clock.freeze();
  else if (accion === 'reanudar') clock.resume();
  else if (accion === 'avanzar') {
    const m = /^(\d+)\s*(ms|s|m|h|d)$/.exec(String(duracion ?? '').trim());
    if (!m) throw new BngError(400, "'duracion' invalida (ej. 30m, 2h, 3d)");
    clock.advance(Number(m[1]) * UNITS[m[2]]);
  } else throw new BngError(400, "'accion' debe ser congelar, reanudar o avanzar");
  await settings.saveClock();
  const { expired } = await sweep();
  return { reloj: { ...clock.getState(), ahora: clock.stamp() }, suspendidos_por_vencimiento: expired };
}

export async function configure(body = {}) {
  const patch = {};
  if (body.estricto_autofind !== undefined) patch.estricto_autofind = flag(body.estricto_autofind);
  if (body.latencia_olt_ms !== undefined) {
    const n = Number(body.latencia_olt_ms);
    if (!Number.isFinite(n) || n < 0 || n > 180000) throw new BngError(400, "'latencia_olt_ms' debe estar entre 0 y 180000");
    patch.latencia_olt_ms = n;
  }
  return settings.setFlags(patch);
}

export const setPaused = (pausado) => settings.setFlags({ pausado });

// ── Rastro ────────────────────────────────────────────────────────────────

export const bitacora = (opts) => history.listRequests(opts);
export const esperado = (opts) => history.listExpected(opts);

export async function eventos({ servicio, desde, limit }) {
  let serviceId;
  if (servicio) serviceId = (await services.findService(pool, String(servicio)))?.id ?? String(servicio);
  return history.listEvents({ serviceId, since: desde, limit });
}
