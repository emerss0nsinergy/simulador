import { pool } from '../db.js';
import * as clock from '../../domain/clock.js';

// Configuracion persistida del simulador: banderas de comportamiento y reloj virtual.

const FLAGS_DEFAULT = { estricto_autofind: true, latencia_olt_ms: 0, pausado: false };
let flags = { ...FLAGS_DEFAULT };

export const getFlags = () => flags;

async function save(key, value) {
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
  await save('flags', flags);
  return flags;
}

export const saveClock = () => save('clock', clock.getState());
