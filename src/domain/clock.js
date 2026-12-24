// Reloj virtual: sigue la hora real salvo que se congele o se avance desde /__sim/reloj.
let state = { frozenAt: null, offsetMs: 0 };

export const getState = () => ({ ...state });

export function setState(next) {
  state = { frozenAt: next?.frozenAt ?? null, offsetMs: Number(next?.offsetMs) || 0 };
}

export function now() {
  return state.frozenAt ? new Date(state.frozenAt) : new Date(Date.now() + state.offsetMs);
}

export function advance(ms) {
  if (state.frozenAt) state.frozenAt = new Date(new Date(state.frozenAt).getTime() + ms).toISOString();
  else state.offsetMs += ms;
}

export function freeze() {
  state.frozenAt = now().toISOString();
}

export function resume() {
  if (!state.frozenAt) return;
  // Al reanudar, el reloj sigue desde el instante congelado, no salta a la hora real.
  state = { frozenAt: null, offsetMs: new Date(state.frozenAt).getTime() - Date.now() };
}

/** `YYYY-MM-DD HH:MM:SS` en hora de Colombia, como los campos de fecha del BNG. */
export function stamp(date = now()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Bogota',
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(date));
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `24 Dec 15:30 UTC`: fecha dentro de los mensajes de `alerts` [VIVO]. */
export function utcText(date) {
  const d = new Date(date);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} UTC`;
}

/** `YYYY/MM/DD HH:MM:SS`: formato de `ends` en las concesiones DHCP del BNG [VIVO]. */
export const leaseStamp = (date = now()) => stamp(date).replace(/^(\d{4})-(\d{2})-(\d{2})/, '$1/$2/$3');
