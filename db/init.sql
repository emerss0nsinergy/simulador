-- Esquema del simulador. Idempotente: se aplica completo en cada arranque.

CREATE TABLE IF NOT EXISTS sim_config (
  key   text PRIMARY KEY,
  value jsonb NOT NULL
);

CREATE TABLE IF NOT EXISTS olts (
  name      text PRIMARY KEY,
  vendor    text,
  product   text,
  protocol  text,
  host      text,
  svlan     integer,
  iptv_vlan integer,
  comment   text,
  has_pass  boolean NOT NULL DEFAULT true,
  readonly  boolean NOT NULL DEFAULT false,
  operator  boolean NOT NULL DEFAULT false,
  up        boolean NOT NULL DEFAULT true,
  extra     jsonb NOT NULL DEFAULT '{}'::jsonb,
  added     timestamptz NOT NULL DEFAULT now(),
  updated   timestamptz NOT NULL DEFAULT now()
);

-- Una fila por puerto PON usado: C-VLAN y /24 compartidos por todos sus servicios.
CREATE TABLE IF NOT EXISTS pons (
  olt        text NOT NULL,
  port       text NOT NULL,
  cvlan      integer NOT NULL,
  network    text NOT NULL,
  gateway    text NOT NULL,
  net_index  integer NOT NULL UNIQUE,
  pool_size  integer NOT NULL DEFAULT 128,
  blocked    boolean NOT NULL DEFAULT false,
  PRIMARY KEY (olt, port)
);

CREATE TABLE IF NOT EXISTS plans (
  name      text PRIMARY KEY,
  down_mbps integer NOT NULL,
  up_mbps   integer NOT NULL,
  comment   text
);
ALTER TABLE plans ADD COLUMN IF NOT EXISTS created timestamptz NOT NULL DEFAULT now();

