import * as clock from '../../domain/clock.js';
import { formatService, planEnvelope } from '../../domain/rules.js';
import { prefixOf } from '../../domain/topology.js';

// Forma JSON del BNG real. Marcas: [VIVO] forma verificada, [INF] deducida. Aqui no hay reglas ni consultas.

export const ok = (extra = {}) => ({ ok: true, code: 200, ...extra });

export const serviceView = (row, live = true) => formatService(row, { live, at: clock.now(), stamp: clock.stamp });

/** Sobre `{service, plan}` que devuelven service-get/add/set/suspend/resume. */
export const envelope = ({ service, plan }, extra = {}) => ok({ service: serviceView(service), plan: planEnvelope(plan), ...extra });

/** [DOC] `service-del`: `{ok, code, message, olt, service:{id, name, state}}`; `state` es el que tenia al borrarse [INF]. */
export const serviceDeleted = ({ row, olt }) =>
  ok({ message: 'Service deleted', olt, service: { id: row.id, name: row.name, state: row.state } });

export const status = () =>
  ok({
    api: 'DTVSOL DHCP API v1.0',
    router_version: '1.2.65-sim',
    simulated: true,
    dhcp_service: 'running',
    total_clients: 0, // sin clientes por MAC: el simulador solo tiene servicios GPON
    online_clients: 0,
    per_network: {},
    interfaces: [],
    server_time: clock.stamp(),
  });

export const unregistered = ({ onts, errors }) =>
  ok({
    count: onts.length,
    errors,
    onts: onts.map((r) => ({
      sn: r.sn, pon: r.pon, olt: r.olt, vendor: r.vendor, model: r.model, software: r.software, seen_at: clock.stamp(r.seen_at), svlan: r.svlan,
    })),
  });

export const serviceList = (rows, { live }) => {
  const states = {};
  const list = rows.map((row) => {
    states[row.state] = (states[row.state] ?? 0) + 1;
    return serviceView(row, live);
  });
  return ok({ count: list.length, states, services: list });
};

/** [VIVO] `cidr` de `networks` es solo el prefijo ("24"); el CIDR completo viene en `network`. */
export const networks = (pools) => {
  const list = pools.map((p) => {
    const prefix = prefixOf(p.gateway);
    return {
      iface: p.iface, gateway: p.gateway, subnet: `${prefix}.0`, mask: '255.255.255.0', cidr: '24', network: p.network,
      bcast: `${prefix}.255`, ipv6: null, gateway6: null, olt: p.olt, pon: p.pon,
    };
  });
  return ok({ count: list.length, networks: list });
};

/** [VIVO] Conectividad (ARP), no reserva: solo cuenta servicios activos y en linea como usados. */
export const ipInfo = (pools, wanted) => {
  const list = pools
    .filter((p) => !wanted || p.network === wanted)
    .map((p) => {
      const prefix = prefixOf(p.gateway);
      const taken = new Set(p.slots.map((s) => s.ont_id));
      const free = [];
      for (let i = 0; i < p.pool_size && free.length < 10; i++) if (!taken.has(i)) free.push(`${prefix}.${2 + i}`);
      const used = p.slots.filter((s) => s.state === 'online').map((s) => ({ ip: s.ip, mac: s.mac, hostname: null }));
      return {
        network: p.network, cidr: p.network, iface: p.iface, gateway: p.gateway,
        total_assignable: p.pool_size, used_count: used.length, free_count: p.libres,
        used, free, next_free: free, unregistered_seen: [],
      };
    });
  return ok({ count: list.length, networks: list });
};

const IFACE_FIELDS = ['name', 'type', 'status', 'parent', 'ips', 'ips6', 'vlan_id', 'vlan_proto'];
export const ifaceList = (rows) => {
  const interfaces = rows.map((r) => Object.fromEntries(IFACE_FIELDS.map((k) => [k, r[k]])));
  return ok({ count: interfaces.length, interfaces });
};

/** [VIVO] El estado viaja como `status`; trae `summary` y no `count`. [INF] Los servicios GPON se tratan como clientes vistos. */
export const active = (rows, wanted, macOf) => {
  const clients = rows
    .map((s) => {
      const online = s.online && s.state === 'active';
      const mac = macOf(s.sn);
      return { mac, ip: s.ipv4_address, status: online ? 'online' : 'offline', network: s.ipv4_network, iface: s.iface, seen_mac: online ? mac : null };
    })
    .filter((c) => !wanted || c.status === wanted);
  const online = clients.filter((c) => c.status === 'online').length;
  return ok({ summary: { registered: rows.length, online, recent: 0, offline: rows.length - online, dynamic_active_leases: 0 }, clients });
};

export const alerts = (findings) => {
  const list = findings.filter((f) => f.severity !== 'info').map((f) => ({ severity: f.severity, type: f.type, message: f.problem }));
  return ok({ count: list.length, generated: clock.stamp(), alerts: list });
};

/** [VIVO] `doctor` responde siempre 200; `ok:false` significa que hay hallazgos. */
export const doctor = (findings) => {
  const counts = { critical: 0, warning: 0, info: 0 };
  for (const f of findings) counts[f.severity]++;
  return { ok: counts.critical + counts.warning === 0, code: 200, generated: clock.stamp(), count: findings.length, counts, findings };
};

export const HEALTH_AREAS = ['olt', 'onu', 'network', 'server', 'services'];

/**
 * [VIVO 2026-11-28 en el adaptador del detector] `areas.olt.olts[]` (name, collector, ports_dark, onts, online) y
 * `areas.onu.olts[]` (olt, offline_causes, light). El resto de campos es [INF].
 */
export const health = (snap, area) => {
  const areas = {
    olt: {
      olts: snap.olts.map((o) => ({
        name: o.name,
        collector: o.up ? { ok: true, last: clock.stamp() } : { ok: false, error: 'timeout' },
        ports_dark: o.darkPorts,
        onts: o.onts,
        online: o.online,
      })),
    },
    onu: { olts: snap.olts.map((o) => ({ olt: o.name, offline_causes: o.offline ? { los: o.offline } : [], light: o.light })) },
    network: { pons: snap.pons },
    server: { uptime_s: Math.floor(process.uptime()), load: [0.1, 0.1, 0.1] },
    services: snap.services,
  };
  return area ? ok({ generated: clock.stamp(), area, health: areas[area] }) : ok({ generated: clock.stamp(), areas });
};

/** [INF] Nombres de los campos de `result.onts[]` (la doc no los especifica). */
export const optical = ({ row, optical: o }, port) =>
  ok({
    op: 'ont-optical',
    took_ms: 180,
    result: { port, onts: [{ ont_id: row.ont_id, sn: row.sn, online: o.online, rx_power: o.rx_power, tx_power: o.tx_power, temperature: o.temperature, voltage: o.voltage }] },
  });

export const reboot = () => ok({ op: 'ont-reboot', took_ms: 250 });

export const olts = (rows, planCount) => {
  const list = rows.map((o) => ({
    name: o.name, vendor: o.vendor, product: o.product, protocol: o.protocol, host: o.host, svlan: o.svlan, iptv_vlan: o.iptv_vlan,
    comment: o.comment, added: clock.stamp(o.added), updated: clock.stamp(o.updated), has_pass: o.has_pass, readonly: o.readonly,
    operator: o.operator, ...o.extra,
  }));
  return ok({ count: list.length, olts: list, plans: planCount });
};
