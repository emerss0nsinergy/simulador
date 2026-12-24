import * as clock from '../../domain/clock.js';
import { formatService } from '../../domain/rules.js';
import { rxFor } from '../../domain/optical.js';

/** Servicio como lo muestra el panel: la forma del BNG mas lo propio del simulador (senal, caidas, reinicio). */
export const controlView = (row) => ({
  ...formatService(row, { live: true, at: clock.now(), stamp: clock.stamp, leaseStamp: clock.leaseStamp }),
  // El panel ve lo guardado (estado 'adopted', ref y contrato); el BNG publica el adoptado como active, con el SN de ref y sin contrato.
  state: row.state,
  ref: row.ref,
  contract: row.contract,
  rx_dbm: rxFor(row),
  rx_fijado: row.rx_power != null,
  outage: row.outage ?? null,
  reiniciando: Boolean(row.reboot_until),
});

export const limitOf = (v, def = 100) => Math.min(Math.max(Number.parseInt(v ?? '', 10) || def, 1), 1000);
