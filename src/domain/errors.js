/** Error con la forma del BNG: status HTTP = code y cuerpo `{ok:false, code, error}`. */
export class BngError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.code = code;
    this.extra = extra;
  }
}

export const errorBody = (err) => ({ ok: false, code: err.code, error: err.message, ...err.extra });

/** Una regla de fallo pidio cortar la conexion sin responder (como un BNG caido a mitad de peticion). */
export class DropConnection extends Error {
  constructor() {
    super('connection dropped by fault rule');
  }
}
