import test from 'node:test';
import assert from 'node:assert/strict';
import { AUTO_NAME, LOG_TABLE, SNAPSHOT_TABLES, commonColumns, isValidName, quoteIdent, restorable, schemaOf } from '../src/domain/snapshot.js';

test('nombre de instantanea: minusculas, numeros y guion bajo, de 2 a 40', () => {
  for (const ok of ['antes_de_migrar', 'a1', AUTO_NAME, 'x'.repeat(40)]) assert.equal(isValidName(ok), true, ok);
  for (const bad of ['a', 'x'.repeat(41), 'Con-Guion', 'con espacio', 'a;drop', '', null, undefined]) assert.equal(isValidName(bad), false, String(bad));
  assert.equal(schemaOf('antes_de_migrar'), 'snap_antes_de_migrar');
});

test('al restaurar solo se copian las columnas que existen en ambos lados', () => {
  // Una columna agregada despues de la instantanea (solo en el destino) toma su valor por defecto.
  assert.deepEqual(commonColumns(['id', 'sn', 'viejo'], ['id', 'sn', 'nueva']), ['id', 'sn']);
  assert.deepEqual(commonColumns(['b', 'a'], ['a', 'b']), ['b', 'a'], 'conserva el orden de la instantanea');
  assert.equal(quoteIdent('a"b'), '"a""b"');
});

test('solo se restauran tablas conocidas y la bitacora solo si la instantanea la trae', () => {
  const sinBitacora = restorable([...SNAPSHOT_TABLES, 'otra_tabla']);
  assert.deepEqual(sinBitacora, SNAPSHOT_TABLES);
  assert.equal(restorable([...SNAPSHOT_TABLES, LOG_TABLE]).at(-1), LOG_TABLE);
  assert.deepEqual(restorable([]), []);
});
