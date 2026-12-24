import test from 'node:test';
import assert from 'node:assert/strict';
import { addressFor, autofindPonMismatch, cvlanFor, networkFor, oltDeleteMessage, OLT_PLAN_MESSAGE, STATE_CHANGE_TEXT, liveFor, neighFor, parseExpires, parsePon, serviceId } from '../src/domain/rules.js';
import { canonicalGponSn, normalizeGponSn } from '../src/domain/sn.js';

test('C-VLAN por puerto PON: 100 + tarjeta x 16 + puerto', () => {
  assert.equal(cvlanFor('0/0/0'), 100);
  assert.equal(cvlanFor('0/1/3'), 100 + 16 + 3);
  assert.equal(cvlanFor('xx'), null);
  assert.deepEqual(parsePon('0/2/5'), [0, 2, 5]);
});

test('un /24 por PON y la IP del servicio es .2 + ont_id', () => {
  assert.deepEqual(networkFor(0), { network: '100.64.0.0/24', gateway: '100.64.0.1' });
  assert.equal(networkFor(256).network, '100.65.0.0/24');
  assert.equal(addressFor(0, 0), '100.64.0.2');
  assert.equal(addressFor(3, 10), '100.64.3.12');
});

test('el id del servicio es estable por SN y la sal lo distingue', () => {
  const a = serviceId('48575443AABBCCDD');
  assert.equal(a, serviceId('48575443AABBCCDD'));
  assert.notEqual(a, serviceId('48575443AABBCCDD', 'dup'));
  assert.match(a, /^svc_[0-9a-f]{10}$/);
});

test('el SN en hex y en ASCII del vendor es el mismo serial', () => {
  assert.equal(normalizeGponSn('HWTC1A2B3C4D'), '485754431A2B3C4D');
  assert.equal(canonicalGponSn('hwtc-1a2b3c4d'), canonicalGponSn('485754431A2B3C4D'));
  assert.equal(normalizeGponSn('no-es-un-serial'), null);
});

test('expires: vacio o never lo quita; fecha invalida es null', () => {
  assert.deepEqual(parseExpires('never'), { text: null, at: null });
  assert.equal(parseExpires('31/12/2026'), null);
  const p = parseExpires('2026-12-31 08:00');
  assert.equal(p.at.toISOString(), '2026-12-31T13:00:00.000Z');
});

test('service-set con plan: el campo olt usa el texto de la doc y lo acepta el ERP', () => {
  assert.equal(OLT_PLAN_MESSAGE, 'ONT moved to the new plan on the OLT');
  assert.match(OLT_PLAN_MESSAGE, /moved to the new plan/i);
});

test('suspender y reanudar: message y olt con los literales de la doc', () => {
  assert.deepEqual(STATE_CHANGE_TEXT['service-suspend'], { message: 'Service suspended', olt: 'ONT deactivated on the OLT' });
  assert.deepEqual(STATE_CHANGE_TEXT['service-resume'], { message: 'Service resumed', olt: 'ONT activated on the OLT' });
});

test('live: sin contadores, link siempre up y lease {state, mac, ends, hostname} solo con la ONT en linea', () => {
  const at = new Date('2026-12-24T15:00:00Z');
  const stamp = (d) => d.toISOString();
  const row = { sn: '485754431A2B3C4D', online: true, state: 'active', created: at };
  const live = liveFor(row, at, stamp);
  assert.deepEqual(Object.keys(live), ['iface_exists', 'link', 'online', 'mac', 'neigh_state', 'lease']);
  assert.deepEqual(Object.keys(live.lease), ['state', 'mac', 'ends', 'hostname']);
  assert.equal(live.lease.state, 'active');
  assert.equal(live.lease.ends, '2026-12-24T16:00:00.000Z');
  assert.equal(live.neigh_state, neighFor(true));
  const down = liveFor({ ...row, online: false }, at, stamp);
  assert.equal(down.lease, null);
  assert.equal(down.neigh_state, 'STALE');
  assert.equal(down.link, 'up');
  assert.equal(typeof down.mac, 'string');
});

test('autofind estricto: el PON pedido debe ser el PON donde se detecto la ONT', () => {
  assert.equal(autofindPonMismatch('0/0/0', '0/0/1'), true);
  assert.equal(autofindPonMismatch('0/1/1', '0/0/1'), true);
  assert.equal(autofindPonMismatch('0/0/1', '0/0/1'), false);
  assert.equal(autofindPonMismatch(' 0/0/01 ', '0/0/1'), false, 'normaliza formato');
  assert.equal(autofindPonMismatch('xx', '0/0/1'), false, 'PON invalido lo rechaza la validacion de formato');
  assert.equal(autofindPonMismatch('0/0/0', undefined), false);
});

test('service-del: el campo olt dice si la ONT se retiro, se conservo o la OLT no respondio', () => {
  const row = { sn: '485754431A2B3C4D', olt: 'OLT1', pon: '0/1/3', ont_id: 7 };
  assert.match(oltDeleteMessage(row, { keepOnt: false, oltUp: true }), /removed from OLT1 0\/1\/3 \(ont_id 7\) with its service-ports/);
  assert.match(oltDeleteMessage(row, { keepOnt: true, oltUp: true }), /kept registered/);
  assert.match(oltDeleteMessage(row, { keepOnt: false, oltUp: false }), /did not respond.*was not removed/);
  // Con keep_ont no hay paso OLT que pueda fallar.
  assert.match(oltDeleteMessage(row, { keepOnt: true, oltUp: false }), /kept registered/);
});
