import { createHash } from 'node:crypto';
import { Router } from 'express';
import { pool } from './db.js';
import * as store from './store.js';
import * as clock from './clock.js';
import { BngError } from './errors.js';
import { macFor } from './rules.js';

// Lecturas derivadas del estado. Marcas: [VIVO] forma verificada, [INF] deducida.

const ok = (extra = {}) => ({ ok: true, code: 200, ...extra });
const str = (v) => String(Array.isArray(v) ? v[0] : (v ?? '')).trim();
const prefixOf = (gateway) => gateway.replace(/\.1$/, '');

/** [VIVO] `cidr` de `networks` es solo el prefijo ("24"); el CIDR completo viene en `network`. */
const networkView = (p) => ({
  iface: `vlan${p.cvlan}`,
  gateway: p.gateway,
  subnet: `${prefixOf(p.gateway)}.0`,
  mask: '255.255.255.0',
  cidr: '24',
  network: p.network,
  bcast: `${prefixOf(p.gateway)}.255`,
  ipv6: null,
  gateway6: null,
  olt: p.olt,
  pon: p.port,
});

const listPons = () => pool.query('SELECT * FROM pons ORDER BY net_index').then((r) => r.rows);
const liveRows = () =>
  pool
    .query("SELECT olt, pon, ont_id, ipv4_address, state, online, sn, name, ipv4_network, iface FROM services WHERE state <> 'deleted'")
    .then((r) => r.rows);

async function networks() {
  const networks = (await listPons()).map(networkView);
  return ok({ count: networks.length, networks });
}

/** [VIVO] Conectividad (ARP), no reserva: solo cuenta servicios activos y en linea como usados. */
async function ipInfo(q) {
  const wanted = str(q.network);
  const [pons, services] = await Promise.all([listPons(), liveRows()]);
  const byPon = new Map();
  for (const s of services) (byPon.get(`${s.olt}|${s.pon}`) ?? byPon.set(`${s.olt}|${s.pon}`, []).get(`${s.olt}|${s.pon}`)).push(s);
  const result = pons
    .filter((p) => !wanted || p.network === wanted)
    .map((p) => {
      const rows = byPon.get(`${p.olt}|${p.port}`) ?? [];
      const reserved = new Set(rows.map((s) => s.ont_id));
      const used = rows.filter((s) => s.state === 'active' && s.online).map((s) => ({ ip: s.ipv4_address, mac: macFor(s.sn), hostname: null }));
      const free = [];
      for (let i = 0; i < p.pool_size && free.length < 10; i++) if (!reserved.has(i)) free.push(`${prefixOf(p.gateway)}.${2 + i}`);
      return {
        network: p.network, cidr: p.network, iface: `vlan${p.cvlan}`, gateway: p.gateway,
        total_assignable: p.pool_size, used_count: used.length, free_count: p.pool_size - reserved.size,
        used, free, next_free: free, unregistered_seen: [],
      };
    });
  return ok({ count: result.length, networks: result });
}

async function ifaceList() {
  const pons = await listPons();
  const byVlan = new Map();
  for (const p of pons) (byVlan.get(p.cvlan) ?? byVlan.set(p.cvlan, []).get(p.cvlan)).push(`${p.gateway}/24`);
  const interfaces = [
    { name: 'bond0', type: 'physical', status: 'UP', parent: '', ips: [], ips6: [], vlan_id: null, vlan_proto: null },
    ...[...byVlan].sort((a, b) => a[0] - b[0]).map(([vlan, ips]) => ({
      name: `vlan${vlan}`, type: 'vlan', status: 'UP', parent: 'bond0', ips, ips6: [], vlan_id: vlan, vlan_proto: '802.1Q',
    })),
  ];
  return ok({ count: interfaces.length, interfaces });
}

/** [VIVO] El estado viaja como `status`; trae `summary` y no `count`. [INF] Los servicios GPON se tratan como clientes vistos. */
async function active(q) {
  const wanted = str(q.state);
  const rows = (await liveRows()).filter((s) => s.state !== 'adopted');
  const clients = rows
    .map((s) => {
      const online = s.online && s.state === 'active';
      const mac = macFor(s.sn);
      return { mac, ip: s.ipv4_address, status: online ? 'online' : 'offline', network: s.ipv4_network, iface: s.iface, seen_mac: online ? mac : null };
    })
    .filter((c) => !wanted || c.status === wanted);
  const online = clients.filter((c) => c.status === 'online').length;
  return ok({
    summary: { registered: rows.length, online, recent: 0, offline: rows.length - online, dynamic_active_leases: 0 },
    clients,
  });
}

/** Hallazgos comunes de `alerts` y `doctor`, calculados del estado actual. */
async function findings() {
  const [olts, perOlt] = await Promise.all([
    store.listOlts(),
    pool.query("SELECT olt, state, count(*)::int AS n FROM services WHERE state IN ('error','adopted','deleted') GROUP BY olt, state"),
  ]);
  const out = [];
  for (const o of olts) {
    if (!o.up) out.push({ severity: 'critical', area: 'olt', type: 'olt', problem: `OLT ${o.name} sin respuesta`, detail: 'El colector no pudo abrir sesion.', fix: 'Revisar conectividad con la OLT.' });
    if (o.readonly) out.push({ severity: 'info', area: 'olt', type: 'olt', problem: `OLT ${o.name} en solo lectura`, detail: 'No admite altas ni cambios.', fix: 'Quitar la marca readonly si debe operarse.' });
  }
  for (const r of perOlt.rows) {
    const sev = r.state === 'error' ? 'warning' : 'info';
    out.push({ severity: sev, area: 'services', type: 'service', problem: `${r.n} servicio(s) en estado ${r.state} en ${r.olt}`, detail: 'Estado no operativo.', fix: 'Revisar los servicios afectados.' });
  }
  return out;
}

