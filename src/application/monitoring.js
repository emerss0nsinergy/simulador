import { tx } from '../infrastructure/db.js';
import * as clock from '../domain/clock.js';
import * as services from '../infrastructure/repositories/services.js';
import * as olts from '../infrastructure/repositories/olts.js';
import * as ponRepo from '../infrastructure/repositories/pons.js';
import * as history from '../infrastructure/repositories/history.js';
import * as autofind from '../infrastructure/repositories/autofind.js';
import { BngError, oltFailure, oltInfo, oltNotRegistered } from '../domain/errors.js';
import { buildAlerts, buildFindings, causeOf } from '../domain/alerts.js';
import { chassisOf, ponProblem } from '../domain/chassis.js';
import { REBOOT_SECONDS, lightClass, opticalFor, rxFor } from '../domain/optical.js';
import { oltSession } from './session.js';

// Lecturas de salud, alertas y potencia optica, y el reinicio de una ONT.

/**
 * Por OLT: ONT en linea/sin enlace, PON sin ninguna ONT en linea, causas de caida y clasificacion de la senal recibida.
 * `onts` es la lista plana de ONT activas con su lectura (para las alertas); `services` cuenta por estado.
 */
export async function healthSnapshot() {
  const [oltRows, rows, pons, waitingRows] = await Promise.all([olts.listOlts(), services.snapshot(), ponRepo.listPons(), autofind.listAutofind()]);
  const per = new Map(oltRows.map((o) => {
    const chassis = chassisOf(o);
    return [o.name, {
      name: o.name, operator: o.operator, readonly: o.readonly, up: o.up, boards: chassis.slots, ports: chassis.slots * chassis.ports,
      onts: 0, online: 0, offline: 0, waiting: 0, alive: new Map(), causes: { los: 0, dying_gasp: 0, unknown: 0 },
      light: { good: 0, too_strong: 0, too_weak: 0, weak: 0 }, weakest: [],
    }];
  }));
  for (const w of waitingRows) if (per.has(w.olt)) per.get(w.olt).waiting++;
  const onts = [];
  for (const s of rows) {
    const e = per.get(s.olt);
    if (!e) continue;
    const isOn = Boolean(s.online && s.state === 'active');
    e.onts++;
    if (isOn) {
      e.online++;
      const rx = rxFor(s);
      const light = lightClass(rx);
      e.light[light]++;
      e.weakest.push({ fsp: s.pon, ont_id: s.ont_id, rx_dbm: rx, description: s.name ?? '' });
      if (light !== 'good') onts.push({ olt: s.olt, pon: s.pon, ont_id: s.ont_id, rx, light, online: true, outage: null, at: s.updated });
    } else if (s.state === 'active') {
      e.offline++;
      e.causes[causeOf(s.outage)]++;
      onts.push({ olt: s.olt, pon: s.pon, ont_id: s.ont_id, rx: null, light: null, online: false, outage: s.outage, at: s.updated });
    }
    e.alive.set(s.pon, (e.alive.get(s.pon) ?? false) || isOn);
  }
  return {
    at: clock.now(),
    olts: [...per.values()].map(({ alive, weakest, ...o }) => ({
      ...o,
      portsInUse: alive.size,
      darkPorts: [...alive].filter(([, on]) => !on).map(([port]) => port),
      weakest: weakest.sort((a, b) => a.rx_dbm - b.rx_dbm).slice(0, 5),
    })),
    onts,
    pons: pons.length,
    ifaces: [...new Set(pons.map((p) => `vlan${p.cvlan}`))].sort(),
    services: {
      total: rows.length,
      active: rows.filter((s) => s.state === 'active').length,
      adopted: rows.filter((s) => s.state === 'adopted').length,
      suspended: rows.filter((s) => s.state === 'suspended').length,
    },
  };
}

/** Todos los servicios vivos: el BNG los trata como clientes vistos (los adoptados llevan `adopted:true`). */
export const activeClients = () => services.snapshot();

export async function alertList() {
  return buildAlerts(await healthSnapshot());
}

/** Hallazgos de `doctor`, calculados del estado actual. */
export async function findings() {
  const [snap, states, oltRows] = await Promise.all([healthSnapshot(), services.stateCounts(), olts.listOlts()]);
  return buildFindings(snap, oltRows, states);
}

// ── Potencia optica y reinicio (abren sesion en la OLT) ───────────────────

/** ONT por OLT, puerto y ont_id; valida que la OLT exista, responda y tenga ese puerto. */
async function findOnt(c, { olt, port, ontId }, op) {
  const oltRow = await olts.getOlt(olt, c);
  if (!oltRow) throw oltNotRegistered(olt);
  if (!oltRow.up) throw oltFailure(oltRow, op, 'connection timed out');
  const problem = ponProblem(chassisOf(oltRow), port);
  if (problem) throw oltFailure(oltRow, op, `not found: no PON port ${port} on this OLT`);
  const row = (await services.snapshot(c)).find((s) => s.olt === olt && s.pon === port && s.ont_id === ontId);
  if (!row) throw oltFailure(oltRow, op, `not found: no ONT ${ontId} on PON port ${port}`);
  return { row, oltRow };
}

export const opticalReading = (target) =>
  oltSession(target.olt, 'olt-ont-optical', async () => {
    const { row, oltRow } = await findOnt(undefined, target, 'ont-optical');
    return { row, olt: oltInfo(oltRow), optical: opticalFor(row) };
  });

/** [INF] La ONT queda sin enlace `REBOOT_SECONDS` segundos del reloj virtual y vuelve sola. */
export const rebootOnt = (target) =>
  oltSession(target.olt, 'olt-ont-reboot', () =>
    tx(async (c) => {
      const { row: found } = await findOnt(c, target, 'ont-reboot');
      const row = await services.findService(c, found.id, { forUpdate: true });
      if (!(row.online && row.state === 'active')) throw new BngError(409, `ONT ${target.ontId} is offline; nothing to reboot`);
      const until = new Date(clock.now().getTime() + REBOOT_SECONDS * 1000);
      await services.patchService(c, row.id, { online: false, reboot_until: until });
      await history.addEvent(c, row.id, 'ont-reboot', 'erp', { online: true }, { online: false, reboot_until: until });
      return { row, seconds: REBOOT_SECONDS };
    }),
  );
