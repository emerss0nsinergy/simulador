import { chassisOf, ponProblem } from '../domain/chassis.js';
import { pool, tx } from '../infrastructure/db.js';
import * as clock from '../domain/clock.js';
import * as services from '../infrastructure/repositories/services.js';
import * as olts from '../infrastructure/repositories/olts.js';
import * as plans from '../infrastructure/repositories/plans.js';
import * as ponRepo from '../infrastructure/repositories/pons.js';
import * as autofind from '../infrastructure/repositories/autofind.js';
import * as history from '../infrastructure/repositories/history.js';
import { getFlags } from '../infrastructure/repositories/settings.js';
import { BngError } from '../domain/errors.js';
import { normalizeGponSn } from '../domain/sn.js';
import { OLT_PLAN_MESSAGE, autofindPonMismatch, oltDeleteMessage, parseExpires, parsePon, portsFor } from '../domain/rules.js';
import { oltSession } from './session.js';
import { sweep } from './maintenance.js';

// Casos de uso de los servicios GPON (familia `service-*` del BNG). Reciben datos ya parseados, nunca el query string.
// Marcas: [VIVO] verificado en el BNG de laboratorio, [DOC] documentado, [INF] deducido y configurable.

const NOT_FOUND = (key) => new BngError(404, `No service '${key}' (id, ref, serial, contract, address or interface)`);
const pick = (row, keys) => Object.fromEntries(keys.map((k) => [k, row[k]]));
const TRACKED = ['state', 'plan', 'name', 'contract', 'comment', 'ref', 'expires'];

const withPlan = async (row, c = pool) => ({ service: row, plan: await plans.getPlan(c, row.plan) });

/** [INF] Escribir en una OLT de solo lectura, de otro operador o sin respuesta falla. */
function guardOltWrite(olt, name, { allowDown = false } = {}) {
  if (!olt) throw new BngError(404, `No OLT '${name}' registered`);
  if (olt.readonly || olt.operator) {
    throw new BngError(403, `OLT '${olt.name}' is not writable (${olt.readonly ? 'readonly' : 'operator'})`);
  }
  if (!olt.up && !allowDown) throw new BngError(502, `OLT '${olt.name}' did not respond`);
}

/** `spec`: { name } o { down, up } (se crea `plan_<down>_<up>`). `required` exige uno de los dos. */
async function resolvePlan(c, spec, required) {
  if (spec?.name) {
    const plan = await plans.getPlan(c, spec.name);
    if (!plan) throw new BngError(400, `Unknown plan '${spec.name}'`);
    return plan;
  }
  if (spec?.down && spec?.up) {
    return plans.ensurePlan(c, { name: `plan_${spec.down}_${spec.up}`, down: spec.down, up: spec.up, comment: 'Creado desde velocidades' });
  }
  if (required) throw new BngError(400, "Parameter 'plan' or both 'down_mbps' and 'up_mbps' are required");
  return null;
}

function expiryOf(raw) {
  const parsed = parseExpires(raw);
  if (!parsed) throw new BngError(400, "Invalid 'expires' (use YYYY-MM-DD, YYYY-MM-DD HH:MM or never)");
  return parsed;
}

async function loadOr404(key) {
  const row = await services.findService(pool, key);
  if (!row) throw NOT_FOUND(key);
  return row;
}

// ── Lecturas ──────────────────────────────────────────────────────────────

/** [VIVO] Una OLT inexistente no es error: la lista sale vacia. */
export async function unregisteredOnts({ olt }) {
  const all = (await olts.listOlts()).filter((o) => !olt || o.name === olt);
  const errors = {};
  for (const o of all) if (!o.up) errors[o.name] = 'connection timed out';
  const onts = [];
  for (const row of await autofind.listAutofind(olt || undefined)) {
    const o = all.find((x) => x.name === row.olt);
    if (o?.up) onts.push({ ...row, svlan: o.svlan });
  }
  return { onts, errors };
}

/** [VIVO] Filtros sin coincidencia (OLT o estado inexistente) dan lista vacia, no 404. `states` cuenta todo el router, no el filtro. */
export async function listServices({ olt, state, q }) {
  await sweep();
  // [VIVO] `state=active` incluye los adoptados (el BNG los publica como activos).
  const filter = state === 'active' ? { states: ['active', 'adopted'] } : { state };
  const [rows, counts] = await Promise.all([services.listServices({ olt, ...filter, q }), services.stateCounts()]);
  const states = { active: 0, adopted: 0 };
  for (const r of counts) states[r.state] = (states[r.state] ?? 0) + r.n;
  return { rows, states };
}

