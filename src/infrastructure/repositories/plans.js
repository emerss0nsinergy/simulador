import { pool } from '../db.js';
import * as clock from '../../domain/clock.js';

export const listPlans = (c = pool) => c.query('SELECT * FROM plans ORDER BY name').then((r) => r.rows);

export const getPlan = (c, name) =>
  name ? c.query('SELECT * FROM plans WHERE name = $1', [name]).then((r) => r.rows[0]) : Promise.resolve(undefined);

export async function ensurePlan(c, { name, down, up, comment }) {
  await c.query(
    'INSERT INTO plans (name, down_mbps, up_mbps, comment, created) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (name) DO NOTHING',
    [name, down, up, comment ?? null, clock.now()],
  );
  return getPlan(c, name);
}

export const deletePlan = (name) => pool.query('DELETE FROM plans WHERE name = $1', [name]);

export const countServicesOfPlan = (name) =>
  pool.query('SELECT count(*)::int AS n FROM services WHERE plan = $1', [name]).then((r) => r.rows[0].n);

export const plansWithUsage = () =>
  pool
    .query('SELECT p.*, (SELECT count(*)::int FROM services s WHERE s.plan = p.name) AS usados FROM plans p ORDER BY p.name')
    .then((r) => r.rows);
