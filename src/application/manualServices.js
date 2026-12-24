import { tx } from '../infrastructure/db.js';
import * as clock from '../domain/clock.js';
import * as services from '../infrastructure/repositories/services.js';
import * as olts from '../infrastructure/repositories/olts.js';
import * as plans from '../infrastructure/repositories/plans.js';
import * as ponRepo from '../infrastructure/repositories/pons.js';
import * as autofind from '../infrastructure/repositories/autofind.js';
import * as history from '../infrastructure/repositories/history.js';
import { BngError } from '../domain/errors.js';
import { normalizeGponSn } from '../domain/sn.js';
import { PON_POOL, parseExpires, parseServiceIp, portsFor } from '../domain/rules.js';
import { chassisOf, ponNames, ponProblem } from '../domain/chassis.js';

// Alta y baja a mano desde el panel o la API de control, sin pasar por las reglas de escritura del BNG.

const STATES = new Set(['active', 'suspended', 'error', 'adopted']);
const str = (v) => (v == null ? '' : String(v).trim());
const flag = (v, def) => (v === undefined || v === null || v === '' ? def : v === true || ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase()));

/** Primer puerto del chasis que aun no tiene red; 409 si la OLT no tiene mas puertos. */
async function nextFreePonName(c, olt) {
  const taken = new Set(await ponRepo.portNames(c, olt.name));
  const free = ponNames(chassisOf(olt)).find((name) => !taken.has(name));
  if (!free) throw new BngError(409, `La OLT ${olt.name} no tiene puertos PON libres`);
  return free;
}

/** Primer PON de la OLT con cupo; si todos estan llenos, usa un puerto nuevo del chasis. */
async function pickPon(c, olt) {
  for (const port of await ponRepo.portNames(c, olt.name)) {
    const pon = await ponRepo.lockPon(c, olt.name, port);
    if ((await ponRepo.freeOntId(c, pon)) !== null) return pon;
  }
  return ponRepo.lockPon(c, olt.name, await nextFreePonName(c, olt));
}

/** Resuelve el PON y el ont_id segun lo que el usuario fijo: IP, PON, ont_id o nada. */
async function locate(c, body, olt) {
  const oltName = olt.name;
  const ip = str(body.ip);
  const ponGiven = str(body.pon);
  const problem = ponGiven && ponProblem(chassisOf(olt), ponGiven);
  if (problem) throw new BngError(400, problem);

  if (ip) {
    const parsed = parseServiceIp(ip);
    if (!parsed) throw new BngError(400, `IP invalida '${ip}': use 100.64.0.0/10 con host entre .2 y .${1 + PON_POOL}`);
    const owner = await ponRepo.lockPonByIndex(c, parsed.index);
    if (owner) {
      if (owner.olt !== oltName) throw new BngError(409, `La red ${owner.network} ya pertenece al PON ${owner.port} de la OLT ${owner.olt}`);
      if (ponGiven && ponGiven !== owner.port) throw new BngError(409, `La IP ${ip} corresponde al PON ${owner.port}, no a ${ponGiven}`);
      return { pon: owner, ontId: parsed.ontId };
    }
    const port = ponGiven || (await nextFreePonName(c, olt));
    if (await ponRepo.ponExists(c, oltName, port)) {
      throw new BngError(409, `El PON ${port} de ${oltName} ya tiene otra red; indique otro PON o una IP de su red`);
    }
    return { pon: await ponRepo.lockPon(c, oltName, port, parsed.index), ontId: parsed.ontId };
  }

  const pon = ponGiven ? await ponRepo.lockPon(c, oltName, ponGiven) : await pickPon(c, olt);
  if (body.ont_id !== undefined && str(body.ont_id) !== '') {
    const ontId = Number(body.ont_id);
    if (!Number.isInteger(ontId) || ontId < 0 || ontId >= pon.pool_size) {
      throw new BngError(400, `ont_id debe estar entre 0 y ${pon.pool_size - 1}`);
    }
    return { pon, ontId };
  }
  const ontId = await ponRepo.freeOntId(c, pon);
  if (ontId === null) throw new BngError(409, `El PON ${pon.port} de ${oltName} no tiene cupo`);
  return { pon, ontId };
}