export async function getService(key) {
  await sweep();
  return withPlan(await loadOr404(key));
}

// ── Escrituras ────────────────────────────────────────────────────────────

const technician = (row) => ({ user_vlan: row.user_vlan, note: 'Configure this user VLAN on the ONT' }); // [VIVO] en el modelo por PON es `user_vlan`

/** `input`: { ref, sn, name, olt, pon, plan:{name|down,up}, contract, comment, expires, iptv, ipv6 }. */
export async function addService(input) {
  const { ref, name, plan: planSpec } = input;

  // [VIVO] Idempotencia nativa por `ref`: el reintento devuelve el mismo servicio.
  const existing = await services.findByRef(pool, ref);
  if (existing) return { ...(await withPlan(existing)), existing: true, technician: technician(existing) };

  const sn = normalizeGponSn(input.sn);
  if (!sn) throw new BngError(400, `Invalid serial '${input.sn}'`);

  let oltName = input.olt;
  if (!oltName) {
    const all = await olts.listOlts();
    if (all.length !== 1) throw new BngError(400, `Parameter 'olt' is required (${all.length} OLTs registered)`);
    oltName = all[0].name;
  }

  return oltSession(oltName, 'service-add', () =>
    tx(async (c) => {
      const olt = await olts.getOlt(oltName, c);
      guardOltWrite(olt, oltName);
      const plan = await resolvePlan(c, planSpec, true);

      const dup = await services.findBySn(c, oltName, sn);
      if (dup) throw new BngError(409, `ONT ${sn} is already registered in OLT '${oltName}'`, { service: dup });

      const found = await autofind.getAutofind(c, oltName, sn);
      const strict = getFlags().estricto_autofind;
      if (!found && strict) {
        throw new BngError(404, `ONT ${sn} not found in the autofind table of OLT '${oltName}'`);
      }
      if (found && input.pon && strict && autofindPonMismatch(input.pon, found.pon)) {
        throw new BngError(409, `ONT ${sn} is in the autofind table of OLT '${oltName}' on PON ${found.pon}, not on PON ${String(input.pon).trim()}`);
      }
      const ponName = input.pon || found?.pon;
      if (!ponName) throw new BngError(400, "Parameter 'pon' is required");
      if (!parsePon(ponName)) throw new BngError(400, `Invalid PON '${ponName}' (expected frame/slot/port)`);
      const chassis = chassisOf(olt);
      if (ponProblem(chassis, ponName)) {
        throw new BngError(400, `PON ${ponName} does not exist in OLT '${oltName}' (${chassis.model}: frame 0, slots 0-${chassis.slots - 1}, ports 0-${chassis.ports - 1})`);
      }

      const pon = await ponRepo.lockPon(c, oltName, ponName);
      if (pon.blocked) throw new BngError(409, `PON ${ponName} of OLT '${oltName}' cannot be used`);
      const ontId = await ponRepo.freeOntId(c, pon);
      if (ontId === null) throw new BngError(507, `No free addresses in PON ${ponName} of OLT '${oltName}'`);

      const expiry = input.expires ? expiryOf(input.expires) : { text: null, at: null };
      const id = await services.freshServiceId(c, sn, oltName);

      const at = clock.now();
      const row = {
        id, ref, sn, name, contract: input.contract || null, comment: input.comment || null,
        olt: oltName, pon: ponName, ont_id: ontId, svlan: olt.svlan, cvlan: pon.cvlan, user_vlan: pon.cvlan,
        iface: `vlan${pon.cvlan}`, ipv4_network: pon.network, ipv4_gateway: pon.gateway, ipv4_address: ponRepo.ipFor(pon, ontId),
        ipv6: input.ipv6 ? ponRepo.ipv6For(pon, ontId) : null,
        plan: plan.name, iptv: input.iptv, expires: expiry.text, expires_at: expiry.at, state: 'active', auto_suspended: false,
        online: true, olt_service_ports: portsFor(id, input.iptv),
        ont: found ? { vendor: found.vendor, model: found.model, software: found.software } : {},
        caso: null, created: at, updated: at,
      };
      await services.insertService(c, row);
      await autofind.delAutofind(c, oltName, sn);
      await history.addEvent(c, id, 'service-add', 'erp', null, pick(row, ['olt', 'pon', 'ont_id', 'plan', 'state']));
      return { ...(await withPlan(row, c)), existing: false, technician: technician(row) };
    }),
  );
}

