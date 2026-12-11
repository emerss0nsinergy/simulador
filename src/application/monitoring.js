import { tx } from '../infrastructure/db.js';
import * as clock from '../domain/clock.js';
import * as services from '../infrastructure/repositories/services.js';
import * as olts from '../infrastructure/repositories/olts.js';
import * as ponRepo from '../infrastructure/repositories/pons.js';
import * as history from '../infrastructure/repositories/history.js';
import { BngError } from '../domain/errors.js';
import { REBOOT_SECONDS, lightClass, opticalFor } from '../domain/optical.js';
import { oltSession } from './session.js';

// Lecturas de salud, alertas y potencia optica, y el reinicio de una ONT.

/** Servicios en linea/sin enlace por OLT, PON sin ninguna ONT en linea y clasificacion de la senal recibida. */
export async function healthSnapshot() {
  const [oltRows, rows, pons] = await Promise.all([olts.listOlts(), services.snapshot(), ponRepo.listPons()]);
  const per = new Map(oltRows.map((o) => [o.name, { name: o.name, up: o.up, onts: 0, online: 0, offline: 0, alive: new Map(), light: { normal: 0, weak: 0, too_weak: 0 } }]));
  for (const s of rows) {
    const e = per.get(s.olt);
    if (!e) continue;
    const isOn = s.online && s.state === 'active';
    e.onts++;
    if (isOn) {
      e.online++;
      e.light[lightClass(opticalFor(s).rx_power)]++;
    } else if (s.state === 'active') e.offline++;
    e.alive.set(s.pon, (e.alive.get(s.pon) ?? false) || isOn);
  }
  return {
    olts: [...per.values()].map(({ alive, ...o }) => ({ ...o, darkPorts: [...alive].filter(([, on]) => !on).map(([port]) => port) })),
    pons: pons.length,
    services: {
      total: rows.length,
      active: rows.filter((s) => s.state === 'active').length,
      suspended: rows.filter((s) => s.state === 'suspended').length,
    },
  };
}

/** Clientes vistos: todos los servicios salvo los adoptados. */
export async function activeClients() {
  return (await services.snapshot()).filter((s) => s.state !== 'adopted');
}

/** Hallazgos comunes de `alerts` y `doctor`, calculados del estado actual. */
export async function findings() {
  const [snap, states] = await Promise.all([healthSnapshot(), services.stateCounts()]);
  const oltRows = await olts.listOlts();
  const out = [];
  for (const o of oltRows) {
    if (!o.up) out.push({ severity: 'critical', area: 'olt', type: 'olt', problem: `OLT ${o.name} sin respuesta`, detail: 'El colector no pudo abrir sesion.', fix: 'Revisar conectividad con la OLT.' });
    if (o.readonly) out.push({ severity: 'info', area: 'olt', type: 'olt', problem: `OLT ${o.name} en solo lectura`, detail: 'No admite altas ni cambios.', fix: 'Quitar la marca readonly si debe operarse.' });
  }
  for (const r of states.filter((x) => ['error', 'adopted', 'deleted'].includes(x.state))) {
    out.push({ severity: r.state === 'error' ? 'warning' : 'info', area: 'services', type: 'service', problem: `${r.n} servicio(s) en estado ${r.state} en ${r.olt}`, detail: 'Estado no operativo.', fix: 'Revisar los servicios afectados.' });
  }
  for (const o of snap.olts) {
    for (const port of o.darkPorts.slice(0, 20)) {
      out.push({ severity: 'warning', area: 'olt', type: 'pon', problem: `PON ${port} de ${o.name} sin ninguna ONT en linea`, detail: 'Posible corte de fibra o de energia.', fix: 'Revisar el puerto y la fibra del PON.' });
    }
    if (o.light.too_weak) out.push({ severity: 'warning', area: 'onu', type: 'optical', problem: `${o.light.too_weak} ONT con senal muy debil en ${o.name}`, detail: 'Recepcion por debajo de -30 dBm.', fix: 'Revisar conectores y atenuacion de la fibra.' });
    if (o.light.weak) out.push({ severity: 'info', area: 'onu', type: 'optical', problem: `${o.light.weak} ONT con senal debil en ${o.name}`, detail: 'Recepcion entre -27 y -30 dBm.', fix: 'Vigilar la tendencia.' });
  }
  return out;
}

// ── Potencia optica y reinicio (abren sesion en la OLT) ───────────────────

/** ONT por OLT, puerto y ont_id; valida que la OLT exista y responda. */
async function findOnt(c, { olt, port, ontId }) {
  const oltRow = await olts.getOlt(olt, c);
  if (!oltRow) throw new BngError(404, `No OLT '${olt}' registered`);
  if (!oltRow.up) throw new BngError(502, `OLT '${olt}' did not respond`);
  const row = (await services.snapshot(c)).find((s) => s.olt === olt && s.pon === port && s.ont_id === ontId);
  if (!row) throw new BngError(404, `No ONT ${ontId} in ${olt} ${port}`);
  return row;
}

export const opticalReading = (target) =>
  oltSession(target.olt, 'olt-ont-optical', async () => {
    const row = await findOnt(undefined, target);
    return { row, optical: opticalFor(row) };
  });

/** [INF] La ONT queda sin enlace `REBOOT_SECONDS` segundos del reloj virtual y vuelve sola. */
export const rebootOnt = (target) =>
  oltSession(target.olt, 'olt-ont-reboot', () =>
    tx(async (c) => {
      const found = await findOnt(c, target);
      const row = await services.findService(c, found.id, { forUpdate: true });
      if (!(row.online && row.state === 'active')) throw new BngError(409, `ONT ${target.ontId} is offline; nothing to reboot`);
      const until = new Date(clock.now().getTime() + REBOOT_SECONDS * 1000);
      await services.patchService(c, row.id, { online: false, reboot_until: until });
      await history.addEvent(c, row.id, 'ont-reboot', 'erp', { online: true }, { online: false, reboot_until: until });
      return { row, seconds: REBOOT_SECONDS };
    }),
  );