/** `options.caso` marca el servicio (p. ej. RELLENO); por defecto es MANUAL. */
export async function createManualService(body, { caso = 'MANUAL' } = {}) {
  const sn = normalizeGponSn(body.sn);
  if (!sn) throw new BngError(400, 'SN invalido: 16 hex o vendor ASCII + 8 hex (ej. HWTC1A2B3C4D)');
  const oltName = str(body.olt);
  if (!oltName) throw new BngError(400, "Falta 'olt'");
  const state = str(body.state) || 'active';
  if (!STATES.has(state)) throw new BngError(400, `Estado invalido (${[...STATES].join(', ')})`);

  return tx(async (c) => {
    const olt = await olts.getOlt(oltName, c);
    if (!olt) throw new BngError(404, `No existe la OLT '${oltName}'`);
    const plan = await plans.getPlan(c, str(body.plan));
    if (!plan) throw new BngError(400, str(body.plan) ? `No existe el plan '${str(body.plan)}'` : "Falta 'plan'");
    if (await services.findBySn(c, oltName, sn)) throw new BngError(409, `La ONT ${sn} ya tiene servicio en ${oltName}`);
    const ref = str(body.ref) || null;
    if (ref && (await services.findByRef(c, ref))) throw new BngError(409, `La referencia '${ref}' ya esta en uso`);

    const { pon, ontId } = await locate(c, body, olt);
    if (await services.ontIdTaken(c, oltName, pon.port, ontId)) throw new BngError(409, `El ont_id ${ontId} del PON ${pon.port} ya esta ocupado`);
    const address = ponRepo.ipFor(pon, ontId);
    if (await services.ipTaken(c, address)) throw new BngError(409, `La IP ${address} ya esta asignada`);

    const expiry = str(body.expires) ? parseExpires(body.expires) : { text: null, at: null };
    if (!expiry) throw new BngError(400, "'expires' invalido (use YYYY-MM-DD o never)");

    const id = await services.freshServiceId(c, sn, oltName);
    const iptv = flag(body.iptv, false);
    const at = clock.now();
    const row = {
      id, ref, sn, name: str(body.name) || `Servicio manual ${sn.slice(-6)}`, contract: str(body.contract) || null,
      comment: str(body.comment) || 'Creado a mano en el simulador',
      olt: oltName, pon: pon.port, ont_id: ontId, svlan: olt.svlan, cvlan: pon.cvlan, user_vlan: pon.cvlan,
      iface: `vlan${pon.cvlan}`, ipv4_network: pon.network, ipv4_gateway: pon.gateway, ipv4_address: address,
      ipv6: null, plan: plan.name, iptv, expires: expiry.text, expires_at: expiry.at, state, auto_suspended: false,
      online: flag(body.online, true), olt_service_ports: portsFor(id, iptv), ont: { vendor: 'HWTC', model: 'HG8145V5' },
      caso, created: at, updated: at,
    };
    await services.insertService(c, row);
    await autofind.delAutofind(c, oltName, sn);
    await history.addEvent(c, id, 'manual-create', 'control', null, { olt: oltName, pon: pon.port, ont_id: ontId, ip: address, plan: plan.name, state });
    return row;
  });
}

export async function deleteManualService(key) {
  return tx(async (c) => {
    const row = await services.findService(c, key, { forUpdate: true });
    if (!row) throw new BngError(404, `No existe el servicio '${key}'`);
    await services.deleteService(c, row.id);
    await history.addEvent(c, row.id, 'manual-delete', 'control', { state: row.state, olt: row.olt, pon: row.pon }, null);
    return row.id;
  });
}

/** Cambia un servicio por fuera del ERP (para provocar deriva): state, online, plan, name, contract, comment, expires, rx_power. */
export async function patchManualService(key, body) {
  return tx(async (c) => {
    const found = await services.findService(c, key, { forUpdate: true });
    if (!found) throw new BngError(404, `No service '${key}'`);
    const patch = {};
    for (const k of ['state', 'plan', 'name', 'contract', 'comment']) if (body[k] !== undefined) patch[k] = body[k];
    if (body.online !== undefined) patch.online = flag(body.online);
    if (body.expires !== undefined) {
      const parsed = parseExpires(body.expires);
      if (!parsed) throw new BngError(400, "'expires' invalido");
      patch.expires = parsed.text;
      patch.expires_at = parsed.at;
    }
    if (body.rx_power !== undefined) {
      if (body.rx_power === null || body.rx_power === '') patch.rx_power = null;
      else {
        const rx = Number(body.rx_power);
        if (!Number.isFinite(rx) || rx > 0 || rx < -50) throw new BngError(400, "'rx_power' debe estar entre -50 y 0 dBm");
        patch.rx_power = rx;
      }
    }
    if (patch.state !== undefined) patch.auto_suspended = false;
    const next = await services.patchService(c, found.id, patch);
    const antes = Object.fromEntries(Object.keys(patch).map((k) => [k, found[k]]));
    await history.addEvent(c, found.id, 'control-patch', 'control', antes, patch);
    return next;
  });
}

/** Consulta paginada para el panel: `filter` { olt, state, contract, q, sn }, `page` { limit, offset }. */
export async function searchServices(filter, { limit, offset }) {
  const [rows, total] = await Promise.all([services.listServices({ ...filter, limit, offset }), services.countServices(filter)]);
  return { rows, total };
}
