import test from 'node:test';
import assert from 'node:assert/strict';
import { CASOS, mulberry32, parseCsv, pickCaso, planFromName, syntheticRows } from '../src/domain/seedData.js';
import { normalizeGponSn } from '../src/domain/sn.js';

test('la eleccion de caso es determinista con la misma semilla', () => {
  const casos = { OK_ACTIVO: 0.7, NO_EN_BNG: 0.3 };
  const run = () => {
    const rng = mulberry32(42);
    return Array.from({ length: 50 }, () => pickCaso(rng, casos));
  };
  assert.deepEqual(run(), run());
  assert.ok(run().every((c) => c in CASOS));
});

test('los casos desconocidos del perfil se ignoran y sin casos validos falla', () => {
  assert.equal(pickCaso(mulberry32(1), { OK_ACTIVO: 1, INVENTADO: 5 }), 'OK_ACTIVO');
  assert.throws(() => pickCaso(mulberry32(1), { INVENTADO: 1 }));
});

test('el plan sigue la convencion plan_<bajada>_<subida> del ERP', () => {
  assert.deepEqual(planFromName('Plan 200 Megas'), { name: 'plan_200_100', down: 200, up: 100 });
  assert.equal(planFromName(null).name, 'plan_100_50');
});

test('CSV con comillas, CRLF y celdas vacias', () => {
  const rows = parseCsv('contrato_numero,serial,plan\r\nC-1,"HWTC,1",\r\nC-2,,"Plan ""X"""\r\n');
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], { contrato_numero: 'C-1', serial: 'HWTC,1', plan: null });
  assert.equal(rows[1].plan, 'Plan "X"');
});

test('las filas sinteticas traen SN validos y son reproducibles', () => {
  const a = syntheticRows(20, mulberry32(7));
  assert.deepEqual(a, syntheticRows(20, mulberry32(7)));
  assert.ok(a.every((r) => normalizeGponSn(r.serial_gpon)));
  assert.equal(new Set(a.map((r) => r.contrato_numero)).size, 20);
});
