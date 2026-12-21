import { createHash } from 'node:crypto';

// Funciones puras del comportamiento del BNG. Marcas: [VIVO] verificado, [DOC] documentado, [INF] deducido.

export const PON_POOL = 128;

const sha = (text) => createHash('sha1').update(text).digest('hex');

export function parsePon(pon) {
  const m = /^(\d+)\/(\d+)\/(\d+)$/.exec(String(pon ?? '').trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/**
 * [INF] Con autofind estricto la OLT solo registra la ONT en el PON donde la detecto (como una Huawei real).
 * `true` solo si ambos PON son validos y distintos tras normalizar (`0/0/01` == `0/0/1`); un PON
 * invalido no es "distinto": lo rechaza despues la validacion de formato con su propio 400.
 */
export function autofindPonMismatch(requested, detected) {
  const a = parsePon(requested);
  const b = parsePon(detected);
  return Boolean(a && b) && a.some((v, i) => v !== b[i]);
}

/** [DOC][VIVO] C-VLAN unica por puerto PON: 100 + tarjeta x 16 + puerto. */
export function cvlanFor(pon) {
  const p = parsePon(pon);
  return p ? 100 + p[1] * 16 + p[2] : null;
}

const prefix = (index) => `100.${64 + (index >> 8)}.${index & 255}`;

/** [VIVO] Un /24 por puerto PON dentro de 100.64.0.0/10. */
export function networkFor(index) {
  return { network: `${prefix(index)}.0/24`, gateway: `${prefix(index)}.1` };
}

/** [DOC] IP del servicio = .2 + ont_id. */
export const addressFor = (index, ontId) => `${prefix(index)}.${2 + ontId}`;

/** Inversa de `addressFor`: la IP `100.x.y.z` identifica el /24 del PON (`index`) y el `ont_id` (`z - 2`). `null` si no encaja. */
export function parseServiceIp(ip) {
  const m = /^100\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(ip ?? '').trim());
  if (!m) return null;
  const [b, c, d] = m.slice(1).map(Number);
  if (b < 64 || b > 127 || c > 255 || d < 2 || d > 1 + PON_POOL) return null;
  return { index: ((b - 64) << 8) | c, ontId: d - 2 };
}

/** Id estable derivado del SN: tras reset + sembrar el mismo SN conserva su `svc_`. */
export function serviceId(sn, salt = '') {
  return `svc_${sha(salt ? `${sn}|${salt}` : sn).slice(0, 10)}`;
}

export function macFor(sn) {
  const h = sha(`mac|${sn}`);
  const first = ((parseInt(h.slice(0, 2), 16) & 0xfe) | 0x02).toString(16).padStart(2, '0');
  return `${first}${h.slice(2, 12)}`.toUpperCase().match(/../g).join(':');
}

/** [INF] Numeros de service-port que la OLT habria asignado. */
export function portsFor(id, iptv) {
  const n = parseInt(sha(id).slice(0, 6), 16);
  return { internet: 2000 + (n % 4000), iptv: iptv ? 6000 + (n % 4000) : null, tr069: 10000 + (n % 4000) };
}

/** `expires`: vacio o `never` quita el vencimiento; fecha en hora de Colombia. Devuelve `null` si es invalido. */
export function parseExpires(raw) {
  const v = String(raw ?? '').trim();
  if (!v || v.toLowerCase() === 'never') return { text: null, at: null };
  const m = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2})(?::\d{2})?)?$/.exec(v);
  if (!m) return null;
  const at = new Date(`${m[1]}T${m[2] ?? '00:00'}:00-05:00`);
  return Number.isNaN(at.getTime()) ? null : { text: v, at };
}

/** [VIVO] Campos de `live`; contadores deterministas que crecen con el reloj. */
export function liveFor(row, at) {
  const online = row.online && row.state === 'active';
  const secs = Math.max(0, (new Date(at) - new Date(row.created)) / 1000);
  const rate = 20000 + (parseInt(sha(row.sn).slice(0, 6), 16) % 80000);
  return {
    link: online ? 'up' : 'down',
    online,
    mac: online ? macFor(row.sn) : null,
    lease: online ? 'bound' : null,
    iface_exists: true,
    neigh_state: online ? 'REACHABLE' : 'STALE',
    rx_bytes: Math.floor(secs * rate),
    tx_bytes: Math.floor(secs * rate * 0.2),
  };
}

/** Fila de `services` a la forma anidada que devuelve el BNG [VIVO]. */
export function formatService(row, { live = false, at = new Date(), stamp } = {}) {
  const service = {
    id: row.id,
    ref: row.ref,
    name: row.name,
    contract: row.contract,
    comment: row.comment,
    olt: row.olt,
    pon: row.pon,
    ont_id: row.ont_id,
    sn: row.sn,
    svlan: row.svlan,
    cvlan: row.cvlan,
    user_vlan: row.user_vlan,
    iface: row.iface,
    ipv4: { network: row.ipv4_network, gateway: row.ipv4_gateway, address: row.ipv4_address },
    ipv6: row.ipv6 ?? null,
    plan: row.plan,
    iptv: row.iptv,
    expires: row.expires,
    state: row.state,
    created: stamp(row.created),
    updated: stamp(row.updated),
    olt_service_ports: row.olt_service_ports ?? null,
  };
  if (live) service.live = liveFor(row, at);
  return service;
}

export const planEnvelope = (plan) =>
  plan ? { name: plan.name, down_mbps: plan.down_mbps, up_mbps: plan.up_mbps, comment: plan.comment } : null;

/**
 * [INF] Texto del campo `olt` de `service-set` cuando llega `plan`. Contrato deducido del ERP
 * (`gpon-plan-verification.ts` exige /moved to the new plan/i), no observado en el BNG. Repetir
 * el mismo plan tambien lo confirma (idempotente, [INF]).
 */
export function oltPlanMessage(row, plan) {
  return `ONT ${row.sn} on ${row.olt} ${row.pon} (ont_id ${row.ont_id}) moved to the new plan ${plan.name} (${plan.down_mbps}/${plan.up_mbps} Mbps)`;
}

/**
 * [INF] Texto del campo `olt` de `service-del`. La doc dice que existe y que informa del paso OLT aunque falle
 * (el registro del router se borra igual), pero no publica el texto. `oltUp:false` solo importa sin `keepOnt`:
 * con `keep_ont` no hay paso OLT que pueda fallar.
 */
export function oltDeleteMessage(row, { keepOnt, oltUp }) {
  const where = `${row.olt} ${row.pon} (ont_id ${row.ont_id})`;
  if (keepOnt) return `ONT ${row.sn} kept registered on ${where}`;
  if (!oltUp) return `OLT ${row.olt} did not respond: ONT ${row.sn} was not removed from ${where}`;
  return `ONT ${row.sn} removed from ${where} with its service-ports`;
}
