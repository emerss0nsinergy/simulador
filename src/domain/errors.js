/**
 * Error con la forma del BNG. `style` es la forma del cuerpo [VIVO]: `full` `{ok:false, code, error}` (la mayoria),
 * `nocode` `{ok:false, error}` (area de /health invalida) y `bare` `{error}` (grafica de un servicio inexistente).
 */
export class BngError extends Error {
  constructor(code, message, extra = {}, style = 'full') {
    super(message);
    this.code = code;
    this.extra = extra;
    this.style = style;
  }
}

export const errorBody = (err) => {
  if (err.style === 'bare') return { error: err.message, ...err.extra };
  if (err.style === 'nocode') return { ok: false, error: err.message, ...err.extra };
  return { ok: false, code: err.code, error: err.message, ...err.extra };
};

/** Una regla de fallo pidio cortar la conexion sin responder (como un BNG caido a mitad de peticion). */
export class DropConnection extends Error {
  constructor() {
    super('connection dropped by fault rule');
  }
}

/** [VIVO] Datos de la OLT dentro del envelope de las operaciones que abren sesion en ella. */
export const oltInfo = (o) => ({ host: o.host, protocol: o.protocol, port: { ssh: 22, telnet: 23, snmp: 161 }[o.protocol] ?? 22, vendor: o.vendor, product: null, prompt: null, name: o.name });

/** [VIVO] Fallo al leer una OLT: 502 con el envelope de la operacion (`result:null`, `raw:[]`). */
export const oltFailure = (o, op, error) => new BngError(502, error, { op, olt: oltInfo(o), took_ms: 300, result: null, raw: [] });

/** [VIVO] Operacion de OLT sobre un nombre que el registro del BNG no conoce. */
export const oltNotRegistered = (name) => new BngError(404, `No OLT named '${name}' is registered (dtvsol olt list)`);
