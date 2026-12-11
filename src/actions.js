import { pool, tx } from './db.js';
import * as store from './store.js';
import * as clock from './clock.js';
import { BngError } from './errors.js';
import { withOlt } from './oltqueue.js';
import { normalizeGponSn } from './sn.js';
import { readerActions } from './readers.js';
import {
  formatService, parseExpires, parsePon, planEnvelope, portsFor, serviceId,
} from './rules.js';

// Marcas: [VIVO] verificado en el BNG de laboratorio, [DOC] documentado, [INF] deducido y configurable.

const first = (v) => (Array.isArray(v) ? v[0] : v);
const str = (v) => {
  const x = first(v);
  return x == null ? '' : String(x).trim();
};
const need = (q, key) => {
  const v = str(q[key]);
  if (!v) throw new BngError(400, `Missing parameter '${key}'`);
  return v;
};
const intParam = (q, key) => {
  const s = str(q[key]);
  if (!s) return null;
  const n = Number(s);
  if (!Number.isInteger(n) || n <= 0) throw new BngError(400, `Invalid parameter '${key}'`);
  return n;
};
const bool = (v) => ['1', 'true', 'yes'].includes(str(v).toLowerCase());
const ok = (extra = {}) => ({ ok: true, code: 200, ...extra });

const view = (row, live = true) => formatService(row, { live, at: clock.now(), stamp: clock.stamp });
const withLatency = (oltName, fn) => withOlt(oltName, fn, store.getFlags().latencia_olt_ms);

async function envelope(row, c = pool) {
  return ok({ service: view(row), plan: planEnvelope(await store.getPlan(c, row.plan)) });
}

/** [INF] Escribir en una OLT de solo lectura, de otro operador o sin respuesta falla. */
function guardOltWrite(olt, name) {
  if (!olt) throw new BngError(404, `No OLT '${name}' registered`);
  if (olt.readonly || olt.operator) {
    throw new BngError(403, `OLT '${olt.name}' is not writable (${olt.readonly ? 'readonly' : 'operator'})`);
  }
  if (!olt.up) throw new BngError(502, `OLT '${olt.name}' did not respond`);
}

async function resolvePlan(c, q, required) {
  const name = str(q.plan);
  const down = intParam(q, 'down_mbps');
  const up = intParam(q, 'up_mbps');
  if (name) {
    const plan = await store.getPlan(c, name);
    if (!plan) throw new BngError(400, `Unknown plan '${name}'`);
    return plan;
  }
  if (down && up) {
    return store.ensurePlan(c, { name: `plan_${down}_${up}`, down, up, comment: 'Creado desde velocidades' });
  }
  if (required) throw new BngError(400, "Parameter 'plan' or both 'down_mbps' and 'up_mbps' are required");
  return null;
}

function expiryOf(raw) {
  const parsed = parseExpires(raw);
  if (!parsed) throw new BngError(400, "Invalid 'expires' (use YYYY-MM-DD, YYYY-MM-DD HH:MM or never)");
  return parsed;
}

const pick = (row, keys) => Object.fromEntries(keys.map((k) => [k, row[k]]));
const TRACKED = ['state', 'plan', 'name', 'contract', 'comment', 'ref', 'expires'];

// ── Estado y planes ───────────────────────────────────────────────────────

async function status() {
  return ok({
    api: 'DTVSOL DHCP API v1.0',
    router_version: '1.2.65-sim',
    simulated: true,
    dhcp_service: 'running',
    // Sin clientes por MAC en el simulador: solo servicios GPON.
    total_clients: 0,
    online_clients: 0,
    per_network: {},
    interfaces: [],
    server_time: clock.stamp(),
  });
}

async function planList() {
  const plans = await store.listPlans();
  return ok({ count: plans.length, plans });
}

async function planAdd(q) {
  const name = need(q, 'name');
  const down = intParam(q, 'down_mbps');
  const up = intParam(q, 'up_mbps');
  if (!down || !up) throw new BngError(400, "Parameters 'down_mbps' and 'up_mbps' are required");
  if (await store.getPlan(pool, name)) throw new BngError(409, `Plan '${name}' already exists`);
  await store.ensurePlan(pool, { name, down, up, comment: str(q.comment) });
  return ok({ name, down_mbps: down, up_mbps: up });
}

async function planDel(q) {
  const name = need(q, 'name');
  if (!(await store.getPlan(pool, name))) throw new BngError(404, `No plan '${name}'`);
  const used = await store.countServicesOfPlan(name);
  if (used > 0) throw new BngError(409, `Plan '${name}' is used by ${used} service(s)`);
  await pool.query('DELETE FROM plans WHERE name = $1', [name]);
  return ok({ name });
}

// ── Servicios GPON ────────────────────────────────────────────────────────

