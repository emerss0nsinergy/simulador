import * as clock from '../../domain/clock.js';
import { BngError } from '../../domain/errors.js';
import { cvlanFor, formatService, hostnameFor, macFor, neighFor, planEnvelope } from '../../domain/rules.js';
import { prefixOf } from '../../domain/topology.js';
import { networkHealth, serverHealth, servicesHealth } from '../../domain/routerHealth.js';
import { POLL_DEFAULT, VENDORS, compatibility } from '../../domain/oltCompat.js';

// Forma JSON del BNG real, capturada del router de laboratorio (test/muestras). Marcas: [VIVO] forma verificada,
// [INF] valor deducido. Aqui no hay reglas ni consultas. Varias respuestas NO traen `ok`/`code` [VIVO]: status,
// plan-list, networks, iface-list, olts, active, alerts y health.

export const ok = (extra = {}) => ({ ok: true, code: 200, ...extra });

const stampOf = (d) => clock.stamp(d);
const epoch = (d) => Math.floor(new Date(d).getTime() / 1000);

export const serviceView = (row, live = true) =>
  formatService(row, { live, at: clock.now(), stamp: clock.stamp, leaseStamp: clock.leaseStamp });

/** Sobre `{service, plan}` que devuelven service-get/add/set/suspend/resume. */
export const envelope = ({ service, plan }, extra = {}) => ok({ service: serviceView(service), plan: planEnvelope(plan, stampOf), ...extra });

/** [DOC] `service-del`: `{ok, code, message, olt, service:{id, name, state}}`; `state` es el que tenia al borrarse [INF]. */
export const serviceDeleted = ({ row, olt }) =>
  ok({ message: 'Service deleted', olt, service: { id: row.id, name: row.name, state: row.state } });

export const ROUTER_VERSION = '1.2.84';

export const status = ({ interfaces }) => ({
  api: 'DTVSOL DHCP API v1.0',
  router_version: ROUTER_VERSION,
  dhcp_service: 'running',
  total_clients: 0, // sin clientes por MAC: el simulador solo tiene servicios GPON
  online_clients: 0,
  per_network: {},
  interfaces,
  antispoof: 'strict',
  server_time: clock.stamp(),
});

export const planList = (rows) => ({
  count: rows.length,
  plans: rows.map((p) => ({ ...planEnvelope(p, stampOf), clients: p.usados ?? 0 })),
});

const UNREGISTERED_NEXT = 'POST /services {ref, sn, olt, pon, plan|down_mbps+up_mbps, name, ...}';

export const unregistered = ({ onts, errors }) =>
  ok({
    count: onts.length,
    onts: onts.map((r) => ({
      olt: r.olt, pon: r.pon, sn: r.sn, vendor: r.vendor, model: r.model, software: r.software, seen_at: clock.stamp(r.seen_at),
      seen_t: epoch(r.seen_at), svlan: r.svlan, cvlan: cvlanFor(r.pon),
    })),
    errors,
    next: UNREGISTERED_NEXT,
  });

export const serviceList = ({ rows, states }, { live }) =>
  ok({ count: rows.length, states, pending_plan: 0, services: rows.map((row) => serviceView(row, live)) });

/** [VIVO] `cidr` es el prefijo como entero (24); el CIDR completo viene en `network`. */
export const networks = (pools) => {
  const list = pools.map((p) => {
    const prefix = prefixOf(p.gateway);
    return {
      iface: p.iface, gateway: p.gateway, subnet: `${prefix}.0`, mask: '255.255.255.0', cidr: 24, network: p.network,
      bcast: `${prefix}.255`, ipv6: null, gateway6: null,
    };
  });
  return { count: list.length, networks: list };
};

/** [VIVO] Conectividad (ARP), no reserva: solo cuenta servicios en linea como usados; las demas IP son "libres". */
export const ipInfo = (pools, wanted) => {
  const list = pools
    .filter((p) => !wanted || p.network === wanted)
    .map((p) => {
      const prefix = prefixOf(p.gateway);
      const used = p.slots
        .filter((s) => s.state === 'online')
        .map((s) => ({ ip: s.ip, mac: s.mac, hostname: hostnameFor(s.sn), service: s.id }));
      const online = new Set(p.slots.filter((s) => s.state === 'online').map((s) => s.ont_id));
      const free = [];
      for (let i = 0; i < p.pool_size && free.length < 10; i++) if (!online.has(i)) free.push(`${prefix}.${2 + i}`);
      return {
        network: p.network, iface: p.iface, gateway: p.gateway,
        total_assignable: p.pool_size, used_count: used.length, free_count: p.pool_size - used.length,
        used, next_free: free, unregistered_seen: [], // [INF] siempre vacio: el simulador no modela dispositivos sin registrar
      };
    });
  if (wanted && !list.length) throw new BngError(404, `Network ${wanted} not found on this router`);
  return ok({ count: list.length, networks: list });
};

const IFACE_FIELDS = ['name', 'type', 'status', 'parent', 'ips', 'ips6', 'vlan_id', 'vlan_proto'];
export const ifaceList = (rows) => ({ interfaces: rows.map((r) => Object.fromEntries(IFACE_FIELDS.map((k) => [k, r[k]]))) });

/** [INF] Una ONT sin enlace que cambio hace menos de 10 minutos aun se ve como `recent`. */
const RECENT_MS = 10 * 60 * 1000;

/**
 * [VIVO] Respuesta plana con `summary`, `clients[]` y `dynamic_leases[]`. Los servicios GPON son filas con `service`,
 * `service_state` y `adopted`; `registered` cuenta solo clientes por MAC (0 aqui). `mac_mismatch` es siempre false [INF].
 * Un filtro de estado inexistente da `clients:[]` y el resumen completo.
 */
