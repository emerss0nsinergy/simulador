import { pool } from '../db.js';
import { SEQUENCE_TABLES, commonColumns, quoteIdent, schemaOf } from '../../domain/snapshot.js';

// Instantaneas: cada una es un esquema `snap_<nombre>` con copia de las tablas, mas una fila en `sim_snapshots`.
// Los nombres de esquema y de tabla salen de listas y de una expresion regular, nunca de texto libre.

export const listMeta = (c = pool) => c.query('SELECT * FROM sim_snapshots ORDER BY auto DESC, created DESC').then((r) => r.rows);
export const getMeta = (c, name) => c.query('SELECT * FROM sim_snapshots WHERE name = $1', [name]).then((r) => r.rows[0]);
export const countManual = (c) => c.query('SELECT count(*)::int AS n FROM sim_snapshots WHERE NOT auto').then((r) => r.rows[0].n);
export const deleteMeta = (c, name) => c.query('DELETE FROM sim_snapshots WHERE name = $1', [name]);

export const insertMeta = (c, m) =>
  c.query(
    `INSERT INTO sim_snapshots (name, label, virtual_at, clock, flags, sequences, counts, auto) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [m.name, m.label, m.virtualAt, JSON.stringify(m.clock), JSON.stringify(m.flags), JSON.stringify(m.sequences), JSON.stringify(m.counts), m.auto],
  );

export const dropSchema = (c, name) => c.query(`DROP SCHEMA IF EXISTS ${schemaOf(name)} CASCADE`);

export async function copyTables(c, name, tables) {
  await c.query(`CREATE SCHEMA ${schemaOf(name)}`);
  for (const t of tables) await c.query(`CREATE TABLE ${schemaOf(name)}.${t} AS TABLE public.${t}`);
}

export const tablesIn = (c, name) =>
  c.query('SELECT table_name FROM information_schema.tables WHERE table_schema = $1', [schemaOf(name)]).then((r) => r.rows.map((x) => x.table_name));

const columnsOf = (c, schema, table) =>
  c
    .query('SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2 ORDER BY ordinal_position', [schema, table])
    .then((r) => r.rows.map((x) => x.column_name));

export async function countRows(c, tables) {
  const out = {};
  for (const t of tables) out[t] = (await c.query(`SELECT count(*)::int AS n FROM public.${t}`)).rows[0].n;
  return out;
}

/** Valor actual de la secuencia de cada tabla con `id` autoincremental. */
export async function readSequences(c, tables) {
  const out = {};
  for (const t of SEQUENCE_TABLES.filter((x) => tables.includes(x))) {
    const seq = (await c.query('SELECT pg_get_serial_sequence($1, $2) AS name', [`public.${t}`, 'id'])).rows[0].name;
    const { last_value: last, is_called: called } = (await c.query(`SELECT last_value, is_called FROM ${seq}`)).rows[0];
    out[t] = { last: String(last), called };
  }
  return out;
}

export async function writeSequences(c, sequences) {
  for (const [t, s] of Object.entries(sequences ?? {})) {
    const seq = (await c.query('SELECT pg_get_serial_sequence($1, $2) AS name', [`public.${t}`, 'id'])).rows[0]?.name;
    if (seq) await c.query('SELECT setval($1, $2::bigint, $3)', [seq, s.last, s.called]);
  }
}

/** Vacia las tablas del escenario y las vuelve a llenar desde la instantanea. */
export async function restoreTables(c, name, tables) {
  await c.query(`TRUNCATE ${tables.map((t) => `public.${t}`).join(', ')} RESTART IDENTITY`);
  for (const t of tables) {
    const cols = commonColumns(await columnsOf(c, schemaOf(name), t), await columnsOf(c, 'public', t)).map(quoteIdent).join(', ');
    await c.query(`INSERT INTO public.${t} (${cols}) SELECT ${cols} FROM ${schemaOf(name)}.${t}`);
  }
}

export const hasServices = (c = pool) => c.query('SELECT EXISTS (SELECT 1 FROM services) AS yes').then((r) => r.rows[0].yes);
