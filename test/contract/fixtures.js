import { errorBody } from '../../src/domain/errors.js';
import { buildAlerts, buildFindings } from '../../src/domain/alerts.js';
import { opticalFor } from '../../src/domain/optical.js';
import { interfaceRows } from '../../src/domain/topology.js';
import { oltFailure, oltInfo, oltNotRegistered } from '../../src/domain/errors.js';
import * as present from '../../src/http/bng/presenters.js';
import { actions } from '../../src/http/bng/actions.js';
import { noSuchPath } from '../../src/http/bng/rest.js';
import { UNKNOWN_ACTION_BODY } from '../../src/http/bng/unknownAction.js';
import { BngError } from '../../src/domain/errors.js';

// Datos de ejemplo y, por muestra capturada (test/muestras), la respuesta que el simulador daria con ellos.
// Cada caso devuelve `{ status, body }`; los errores pasan por `errorBody`, igual que en el manejador de Express.

const T = new Date('2026-12-20T15:00:00Z');

const service = (o = {}) => ({
  id: 'svc_0a1b2c3d4e', ref: 'ref-1', sn: '485754431A2B3C4D', name: 'Cliente Uno', contract: 'CONTR-1', comment: null,
  olt: 'SIM-OLT-01', pon: '0/1/3', ont_id: 5, svlan: 1001, cvlan: 116, user_vlan: 116, iface: 'vlan116',
  ipv4_network: '100.64.0.0/24', ipv4_gateway: '100.64.0.1', ipv4_address: '100.64.0.7', ipv6: null, plan: 'plan_100_50',
  iptv: false, expires: null, state: 'active', online: true, olt_service_ports: { internet: 2100, iptv: null, tr069: 10100 },
  ont: { model: 'HG8145V5' }, rx_power: null, outage: null, created: T, updated: T, ...o,
});

const plan = { name: 'plan_100_50', down_mbps: 100, up_mbps: 50, comment: 'Plan por defecto', created: T, usados: 2 };
const withIpv6 = service({ ipv6: { link: '2001:db8:0:5::/64', pd: '2001:db8:0:50::/60' } });
const adopted = service({ id: 'svc_ffeeddccbb', sn: '485754439F8E7D6C', state: 'adopted', ref: null, contract: null, comment: 'Adopted', ipv6: null });
const offline = service({ id: 'svc_1122334455', sn: '485754431111AAAA', online: false, ont_id: 6, ipv4_address: '100.64.0.8' });

const oltRow = { name: 'SIM-OLT-01', vendor: 'huawei', product: 'MA5800', protocol: 'ssh', host: '10.255.0.1', svlan: 1001, iptv_vlan: 201, comment: 'Simulada', has_pass: true, readonly: false, operator: false, up: true, added: T, updated: T };

const pool = {
  olt: 'SIM-OLT-01', pon: '0/1/3', iface: 'vlan116', cvlan: 116, network: '100.64.0.0/24', gateway: '100.64.0.1', pool_size: 128,
  slots: [
    { id: service().id, ont_id: 5, ip: '100.64.0.7', state: 'online', sn: service().sn, mac: '02:AA:BB:CC:DD:EE' },
    { id: offline.id, ont_id: 6, ip: '100.64.0.8', state: 'offline', sn: offline.sn, mac: '02:AA:BB:CC:DD:EF' },
  ],
};

const light = { good: 1, too_strong: 0, too_weak: 0, weak: 0 };
const healthSnap = {
  at: T,
  olts: [
    { name: 'SIM-OLT-01', operator: false, readonly: false, up: true, boards: 7, ports: 112, portsInUse: 2, darkPorts: ['0/1/4'], onts: 2, online: 1, waiting: 1,
      causes: { los: 1, dying_gasp: 0, unknown: 0 }, light, weakest: [{ fsp: '0/1/3', ont_id: 5, rx_dbm: -20.1, description: 'Cliente Uno' }] },
    { name: 'SIM-OLT-02', operator: false, readonly: false, up: false, boards: 7, ports: 112, portsInUse: 0, darkPorts: [], onts: 0, online: 0, waiting: 0,
      causes: { los: 0, dying_gasp: 0, unknown: 0 }, light: { good: 0, too_strong: 0, too_weak: 0, weak: 0 }, weakest: [] },
  ],
  onts: [
    { olt: 'SIM-OLT-01', pon: '0/1/3', ont_id: 5, rx: -29.1, light: 'too_weak', online: true, outage: null, at: T },
    { olt: 'SIM-OLT-01', pon: '0/1/3', ont_id: 6, rx: -26.2, light: 'weak', online: true, outage: null, at: T },
    { olt: 'SIM-OLT-01', pon: '0/1/3', ont_id: 7, rx: -5.0, light: 'too_strong', online: true, outage: null, at: T },
    { olt: 'SIM-OLT-01', pon: '0/1/3', ont_id: 8, rx: null, light: null, online: false, outage: 'ont-danada', at: T },
    { olt: 'SIM-OLT-01', pon: '0/1/3', ont_id: 9, rx: null, light: null, online: false, outage: 'pon', at: T },
    { olt: 'SIM-OLT-01', pon: '0/1/4', ont_id: 0, rx: null, light: null, online: false, outage: 'pon', at: T },
  ],
  pons: 2, ifaces: ['vlan116'], services: { total: 3, active: 2, adopted: 1, suspended: 0 },
};

