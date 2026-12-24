// Areas de /health que el simulador no mide de verdad: red, servidor y servicios del router. [VIVO] la forma;
// [INF] los valores (un servidor sano y sin carga, con una interfaz bond0 de dos miembros).

const MEMBERS = ['eth0', 'eth1'];

const port = (name, kind, master) => ({
  name, kind, state: 'up', carrier: true, speed_mbps: 10000, master, rx_bps: 0, tx_bps: 0, rx_pps: 0, tx_pps: 0,
  errors_min: 0, too_long_min: 0, overrun_min: 0, dropped_min: 0,
});

export const networkHealth = (generated) => ({
  measured: generated,
  ports: [port('bond0', 'bond', null), ...MEMBERS.map((m) => port(m, 'port', 'bond0'))],
  bonds: [{
    name: 'bond0', mode: 'IEEE 802.3ad Dynamic link aggregation', mii: 'up', active_aggregator: 1,
    members: MEMBERS.map((name) => ({ name, mii: 'up', speed: '10000 Mbps', aggregator: 1, in_aggregator: true, link_failures: 0 })),
  }],
  uplinks: [{ name: 'bond0', up: true, carrier: true }],
  default_routes: [{ via: '10.0.0.1', dev: 'bond0', protocol: 'static' }],
});

const UNITS = ['dtvsol-api', 'dtvsol-dhcp', 'dtvsol-poller', 'chrony', 'nftables', 'ssh'];

export const serverHealth = (generated, uptimeS) => ({
  cpu: { count: 8, busy_pct: 2.5, softirq_max_pct: 0.5, softirq_max_cpu: 0 },
  load: [0.1, 0.1, 0.1],
  memory: { total_mb: 16000, available_mb: 14000, used_pct: 12.5, swap_total_mb: 2048, swap_used_mb: 0 },
  temps: [{ device: 'coretemp', label: 'Package id 0', c: 40, warn: 80, crit: 100 }],
  disks: [{ mount: '/', used_pct: 20, free_mb: 80000, size_mb: 100000 }],
  conntrack: { count: 1000, max: 262144, pct: 0.4 },
  uptime_s: uptimeS,
  units: UNITS.map((unit) => ({ unit: `${unit}.service`, active: 'active', sub: 'running', enabled: 'enabled', result: 'success' })),
  measured: generated,
});

export const servicesHealth = ({ served, active, adopted }) => ({
  dhcp: { served },
  clients: 0,
  services: { active, adopted },
  cgnat: { enabled: false, iface: 'bond0', assigned: 0, capacity: 0, free: 0 },
  antispoof: { enabled: true, mode: 'strict', dropped: { ip4: 0, ip6: 0, arp: 0 }, last_hour: { attempts: 0, devices: 0 } },
});