async function alerts() {
  const list = (await findings()).filter((f) => f.severity !== 'info').map((f) => ({ severity: f.severity, type: f.type, message: f.problem }));
  return ok({ count: list.length, generated: clock.stamp(), alerts: list });
}

/** [VIVO] `doctor` responde siempre 200; `ok:false` significa que hay hallazgos. */
async function doctor() {
  const list = await findings();
  const counts = { critical: 0, warning: 0, info: 0 };
  for (const f of list) counts[f.severity]++;
  return { ok: counts.critical + counts.warning === 0, code: 200, generated: clock.stamp(), count: list.length, counts, findings: list };
}

/**
 * [VIVO 2026-11-28 en el adaptador del detector] `areas.olt.olts[]` (name, collector, ports_dark, onts, online) y
 * `areas.onu.olts[]` (olt, offline_causes, light). El resto de campos es [INF].
 */
async function health(q) {
  const area = str(q.area);
  const AREAS = ['olt', 'onu', 'network', 'server', 'services'];
  if (area && !AREAS.includes(area)) throw new BngError(400, `Unknown area '${area}'`);
  const [olts, services] = await Promise.all([store.listOlts(), liveRows()]);
  const per = new Map(olts.map((o) => [o.name, { onts: 0, online: 0, offline: 0, ponsAlive: new Map() }]));
  for (const s of services) {
    const e = per.get(s.olt);
    if (!e) continue;
    const isOn = s.online && s.state === 'active';
    e.onts++;
    if (isOn) e.online++;
    else if (s.state === 'active') e.offline++;
    const alive = e.ponsAlive.get(s.pon) ?? false;
    e.ponsAlive.set(s.pon, alive || isOn);
  }
  const areas = {
    olt: {
      olts: olts.map((o) => {
        const e = per.get(o.name);
        return {
          name: o.name,
          collector: o.up ? { ok: true, last: clock.stamp() } : { ok: false, error: 'timeout' },
          ports_dark: [...e.ponsAlive].filter(([, alive]) => !alive).map(([port]) => port),
          onts: e.onts,
          online: e.online,
        };
      }),
    },
    onu: {
      olts: olts.map((o) => {
        const e = per.get(o.name);
        return { olt: o.name, offline_causes: e.offline ? { los: e.offline } : [], light: { normal: e.online, weak: 0, too_weak: 0 } };
      }),
    },
    network: { pons: (await listPons()).length },
    server: { uptime_s: Math.floor(process.uptime()), load: [0.1, 0.1, 0.1] },
    services: {
      total: services.length,
      active: services.filter((s) => s.state === 'active').length,
      suspended: services.filter((s) => s.state === 'suspended').length,
    },
  };
  return area
    ? ok({ generated: clock.stamp(), area, health: areas[area] })
    : ok({ generated: clock.stamp(), areas });
}

/** [INF] Nombres de los campos de `result.onts[]` (la doc no los especifica). Valores deterministas por SN. */
async function ontOptical(q) {
  const olt = str(q.olt);
  const port = str(q.port);
  const ontId = Number(str(q.ont_id));
  const oltRow = await store.getOlt(olt);
  if (!oltRow) throw new BngError(404, `No OLT '${olt}' registered`);
  if (!oltRow.up) throw new BngError(502, `OLT '${olt}' did not respond`);
  const svc = (await pool.query("SELECT * FROM services WHERE olt = $1 AND pon = $2 AND ont_id = $3 AND state <> 'deleted'", [olt, port, ontId])).rows[0];
  if (!svc) throw new BngError(404, `No ONT ${ontId} in ${olt} ${port}`);
  const n = parseInt(createHash('sha1').update(svc.sn).digest('hex').slice(0, 4), 16);
  const online = svc.online && svc.state === 'active';
  return ok({
    op: 'ont-optical',
    took_ms: 180,
    result: {
      port,
      onts: [{
        ont_id: ontId, sn: svc.sn, online,
        rx_power: online ? -(180 + (n % 80)) / 10 : null, tx_power: online ? 2.1 : null,
        temperature: online ? 38 + (n % 12) : null, voltage: online ? 3.3 : null,
      }],
    },
  });
}

async function ontReboot(q) {
  await ontOptical(q);
  return ok({ op: 'ont-reboot', took_ms: 250 });
}

/** Sin clientes por MAC en el simulador: la lista esta vacia y cualquier consulta puntual es 404. */
const listClients = async () => ok({ count: 0, clients: {} });
const getClient = async (q) => {
  throw new BngError(404, `No client '${str(q.mac)}'`);
};

export const readerActions = {
  networks,
  'ip-info': ipInfo,
  'iface-list': ifaceList,
  active,
  connected: active,
  alerts,
  doctor,
  'olt-ont-optical': ontOptical,
  'olt-ont-reboot': ontReboot,
  list: listClients,
  get: getClient,
};

/** Rutas REST sin `?action=`: `/health` y las graficas (sin muestras, como un BNG recien instalado). */
export const readerRoutes = Router();
readerRoutes.get('/health', async (req, res) => res.json(await health(req.query)));

const noSamples = (target) => (_req, res) =>
  res.status(404).json({ error: `No RRD data for '${target(_req)}' yet (el simulador no genera graficas)` });
readerRoutes.get('/graph/oltport', noSamples((r) => `${str(r.query.olt)}:${str(r.query.port)}`));
readerRoutes.get('/graph/:target', noSamples((r) => r.params.target));
readerRoutes.get('/services/:id/graph', noSamples((r) => r.params.id));