CREATE TABLE IF NOT EXISTS services (
  id               text PRIMARY KEY,
  ref              text UNIQUE,
  sn               text NOT NULL,
  name             text,
  contract         text,
  comment          text,
  olt              text NOT NULL,
  pon              text NOT NULL,
  ont_id           integer NOT NULL,
  svlan            integer,
  cvlan            integer,
  user_vlan        integer,
  iface            text,
  ipv4_network     text,
  ipv4_gateway     text,
  ipv4_address     text,
  ipv6             jsonb,
  plan             text,
  iptv             boolean NOT NULL DEFAULT false,
  expires          text,
  expires_at       timestamptz,
  state            text NOT NULL DEFAULT 'active',
  auto_suspended   boolean NOT NULL DEFAULT false,
  online           boolean NOT NULL DEFAULT true,
  olt_service_ports jsonb,
  ont              jsonb NOT NULL DEFAULT '{}'::jsonb,
  caso             text,
  created          timestamptz NOT NULL,
  updated          timestamptz NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS services_olt_pon_ont_uq ON services (olt, pon, ont_id) WHERE state <> 'deleted';
CREATE UNIQUE INDEX IF NOT EXISTS services_olt_sn_uq ON services (olt, sn) WHERE state <> 'deleted';
CREATE INDEX IF NOT EXISTS services_sn_idx ON services (sn);
CREATE INDEX IF NOT EXISTS services_contract_idx ON services (contract);
CREATE INDEX IF NOT EXISTS services_ipv4_idx ON services (ipv4_address);
CREATE INDEX IF NOT EXISTS services_state_idx ON services (state);
CREATE INDEX IF NOT EXISTS services_olt_idx ON services (olt);

CREATE TABLE IF NOT EXISTS autofind (
  olt      text NOT NULL,
  sn       text NOT NULL,
  pon      text NOT NULL,
  vendor   text,
  model    text,
  software text,
  seen_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (olt, sn)
);

CREATE TABLE IF NOT EXISTS service_events (
  id         bigserial PRIMARY KEY,
  at         timestamptz NOT NULL DEFAULT now(),
  service_id text NOT NULL,
  action     text NOT NULL,
  origen     text NOT NULL,
  antes      jsonb,
  despues    jsonb
);
CREATE INDEX IF NOT EXISTS service_events_service_idx ON service_events (service_id, id);

CREATE TABLE IF NOT EXISTS request_log (
  id     bigserial PRIMARY KEY,
  at     timestamptz NOT NULL DEFAULT now(),
  method text,
  path   text,
  action text,
  params jsonb,
  status integer,
  ms     integer
);

CREATE TABLE IF NOT EXISTS seed_runs (
  id      serial PRIMARY KEY,
  at      timestamptz NOT NULL DEFAULT now(),
  origen  text,
  perfil  text,
  semilla integer,
  huella  text,
  conteos jsonb
);

-- Resultado esperado de la etapa Red de la migracion por contrato sembrado.
CREATE TABLE IF NOT EXISTS seed_cases (
  contrato_numero text PRIMARY KEY,
  contrato_id     text,
  sn              text,
  caso            text NOT NULL,
  esperado_status text NOT NULL,
  esperado_code   text,
  esperado_note   text,
  service_id      text
);
CREATE INDEX IF NOT EXISTS seed_cases_caso_idx ON seed_cases (caso);

-- Columnas agregadas despues del esquema inicial (idempotentes).
ALTER TABLE services ADD COLUMN IF NOT EXISTS rx_power     numeric;      -- dBm fijado a mano; null = valor calculado por SN
ALTER TABLE services ADD COLUMN IF NOT EXISTS outage       text;         -- 'pon' | 'olt' | 'ont' si lo dejo sin enlace un escenario
ALTER TABLE services ADD COLUMN IF NOT EXISTS reboot_until timestamptz;  -- la ONT vuelve en linea a esta hora (reloj virtual)
ALTER TABLE olts ADD COLUMN IF NOT EXISTS chassis jsonb;                 -- { model, slots, ports }; null = chasis por defecto

-- Fallos inyectables: que responde el simulador cuando el ERP pide `action` (opcionalmente solo en una OLT).
CREATE TABLE IF NOT EXISTS fault_rules (
  id          serial PRIMARY KEY,
  action      text NOT NULL DEFAULT '*',
  olt         text,
  kind        text NOT NULL,            -- error | delay | drop
  code        integer,                  -- HTTP del error
  message     text,
  delay_ms    integer,                  -- espera antes de responder (kind delay, o error tardio)
  probability integer NOT NULL DEFAULT 100,
  remaining   integer,                  -- veces que aun puede disparar; null = sin limite
  enabled     boolean NOT NULL DEFAULT true,
  hits        integer NOT NULL DEFAULT 0,
  created     timestamptz NOT NULL DEFAULT now()
);

-- Ids de servicio dados de baja: el BNG real nunca reutiliza un id, asi que un SN que vuelve a darse de alta recibe otro.
-- Se vacia al sembrar o reiniciar el escenario (los ids estables por SN sobreviven a un reset).
CREATE TABLE IF NOT EXISTS service_id_tombstones (
  id text PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now()
);

-- Instantaneas del estado del simulador: la fila describe la copia; las tablas viven en el esquema snap_<name>.
CREATE TABLE IF NOT EXISTS sim_snapshots (
  name       text PRIMARY KEY,                       -- [a-z0-9_]{2,40}
  label      text,
  created    timestamptz NOT NULL DEFAULT now(),
  virtual_at timestamptz NOT NULL,                   -- instante del reloj virtual al guardar
  clock      jsonb NOT NULL,                         -- { frozen: bool }
  flags      jsonb NOT NULL,
  sequences  jsonb NOT NULL,
  counts     jsonb NOT NULL,
  auto       boolean NOT NULL DEFAULT false          -- la crea el propio simulador antes de sembrar o reiniciar
);
