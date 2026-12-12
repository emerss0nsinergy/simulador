import { parsePon } from './rules.js';

// Chasis de una OLT: que tarjetas y puertos PON existen. Frame siempre 0; PON = 0/slot/puerto.
// [VIVO] El BNG reporta cvlan_stride 16 y cvlan_slots 16: nunca mas de 16 puertos por tarjeta ni 16 tarjetas.
// [INF] Los modelos y sus tarjetas de servicio (MA5800-X2/X7/X15) y los puertos por tarjeta (8 o 16) son del catalogo
// de Huawei segun la documentacion publica, no verificados contra el BNG real.

export const MODELS = { 'MA5800-X2': 2, 'MA5800-X7': 7, 'MA5800-X15': 15 };
export const PORTS_PER_BOARD = [8, 16];

export const DEFAULT_CHASSIS = { model: 'MA5800-X7', slots: MODELS['MA5800-X7'], ports: 16 };

/** Chasis de una fila de `olts`; las OLT anteriores a esta funcion usan el valor por defecto. */
export const chassisOf = (olt) => olt?.chassis ?? DEFAULT_CHASSIS;

/** Valida y completa el chasis pedido al crear una OLT: `chassis` (modelo de MODELS) y `ports` (8 o 16). */
export function buildChassis({ chassis, ports } = {}) {
  const model = chassis === undefined || chassis === '' ? DEFAULT_CHASSIS.model : String(chassis);
  if (!(model in MODELS)) return { error: `Chasis invalido '${model}' (use ${Object.keys(MODELS).join(', ')})` };
  const p = ports === undefined || ports === '' ? DEFAULT_CHASSIS.ports : Number(ports);
  if (!PORTS_PER_BOARD.includes(p)) return { error: `Puertos por tarjeta invalidos '${ports}' (use ${PORTS_PER_BOARD.join(' u ')})` };
  return { chassis: { model, slots: MODELS[model], ports: p } };
}

/** Texto del primer motivo por el que `pon` no existe en el chasis, o `null` si existe. */
export function ponProblem(chassis, pon) {
  const p = parsePon(pon);
  if (!p) return `PON invalido '${String(pon).trim()}' (use frame/slot/puerto, ej. 0/1/3)`;
  const [frame, slot, port] = p;
  if (frame !== 0) return `El frame ${frame} no existe: esta OLT solo tiene el frame 0`;
  if (slot >= chassis.slots) return `El slot ${slot} no existe: ${chassis.model} tiene los slots 0 a ${chassis.slots - 1}`;
  if (port >= chassis.ports) return `El puerto ${port} no existe: cada tarjeta tiene los puertos 0 a ${chassis.ports - 1}`;
  return null;
}

/** Nombres de todos los PON del chasis, en orden de slot y puerto. */
export const ponNames = (chassis) =>
  Array.from({ length: chassis.slots * chassis.ports }, (_, i) => `0/${Math.floor(i / chassis.ports)}/${i % chassis.ports}`);
