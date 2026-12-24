// Reglas puras de las instantaneas: nombre valido, esquema donde viven y columnas a copiar. Sin E/S.

/** Tablas del escenario que entran en toda instantanea (la bitacora `request_log` solo si se pide). */
export const SNAPSHOT_TABLES = [
  'olts', 'pons', 'plans', 'services', 'autofind', 'service_events', 'seed_runs', 'seed_cases', 'fault_rules', 'service_id_tombstones',
];
export const LOG_TABLE = 'request_log';
/** Tablas con columna `id` autoincremental: su secuencia se guarda y se restaura para que los ids no se repitan. */
export const SEQUENCE_TABLES = ['service_events', 'fault_rules', 'seed_runs', 'request_log'];

export const AUTO_NAME = 'auto_previo';
export const MAX_MANUAL = 10;

const NAME = /^[a-z0-9_]{2,40}$/;

export const isValidName = (name) => typeof name === 'string' && NAME.test(name);
export const schemaOf = (name) => `snap_${name}`;

/** Columnas de `source` que tambien existen en `target`, en el orden de `source`: una columna agregada despues toma su valor por defecto. */
export function commonColumns(source, target) {
  const wanted = new Set(target);
  return source.filter((col) => wanted.has(col));
}

/** Identificador SQL entre comillas (los nombres de columna salen del catalogo, no del usuario). */
export const quoteIdent = (id) => `"${String(id).replace(/"/g, '""')}"`;

/** Solo las tablas conocidas se restauran, aunque el esquema de la instantanea tenga otras. */
export const restorable = (present) => [...SNAPSHOT_TABLES, LOG_TABLE].filter((t) => present.includes(t));
