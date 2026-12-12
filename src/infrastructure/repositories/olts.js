import { pool } from '../db.js';
import { DEFAULT_CHASSIS } from '../../domain/chassis.js';

const pad2 = (n) => String(n).padStart(2, '0');

/** OLT por defecto `SIM-OLT-NN`. */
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

export const listOlts = (c = pool) => c.query('SELECT * FROM olts ORDER BY name').then((r) => r.rows);
export const getOlt = (name, c = pool) => c.query('SELECT * FROM olts WHERE name = $1', [name]).then((r) => r.rows[0]);

export async function ensureOlt(c, olt) {
  await c.query(
    `INSERT INTO olts (name, vendor, product, protocol, host, svlan, iptv_vlan, comment, readonly, extra, chassis)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (name) DO NOTHING`,
    [
      olt.name, olt.vendor, olt.product, olt.protocol, olt.host, olt.svlan, olt.iptv_vlan, olt.comment,
      olt.readonly ?? false,
      JSON.stringify({ cvlan_stride: 16, cvlan_slots: 16, last_sync: { ok: true, in_sync: true } }),
      JSON.stringify(olt.chassis ?? DEFAULT_CHASSIS),
    ],
  );
}

const EDITABLE = ['vendor', 'product', 'protocol', 'host', 'svlan', 'iptv_vlan', 'comment', 'readonly', 'operator', 'up'];

export async function updateOlt(name, patch, c = pool) {
  const sets = [];
  const params = [name];
  for (const key of EDITABLE) {
    if (patch[key] === undefined) continue;
    params.push(patch[key]);
    sets.push(`${key} = $${params.length}`);
  }
  if (!sets.length) return getOlt(name, c);
  return (await c.query(`UPDATE olts SET ${sets.join(', ')}, updated = now() WHERE name = $1 RETURNING *`, params)).rows[0];
}

export async function deleteOlt(name) {
  await pool.query('DELETE FROM pons WHERE olt = $1', [name]);
  await pool.query('DELETE FROM autofind WHERE olt = $1', [name]);
  await pool.query('DELETE FROM olts WHERE name = $1', [name]);
}

/** Servicios por puerto PON: Map `olt|pon` -> { servicios, en_linea }. */
export const ponUsage = () =>
  pool
    .query(
      `SELECT olt, pon, count(*)::int AS servicios,
              count(*) FILTER (WHERE state = 'active' AND online)::int AS en_linea
         FROM services WHERE state <> 'deleted' GROUP BY olt, pon`,
    )
    .then((r) => new Map(r.rows.map((x) => [`${x.olt}|${x.pon}`, x])));

/** Servicios y PON por OLT. */
export const oltUsage = () =>
  pool
    .query(
      `SELECT o.name,
              (SELECT count(*)::int FROM services s WHERE s.olt = o.name AND s.state <> 'deleted') AS servicios,
              (SELECT count(*)::int FROM pons p WHERE p.olt = o.name) AS pons
         FROM olts o ORDER BY o.name`,
    )
    .then((r) => new Map(r.rows.map((x) => [x.name, x])));