async function serviceUnregistered(q) {
  const oltName = str(q.olt);
  if (oltName && !(await store.getOlt(oltName))) throw new BngError(404, `No OLT '${oltName}' registered`);
  const olts = oltName ? [await store.getOlt(oltName)] : await store.listOlts();
  const errors = {};
  const onts = [];
  const rows = await store.listAutofind(oltName || undefined);
  for (const olt of olts) {
    if (!olt.up) errors[olt.name] = 'connection timed out';
  }
  for (const row of rows) {
    const olt = olts.find((o) => o.name === row.olt);
    if (!olt || !olt.up) continue;
    onts.push({
      sn: row.sn, pon: row.pon, olt: row.olt, vendor: row.vendor, model: row.model, software: row.software,
      seen_at: clock.stamp(row.seen_at), svlan: olt.svlan,
    });
  }
  return ok({ count: onts.length, onts, errors });
}

async function serviceList(q) {
  const oltName = str(q.olt);
  if (oltName && !(await store.getOlt(oltName))) throw new BngError(404, `No OLT '${oltName}' registered`);
  await store.sweepExpired();
  const rows = await store.listServices({ olt: oltName, state: str(q.state), q: str(q.q) });
  const live = !bool(q.fast);
  const states = {};
  const services = rows.map((row) => {
    states[row.state] = (states[row.state] ?? 0) + 1;
    return view(row, live);
  });
  return ok({ count: services.length, states, services });
}

async function serviceGet(q) {
  const key = need(q, 'id');
  await store.sweepExpired();
  const row = await store.findService(pool, key);
  if (!row) {
    throw new BngError(404, `No service '${key}' (id, ref, serial, contract, address or interface)`);
  }
  return envelope(row);
}

async function loadOr404(key) {
  const row = await store.findService(pool, key);
  if (!row) throw new BngError(404, `No service '${key}' (id, ref, serial, contract, address or interface)`);
  return row;
}

async function serviceAdd(q) {
  const ref = need(q, 'ref');
  const snRaw = need(q, 'sn');
  const name = need(q, 'name');

  // [VIVO] Idempotencia nativa por `ref`: el reintento devuelve el mismo servicio.
  const existing = await store.findByRef(pool, ref);
  if (existing) return { ...(await envelope(existing)), existing: true, technician: technician(existing) };

  const sn = normalizeGponSn(snRaw);
  if (!sn) throw new BngError(400, `Invalid serial '${snRaw}'`);

  let oltName = str(q.olt);
  if (!oltName) {
    const olts = await store.listOlts();
    if (olts.length !== 1) throw new BngError(400, `Parameter 'olt' is required (${olts.length} OLTs registered)`);
    oltName = olts[0].name;
  }

  return withLatency(oltName, () =>
    tx(async (c) => {
      const olt = await store.getOlt(oltName, c);
      guardOltWrite(olt, oltName);
      const plan = await resolvePlan(c, q, true);

      const dup = (await c.query("SELECT * FROM services WHERE olt = $1 AND sn = $2 AND state <> 'deleted'", [oltName, sn])).rows[0];
      if (dup) throw new BngError(409, `ONT ${sn} is already registered in OLT '${oltName}'`, { service: view(dup) });

      const found = await store.getAutofind(c, oltName, sn);
      if (!found && store.getFlags().estricto_autofind) {
        throw new BngError(404, `ONT ${sn} not found in the autofind table of OLT '${oltName}'`);
      }
      const ponName = str(q.pon) || found?.pon;
      if (!ponName) throw new BngError(400, "Parameter 'pon' is required");
      if (!parsePon(ponName)) throw new BngError(400, `Invalid PON '${ponName}' (expected frame/slot/port)`);

      const pon = await store.lockPon(c, oltName, ponName);
      if (pon.blocked) throw new BngError(409, `PON ${ponName} of OLT '${oltName}' cannot be used`);
      const ontId = await store.freeOntId(c, pon);
      if (ontId === null) throw new BngError(507, `No free addresses in PON ${ponName} of OLT '${oltName}'`);

      const expiry = str(q.expires) ? expiryOf(q.expires) : { text: null, at: null };
      let id = serviceId(sn);
      if ((await c.query('SELECT 1 FROM services WHERE id = $1', [id])).rowCount) id = serviceId(sn, oltName);

      const at = clock.now();
      const iptv = bool(q.iptv);
      const row = {
        id, ref, sn, name, contract: str(q.contract) || null, comment: str(q.comment) || null,
        olt: oltName, pon: ponName, ont_id: ontId, svlan: olt.svlan, cvlan: pon.cvlan, user_vlan: pon.cvlan,
        iface: `vlan${pon.cvlan}`, ipv4_network: pon.network, ipv4_gateway: pon.gateway, ipv4_address: store.ipFor(pon, ontId),
        ipv6: bool(q.ipv6) ? { link: `fe80::${ontId + 2}`, pd: null } : null,
        plan: plan.name, iptv, expires: expiry.text, expires_at: expiry.at, state: 'active', auto_suspended: false,
        online: true, olt_service_ports: portsFor(id, iptv),
        ont: found ? { vendor: found.vendor, model: found.model, software: found.software } : {},
        caso: null, created: at, updated: at,
      };
      await store.insertService(c, row);
      await store.delAutofind(c, oltName, sn);
      await store.addEvent(c, id, 'service-add', 'erp', null, pick(row, ['olt', 'pon', 'ont_id', 'plan', 'state']));
      return { ...(await envelope(row, c)), existing: false, technician: technician(row) };
    }),
  );
}

