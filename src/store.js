import { pool } from './db.js';
import * as clock from './clock.js';
import { canonicalGponSn } from './sn.js';
import { addressFor, cvlanFor, networkFor, PON_POOL } from './rules.js';

// ── Configuracion persistida (banderas y reloj) ──────────────────────────

const FLAGS_DEFAULT = { estricto_autofind: true, latencia_olt_ms: 0, pausado: false };
let flags = { ...FLAGS_DEFAULT };

export const getFlags = () => flags;

async function saveConfig(key, value) {
  await pool.query(
    'INSERT INTO sim_config (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
    [key, JSON.stringify(value)],
  );
}

export async function loadConfig() {
  const { rows } = await pool.query('SELECT key, value FROM sim_config');
  for (const row of rows) {
    if (row.key === 'flags') flags = { ...FLAGS_DEFAULT, ...row.value };
    if (row.key === 'clock') clock.setState(row.value);
  }
}

export async function setFlags(patch) {
  const next = { ...flags };
  for (const key of Object.keys(FLAGS_DEFAULT)) if (patch[key] !== undefined) next[key] = patch[key];
  flags = next;
  await saveConfig('flags', flags);
  return flags;
}

export const saveClock = () => saveConfig('clock', clock.getState());

// ── OLT y planes por defecto ──────────────────────────────────────────────

const pad2 = (n) => String(n).padStart(2, '0');

export const oltDefaults = (n, readonly = false) => ({
  name: `SIM-OLT-${pad2(n)}`,
  vendor: 'huawei',
  product: 'MA5800',
  protocol: 'ssh',
  host: `10.255.${(n >> 8) & 255}.${n & 255}`,
  svlan: 1000 + n,
  iptv_vlan: 200 + n,
  comment: readonly ? 'Simulada (solo lectura)' : 'Simulada',
  readonly,
});

export async function ensureOlt(c, olt) {
  await c.query(
    `INSERT INTO olts (name, vendor, product, protocol, host, svlan, iptv_vlan, comment, readonly, extra)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (name) DO NOTHING`,
    [
      olt.name, olt.vendor, olt.product, olt.protocol, olt.host, olt.svlan, olt.iptv_vlan, olt.comment,
      olt.readonly ?? false,
      JSON.stringify({ cvlan_stride: 16, cvlan_slots: 16, last_sync: { ok: true, in_sync: true } }),
    ],
  );
}

export async function ensureDefaults(c = pool) {
  for (const n of [1, 2, 3]) await ensureOlt(c, oltDefaults(n));
  await ensureOlt(c, oltDefaults(4, true));
  for (const [down, up] of [[100, 50], [200, 100], [300, 150]]) {
    await ensurePlan(c, { name: `plan_${down}_${up}`, down, up, comment: 'Plan por defecto del simulador' });
  }
}

const OLT_EDITABLE = ['vendor', 'product', 'protocol', 'host', 'svlan', 'iptv_vlan', 'comment', 'readonly', 'operator', 'up'];

export async function updateOlt(name, patch) {
  const sets = [];
  const params = [name];
  for (const key of OLT_EDITABLE) {
    if (patch[key] === undefined) continue;
    params.push(patch[key]);
    sets.push(`${key} = $${params.length}`);
  }
  if (!sets.length) return getOlt(name);
  return (await pool.query(`UPDATE olts SET ${sets.join(', ')}, updated = now() WHERE name = $1 RETURNING *`, params)).rows[0];
}

export async function deleteOlt(name) {
  await pool.query('DELETE FROM pons WHERE olt = $1', [name]);
  await pool.query('DELETE FROM autofind WHERE olt = $1', [name]);
  await pool.query('DELETE FROM olts WHERE name = $1', [name]);
}

export const oltUsage = () =>
  pool
    .query(
      `SELECT o.name,
              (SELECT count(*)::int FROM services s WHERE s.olt = o.name AND s.state <> 'deleted') AS servicios,
              (SELECT count(*)::int FROM pons p WHERE p.olt = o.name) AS pons
         FROM olts o ORDER BY o.name`,
    )
    .then((r) => new Map(r.rows.map((x) => [x.name, x])));

export const plansWithUsage = () =>
  pool
    .query('SELECT p.*, (SELECT count(*)::int FROM services s WHERE s.plan = p.name) AS usados FROM plans p ORDER BY p.name')
    .then((r) => r.rows);

export const listOlts = (c = pool) => c.query('SELECT * FROM olts ORDER BY name').then((r) => r.rows);
export const getOlt = (name, c = pool) => c.query('SELECT * FROM olts WHERE name = $1', [name]).then((r) => r.rows[0]);

// ── Planes ────────────────────────────────────────────────────────────────

