// Bloques fijos de `GET /olts`: matriz de compatibilidad por modelo y planificacion de sondeo. [VIVO] la forma;
// [INF] el contenido (el BNG real publica su propia matriz y esta es solo coherente con las OLT del simulador).

export const POLL_DEFAULT = { states: 300, optics: 900, counters: 300, rate: null, preset: 'default', from: 'default', text: 'states 5 min, optics 15 min, counters 5 min' };

export const COMPAT_OPS = [
  { key: 'monitoring', title: 'Monitoring' },
  { key: 'provisioning', title: 'Provisioning' },
  { key: 'iptv', title: 'IPTV' },
  { key: 'tr069', title: 'TR-069' },
  { key: 'suspension', title: 'Suspension' },
  { key: 'shaping', title: 'Shaping' },
  { key: 'snmp', title: 'SNMP' },
];

const FIRMWARE = 'V800R021C10';

const verified = (text) => ({ status: 'verified', text, date: '2026-12-01', firmware: FIRMWARE, note: '' });
const supported = (text) => ({ status: 'supported', text, note: '' });

const modelOps = () => ({
  monitoring: verified('Verified on the test OLT'),
  provisioning: verified('Verified on the test OLT'),
  iptv: supported('Supported by the driver'),
  tr069: supported('Supported by the driver'),
  suspension: verified('Verified on the test OLT'),
  shaping: supported('Supported by the driver'),
  snmp: verified('Verified on the test OLT'),
});

export const VENDORS = [
  { vendor: 'huawei', driver: true },
  { vendor: 'zte', driver: false },
  { vendor: 'vsol', driver: false },
];

export const LEGEND = {
  verified: 'Tested by the vendor of the router on a real OLT',
  supported: 'Implemented by the driver, not tested on a real OLT',
  not_supported: 'The driver does not implement it',
};

/** Matriz con un modelo por cada pareja fabricante/producto de las OLT registradas (siempre incluye Huawei MA5800). */
export function compatibility(olts, readAt) {
  const pairs = new Map([['huawei|MA5800', { vendor: 'huawei', model: 'MA5800' }]]);
  for (const o of olts) pairs.set(`${o.vendor}|${o.product}`, { vendor: o.vendor, model: o.product });
  return {
    ops: COMPAT_OPS,
    models: [...pairs.values()].map((m) => ({ ...m, note: '', driver: m.vendor === 'huawei', ops: modelOps() })),
    olts: olts.map((o) => ({
      name: o.name, vendor: o.vendor, product: o.product, model_row: o.product, firmware: FIRMWARE, firmware_read_t: readAt,
      firmware_tested: FIRMWARE, same_as_tested: true,
    })),
    legend: LEGEND,
  };
}
