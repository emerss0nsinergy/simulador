// Vistas puras de la red derivadas de los PON: interfaces del router y estado de cada ranura de un pool.

/** [VIVO] Forma de `iface-list`: bond0 fisica y una VLAN por C-VLAN con los /24 de sus PON. */
export function interfaceRows(pons) {
  const byVlan = new Map();
  for (const p of pons) (byVlan.get(p.cvlan) ?? byVlan.set(p.cvlan, []).get(p.cvlan)).push(`${p.gateway}/24`);
  return [
    { name: 'bond0', type: 'physical', status: 'UP', parent: '', ips: [], ips6: [], vlan_id: null, vlan_proto: null },
    ...[...byVlan].sort((a, b) => a[0] - b[0]).map(([vlan, ips]) => ({
      name: `vlan${vlan}`, type: 'vlan', status: 'UP', parent: 'bond0', ips, ips6: [], vlan_id: vlan, vlan_proto: '802.1Q',
    })),
  ];
}

/** Estado de una ranura del pool: en linea, sin enlace, suspendido u otro (error/adoptado). */
export const slotState = (s) => (s.state === 'suspended' ? 'suspended' : s.state === 'active' ? (s.online ? 'online' : 'offline') : 'other');

export const prefixOf = (gateway) => gateway.replace(/\.1$/, '');

/** ont_id a ocupar para llenar un pool dejando `leave` ranuras libres (quedan libres las de id mas alto). */
export function fillPlan(taken, poolSize, leave = 0) {
  const used = new Set(taken);
  const free = [];
  for (let id = 0; id < poolSize; id++) if (!used.has(id)) free.push(id);
  return free.slice(0, Math.max(0, free.length - leave));
}