export async function ensurePlan(c, { name, down, up, comment }) {
  await c.query(
    'INSERT INTO plans (name, down_mbps, up_mbps, comment) VALUES ($1,$2,$3,$4) ON CONFLICT (name) DO NOTHING',
    [name, down, up, comment ?? null],
  );
  return getPlan(c, name);
}

export const listPlans = (c = pool) => c.query('SELECT * FROM plans ORDER BY name').then((r) => r.rows);
export const getPlan = (c, name) =>
  name ? c.query('SELECT * FROM plans WHERE name = $1', [name]).then((r) => r.rows[0]) : Promise.resolve(undefined);
export const countServicesOfPlan = (name) =>
  pool.query('SELECT count(*)::int AS n FROM services WHERE plan = $1', [name]).then((r) => r.rows[0].n);

// ── Puertos PON ───────────────────────────────────────────────────────────

/** Devuelve el PON bloqueado para la transaccion; lo crea (con su /24) si no existe. */
export async function lockPon(c, olt, port, netIndex = null) {
  const select = () => c.query('SELECT * FROM pons WHERE olt = $1 AND port = $2 FOR UPDATE', [olt, port]);
  const found = (await select()).rows[0];
  if (found) return found;
  await c.query('SELECT pg_advisory_xact_lock(7001)');
  const next = netIndex ?? (await c.query('SELECT COALESCE(MAX(net_index), -1) + 1 AS n FROM pons')).rows[0].n;
  const net = networkFor(next);
  await c.query(
    `INSERT INTO pons (olt, port, cvlan, network, gateway, net_index, pool_size)
     VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (olt, port) DO NOTHING`,
    [olt, port, cvlanFor(port), net.network, net.gateway, next, PON_POOL],
  );
  return (await select()).rows[0];
}

export async function freeOntId(c, pon) {
  const { rows } = await c.query(
    `SELECT g AS id FROM generate_series(0, $3::int - 1) g
      WHERE NOT EXISTS (SELECT 1 FROM services WHERE olt = $1 AND pon = $2 AND ont_id = g AND state <> 'deleted')
      ORDER BY g LIMIT 1`,
    [pon.olt, pon.port, pon.pool_size],
  );
  return rows[0]?.id ?? null;
}

export const ipFor = (pon, ontId) => addressFor(pon.net_index, ontId);

// ── Servicios ─────────────────────────────────────────────────────────────

/** [VIVO] Resuelve por id, ref, SN, contrato, IPv4 o interfaz. */
export async function findService(c, key, { forUpdate = false } = {}) {
  const { rows } = await c.query(
    `SELECT * FROM services
      WHERE id = $1 OR ref = $1 OR contract = $1 OR ipv4_address = $1 OR iface = $1 OR sn = $2
      ORDER BY (id = $1) DESC, created, id LIMIT 1 ${forUpdate ? 'FOR UPDATE' : ''}`,
    [key, canonicalGponSn(key)],
  );
  return rows[0];
}

export const findByRef = (c, ref) => c.query('SELECT * FROM services WHERE ref = $1', [ref]).then((r) => r.rows[0]);

