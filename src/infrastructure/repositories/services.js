import { pool, bulkInsert } from '../db.js';
import * as clock from '../../domain/clock.js';
import { canonicalGponSn } from '../../domain/sn.js';
import { serviceId } from '../../domain/rules.js';

// Servicios GPON: consultas, escritura y barridos del reloj. Ninguna regla de negocio vive aqui.

const SERVICE_COLUMNS = [
  'id', 'ref', 'sn', 'name', 'contract', 'comment', 'olt', 'pon', 'ont_id', 'svlan', 'cvlan', 'user_vlan', 'iface',
  'ipv4_network', 'ipv4_gateway', 'ipv4_address', 'ipv6', 'plan', 'iptv', 'expires', 'expires_at', 'state',
  'auto_suspended', 'online', 'olt_service_ports', 'ont', 'caso', 'created', 'updated',
];
const JSON_COLUMNS = ['ipv6', 'olt_service_ports', 'ont'];

export const SERVICE_INSERT_COLUMNS = SERVICE_COLUMNS;
export const SERVICE_JSON_COLUMNS = JSON_COLUMNS;

const ALIVE = "state <> 'deleted'";

// ── Lectura ───────────────────────────────────────────────────────────────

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
export const findBySn = (c, olt, sn) => c.query(`SELECT * FROM services WHERE olt = $1 AND sn = $2 AND ${ALIVE}`, [olt, sn]).then((r) => r.rows[0]);
export const ontIdTaken = (c, olt, pon, ontId) =>
  c.query(`SELECT 1 FROM services WHERE olt = $1 AND pon = $2 AND ont_id = $3 AND ${ALIVE}`, [olt, pon, ontId]).then((r) => r.rowCount > 0);
/** ont_id ocupados de un PON. */
export const ontIdsOf = (c, olt, pon) =>
  c.query(`SELECT ont_id FROM services WHERE olt = $1 AND pon = $2 AND ${ALIVE}`, [olt, pon]).then((r) => r.rows.map((x) => x.ont_id));
/** Servicios de un caso (p. ej. el relleno de un pool), opcionalmente de una OLT o un PON. */
export function fillRows(c, { caso, olt, pon }) {
  const params = [caso];
  const where = ['caso = $1'];
  if (olt) { params.push(olt); where.push(`olt = $${params.length}`); }
  if (pon) { params.push(pon); where.push(`pon = $${params.length}`); }
  return c.query(`SELECT id, state, olt, pon FROM services WHERE ${where.join(' AND ')} FOR UPDATE`, params).then((r) => r.rows);
}
export const ipTaken = (c, address) => c.query(`SELECT 1 FROM services WHERE ipv4_address = $1 AND ${ALIVE}`, [address]).then((r) => r.rowCount > 0);
/** Un id esta usado si lo lleva un servicio o lo llevo uno dado de baja ([DOC] "el id nunca se reutiliza"). */
const idUsed = (c, id) =>
  c.query('SELECT 1 FROM services WHERE id = $1 UNION ALL SELECT 1 FROM service_id_tombstones WHERE id = $1', [id]).then((r) => r.rowCount > 0);

/** Primer id libre para un SN: el estable por SN, luego el salado con la OLT y luego uno por generacion. */
export async function freshServiceId(c, sn, olt) {
  for (const id of [serviceId(sn), serviceId(sn, olt)]) if (!(await idUsed(c, id))) return id;
  for (let n = 1; ; n++) {
    const id = serviceId(sn, `${olt}|${n}`);
    if (!(await idUsed(c, id))) return id;
  }
}

