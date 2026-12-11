import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { config } from '../config.js';

export const pool = new pg.Pool({ ...config.db, max: 10 });

/** Ejecuta `fn(client)` en una transaccion: todo o nada. */
export async function tx(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function applySchema() {
  const sql = await readFile(new URL('../../db/init.sql', import.meta.url), 'utf8');
  await pool.query(sql);
}

/** INSERT por lotes de `size` filas; las columnas en `jsonCols` se serializan a JSON. */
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
