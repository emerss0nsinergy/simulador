import * as ponRepo from '../infrastructure/repositories/pons.js';
import * as services from '../infrastructure/repositories/services.js';
import { macFor } from '../domain/rules.js';
import { interfaceRows, prefixOf, slotState } from '../domain/topology.js';

// Vistas de red derivadas del estado: pools de IP por PON e interfaces del router.

const keyOf = (s) => `${s.olt}|${s.pon}`;

/** Un pool por PON: el /24 de la red, con la IP de cada ONT id (.2 + ont_id) y las ranuras ocupadas. */
export async function pools() {
  const [pons, rows] = await Promise.all([ponRepo.listPons(), services.snapshot()]);
  const byPon = new Map();
  for (const s of rows) (byPon.get(keyOf(s)) ?? byPon.set(keyOf(s), []).get(keyOf(s))).push(s);
  return pons.map((p) => {
    const prefix = prefixOf(p.gateway);
    const used = (byPon.get(`${p.olt}|${p.port}`) ?? [])
      .map((s) => ({
        id: s.id, ont_id: s.ont_id, ip: s.ipv4_address, state: slotState(s), sn: s.sn, name: s.name, contract: s.contract, plan: s.plan, mac: macFor(s.sn), relleno: s.caso === 'RELLENO',
      }))
      .sort((a, b) => a.ont_id - b.ont_id);
    return {
      olt: p.olt, pon: p.port, iface: `vlan${p.cvlan}`, cvlan: p.cvlan, network: p.network, gateway: p.gateway,
      range: { first: `${prefix}.2`, last: `${prefix}.${1 + p.pool_size}` },
      pool_size: p.pool_size, ocupados: used.length, relleno: used.filter((s) => s.relleno).length, libres: p.pool_size - used.length, blocked: p.blocked, slots: used,
    };
  });
}

/** Cantidad de interfaces del router (bond0 mas una VLAN por C-VLAN), sin leer los servicios. */
export const interfaceCount = async () => interfaceRows(await ponRepo.listPons()).length;

/** Interfaces con su uso: cuantos servicios, cuantos en linea y que OLT/PON las alimentan. */
export async function interfaces() {
  const [pons, rows] = await Promise.all([ponRepo.listPons(), services.snapshot()]);
  const base = interfaceRows(pons);
  const ponsByVlan = new Map();
  for (const p of pons) (ponsByVlan.get(`vlan${p.cvlan}`) ?? ponsByVlan.set(`vlan${p.cvlan}`, []).get(`vlan${p.cvlan}`)).push(p);
  const vlanOf = new Map(pons.map((p) => [`${p.olt}|${p.port}`, `vlan${p.cvlan}`]));
  const usage = new Map();
  for (const s of rows) {
    const name = vlanOf.get(keyOf(s));
    if (!name) continue;
    const u = usage.get(name) ?? usage.set(name, { servicios: 0, en_linea: 0 }).get(name);
    u.servicios++;
    if (s.state === 'active' && s.online) u.en_linea++;
  }
  const out = base.map((i) => ({
    ...i,
    servicios: usage.get(i.name)?.servicios ?? 0,
    en_linea: usage.get(i.name)?.en_linea ?? 0,
    pons: (ponsByVlan.get(i.name) ?? []).map((p) => ({ olt: p.olt, pon: p.port, network: p.network })),
  }));
  // La interfaz fisica agrega el trafico de todas las VLAN que cuelgan de ella.
  const bond = out.find((r) => r.type === 'physical');
  if (bond) Object.assign(bond, { servicios: out.reduce((s, r) => s + r.servicios, 0), en_linea: out.reduce((s, r) => s + r.en_linea, 0) });
  return out;
}
