import { BngError } from '../../domain/errors.js';
import { STATE_CHANGE_TEXT } from '../../domain/rules.js';
import * as catalog from '../../application/catalog.js';
import * as provisioning from '../../application/provisioning.js';
import * as networks from '../../application/networks.js';
import * as monitoring from '../../application/monitoring.js';
import { bool, need, planSpec, str, intParam } from './params.js';
import * as present from './presenters.js';

// Adaptador de entrada `GET /api?action=...`: lee parametros, llama al caso de uso y da forma a la respuesta.

const withEnvelope = (extra) => (result) => present.envelope(result, extra ? extra(result) : {});

const planAdd = async (q) => {
  const name = need(q, 'name');
  const down = intParam(q, 'down_mbps');
  const up = intParam(q, 'up_mbps');
  if (!down || !up) throw new BngError(400, "Parameters 'down_mbps' and 'up_mbps' are required");
  const plan = await catalog.addPlan({ name, down, up, comment: str(q.comment) });
  return present.ok(plan);
};

const serviceAdd = async (q) => {
  const created = await provisioning.addService({
    ref: need(q, 'ref'),
    sn: need(q, 'sn'),
    name: need(q, 'name'),
    olt: str(q.olt),
    pon: str(q.pon),
    plan: planSpec(q),
    contract: str(q.contract) || null,
    comment: str(q.comment) || null,
    expires: str(q.expires),
    iptv: bool(q.iptv),
    ipv6: bool(q.ipv6),
  });
  // [DOC] 201 con `message` al crear; 200 con `existing:true` si el `ref` ya tenia servicio.
  return present.envelope(
    created,
    created.existing ? { existing: true, technician: created.technician } : { code: 201, message: 'Service created', technician: created.technician },
  );
};

const serviceSet = async (q) => {
  const key = need(q, 'id');
  const set = {};
  for (const field of ['name', 'contract', 'comment']) if (q[field] !== undefined) set[field] = str(q[field]) || null;
  const plan = planSpec(q);
  // [DOC] 400 si no se da nada para cambiar (el texto del error es [INF]).
  const nothing = !plan.name && !(plan.down && plan.up) && !Object.keys(set).length && q.ref === undefined && q.expires === undefined && !bool(q.retry);
  if (nothing) throw new BngError(400, 'Nothing to change');
  return withEnvelope((r) => ({ message: 'Service updated', changed: r.changed, ...(r.olt ? { olt: r.olt } : {}) }))(
    await provisioning.setService(key, {
      plan,
      set,
      ref: q.ref !== undefined ? str(q.ref) || null : undefined,
      expires: q.expires,
      retry: bool(q.retry),
    }),
  );
};

const stateChange = (action, target) => async (q) =>
  withEnvelope(() => STATE_CHANGE_TEXT[action])(await provisioning.changeState(need(q, 'id'), target, action));

/** Los datos del ONT a leer o reiniciar: OLT, puerto PON y ont_id. */
const ontTarget = (q) => {
  // [VIVO] Sin `olt` el BNG responde 403: las credenciales explicitas solo se toman del propio router.
  if (!str(q.olt)) throw new BngError(403, 'explicit OLT credentials are taken only from the router itself; register the OLT (dtvsol olt add) and name it (olt)');
  return { olt: str(q.olt), port: need(q, 'port'), ontId: Number(need(q, 'ont_id')) };
};

export const actions = {
  status: async () => present.status({ interfaces: await networks.interfaceCount() }),
  'plan-list': async () => present.planList(await catalog.plansWithUsage()),
  'plan-add': planAdd,
  'plan-del': async (q) => present.ok(await catalog.removePlan(need(q, 'name'))),

  'service-unregistered': async (q) => present.unregistered(await provisioning.unregisteredOnts({ olt: str(q.olt) })),
  'service-list': async (q) => present.serviceList(await provisioning.listServices({ olt: str(q.olt), state: str(q.state), q: str(q.q) }), { live: !bool(q.fast) }),
  'service-get': async (q) => withEnvelope()(await provisioning.getService(need(q, 'id'))),
  'service-add': serviceAdd,
  'service-set': serviceSet,
  'service-del': async (q) => present.serviceDeleted(await provisioning.deleteService(need(q, 'id'), { keepOnt: bool(q.keep_ont) })),
  'service-suspend': stateChange('service-suspend', 'suspended'),
  'service-resume': stateChange('service-resume', 'active'),

  networks: async () => present.networks(await networks.pools()),
  'ip-info': async (q) => present.ipInfo(await networks.pools(), str(q.network)),
  'iface-list': async () => present.ifaceList(await networks.interfaces()),

  active: async (q) => present.active(await monitoring.activeClients(), str(q.state)),
  alerts: async () => present.alerts(await monitoring.alertList()),
  doctor: async () => present.doctor(await monitoring.findings()),
  'olt-ont-optical': async (q) => {
    const target = ontTarget(q);
    return present.optical(await monitoring.opticalReading(target), target.port);
  },
  'olt-ont-reboot': async (q) => {
    await monitoring.rebootOnt(ontTarget(q));
    return present.reboot();
  },

  // Sin clientes por MAC en el simulador: la lista esta vacia y cualquier consulta puntual es 404.
  list: async () => present.ok({ count: 0, clients: {} }),
  get: async (q) => {
    throw new BngError(404, `No client '${str(q.mac)}'`);
  },
};
actions.connected = actions.active;

/** Acciones reales del BNG fuera de alcance: escrituras de clientes por MAC y de infraestructura de red. */
export const NOT_IMPLEMENTED = new Set(['vlan-add', 'add', 'delete', 'set-plan', 'set-expires', 'suspend', 'resume']);