export const active = (rows, wanted) => {
  const now = clock.now().getTime();
  const clients = rows.map((s) => {
    const on = Boolean(s.online && ['active', 'adopted'].includes(s.state));
    const state = on ? 'online' : now - new Date(s.updated).getTime() < RECENT_MS ? 'recent' : 'offline';
    const mac = macFor(s.sn);
    return {
      mac, ip: s.ipv4_address, hostname: hostnameFor(s.sn), iface: s.iface, status: state, neigh_state: neighFor(on),
      seen_mac: mac, mac_mismatch: false, adopted: s.state === 'adopted', service: s.id, service_state: s.state === 'adopted' ? 'active' : s.state,
    };
  });
  const count = (state) => clients.filter((c) => c.status === state).length;
  return {
    summary: { registered: 0, services: clients.length, online: count('online'), recent: count('recent'), offline: count('offline'), dynamic_active_leases: 0 },
    clients: clients.filter((c) => !wanted || c.status === wanted),
    dynamic_leases: [],
  };
};

export const alerts = (list) => ({ count: list.length, generated: clock.stamp(), alerts: list });

/** [VIVO] `ok` es `critical === 0`: con avisos o informacion sigue en true. */
export const doctor = (findings) => {
  const counts = { critical: 0, warning: 0, info: 0 };
  for (const f of findings) counts[f.severity]++;
  return { ok: counts.critical === 0, code: 200, generated: clock.stamp(), count: findings.length, counts, findings };
};

export const HEALTH_AREAS = ['olt', 'onu', 'network', 'server', 'services'];

/** [VIVO] Un area desconocida es 400 sin `code` en el cuerpo. */
export function checkArea(area) {
  if (area && !HEALTH_AREAS.includes(area)) throw new BngError(400, 'area is one of olt, onu, network, server, services', {}, 'nocode');
}

const withKeys = (obj, keys) => Object.fromEntries(keys.filter((k) => obj[k]).map((k) => [k, obj[k]]));

/** [VIVO] Forma de cada area. [INF] Red, servidor y servicios del router son valores fijos de un servidor sano. */
export const health = (snap, area) => {
  const generated = clock.stamp();
  const areas = {
    olt: {
      olts: snap.olts.map((o) => ({
        name: o.name, operator: Boolean(o.operator), readonly: Boolean(o.readonly), new_ours: false,
        collector: { ok: o.up, at: generated, age_s: 10, took_ms: 800, error: o.up ? null : 'connection timed out', watched: o.onts },
        ports: o.ports, ports_in_use: o.portsInUse, ports_dark: o.darkPorts, boards: o.boards, onts: o.onts, online: o.online,
        waiting: o.waiting, autofind_unavailable: null, errors: [],
      })),
    },
    onu: {
      olts: snap.olts.map((o) => ({
        olt: o.name, at: epoch(snap.at), total: o.onts, states: { offline: o.onts - o.online, online: o.online },
        offline_causes: withKeys(o.causes, ['los', 'dying_gasp', 'unknown']), light: o.light, weakest: o.weakest,
      })),
    },
    network: networkHealth(generated),
    server: serverHealth(generated, Math.floor(process.uptime())),
    services: servicesHealth({ served: snap.ifaces, active: snap.services.active, adopted: snap.services.adopted }),
  };
  return area ? { ok: true, generated, area, health: areas[area] } : { ok: true, generated, areas };
};

/** [VIVO] `result.onts[]` con rx/tx, recepcion en la OLT, temperatura, voltaje y corriente de polarizacion. */
export const optical = ({ row, olt, optical: o }, port) =>
  ok({
    op: 'ont-optical',
    olt,
    took_ms: 180,
    result: {
      port, count: 1,
      onts: [{ fsp: port, ont_id: row.ont_id, rx_dbm: o.rx_dbm, tx_dbm: o.tx_dbm, olt_rx_dbm: o.olt_rx_dbm, temperature: o.temperature, voltage: o.voltage, bias_ma: o.bias_ma }],
    },
    error: null,
  });

export const reboot = () => ok({ op: 'ont-reboot', took_ms: 250 });

const NTP_CMDS = ['ntp-service unicast-server 10.0.0.1', 'ntp-service unicast-server 10.0.0.2'];

/** Una OLT del registro del BNG [VIVO]; `user` y `snmp` son secretos reales, aqui valores de relleno [INF]. */
const oltEntry = (o, index) => ({
  name: o.name, vendor: o.vendor, protocol: o.protocol, added: clock.stamp(o.added), host: o.host, user: 'admin',
  ...(o.svlan != null ? { svlan: o.svlan } : {}), cvlan_base: 100, iptv_vlan: o.iptv_vlan ?? null,
  ...(o.comment ? { comment: o.comment } : {}), product: o.product, updated: clock.stamp(o.updated), snmp: 'public',
  readonly: Boolean(o.readonly), operator: Boolean(o.operator), cvlan_stride: 16, cvlan_slots: 16, cvlan_slots_confirm: true,
  olt_no: index + 1, has_pass: Boolean(o.has_pass), last_sync: null, poll: POLL_DEFAULT,
  config_backup_on: false, config_backup_on_request: false, config_backup_why: 'Configuration backup is not requested for this OLT',
  autosave: null, ntp: null, ntp_cmds: NTP_CMDS,
});

export const olts = (rows, planCount) => ({
  count: rows.length,
  olts: rows.map(oltEntry),
  headroom: 1,
  plans: planCount,
  compatibility: compatibility(rows, epoch(clock.now())),
  vendors: VENDORS,
  poll_default: POLL_DEFAULT,
});