const ok200 = (body) => ({ status: 200, body });
const failure = (fn) => {
  try {
    fn();
  } catch (err) {
    return { status: err.code, body: errorBody(err) };
  }
  throw new Error('se esperaba un error');
};
const failureAsync = async (fn) => {
  try {
    await fn();
  } catch (err) {
    return { status: err.code, body: errorBody(err) };
  }
  throw new Error('se esperaba un error');
};

const states = { active: 2, adopted: 1 };
const health = (area) => ok200(present.health(healthSnap, area));
const optical = present.optical({ row: service(), olt: oltInfo(oltRow), optical: opticalFor(service()) }, '0/1/3');

/** Nombre de muestra -> respuesta del simulador. Las muestras sin caso aqui estan en `SIN_CASO` del test. */
export const CASES = {
  status: () => ok200(present.status({ interfaces: 3 })),
  'plan-list': () => ok200(present.planList([plan])),
  networks: () => ok200(present.networks([pool])),
  'iface-list': () => ok200(present.ifaceList(interfaceRows([{ cvlan: 116, gateway: '100.64.0.1' }]))),
  'ip-info': () => ok200(present.ipInfo([pool])),
  olts: () => ok200(present.olts([oltRow, { ...oltRow, name: 'SIM-OLT-02', comment: null, svlan: null, iptv_vlan: null }], 3)),
  'service-get': () => ok200(present.envelope({ service: withIpv6, plan })),
  'service-list_live_lab': () => ok200(present.serviceList({ rows: [withIpv6], states }, { live: true })),
  'service-list_fast': () => ok200(present.serviceList({ rows: [service(), adopted], states }, { live: false })),
  'service-list_state_active': () => ok200(present.serviceList({ rows: [service(), adopted], states }, { live: false })),
  'service-list_state_adopted': () => ok200(present.serviceList({ rows: [adopted], states }, { live: false })),
  'service-unregistered_lab': () =>
    ok200(present.unregistered({ onts: [{ olt: 'SIM-OLT-01', pon: '0/1/3', sn: '485754431A2B3C4D', vendor: 'HWTC', model: 'HG8145V5', software: 'V5R020C10', seen_at: T, svlan: 1001 }], errors: {} })),
  active: () => ok200(present.active([service(), offline, adopted])),
  active_online: () => ok200(present.active([service(), adopted], 'online')),
  alerts: () => ok200(present.alerts(buildAlerts(healthSnap))),
  doctor: () => ok200(present.doctor(buildFindings(healthSnap, [{ ...oltRow, up: false }, { ...oltRow, readonly: true }], [{ olt: 'SIM-OLT-01', state: 'adopted', n: 1 }]))),
  health: () => health(undefined),
  health_olt: () => health('olt'),
  health_onu: () => health('onu'),
  health_network: () => health('network'),
  health_server: () => health('server'),
  health_services: () => health('services'),
  'olt-ont-optical': () => ok200(optical),
  // Errores
  err_accion_desconocida: () => failure(() => { throw new BngError(400, UNKNOWN_ACTION_BODY.error, { actions: UNKNOWN_ACTION_BODY.actions }, 'bare'); }),
  err_active_estado_invalido: () => ok200(present.active([service()], 'zz')),
  err_health_area_invalida: () => failure(() => present.checkArea('zz')),
  'err_ip-info_red_inexistente': () => failure(() => present.ipInfo([pool], '203.0.113.0/24')),
  err_ruta_inexistente: () => failure(noSuchPath),
  err_sin_accion: () => failure(noSuchPath),
  'err_service-list_estado_invalido': () => ok200(present.serviceList({ rows: [], states }, { live: true })),
  'err_service-list_olt_inexistente': () => ok200(present.serviceList({ rows: [], states }, { live: true })),
  'err_service-unregistered_olt_inexistente': () => ok200(present.unregistered({ onts: [], errors: {} })),
  err_optical_sin_parametros: () => failureAsync(() => actions['olt-ont-optical']({})),
  err_optical_olt_inexistente: () => failure(() => { throw oltNotRegistered('zz-olt'); }),
  err_optical_ont_inexistente: () => failure(() => { throw oltFailure(oltRow, 'ont-optical', 'not found: no PON port 0/1/0 on this OLT'); }),
};