function serviceFilter({ olt, state, states, q, sn, contract } = {}) {
  const where = [];
  const params = [];
  const add = (sql, value) => {
    params.push(value);
    where.push(sql.replace('?', `$${params.length}`));
  };
  if (olt) add('olt = ?', olt);
  if (states) add('state = ANY(?)', states);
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

/** Proyeccion ligera de todos los servicios vivos para las vistas de red y monitoreo. */
export const snapshot = (c = pool) =>
  c
    .query(
      `SELECT id, olt, pon, ont_id, ipv4_address, ipv4_network, iface, state, online, sn, name, contract, plan, rx_power, outage, caso, created, updated
         FROM services WHERE ${ALIVE}`,
    )
    .then((r) => r.rows);

export const stateCounts = () =>
  pool.query('SELECT olt, state, count(*)::int AS n FROM services GROUP BY olt, state ORDER BY olt, state').then((r) => r.rows);

// ── Escritura ─────────────────────────────────────────────────────────────

export const insertService = (c, row) => bulkInsert(c, 'services', SERVICE_COLUMNS, [row], JSON_COLUMNS);
export async function deleteService(c, id) {
  await c.query('INSERT INTO service_id_tombstones (id) VALUES ($1) ON CONFLICT (id) DO NOTHING', [id]);
  await c.query('DELETE FROM services WHERE id = $1', [id]);
}

const PATCHABLE = new Set([
  'ref', 'name', 'contract', 'comment', 'plan', 'expires', 'expires_at', 'state', 'auto_suspended', 'online', 'ipv6',
  'rx_power', 'outage', 'reboot_until',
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

// ── Barridos del reloj ────────────────────────────────────────────────────

/** [DOC] El router suspende el servicio el dia de `expires`. Devuelve los ids suspendidos. */
export async function sweepExpired(c = pool) {
  const { rows } = await c.query(
    `UPDATE services SET state = 'suspended', auto_suspended = true, updated = $1
      WHERE state = 'active' AND expires_at IS NOT NULL AND expires_at <= $1 RETURNING id`,
    [clock.now()],
  );
  return rows.map((r) => r.id);
}

/** La ONT que se reinicio vuelve a estar en linea al cumplirse `reboot_until` (salvo que siga en una caida de red). */
export async function sweepReboots(c = pool) {
  const { rows } = await c.query(
    `UPDATE services SET online = CASE WHEN outage IS NULL THEN true ELSE online END, reboot_until = NULL, updated = $1
      WHERE reboot_until IS NOT NULL AND reboot_until <= $1 RETURNING id`,
    [clock.now()],
  );
  return rows.map((r) => r.id);
}

// ── Caidas de red simuladas (escenarios) ──────────────────────────────────

/** Deja sin enlace los servicios en linea del alcance y les pone la marca `tag` ('pon' | 'olt' | 'ont'). */
export async function markOffline(c, tag, { olt, pon = null, ids = null }) {
  const params = [tag, clock.now()];
  const where = ["state = 'active'", 'online', 'outage IS NULL'];
  if (olt) { params.push(olt); where.push(`olt = $${params.length}`); }
  if (pon) { params.push(pon); where.push(`pon = $${params.length}`); }
  if (ids) { params.push(ids); where.push(`id = ANY($${params.length})`); }
  const { rowCount } = await c.query(`UPDATE services SET online = false, outage = $1, updated = $2 WHERE ${where.join(' AND ')}`, params);
  return rowCount;
}

/** Quita las caidas (todas, o solo las de `tag`/`olt`/`pon`) y devuelve los servicios al estado en linea. */
export async function clearOutage(c, { tag = null, olt = null, pon = null, id = null } = {}) {
  const params = [clock.now()];
  const where = ['outage IS NOT NULL'];
  if (id) { params.push(id); where.push(`id = $${params.length}`); }
  if (tag) { params.push(tag); where.push(`outage = $${params.length}`); }
  if (olt) { params.push(olt); where.push(`olt = $${params.length}`); }
  if (pon) { params.push(pon); where.push(`pon = $${params.length}`); }
  const { rowCount } = await c.query(`UPDATE services SET online = true, outage = NULL, updated = $1 WHERE ${where.join(' AND ')}`, params);
  return rowCount;
}

export const pickOnlineIds = (c, count, olt = null) =>
  c
    .query(
      `SELECT id FROM services WHERE state = 'active' AND online AND outage IS NULL ${olt ? 'AND olt = $2' : ''} ORDER BY random() LIMIT $1`,
      olt ? [count, olt] : [count],
    )
    .then((r) => r.rows.map((x) => x.id));

/** Caidas por alcance (PON, OLT, ONT al azar); las ONT con causa propia (`ont-*`) se listan una a una en `ontOutages`. */
export const outageSummary = () =>
  pool
    .query("SELECT outage, olt, pon, count(*)::int AS n FROM services WHERE outage IS NOT NULL AND outage NOT LIKE 'ont-%' GROUP BY outage, olt, pon ORDER BY olt, pon")
    .then((r) => r.rows);

export const ontOutages = () =>
  pool
    .query("SELECT id, name, sn, olt, pon, ont_id, outage FROM services WHERE outage LIKE 'ont-%' ORDER BY olt, pon, ont_id")
    .then((r) => r.rows);

// ── Reinicio del escenario ────────────────────────────────────────────────

/** Vacia el escenario (servicios, autofind, historial, casos). Con `todo` tambien PON, planes, OLT y reglas de fallo. */
export async function resetScenario(c, { todo = false, bitacora = false } = {}) {
  await c.query('TRUNCATE services, autofind, seed_cases, seed_runs, service_id_tombstones');
  await c.query('TRUNCATE service_events RESTART IDENTITY');
  if (bitacora) await c.query('TRUNCATE request_log RESTART IDENTITY');
  if (todo) await c.query('TRUNCATE pons, plans, olts, fault_rules RESTART IDENTITY');
}
