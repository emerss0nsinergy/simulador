import test from 'node:test';
import assert from 'node:assert/strict';
import { addressFor, parseServiceIp } from '../src/domain/rules.js';
import { lightClass, opticalFor, rxFor } from '../src/domain/optical.js';
import { fillPlan, interfaceRows } from '../src/domain/topology.js';
import { DEFAULT_CHASSIS, buildChassis, ponNames, ponProblem } from '../src/domain/chassis.js';
import { seriesFor } from '../src/domain/traffic.js';
import { renderChart } from '../src/infrastructure/png.js';

test('parseServiceIp es la inversa de addressFor', () => {
  assert.deepEqual(parseServiceIp(addressFor(3, 10)), { index: 3, ontId: 10 });
  assert.equal(parseServiceIp('192.168.1.5'), null);
  assert.equal(parseServiceIp('100.64.0.1'), null);
});

test('la potencia optica es determinista y la fijada a mano manda', () => {
  const row = { sn: '485754431A2B3C4D', online: true, state: 'active' };
  assert.equal(opticalFor(row).rx_dbm, rxFor(row));
  assert.equal(opticalFor({ ...row, rx_power: -29.5 }).rx_dbm, -29.5);
  assert.equal(opticalFor({ ...row, online: false }).rx_dbm, null);
});

test('clasificacion de la senal recibida', () => {
  assert.equal(lightClass(-20), 'good');
  assert.equal(lightClass(-26), 'weak');
  assert.equal(lightClass(-31), 'too_weak');
  assert.equal(lightClass(-5), 'too_strong');
});

test('las interfaces agrupan los /24 de los PON por C-VLAN', () => {
  const rows = interfaceRows([{ cvlan: 100, gateway: '100.64.0.1' }, { cvlan: 100, gateway: '100.64.1.1' }, { cvlan: 116, gateway: '100.64.2.1' }]);
  assert.deepEqual(rows.map((r) => r.name), ['bond0', 'vlan100', 'vlan116']);
  assert.equal(rows[1].ips.length, 2);
});

test('la serie de trafico es reproducible y deja vacio lo anterior a la creacion', () => {
  const at = new Date('2026-12-11T15:00:00Z');
  const a = seriesFor('svc_x', { period: 'day', at, points: 50 });
  assert.deepEqual(a, seriesFor('svc_x', { period: 'day', at, points: 50 }));
  const young = seriesFor('svc_x', { period: 'day', at, createdAt: new Date(at.getTime() - 3600000), points: 50 });
  assert.equal(young.rx[0], null);
  assert.ok(young.rx.at(-1) > 0);
});

test('la grafica es un PNG de 897x322', () => {
  const png = renderChart([{ values: [1, 2, 3, 2], color: '#30b455' }]);
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(png.readUInt32BE(16), 897);
  assert.equal(png.readUInt32BE(20), 322);
});

test('el chasis rechaza PON que no existen y acepta los reales', () => {
  const x7 = DEFAULT_CHASSIS;
  assert.equal(ponProblem(x7, '0/1/3'), null);
  assert.equal(ponProblem(x7, '0/6/15'), null);
  assert.match(ponProblem(x7, '232/5445/34534'), /frame 232/);
  assert.match(ponProblem(x7, '0/7/0'), /slot 7/);
  assert.match(ponProblem(x7, '0/1/16'), /puerto 16/);
  assert.match(ponProblem(x7, 'abc'), /PON invalido/);
});

test('buildChassis valida modelo y puertos por tarjeta', () => {
  assert.deepEqual(buildChassis({ chassis: 'MA5800-X2', ports: '8' }).chassis, { model: 'MA5800-X2', slots: 2, ports: 8 });
  assert.deepEqual(buildChassis({}).chassis, DEFAULT_CHASSIS);
  assert.ok(buildChassis({ chassis: 'X99' }).error);
  assert.ok(buildChassis({ ports: 12 }).error);
});

test('ponNames lista slot por slot', () => {
  const names = ponNames({ model: 'MA5800-X2', slots: 2, ports: 8 });
  assert.equal(names.length, 16);
  assert.deepEqual([names[0], names[8], names[15]], ['0/0/0', '0/1/0', '0/1/7']);
});

test('fillPlan llena las ranuras libres y deja libres las de id mas alto', () => {
  assert.deepEqual(fillPlan([], 4), [0, 1, 2, 3]);
  assert.deepEqual(fillPlan([1], 4), [0, 2, 3]);
  assert.deepEqual(fillPlan([1], 4, 2), [0]);
  assert.deepEqual(fillPlan([0, 1, 2, 3], 4), []);
  assert.deepEqual(fillPlan([], 4, 9), [], 'dejar mas libres que ranuras no ocupa nada');
});
