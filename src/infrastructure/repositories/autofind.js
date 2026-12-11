import { pool } from '../db.js';
import * as clock from '../../domain/clock.js';

// ONT detectadas por la OLT que aun no tienen servicio (tabla autofind).

export const listAutofind = (olt) =>
  pool
    .query(`SELECT * FROM autofind ${olt ? 'WHERE olt = $1' : ''} ORDER BY olt, pon, sn`, olt ? [olt] : [])
    .then((r) => r.rows);

export const getAutofind = (c, olt, sn) => c.query('SELECT * FROM autofind WHERE olt = $1 AND sn = $2', [olt, sn]).then((r) => r.rows[0]);

export const putAutofind = (c, a) =>
  c.query(
    `INSERT INTO autofind (olt, sn, pon, vendor, model, software, seen_at) VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (olt, sn) DO UPDATE SET pon = EXCLUDED.pon, vendor = EXCLUDED.vendor, model = EXCLUDED.model,
       software = EXCLUDED.software, seen_at = EXCLUDED.seen_at`,
    [a.olt, a.sn, a.pon, a.vendor ?? 'HWTC', a.model ?? 'HG8145V5', a.software ?? 'V5R020C10', a.seen_at ?? clock.now()],
  );

export const delAutofind = (c, olt, sn) => c.query('DELETE FROM autofind WHERE olt = $1 AND sn = $2', [olt, sn]);
