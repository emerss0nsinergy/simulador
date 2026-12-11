import { withOlt } from '../infrastructure/oltSession.js';
import { getFlags } from '../infrastructure/repositories/settings.js';
import { applyFaults } from './faults.js';

/**
 * Sesion en una OLT: de a una por OLT, con la latencia configurada y los fallos propios de esa OLT.
 * Toda operacion que en el BNG real abre sesion en la OLT pasa por aqui.
 */
export const oltSession = (olt, action, fn) =>
  withOlt(olt, async () => {
    await applyFaults({ action, olt });
    return fn();
  }, getFlags().latencia_olt_ms);
