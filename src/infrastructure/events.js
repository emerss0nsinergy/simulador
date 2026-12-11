import { EventEmitter } from 'node:events';

/** Aviso de "algo cambio" para el panel (SSE en /__sim/stream). No lleva datos: el panel vuelve a leer lo que muestra. */
const bus = new EventEmitter();
bus.setMaxListeners(0);

export const notify = (tipo, extra = {}) => bus.emit('cambio', { tipo, at: Date.now(), ...extra });
export const onChange = (fn) => {
  bus.on('cambio', fn);
  return () => bus.off('cambio', fn);
};
