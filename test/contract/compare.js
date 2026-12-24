// Compara un valor con la forma capturada del BNG real (test/muestras). Una forma es `{t:[tipos], k:{clave:forma}, of, map, opt}`.
// Un campo cuyo unico tipo observado fue `null` no dice nada de su tipo real y se acepta de cualquier tipo.

const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);

const accepts = (types, actual) => types.includes(actual) || (actual === 'integer' && types.includes('number'));

/** Lista de diferencias entre `value` y `shape`; vacia si coinciden. */
export function diff(shape, value, path = '$') {
  if (!shape) return [];
  const types = shape.t ?? [];
  if (types.length === 1 && types[0] === 'null') return [];
  const actual = typeOf(value);
  if (!accepts(types, actual)) return [`${path}: es ${actual}, el BNG real trae ${types.join('|')}`];
  const out = [];
  if (actual === 'object' && shape.k) {
    for (const [key, sub] of Object.entries(shape.k)) {
      if (!(key in value)) {
        if (!sub.opt) out.push(`${path}.${key}: falta`);
        continue;
      }
      out.push(...diff(sub, value[key], `${path}.${key}`));
    }
    for (const key of Object.keys(value)) if (!(key in shape.k)) out.push(`${path}.${key}: sobra (el BNG real no lo trae)`);
  } else if (actual === 'object' && shape.map) {
    for (const [key, v] of Object.entries(value)) out.push(...diff(shape.map, v, `${path}.${key}`));
  } else if (actual === 'array' && shape.of) {
    value.forEach((v, i) => out.push(...diff(shape.of, v, `${path}[${i}]`)));
  }
  return out;
}
