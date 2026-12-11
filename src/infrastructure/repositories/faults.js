import { pool } from '../db.js';

// Reglas de fallo inyectable (tabla fault_rules).

export const listFaults = () => pool.query('SELECT * FROM fault_rules ORDER BY id').then((r) => r.rows);

export const insertFault = (f) =>
  pool
    .query(
      `INSERT INTO fault_rules (action, olt, kind, code, message, delay_ms, probability, remaining)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [f.action, f.olt, f.kind, f.code, f.message, f.delay_ms, f.probability, f.remaining],
    )
    .then((r) => r.rows[0]);

export const setFaultEnabled = (id, enabled) =>
  pool.query('UPDATE fault_rules SET enabled = $2 WHERE id = $1 RETURNING *', [id, enabled]).then((r) => r.rows[0]);

export const deleteFault = (id) => pool.query('DELETE FROM fault_rules WHERE id = $1', [id]).then((r) => r.rowCount > 0);

/** Reglas activas que aplican a la accion; `olt` null = las globales, con valor = las de esa OLT. */
export const matchingFaults = (action, olt) =>
  pool
    .query(
      `SELECT * FROM fault_rules
        WHERE enabled AND (action = $1 OR action = '*') AND olt IS NOT DISTINCT FROM $2 ORDER BY id`,
      [action, olt],
    )
    .then((r) => r.rows);

/** Cuenta un disparo y apaga la regla cuando se agotan las veces. */
export const registerHit = (id) =>
  pool.query(
    `UPDATE fault_rules
        SET hits = hits + 1,
            remaining = CASE WHEN remaining IS NULL THEN NULL ELSE remaining - 1 END,
            enabled = (remaining IS NULL OR remaining > 1)
      WHERE id = $1`,
    [id],
  );