/** [VIVO] En el modelo por puerto PON la VLAN del tecnico es `user_vlan`. */
const technician = (row) => ({ user_vlan: row.user_vlan, note: 'Configure this user VLAN on the ONT' });

async function serviceSet(q) {
  const found = await loadOr404(need(q, 'id'));
  return withLatency(found.olt, () =>
    tx(async (c) => {
      await store.sweepExpired(c);
      const row = await store.findService(c, found.id, { forUpdate: true });
      if (!row) throw new BngError(404, `No service '${found.id}'`);
      guardOltWrite(await store.getOlt(row.olt, c), row.olt);

      const patch = {};
      const plan = await resolvePlan(c, q, false);
      if (plan) patch.plan = plan.name;
      for (const key of ['name', 'contract', 'comment']) if (q[key] !== undefined) patch[key] = str(q[key]) || null;
      if (q.ref !== undefined) {
        const ref = str(q.ref) || null;
        const owner = ref ? await store.findByRef(c, ref) : null;
        if (owner && owner.id !== row.id) throw new BngError(409, `ref '${ref}' is already used by another service`);
        patch.ref = ref;
      }
      let state = row.state;
      if (q.expires !== undefined) {
        const expiry = expiryOf(q.expires);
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
      if (bool(q.retry) && state === 'error') patch.state = 'active';

      const next = Object.keys(patch).length ? await store.patchService(c, row.id, patch) : row;
      await store.addEvent(c, row.id, 'service-set', 'erp', pick(row, TRACKED), pick(next, TRACKED));
      return envelope(next, c);
    }),
  );
}

async function serviceDel(q) {
  const found = await loadOr404(need(q, 'id'));
  return withLatency(found.olt, () =>
    tx(async (c) => {
      const row = await store.findService(c, found.id, { forUpdate: true });
      if (!row) throw new BngError(404, `No service '${found.id}'`);
      guardOltWrite(await store.getOlt(row.olt, c), row.olt);
      await store.deleteService(c, row.id);
      // [INF] `keep_ont` deja la ONT registrada: vuelve a la lista de ONT sin servicio.
      if (bool(q.keep_ont)) {
        await store.putAutofind(c, { olt: row.olt, sn: row.sn, pon: row.pon, ...row.ont });
      }
      await store.addEvent(c, row.id, 'service-del', 'erp', pick(row, TRACKED), null);
      return ok({ deleted: row.id });
    }),
  );
}

function suspendResume(action, target) {
  return async (q) => {
    const found = await loadOr404(need(q, 'id'));
    return withLatency(found.olt, () =>
      tx(async (c) => {
        await store.sweepExpired(c);
        const row = await store.findService(c, found.id, { forUpdate: true });
        if (!row) throw new BngError(404, `No service '${found.id}'`);
        guardOltWrite(await store.getOlt(row.olt, c), row.olt);
        // [DOC] Un servicio vencido solo se reanuda empujando antes un vencimiento posterior.
        if (target === 'active' && row.expires_at && new Date(row.expires_at) <= clock.now()) {
          throw new BngError(409, 'Service is expired; set a later expiry first');
        }
        // [INF] Repetir la orden no falla.
        const next =
          row.state === target ? row : await store.patchService(c, row.id, { state: target, auto_suspended: false });
        await store.addEvent(c, row.id, action, 'erp', pick(row, TRACKED), pick(next, TRACKED));
        return envelope(next, c);
      }),
    );
  };
}

export const actions = {
  ...readerActions,
  status,
  'plan-list': planList,
  'plan-add': planAdd,
  'plan-del': planDel,
  'service-unregistered': serviceUnregistered,
  'service-list': serviceList,
  'service-get': serviceGet,
  'service-add': serviceAdd,
  'service-set': serviceSet,
  'service-del': serviceDel,
  'service-suspend': suspendResume('service-suspend', 'suspended'),
  'service-resume': suspendResume('service-resume', 'active'),
};

// Acciones reales del BNG fuera de alcance: escrituras de clientes por MAC y de infraestructura de red.
export const NOT_IMPLEMENTED = new Set(['vlan-add', 'add', 'delete', 'set-plan', 'set-expires', 'suspend', 'resume']);
