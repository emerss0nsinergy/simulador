import { createHash } from 'node:crypto';

// Potencia optica de una ONT. [INF] Los nombres de campo y los umbrales no estan verificados contra el BNG real.

/** Umbrales de recepcion en dBm (GPON clase B+: sensibilidad cercana a -28). */
export const RX_WEAK = -27;
export const RX_TOO_WEAK = -30;

/** Segundos que una ONT tarda en volver tras `olt-ont-reboot`. */
export const REBOOT_SECONDS = 60;

const seed = (sn) => parseInt(createHash('sha1').update(String(sn)).digest('hex').slice(0, 4), 16);

/** Recepcion en dBm: la fijada a mano en el servicio (fibra degradada) o un valor determinista por SN. */
export const rxFor = (row) => (row.rx_power != null ? Number(row.rx_power) : -(180 + (seed(row.sn) % 80)) / 10);

/** Lectura completa de la ONT; sin enlace no hay potencia ni temperatura. */
export function opticalFor(row) {
  const online = Boolean(row.online && row.state === 'active');
  const n = seed(row.sn);
  const rx = rxFor(row);
  return {
    online,
    rx_power: online ? rx : null,
    tx_power: online ? 2.1 : null,
    temperature: online ? 38 + (n % 12) : null,
    voltage: online ? 3.3 : null,
  };
}

export const lightClass = (rx) => (rx >= RX_WEAK ? 'normal' : rx >= RX_TOO_WEAK ? 'weak' : 'too_weak');
