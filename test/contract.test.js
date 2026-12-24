import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { diff } from './contract/compare.js';
import { CASES } from './contract/fixtures.js';

// Contrato con el BNG real: cada muestra de test/muestras (forma capturada del router de laboratorio) se compara con
// lo que el simulador responde. Las respuestas con una forma distinta son el defecto que esta prueba atrapa.

const DIR = new URL('./muestras/', import.meta.url);
const FILES = readdirSync(DIR).filter((f) => f.endsWith('.json') && !f.startsWith('_'));

// Muestras que no se comparan, con el motivo.
const SIN_CASO = {
  graph_iface: 'PNG',
  graph_servicio: 'PNG',
  err_graph_servicio_inexistente: 'la respuesta sale de graphs.js (base de datos): ver errors.test',
  'err_service-get_inexistente': 'la respuesta sale de provisioning.js (base de datos)',
  'err_service-get_sin_id': 'el BNG real devuelve un servicio al azar sin `id`; el simulador responde 400 a proposito',
};

for (const file of FILES) {
  const name = file.replace(/\.json$/, '');
  if (SIN_CASO[name]) continue;
  test(`contrato: ${name}`, async () => {
    const sample = JSON.parse(readFileSync(new URL(file, DIR), 'utf8'));
    assert.ok(CASES[name], `la muestra ${name} no tiene caso en test/contract/fixtures.js`);
    const { status, body } = await CASES[name]();
    assert.equal(status, sample.status, `HTTP ${status}, el BNG real responde ${sample.status}`);
    assert.deepEqual(diff(sample.shape, body), []);
  });
}

test('todos los casos tienen su muestra', () => {
  const names = new Set(FILES.map((f) => f.replace(/\.json$/, '')));
  for (const name of Object.keys(CASES)) assert.ok(names.has(name), `el caso ${name} no tiene muestra`);
});

test('sendJson: application/json sin charset', async () => {
  const { sendJson } = await import('../src/http/json.js');
  const headers = {};
  let sent;
  const res = { setHeader: (k, v) => { headers[k] = v; }, end: (b) => { sent = b; } };
  sendJson(res, 201, { ok: true });
  assert.equal(res.statusCode, 201);
  assert.equal(headers['Content-Type'], 'application/json');
  assert.equal(sent.toString(), '{"ok":true}');
});
