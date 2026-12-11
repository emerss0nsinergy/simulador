/** Error con la forma del BNG: status HTTP = code y cuerpo `{ok:false, code, error}`. */
export class BngError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.code = code;
    this.extra = extra;
  }
}

export const errorBody = (err) => ({ ok: false, code: err.code, error: err.message, ...err.extra });
