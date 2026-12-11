import { pool } from '../db.js';
import { addressFor, cvlanFor, networkFor, PON_POOL } from '../../domain/rules.js';

// Puertos PON: cada uno tiene su C-VLAN y un /24 propio dentro de 100.64.0.0/10.

export const listPons = (c = pool) => c.query('SELECT * FROM pons ORDER BY net_index').then((r) => r.rows);
export const portNames = (c, olt) => c.query('SELECT port FROM pons WHERE olt = $1 ORDER BY port', [olt]).then((r) => r.rows.map((x) => x.port));
export const ponExists = (c, olt, port) => c.query('SELECT 1 FROM pons WHERE olt = $1 AND port = $2', [olt, port]).then((r) => r.rowCount > 0);
export const lockPonByIndex = (c, index) => c.query('SELECT * FROM pons WHERE net_index = $1 FOR UPDATE', [index]).then((r) => r.rows[0]);
export const nextNetIndex = (c) => c.query('SELECT COALESCE(MAX(net_index), -1) + 1 AS n FROM pons').then((r) => r.rows[0].n);

/** Devuelve el PON bloqueado para la transaccion; lo crea (con su /24) si no existe. */
export async function lockPon(c, olt, port, netIndex = null) {
  const select = () => c.query('SELECT * FROM pons WHERE olt = $1 AND port = $2 FOR UPDATE', [olt, port]);
  const found = (await select()).rows[0];
  if (found) return found;
  await c.query('SELECT pg_advisory_xact_lock(7001)');
  const next = netIndex ?? (await nextNetIndex(c));
  const net = networkFor(next);
  await c.query(
    `INSERT INTO pons (olt, port, cvlan, network, gateway, net_index, pool_size)
     VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (olt, port) DO NOTHING`,
    [olt, port, cvlanFor(port), net.network, net.gateway, next, PON_POOL],
  );
  return (await select()).rows[0];
}

/** Menor ont_id libre del PON, o `null` si el pool esta lleno. */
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