function serviceFilter({ olt, state, q, sn, contract } = {}) {
  const where = [];
  const params = [];
  const add = (sql, value) => {
    params.push(value);
    where.push(sql.replace('?', `$${params.length}`));
  };
  if (olt) add('olt = ?', olt);
  if (state) add('state = ?', state);
  if (sn) add('sn = ?', sn);
  if (contract) add('contract = ?', contract);
  if (q) {
    params.push(`%${q}%`);
    const p = `$${params.length}`;
    where.push(`(name ILIKE ${p} OR contract ILIKE ${p} OR sn ILIKE ${p} OR ref ILIKE ${p} OR id ILIKE ${p} OR ipv4_address ILIKE ${p})`);
  }
  return { sql: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
}

export async function listServices({ limit, offset, ...filter } = {}) {
  const { sql, params } = serviceFilter(filter);
  const page = `${limit ? `LIMIT ${Number(limit)}` : ''} ${offset ? `OFFSET ${Number(offset)}` : ''}`;
  return pool.query(`SELECT * FROM services ${sql} ORDER BY olt, pon, ont_id ${page}`, params).then((r) => r.rows);
}

export async function countServices(filter = {}) {
  const { sql, params } = serviceFilter(filter);
  return pool.query(`SELECT count(*)::int AS n FROM services ${sql}`, params).then((r) => r.rows[0].n);
}

const SERVICE_COLUMNS = [
  'id', 'ref', 'sn', 'name', 'contract', 'comment', 'olt', 'pon', 'ont_id', 'svlan', 'cvlan', 'user_vlan', 'iface',
  'ipv4_network', 'ipv4_gateway', 'ipv4_address', 'ipv6', 'plan', 'iptv', 'expires', 'expires_at', 'state',
  'auto_suspended', 'online', 'olt_service_ports', 'ont', 'caso', 'created', 'updated',
];
const JSON_COLUMNS = ['ipv6', 'olt_service_ports', 'ont'];

export const SERVICE_INSERT_COLUMNS = SERVICE_COLUMNS;
export const SERVICE_JSON_COLUMNS = JSON_COLUMNS;

export async function bulkInsert(c, table, cols, rows, jsonCols = [], size = 500) {
  for (let i = 0; i < rows.length; i += size) {
    const params = [];
    const values = rows.slice(i, i + size).map(
      (row) =>
        `(${cols
          .map((col) => {
            const v = row[col] ?? null;
            params.push(v !== null && jsonCols.includes(col) ? JSON.stringify(v) : v);
            return `$${params.length}`;
          })
          .join(',')})`,
    );
    await c.query(`INSERT INTO ${table} (${cols.join(',')}) VALUES ${values.join(',')}`, params);
  }
}

export const insertService = (c, row) => bulkInsert(c, 'services', SERVICE_COLUMNS, [row], JSON_COLUMNS);

const PATCHABLE = new Set([
  'ref', 'name', 'contract', 'comment', 'plan', 'expires', 'expires_at', 'state', 'auto_suspended', 'online', 'ipv6',
]);

export async function patchService(c, id, patch) {
  const sets = [];
  const params = [id];
  for (const [col, value] of Object.entries(patch)) {
    if (!PATCHABLE.has(col)) throw new Error(`Columna no editable: ${col}`);
    params.push(col === 'ipv6' && value !== null ? JSON.stringify(value) : value);
    sets.push(`${col} = $${params.length}`);
  }
  params.push(clock.now());
  sets.push(`updated = $${params.length}`);
  return (await c.query(`UPDATE services SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, params)).rows[0];
}

export const deleteService = (c, id) => c.query('DELETE FROM services WHERE id = $1', [id]);

export async function addEvent(c, serviceId, action, origen, antes, despues) {
  await c.query(
    'INSERT INTO service_events (service_id, action, origen, antes, despues) VALUES ($1,$2,$3,$4,$5)',
    [serviceId, action, origen, antes ? JSON.stringify(antes) : null, despues ? JSON.stringify(despues) : null],
  );
}

/** [DOC] El router suspende el servicio el dia de `expires`. */
export async function sweepExpired(c = pool) {
  const { rows } = await c.query(
    `UPDATE services SET state = 'suspended', auto_suspended = true, updated = $1
      WHERE state = 'active' AND expires_at IS NOT NULL AND expires_at <= $1 RETURNING id`,
    [clock.now()],
  );
  for (const r of rows) {
    await addEvent(c, r.id, 'expires-suspend', 'reloj', { state: 'active' }, { state: 'suspended' });
  }
  return rows.length;
}

// ── ONT sin registrar ─────────────────────────────────────────────────────

export const listAutofind = (olt) =>
  pool
    .query(`SELECT * FROM autofind ${olt ? 'WHERE olt = $1' : ''} ORDER BY olt, pon, sn`, olt ? [olt] : [])
    .then((r) => r.rows);
export const getAutofind = (c, olt, sn) =>
  c.query('SELECT * FROM autofind WHERE olt = $1 AND sn = $2', [olt, sn]).then((r) => r.rows[0]);
export const putAutofind = (c, a) =>
  c.query(
    `INSERT INTO autofind (olt, sn, pon, vendor, model, software, seen_at) VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (olt, sn) DO UPDATE SET pon = EXCLUDED.pon, vendor = EXCLUDED.vendor, model = EXCLUDED.model,
       software = EXCLUDED.software, seen_at = EXCLUDED.seen_at`,
    [a.olt, a.sn, a.pon, a.vendor ?? 'HWTC', a.model ?? 'HG8145V5', a.software ?? 'V5R020C10', a.seen_at ?? clock.now()],
  );
export const delAutofind = (c, olt, sn) => c.query('DELETE FROM autofind WHERE olt = $1 AND sn = $2', [olt, sn]);

// ── Reinicio ──────────────────────────────────────────────────────────────

/** Vacia el escenario (servicios, autofind, historial, casos). Con `todo` tambien PON, planes y OLT. */
export async function resetScenario(c, { todo = false, bitacora = false } = {}) {
  await c.query('TRUNCATE services, autofind, seed_cases, seed_runs');
  await c.query('TRUNCATE service_events RESTART IDENTITY');
  if (bitacora) await c.query('TRUNCATE request_log RESTART IDENTITY');
  if (todo) await c.query('TRUNCATE pons, plans, olts');
}