/** `changes`: { plan:{name|down,up}, set:{name,contract,comment}, ref, expires, retry }; lo ausente es `undefined`. */
export async function setService(key, changes) {
  const found = await loadOr404(key);
  return oltSession(found.olt, 'service-set', () =>
    tx(async (c) => {
      await sweep(c);
      const row = await services.findService(c, found.id, { forUpdate: true });
      if (!row) throw new BngError(404, `No service '${found.id}'`);
      guardOltWrite(await olts.getOlt(row.olt, c), row.olt);

      const patch = {};
      const plan = await resolvePlan(c, changes.plan, false);
      if (plan) patch.plan = plan.name;
      Object.assign(patch, changes.set);
      if (changes.ref !== undefined) {
        const owner = changes.ref ? await services.findByRef(c, changes.ref) : null;
        if (owner && owner.id !== row.id) throw new BngError(409, `ref '${changes.ref}' is already used by another service`);
        patch.ref = changes.ref;
      }
      let state = row.state;
      if (changes.expires !== undefined) {
        const expiry = expiryOf(changes.expires);
        patch.expires = expiry.text;
        patch.expires_at = expiry.at;
        // [DOC] Empujar un vencimiento posterior reanuda el servicio que el propio router suspendio por vencimiento.
        if (row.auto_suspended && state === 'suspended' && (!expiry.at || expiry.at > clock.now())) {
          state = 'active';
          patch.state = 'active';
          patch.auto_suspended = false;
        }
      }
      // [INF] `retry` repite el lado router de un servicio en `error`.
      if (changes.retry && state === 'error') patch.state = 'active';

      const next = Object.keys(patch).length ? await services.patchService(c, row.id, patch) : row;
      await history.addEvent(c, row.id, 'service-set', 'erp', pick(row, TRACKED), pick(next, TRACKED));
      const changed = TRACKED.filter((k) => String(row[k] ?? '') !== String(next[k] ?? ''));
      return { ...(await withPlan(next, c)), changed, ...(plan ? { olt: OLT_PLAN_MESSAGE } : {}) };
    }),
  );
}

export async function deleteService(key, { keepOnt = false } = {}) {
  const found = await loadOr404(key);
  return oltSession(found.olt, 'service-del', () =>
    tx(async (c) => {
      const row = await services.findService(c, found.id, { forUpdate: true });
      if (!row) throw new BngError(404, `No service '${found.id}'`);
      // [DOC] El registro del router se borra aunque falle el paso OLT: una OLT caida no impide la baja,
      // solo queda dicho en `olt` que la ONT no se retiro.
      const olt = await olts.getOlt(row.olt, c);
      guardOltWrite(olt, row.olt, { allowDown: true });
      await services.deleteService(c, row.id);
      // [INF] `keep_ont` deja la ONT registrada: vuelve a la lista de ONT sin servicio.
      if (keepOnt) await autofind.putAutofind(c, { olt: row.olt, sn: row.sn, pon: row.pon, ...row.ont });
      await history.addEvent(c, row.id, 'service-del', 'erp', pick(row, TRACKED), null);
      return { row, olt: oltDeleteMessage(row, { keepOnt, oltUp: olt.up }) };
    }),
  );
}

/** `target`: 'suspended' (service-suspend) o 'active' (service-resume). */
export async function changeState(key, target, action) {
  const found = await loadOr404(key);
  return oltSession(found.olt, action, () =>
    tx(async (c) => {
      await sweep(c);
      const row = await services.findService(c, found.id, { forUpdate: true });
      if (!row) throw new BngError(404, `No service '${found.id}'`);
      guardOltWrite(await olts.getOlt(row.olt, c), row.olt);
      // [DOC] Un servicio vencido solo se reanuda empujando antes un vencimiento posterior.
      if (target === 'active' && row.expires_at && new Date(row.expires_at) <= clock.now()) {
        throw new BngError(409, 'Service is expired; set a later expiry first');
      }
      // [INF] Repetir la orden no falla.
      const next = row.state === target ? row : await services.patchService(c, row.id, { state: target, auto_suspended: false });
      await history.addEvent(c, row.id, action, 'erp', pick(row, TRACKED), pick(next, TRACKED));
      return withPlan(next, c);
    }),
  );
}
