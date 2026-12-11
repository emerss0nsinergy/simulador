import { tx } from './db.js';
import * as store from './store.js';
import * as clock from './clock.js';
import { BngError } from './errors.js';
import { normalizeGponSn } from './sn.js';
import { PON_POOL, formatService, parseExpires, parsePon, parseServiceIp, portsFor, serviceId } from './rules.js';

const STATES = new Set(['active', 'suspended', 'error', 'adopted']);
const str = (v) => (v == null ? '' : String(v).trim());
const flag = (v, def) => (v === undefined || v === null || v === '' ? def : v === true || ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase()));

const ponName = (idx) => `0/${idx >> 4}/${idx & 15}`;

async function nextFreePonName(c, olt) {
  const taken = new Set((await c.query('SELECT port FROM pons WHERE olt = $1', [olt])).rows.map((r) => r.port));
  for (let i = 0; ; i++) if (!taken.has(ponName(i))) return ponName(i);
}

/** Primer PON de la OLT con cupo; si todos estan llenos, crea uno nuevo. */
async function pickPon(c, olt) {
  const existing = (await c.query('SELECT port FROM pons WHERE olt = $1 ORDER BY port', [olt])).rows;
  for (const { port } of existing) {
    const pon = await store.lockPon(c, olt, port);
    if ((await store.freeOntId(c, pon)) !== null) return pon;
  }
  return store.lockPon(c, olt, await nextFreePonName(c, olt));
}

/** Resuelve el PON y el ont_id segun lo que el usuario fijo: IP, PON, ont_id o nada. */
async function locate(c, body, oltName) {
  const ip = str(body.ip);
  const ponGiven = str(body.pon);
  if (ponGiven && !parsePon(ponGiven)) throw new BngError(400, `PON invalido '${ponGiven}' (use frame/slot/port, ej. 0/1/3)`);

  if (ip) {
    const parsed = parseServiceIp(ip);
    if (!parsed) throw new BngError(400, `IP invalida '${ip}': use 100.64.0.0/10 con host entre .2 y .${1 + PON_POOL}`);
    const owner = (await c.query('SELECT * FROM pons WHERE net_index = $1 FOR UPDATE', [parsed.index])).rows[0];
    if (owner) {
      if (owner.olt !== oltName) throw new BngError(409, `La red ${owner.network} ya pertenece al PON ${owner.port} de la OLT ${owner.olt}`);
      if (ponGiven && ponGiven !== owner.port) throw new BngError(409, `La IP ${ip} corresponde al PON ${owner.port}, no a ${ponGiven}`);
      return { pon: owner, ontId: parsed.ontId };
    }
    const port = ponGiven || (await nextFreePonName(c, oltName));
    if ((await c.query('SELECT 1 FROM pons WHERE olt = $1 AND port = $2', [oltName, port])).rowCount) {
      throw new BngError(409, `El PON ${port} de ${oltName} ya tiene otra red; indique otro PON o una IP de su red`);
    }
    return { pon: await store.lockPon(c, oltName, port, parsed.index), ontId: parsed.ontId };
  }

  const pon = ponGiven ? await store.lockPon(c, oltName, ponGiven) : await pickPon(c, oltName);
  if (body.ont_id !== undefined && str(body.ont_id) !== '') {
    const ontId = Number(body.ont_id);
    if (!Number.isInteger(ontId) || ontId < 0 || ontId >= pon.pool_size) {
      throw new BngError(400, `ont_id debe estar entre 0 y ${pon.pool_size - 1}`);
    }
    return { pon, ontId };
  }
  const ontId = await store.freeOntId(c, pon);
  if (ontId === null) throw new BngError(409, `El PON ${pon.port} de ${oltName} no tiene cupo`);
  return { pon, ontId };
}

