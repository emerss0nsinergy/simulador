import { pool } from '../infrastructure/db.js';
import * as olts from '../infrastructure/repositories/olts.js';
import * as plans from '../infrastructure/repositories/plans.js';
import * as autofind from '../infrastructure/repositories/autofind.js';
import { BngError } from '../domain/errors.js';
import { normalizeGponSn, canonicalGponSn } from '../domain/sn.js';
import { buildChassis, chassisOf, ponProblem } from '../domain/chassis.js';

// Catalogo del simulador: OLT, planes y ONT sin registrar.

const NAME = /^[\w.-]{2,60}$/;

export async function ensureDefaults(c = pool) {
  for (const n of [1, 2, 3]) await olts.ensureOlt(c, olts.oltDefaults(n));
  await olts.ensureOlt(c, olts.oltDefaults(4, true));
  for (const [down, up] of [[100, 50], [200, 100], [300, 150]]) {
    await plans.ensurePlan(c, { name: `plan_${down}_${up}`, down, up, comment: 'Plan por defecto del simulador' });
  }
}

// ── Planes (mensajes en ingles: son los del contrato del BNG) ─────────────

export const listPlans = () => plans.listPlans();
export const plansWithUsage = () => plans.plansWithUsage();

export async function addPlan({ name, down, up, comment = null }) {
  if (await plans.getPlan(pool, name)) throw new BngError(409, `Plan '${name}' already exists`);
  await plans.ensurePlan(pool, { name, down, up, comment });
  return { name, down_mbps: down, up_mbps: up };
}

export async function removePlan(name) {
  if (!(await plans.getPlan(pool, name))) throw new BngError(404, `No plan '${name}'`);
  const used = await plans.countServicesOfPlan(name);
  if (used > 0) throw new BngError(409, `Plan '${name}' is used by ${used} service(s)`);
  await plans.deletePlan(name);
  return { name };
}

/** Validacion de entrada del panel: nombre y velocidades. */
export function checkPlanInput({ name, down, up }) {
  if (!NAME.test(name)) throw new BngError(400, 'El nombre debe tener 2 a 60 caracteres (letras, numeros, . _ -)');
  if (![down, up].every((n) => Number.isInteger(n) && n > 0)) throw new BngError(400, "'down_mbps' y 'up_mbps' deben ser enteros positivos");
}

// ── OLT ───────────────────────────────────────────────────────────────────

export const listOlts = () => olts.listOlts();
export const getOlt = (name) => olts.getOlt(name);
/** OLT con sus totales y, por puerto PON del chasis, los servicios que lleva. */
export const oltsWithUsage = async () => {
  const [list, usage, ports] = await Promise.all([olts.listOlts(), olts.oltUsage(), olts.ponUsage()]);
  return list.map((o) => {
    const chassis = chassisOf(o);
    const puertos = Array.from({ length: chassis.slots }, (_, slot) =>
      Array.from({ length: chassis.ports }, (_, port) => {
        const used = ports.get(`${o.name}|0/${slot}/${port}`);
        return { pon: `0/${slot}/${port}`, servicios: used?.servicios ?? 0, en_linea: used?.en_linea ?? 0 };
      }));
    return { ...o, ...usage.get(o.name), chassis, puertos };
  });
};

/** Lanza 400 si el PON no existe en el chasis de la OLT. */
export function assertPonExists(olt, pon) {
  const problem = ponProblem(chassisOf(olt), pon);
  if (problem) throw new BngError(400, problem);
}

const flag = (v) => v === true || ['1', 'true', 'yes'].includes(String(v ?? '').toLowerCase());

/** Normaliza y valida los campos editables de una OLT; solo devuelve los presentes. */
function oltFields(b) {
  const out = {};
  for (const k of ['vendor', 'product', 'protocol', 'host', 'comment']) if (b[k] !== undefined) out[k] = String(b[k]).trim() || null;
  for (const k of ['svlan', 'iptv_vlan']) {
    if (b[k] === undefined || b[k] === '' || b[k] === null) continue;
    const n = Number(b[k]);
    if (!Number.isInteger(n) || n < 1 || n > 4094) throw new BngError(400, `'${k}' debe estar entre 1 y 4094`);
    out[k] = n;
  }
  for (const k of ['readonly', 'operator', 'up']) if (b[k] !== undefined) out[k] = flag(b[k]);
  return out;
}

export async function createOlt(body) {
  const name = String(body?.name ?? '').trim();
  if (!NAME.test(name)) throw new BngError(400, 'El nombre debe tener 2 a 60 caracteres (letras, numeros, . _ -)');
  if (await olts.getOlt(name)) throw new BngError(409, `La OLT '${name}' ya existe`);
  const f = oltFields(body);
  const built = buildChassis(body);
  if (built.error) throw new BngError(400, built.error);
  await olts.ensureOlt(pool, {
    chassis: built.chassis,
    name, vendor: f.vendor ?? 'huawei', product: f.product ?? 'MA5800', protocol: f.protocol ?? 'ssh',
    host: f.host ?? null, svlan: f.svlan ?? null, iptv_vlan: f.iptv_vlan ?? null, comment: f.comment ?? 'Creada a mano', readonly: f.readonly ?? false,
  });
  const { readonly, ...rest } = f;
  return olts.updateOlt(name, rest);
}

export async function editOlt(name, body) {
  if (!(await olts.getOlt(name))) throw new BngError(404, `No OLT '${name}'`);
  return olts.updateOlt(name, oltFields(body ?? {}));
}

export async function removeOlt(name) {
  const usage = (await olts.oltUsage()).get(name);
  if (!usage) throw new BngError(404, `No OLT '${name}'`);
  if (usage.servicios > 0) throw new BngError(409, `La OLT tiene ${usage.servicios} servicio(s); eliminelos primero`);
  await olts.deleteOlt(name);
}

// ── ONT sin registrar ─────────────────────────────────────────────────────

export const listUnregistered = (olt) => autofind.listAutofind(olt);

export async function addUnregistered({ olt, sn, pon, vendor, model }) {
  const canonical = normalizeGponSn(sn);
  if (!olt || !canonical || !pon) throw new BngError(400, "Se requieren 'olt', 'sn' valido y 'pon'");
  const found = await olts.getOlt(olt);
  if (!found) throw new BngError(404, `No OLT '${olt}'`);
  assertPonExists(found, pon);
  await autofind.putAutofind(pool, { olt, sn: canonical, pon, vendor, model });
  return canonical;
}

export const removeUnregistered = (olt, sn) => autofind.delAutofind(pool, olt, canonicalGponSn(sn));
