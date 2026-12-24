import { createHash } from 'node:crypto';

// Potencia optica de una ONT. [VIVO] nombres de campo y clases de senal (good, weak, too_weak, too_strong);
// [INF] los umbrales exactos entre clases (GPON clase B+: sensibilidad cercana a -28 dBm).

export const RX_TOO_STRONG = -8;
export const RX_WEAK = -25;
export const RX_TOO_WEAK = -28;

/** Segundos que una ONT tarda en volver tras `olt-ont-reboot`. */
export const REBOOT_SECONDS = 60;

const seed = (sn) => parseInt(createHash('sha1').update(String(sn)).digest('hex').slice(0, 4), 16);

/** Recepcion en dBm: la fijada a mano en el servicio (fibra degradada) o un valor determinista por SN. */
export const rxFor = (row) => (row.rx_power != null ? Number(row.rx_power) : -(180 + (seed(row.sn) % 70)) / 10);

/** Lectura completa de la ONT; sin enlace no hay potencia ni temperatura. */
export function opticalFor(row) {
  const online = Boolean(row.online && row.state === 'active');
  const n = seed(row.sn);
  return {
    online,
    rx_dbm: online ? rxFor(row) : null,
    tx_dbm: online ? 2.1 : null,
    olt_rx_dbm: online ? -(160 + (n % 40)) / 10 : null,
    temperature: online ? 38 + (n % 12) : null,
    voltage: online ? 3.3 : null,
    bias_ma: online ? 10 + (n % 12) : null,
  };
}

export const lightClass = (rx) => (rx > RX_TOO_STRONG ? 'too_strong' : rx >= RX_WEAK ? 'good' : rx >= RX_TOO_WEAK ? 'weak' : 'too_weak');