/** Crea un servicio a mano desde el panel o la API de control, sin pasar por las reglas de escritura del BNG. */
export async function crearServicioManual(body) {
  const sn = normalizeGponSn(body.sn);
  if (!sn) throw new BngError(400, "SN invalido: 16 hex o vendor ASCII + 8 hex (ej. HWTC1A2B3C4D)");
  const oltName = str(body.olt);
  if (!oltName) throw new BngError(400, "Falta 'olt'");
  const state = str(body.state) || 'active';
  if (!STATES.has(state)) throw new BngError(400, `Estado invalido (${[...STATES].join(', ')})`);

  return tx(async (c) => {
    const olt = await store.getOlt(oltName, c);
    if (!olt) throw new BngError(404, `No existe la OLT '${oltName}'`);
    const plan = await store.getPlan(c, str(body.plan));
    if (!plan) throw new BngError(400, str(body.plan) ? `No existe el plan '${str(body.plan)}'` : "Falta 'plan'");
    if ((await c.query("SELECT 1 FROM services WHERE olt = $1 AND sn = $2 AND state <> 'deleted'", [oltName, sn])).rowCount) {
      throw new BngError(409, `La ONT ${sn} ya tiene servicio en ${oltName}`);
    }
    const ref = str(body.ref) || null;
    if (ref && (await store.findByRef(c, ref))) throw new BngError(409, `La referencia '${ref}' ya esta en uso`);

    const { pon, ontId } = await locate(c, body, oltName);
    if ((await c.query("SELECT 1 FROM services WHERE olt = $1 AND pon = $2 AND ont_id = $3 AND state <> 'deleted'", [oltName, pon.port, ontId])).rowCount) {
      throw new BngError(409, `El ont_id ${ontId} del PON ${pon.port} ya esta ocupado`);
    }
    const address = store.ipFor(pon, ontId);
    if ((await c.query("SELECT 1 FROM services WHERE ipv4_address = $1 AND state <> 'deleted'", [address])).rowCount) {
      throw new BngError(409, `La IP ${address} ya esta asignada`);
    }

    const expiry = str(body.expires) ? parseExpires(body.expires) : { text: null, at: null };
    if (!expiry) throw new BngError(400, "'expires' invalido (use YYYY-MM-DD o never)");

    let id = serviceId(sn);
    if ((await c.query('SELECT 1 FROM services WHERE id = $1', [id])).rowCount) id = serviceId(sn, oltName);
    const iptv = flag(body.iptv, false);
    const at = clock.now();
    const row = {
      id, ref, sn, name: str(body.name) || `Servicio manual ${sn.slice(-6)}`, contract: str(body.contract) || null,
      comment: str(body.comment) || 'Creado a mano en el simulador',
      olt: oltName, pon: pon.port, ont_id: ontId, svlan: olt.svlan, cvlan: pon.cvlan, user_vlan: pon.cvlan,
      iface: `vlan${pon.cvlan}`, ipv4_network: pon.network, ipv4_gateway: pon.gateway, ipv4_address: address,
      ipv6: null, plan: plan.name, iptv, expires: expiry.text, expires_at: expiry.at, state, auto_suspended: false,
      online: flag(body.online, true), olt_service_ports: portsFor(id, iptv), ont: { vendor: 'HWTC', model: 'HG8145V5' },
      caso: 'MANUAL', created: at, updated: at,
    };
    await store.insertService(c, row);
    await store.delAutofind(c, oltName, sn);
    await store.addEvent(c, id, 'manual-create', 'control', null, { olt: oltName, pon: pon.port, ont_id: ontId, ip: address, plan: plan.name, state });
    return formatService(row, { live: true, at, stamp: clock.stamp });
  });
}

export async function eliminarServicioManual(key) {
  return tx(async (c) => {
    const row = await store.findService(c, key, { forUpdate: true });
    if (!row) throw new BngError(404, `No existe el servicio '${key}'`);
    await store.deleteService(c, row.id);
    await store.addEvent(c, row.id, 'manual-delete', 'control', { state: row.state, olt: row.olt, pon: row.pon }, null);
    return row.id;
  });
}
