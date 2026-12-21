-- M1. Lote de 200 contratos nativos GPON para pruebas masivas de corte y reconexion por mora.
-- GENERADO por M0-generar-lote.mjs (semilla 1); no se edita a mano: se vuelve a generar.
--
-- Crea, todo con identificadores deterministas (md5 del numero de contrato) y en una sola transaccion:
--   - 3 planes de velocidad (PM Internet 100M/200M/300M) ligados a los planes del simulador, y las OLT SIM-OLT-02/03 si faltan;
--   - por contrato: cliente, contrato INSTALLED, item del plan, instalacion, servicio tecnico GPON (con el svc_... del
--     simulador), acta inicial, ubicacion SERVICIO del almacen, OT de instalacion COMPLETADO y puerto NAP asignado
--     (queda OCCUPIED), ciclo de facturacion ACTIVE, facturas (1 o 2 pagadas de historial + la vigente), items, impuestos,
--     entregas, recibos y pagos, suscripcion del motor de mora (control_plane SINERGY) y la bitacora del corte;
--   - segun la categoria: preaviso enviado, promesa de pago, ventana sin servicio, congelamiento con su ticket.
-- Las fechas son relativas a hoy (current_date): se puede ejecutar cualquier dia.
-- Cada contrato queda marcado en contracts.observations como 'PMORA|<CATEGORIA>'.
--
-- Uso (Git Bash, en esta carpeta). Primero en simulacion (hace todo y deshace):
--   docker exec -i erpsinergy-backend-postgres psql -U erp_user -d erp_sinergy -v simular=1 < M1-crear-lote.sql
-- Real:
--   docker exec -i erpsinergy-backend-postgres psql -U erp_user -d erp_sinergy < M1-crear-lote.sql
-- Otro tenant (por defecto 'sinergy'):  -v tenant=otro-slug
--
-- Requiere: plantilla de facturacion por defecto, al menos una OLT y un contrato con barrio en el tenant, el area
-- "Atencion al Cliente" (para el ticket de los congelamientos), el tipo de ubicacion SERVICIO y tantos puertos NAP libres
-- como contratos. Aborta con un mensaje claro si algo falta o si el lote ya existe.
-- Normalmente no se ejecuta a mano: "node M3-cargar-simulador.mjs" aplica este archivo y carga el simulador.
-- Para borrarlo: M7-borrar-lote.sh.

\set ON_ERROR_STOP on
\if :{?tenant}
\else
  \set tenant sinergy
\endif

BEGIN;
SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', true);

-- UUID determinista con version 4 y variante RFC 4122 (md5(...)::uuid a secas lo rechaza @IsUUID() de class-validator).
CREATE FUNCTION pg_temp.uid(seed text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT (substr(h, 1, 12) || '4' || substr(h, 14, 3)
          || substr('89ab', 1 + (get_byte(decode('0' || substr(h, 17, 1), 'hex'), 0) % 4), 1) || substr(h, 18, 15))::uuid
    FROM (SELECT md5(seed) AS h) x
$$;

-- ── 0. Parametros tomados de la base ────────────────────────────────────────────────────────────────────────
CREATE TEMP TABLE _p ON COMMIT DROP AS
SELECT t.id AS tenant_id,
       bt.id AS template_id,
       COALESCE(bt.grace_days, gs.grace_days, 0)::int AS grace,
       COALESCE(bt.min_notice_days, 5)::int AS min_notice,
       COALESCE(gs.cut_time, time '00:00') AS cut_time,
       (SELECT o."projectId" FROM olts o WHERE o."tenantId" = t.id ORDER BY (o.name = 'SIM-OLT-01') DESC, o."createdAt" LIMIT 1) AS project_id,
       geo.muni, geo.barrio,
       (SELECT a.id FROM ticket_areas a WHERE a.tenant_id = t.id AND a.nombre = 'Atención al Cliente' LIMIT 1) AS area_id
  FROM tenants t
  LEFT JOIN billing_templates bt ON bt.tenant_id = t.id AND bt.is_default AND bt.active
  LEFT JOIN global_settings gs ON gs."tenantId" = t.id
  LEFT JOIN LATERAL (SELECT c."municipalityId" AS muni, c."neighborhoodId" AS barrio FROM contracts c
                      WHERE c.tenant_id = t.id AND c."neighborhoodId" IS NOT NULL ORDER BY c."createdAt" LIMIT 1) geo ON true
 WHERE t.slug = :'tenant';

DO $$
DECLARE p record;
BEGIN
  SELECT * INTO p FROM _p;
  IF NOT FOUND THEN RAISE EXCEPTION 'No existe el tenant indicado (-v tenant=...)'; END IF;
  IF p.template_id IS NULL THEN RAISE EXCEPTION 'El tenant no tiene plantilla de facturacion por defecto activa'; END IF;
  IF p.project_id IS NULL THEN RAISE EXCEPTION 'El tenant no tiene ninguna OLT de la cual tomar el proyecto'; END IF;
  IF p.barrio IS NULL THEN RAISE EXCEPTION 'No hay un contrato con barrio de donde copiar municipio y barrio'; END IF;
  IF p.area_id IS NULL THEN RAISE EXCEPTION 'Falta el area "Atencion al Cliente" (ticket de los congelamientos)'; END IF;
  IF EXISTS (SELECT 1 FROM contracts WHERE tenant_id = p.tenant_id AND "contractNumber" LIKE 'PMORA-%') THEN
    RAISE EXCEPTION 'El lote PMORA ya existe: borrelo con M7-borrar-lote.sh antes de volver a crearlo';
  END IF;
  RAISE NOTICE 'Tenant % | gracia % dias | preaviso minimo % dias | hora de corte %', p.tenant_id, p.grace, p.min_notice, p.cut_time;
END $$;

-- ── 1. OLT y planes de velocidad ────────────────────────────────────────────────────────────────────────────
INSERT INTO olts ("tenantId", "projectId", name, "managementIp", "bngName", metadata)
SELECT p.tenant_id, p.project_id, v.nombre, v.ip::inet, v.nombre,
       jsonb_build_object('model', 'MA5800', 'active', true, 'vendor', 'huawei', 'description', 'Simulada')
  FROM _p p
 CROSS JOIN (VALUES
    ('SIM-OLT-01', '10.255.0.1'),
    ('SIM-OLT-02', '10.255.0.2'),
    ('SIM-OLT-03', '10.255.0.3')
 ) v(nombre, ip)
 WHERE NOT EXISTS (SELECT 1 FROM olts o WHERE o."tenantId" = p.tenant_id AND o.name = v.nombre);

CREATE TEMP TABLE _plan ON COMMIT DROP AS
SELECT v.idx, pg_temp.uid('pmora:plan:' || v.idx) AS id, v.nombre, v.bng, v.bajada, v.subida, v.precio
  FROM (VALUES
    (0, 'PM Internet 100M', 'plan_100_50', 100, 50, 60000),
    (1, 'PM Internet 200M', 'plan_200_100', 200, 100, 80000),
    (2, 'PM Internet 300M', 'plan_300_150', 300, 150, 100000)
 ) v(idx, nombre, bng, bajada, subida, precio);

INSERT INTO service_plans (id, type, name, description, price, "uploadSpeed", "downloadSpeed", "isActive", "tenantId", tenant_id, service_category, bng_plan_name)
SELECT pl.id, 'plan', pl.nombre, 'Plan de prueba masiva de mora (' || pl.bajada || '/' || pl.subida || ' Mbps)', pl.precio,
       pl.subida, pl.bajada, true, p.tenant_id, p.tenant_id, 'internet', pl.bng
  FROM _plan pl CROSS JOIN _p p
 WHERE NOT EXISTS (SELECT 1 FROM service_plans s WHERE s.id = pl.id);

-- ── 2. Lote: una fila por contrato (numero, categoria, cliente, red, y desplazamientos de fechas) ────────────
CREATE TEMP TABLE _lote (
  n int, num text, cat text, nombre text, apellido text, cedula text, email text, tel text, direccion text,
  olt text, svlan int, pon text, ont_id int, ip text, sn text, bng text,
  plan_idx int, hist int, due_off int, prom_off int, frz_ini int, frz_fin int, rx numeric
) ON COMMIT DROP;
INSERT INTO _lote VALUES
  (1, 'PMORA-0001', 'AL_DIA_PAGADA', 'Messi', 'Ronaldo', '9900000001', 'pmora0001@example.invalid', '3009000001', 'Calle 11 # 6-11 (prueba mora)', 'SIM-OLT-01', 1001, '0/1/0', 0, '100.64.200.2', '48575443A0000001', 'svc_7cc2dc8ed1', 1, 2, 5, 0, -4, 21, -19.5),
  (2, 'PMORA-0002', 'AL_DIA_PAGADA', 'Luis Javier', 'Mosquera', '9900000002', 'pmora0002@example.invalid', '3009000002', 'Calle 12 # 7-12 (prueba mora)', 'SIM-OLT-02', 1002, '0/1/0', 0, '100.64.204.2', '48575443A0000002', 'svc_9729dab4e6', 2, 1, 17, 0, -5, 22, -20),
  (3, 'PMORA-0003', 'AL_DIA_PAGADA', 'Rachel', 'Green', '9900000003', 'pmora0003@example.invalid', '3009000003', 'Calle 13 # 8-13 (prueba mora)', 'SIM-OLT-03', 1003, '0/1/0', 0, '100.64.208.2', '48575443A0000003', 'svc_533223ef13', 0, 2, 3, 0, -6, 23, -20.5),
  (4, 'PMORA-0004', 'AL_DIA_PAGADA', 'Luke', 'Skywalker', '9900000004', 'pmora0004@example.invalid', '3009000004', 'Calle 14 # 9-14 (prueba mora)', 'SIM-OLT-01', 1001, '0/1/1', 0, '100.64.201.2', '48575443A0000004', 'svc_c43058cafa', 1, 1, 2, 0, -7, 24, -21),
  (5, 'PMORA-0005', 'AL_DIA_PAGADA', 'Jim', 'Carrey', '9900000005', 'pmora0005@example.invalid', '3009000005', 'Calle 15 # 10-15 (prueba mora)', 'SIM-OLT-02', 1002, '0/1/1', 0, '100.64.205.2', '48575443A0000005', 'svc_ec2c2a920f', 2, 2, 17, 0, -8, 25, -21.5),
  (6, 'PMORA-0006', 'AL_DIA_PAGADA', 'Moana', 'Waialiki', '9900000006', 'pmora0006@example.invalid', '3009000006', 'Calle 16 # 11-16 (prueba mora)', 'SIM-OLT-03', 1003, '0/1/1', 0, '100.64.209.2', '48575443A0000006', 'svc_a6674b0c6f', 0, 1, 9, 0, -3, 26, -22),
  (7, 'PMORA-0007', 'AL_DIA_PAGADA', 'Joaquín', 'Sabina', '9900000007', 'pmora0007@example.invalid', '3009000007', 'Calle 17 # 12-17 (prueba mora)', 'SIM-OLT-01', 1001, '0/2/0', 0, '100.64.202.2', '48575443A0000007', 'svc_2d300b2fc6', 1, 2, 11, 0, -4, 27, -19),
  (8, 'PMORA-0008', 'AL_DIA_PAGADA', 'Jenson', 'Button', '9900000008', 'pmora0008@example.invalid', '3009000008', 'Calle 18 # 13-18 (prueba mora)', 'SIM-OLT-02', 1002, '0/2/0', 0, '100.64.206.2', '48575443A0000008', 'svc_8f4d5fc4fa', 2, 1, 21, 0, -5, 28, -19.5),
  (9, 'PMORA-0009', 'AL_DIA_PAGADA', 'Carl', 'Lewis', '9900000009', 'pmora0009@example.invalid', '3009000009', 'Calle 19 # 14-19 (prueba mora)', 'SIM-OLT-03', 1003, '0/2/0', 0, '100.64.210.2', '48575443A0000009', 'svc_e50ea762d1', 0, 2, 6, 0, -6, 29, -20),
  (10, 'PMORA-0010', 'AL_DIA_PAGADA', 'T''Challa', 'Udaku', '9900000010', 'pmora0010@example.invalid', '3009000010', 'Calle 20 # 15-20 (prueba mora)', 'SIM-OLT-01', 1001, '0/2/1', 0, '100.64.203.2', '48575443A000000A', 'svc_40cd174cab', 1, 1, 15, 0, -7, 20, -20.5),
  (11, 'PMORA-0011', 'AL_DIA_PAGADA', 'Natasha', 'Romanoff', '9900000011', 'pmora0011@example.invalid', '3009000011', 'Calle 21 # 16-21 (prueba mora)', 'SIM-OLT-02', 1002, '0/2/1', 0, '100.64.207.2', '48575443A000000B', 'svc_a63ae25e72', 2, 2, 8, 0, -8, 21, -21),
  (12, 'PMORA-0012', 'AL_DIA_PAGADA', 'Selena', 'Gomez', '9900000012', 'pmora0012@example.invalid', '3009000012', 'Calle 22 # 17-22 (prueba mora)', 'SIM-OLT-03', 1003, '0/2/1', 0, '100.64.211.2', '48575443A000000C', 'svc_2f34e98d9e', 0, 1, 6, 0, -3, 22, -21.5),
  (13, 'PMORA-0013', 'AL_DIA_PAGADA', 'Cate', 'Blanchett', '9900000013', 'pmora0013@example.invalid', '3009000013', 'Calle 23 # 18-23 (prueba mora)', 'SIM-OLT-01', 1001, '0/1/0', 1, '100.64.200.3', '48575443A000000D', 'svc_e76e9632d9', 1, 2, 20, 0, -4, 23, -22),
  (14, 'PMORA-0014', 'AL_DIA_PAGADA', 'Emmett', 'Brown', '9900000014', 'pmora0014@example.invalid', '3009000014', 'Calle 24 # 19-24 (prueba mora)', 'SIM-OLT-02', 1002, '0/1/0', 1, '100.64.204.3', '48575443A000000E', 'svc_5d80b9984c', 2, 1, 19, 0, -5, 24, -19),
  (15, 'PMORA-0015', 'AL_DIA_PAGADA', 'Daniela', 'Romo', '9900000015', 'pmora0015@example.invalid', '3009000015', 'Calle 25 # 20-25 (prueba mora)', 'SIM-OLT-03', 1003, '0/1/0', 1, '100.64.208.3', '48575443A000000F', 'svc_881d57701c', 0, 2, 17, 0, -6, 25, -19.5),
  (16, 'PMORA-0016', 'AL_DIA_PAGADA', 'René', 'Higuita', '9900000016', 'pmora0016@example.invalid', '3009000016', 'Calle 26 # 21-26 (prueba mora)', 'SIM-OLT-01', 1001, '0/1/1', 1, '100.64.201.3', '48575443A0000010', 'svc_c071da6e88', 1, 1, 15, 0, -7, 26, -20),
  (17, 'PMORA-0017', 'AL_DIA_PAGADA', 'Daenerys', 'Targaryen', '9900000017', 'pmora0017@example.invalid', '3009000017', 'Calle 27 # 22-27 (prueba mora)', 'SIM-OLT-02', 1002, '0/1/1', 1, '100.64.205.3', '48575443A0000011', 'svc_259bbf9d68', 2, 2, 21, 0, -8, 27, -20.5),
  (18, 'PMORA-0018', 'AL_DIA_PAGADA', 'Rick', 'Sánchez', '9900000018', 'pmora0018@example.invalid', '3009000018', 'Calle 28 # 23-28 (prueba mora)', 'SIM-OLT-03', 1003, '0/1/1', 1, '100.64.209.3', '48575443A0000012', 'svc_8099e760f5', 0, 1, 5, 0, -3, 28, -21),
  (19, 'PMORA-0019', 'AL_DIA_PAGADA', 'John', 'Wick', '9900000019', 'pmora0019@example.invalid', '3009000019', 'Calle 29 # 24-29 (prueba mora)', 'SIM-OLT-01', 1001, '0/2/0', 1, '100.64.202.3', '48575443A0000013', 'svc_13f9a27ed9', 1, 2, 3, 0, -4, 29, -21.5),
  (20, 'PMORA-0020', 'AL_DIA_PAGADA', 'Gerardo', 'Ortiz', '9900000020', 'pmora0020@example.invalid', '3009000020', 'Calle 30 # 25-30 (prueba mora)', 'SIM-OLT-02', 1002, '0/2/0', 1, '100.64.206.3', '48575443A0000014', 'svc_659f97d0bb', 2, 1, 5, 0, -5, 20, -22),
  (21, 'PMORA-0021', 'AL_DIA_PAGADA', 'Lucy', 'van Pelt', '9900000021', 'pmora0021@example.invalid', '3009000021', 'Calle 31 # 26-31 (prueba mora)', 'SIM-OLT-03', 1003, '0/2/0', 1, '100.64.210.3', '48575443A0000015', 'svc_20697d3a7b', 0, 2, 13, 0, -6, 21, -19),
  (22, 'PMORA-0022', 'AL_DIA_PAGADA', 'Gal', 'Gadot', '9900000022', 'pmora0022@example.invalid', '3009000022', 'Calle 32 # 27-32 (prueba mora)', 'SIM-OLT-01', 1001, '0/2/1', 1, '100.64.203.3', '48575443A0000016', 'svc_d37e63e924', 1, 1, 9, 0, -7, 22, -19.5),
  (23, 'PMORA-0023', 'AL_DIA_PAGADA', 'Arnold', 'Schwarzenegger', '9900000023', 'pmora0023@example.invalid', '3009000023', 'Calle 33 # 28-33 (prueba mora)', 'SIM-OLT-02', 1002, '0/2/1', 1, '100.64.207.3', '48575443A0000017', 'svc_733a239869', 2, 2, 15, 0, -8, 23, -20),
  (24, 'PMORA-0024', 'AL_DIA_PAGADA', 'Charles', 'Xavier', '9900000024', 'pmora0024@example.invalid', '3009000024', 'Calle 34 # 29-34 (prueba mora)', 'SIM-OLT-03', 1003, '0/2/1', 1, '100.64.211.3', '48575443A0000018', 'svc_9e13b421d7', 0, 1, 8, 0, -3, 24, -20.5),
  (25, 'PMORA-0025', 'AL_DIA_PAGADA', 'Remy', 'Rata', '9900000025', 'pmora0025@example.invalid', '3009000025', 'Calle 35 # 30-35 (prueba mora)', 'SIM-OLT-01', 1001, '0/1/0', 2, '100.64.200.4', '48575443A0000019', 'svc_7377183155', 1, 2, 10, 0, -4, 25, -21),
  (26, 'PMORA-0026', 'AL_DIA_PAGADA', 'Michael', 'Jackson', '9900000026', 'pmora0026@example.invalid', '3009000026', 'Calle 36 # 31-36 (prueba mora)', 'SIM-OLT-02', 1002, '0/1/0', 2, '100.64.204.4', '48575443A000001A', 'svc_43f3672dee', 2, 1, 15, 0, -5, 26, -21.5),
  (27, 'PMORA-0027', 'AL_DIA_PAGADA', 'Javier', 'Bardem', '9900000027', 'pmora0027@example.invalid', '3009000027', 'Calle 37 # 32-37 (prueba mora)', 'SIM-OLT-03', 1003, '0/1/0', 2, '100.64.208.4', '48575443A000001B', 'svc_e06ac8ad32', 0, 2, 1, 0, -6, 27, -22),
  (28, 'PMORA-0028', 'AL_DIA_PAGADA', 'Jack', 'Sparrow', '9900000028', 'pmora0028@example.invalid', '3009000028', 'Calle 38 # 33-38 (prueba mora)', 'SIM-OLT-01', 1001, '0/1/1', 2, '100.64.201.4', '48575443A000001C', 'svc_4daa61d00a', 1, 1, 3, 0, -7, 28, -19),
  (29, 'PMORA-0029', 'AL_DIA_PAGADA', 'Roberto', 'Baggio', '9900000029', 'pmora0029@example.invalid', '3009000029', 'Calle 39 # 34-39 (prueba mora)', 'SIM-OLT-02', 1002, '0/1/1', 2, '100.64.205.4', '48575443A000001D', 'svc_557d0a6014', 2, 2, 1, 0, -8, 29, -19.5),
  (30, 'PMORA-0030', 'AL_DIA_PAGADA', 'Brad', 'Pitt', '9900000030', 'pmora0030@example.invalid', '3009000030', 'Calle 40 # 35-40 (prueba mora)', 'SIM-OLT-03', 1003, '0/1/1', 2, '100.64.209.4', '48575443A000001E', 'svc_cbb060f357', 0, 1, 1, 0, -3, 20, -20),
  (31, 'PMORA-0031', 'AL_DIA_PAGADA', 'Florence', 'Pugh', '9900000031', 'pmora0031@example.invalid', '3009000031', 'Calle 41 # 36-41 (prueba mora)', 'SIM-OLT-01', 1001, '0/2/0', 2, '100.64.202.4', '48575443A000001F', 'svc_9cb186903c', 1, 2, 10, 0, -4, 21, -20.5),
  (32, 'PMORA-0032', 'AL_DIA_PAGADA', 'Julión', 'Álvarez', '9900000032', 'pmora0032@example.invalid', '3009000032', 'Calle 42 # 37-42 (prueba mora)', 'SIM-OLT-02', 1002, '0/2/0', 2, '100.64.206.4', '48575443A0000020', 'svc_9cd9616419', 2, 1, 18, 0, -5, 22, -21),
  (33, 'PMORA-0033', 'AL_DIA_PAGADA', 'Jason', 'Statham', '9900000033', 'pmora0033@example.invalid', '3009000033', 'Calle 43 # 38-43 (prueba mora)', 'SIM-OLT-03', 1003, '0/2/0', 2, '100.64.210.4', '48575443A0000021', 'svc_c9d5ebdb7c', 0, 2, 7, 0, -6, 23, -21.5),
  (34, 'PMORA-0034', 'AL_DIA_PAGADA', 'Monkey D.', 'Luffy', '9900000034', 'pmora0034@example.invalid', '3009000034', 'Calle 44 # 39-44 (prueba mora)', 'SIM-OLT-01', 1001, '0/2/1', 2, '100.64.203.4', '48575443A0000022', 'svc_7357671e7a', 1, 1, 21, 0, -7, 24, -22),
  (35, 'PMORA-0035', 'AL_DIA_PAGADA', 'Barney', 'Stinson', '9900000035', 'pmora0035@example.invalid', '3009000035', 'Calle 45 # 40-45 (prueba mora)', 'SIM-OLT-02', 1002, '0/2/1', 2, '100.64.207.4', '48575443A0000023', 'svc_eebda6696d', 2, 2, 8, 0, -8, 25, -19),
  (36, 'PMORA-0036', 'AL_DIA_PAGADA', 'Natalia', 'Lafourcade', '9900000036', 'pmora0036@example.invalid', '3009000036', 'Calle 46 # 41-46 (prueba mora)', 'SIM-OLT-03', 1003, '0/2/1', 2, '100.64.211.4', '48575443A0000024', 'svc_70d41ea65d', 0, 1, 8, 0, -3, 26, -19.5),
  (37, 'PMORA-0037', 'AL_DIA_PAGADA', 'Bruce', 'Lee', '9900000037', 'pmora0037@example.invalid', '3009000037', 'Calle 47 # 42-47 (prueba mora)', 'SIM-OLT-01', 1001, '0/1/0', 3, '100.64.200.5', '48575443A0000025', 'svc_fab4b5fa04', 1, 2, 16, 0, -4, 27, -20),
  (38, 'PMORA-0038', 'AL_DIA_PAGADA', 'Selena', 'Quintanilla', '9900000038', 'pmora0038@example.invalid', '3009000038', 'Calle 48 # 43-48 (prueba mora)', 'SIM-OLT-02', 1002, '0/1/0', 3, '100.64.204.5', '48575443A0000026', 'svc_4453ece1d1', 2, 1, 16, 0, -5, 28, -20.5),
  (39, 'PMORA-0039', 'AL_DIA_PAGADA', 'Novak', 'Djokovic', '9900000039', 'pmora0039@example.invalid', '3009000039', 'Calle 49 # 44-49 (prueba mora)', 'SIM-OLT-03', 1003, '0/1/0', 3, '100.64.208.5', '48575443A0000027', 'svc_45c76dfde6', 0, 2, 7, 0, -6, 29, -21),
  (40, 'PMORA-0040', 'AL_DIA_PAGADA', 'Inuyasha', 'Higurashi', '9900000040', 'pmora0040@example.invalid', '3009000040', 'Calle 50 # 5-50 (prueba mora)', 'SIM-OLT-01', 1001, '0/1/1', 3, '100.64.201.5', '48575443A0000028', 'svc_4664f3b516', 1, 1, 16, 0, -7, 20, -21.5),
  (41, 'PMORA-0041', 'AL_DIA_PAGADA', 'Tom', 'Cruise', '9900000041', 'pmora0041@example.invalid', '3009000041', 'Calle 51 # 6-51 (prueba mora)', 'SIM-OLT-02', 1002, '0/1/1', 3, '100.64.205.5', '48575443A0000029', 'svc_c710567b97', 2, 2, 8, 0, -8, 21, -22),
  (42, 'PMORA-0042', 'AL_DIA_VIGENTE', 'Sofía', 'Vergara', '9900000042', 'pmora0042@example.invalid', '3009000042', 'Calle 52 # 7-52 (prueba mora)', 'SIM-OLT-03', 1003, '0/1/1', 3, '100.64.209.5', '48575443A000002A', 'svc_a86b1eeb09', 0, 1, 18, 0, -3, 22, -19),
  (43, 'PMORA-0043', 'AL_DIA_VIGENTE', 'Camila', 'Cabello', '9900000043', 'pmora0043@example.invalid', '3009000043', 'Calle 53 # 8-53 (prueba mora)', 'SIM-OLT-01', 1001, '0/2/0', 3, '100.64.202.5', '48575443A000002B', 'svc_1d409ba4f4', 1, 2, 19, 0, -4, 23, -19.5),
  (44, 'PMORA-0044', 'AL_DIA_VIGENTE', 'Binomio', 'de Oro', '9900000044', 'pmora0044@example.invalid', '3009000044', 'Calle 54 # 9-54 (prueba mora)', 'SIM-OLT-02', 1002, '0/2/0', 3, '100.64.206.5', '48575443A000002C', 'svc_7dd6289ff4', 2, 1, 15, 0, -5, 24, -20),
  (45, 'PMORA-0045', 'AL_DIA_VIGENTE', 'Carlos', 'Sainz', '9900000045', 'pmora0045@example.invalid', '3009000045', 'Calle 55 # 10-55 (prueba mora)', 'SIM-OLT-03', 1003, '0/2/0', 3, '100.64.210.5', '48575443A000002D', 'svc_698937c914', 0, 2, 15, 0, -6, 25, -20.5),
  (46, 'PMORA-0046', 'AL_DIA_VIGENTE', 'Céline', 'Dion', '9900000046', 'pmora0046@example.invalid', '3009000046', 'Calle 56 # 11-56 (prueba mora)', 'SIM-OLT-01', 1001, '0/2/1', 3, '100.64.203.5', '48575443A000002E', 'svc_a41721b00d', 1, 1, 15, 0, -7, 26, -21),
  (47, 'PMORA-0047', 'AL_DIA_VIGENTE', 'Mafalda', 'Quino', '9900000047', 'pmora0047@example.invalid', '3009000047', 'Calle 57 # 12-57 (prueba mora)', 'SIM-OLT-02', 1002, '0/2/1', 3, '100.64.207.5', '48575443A000002F', 'svc_12459fa805', 2, 2, 16, 0, -8, 27, -21.5),
  (48, 'PMORA-0048', 'AL_DIA_VIGENTE', 'Ace', 'Ventura', '9900000048', 'pmora0048@example.invalid', '3009000048', 'Calle 58 # 13-58 (prueba mora)', 'SIM-OLT-03', 1003, '0/2/1', 3, '100.64.211.5', '48575443A0000030', 'svc_c3bdb1e4c5', 0, 1, 15, 0, -3, 28, -22),
  (49, 'PMORA-0049', 'AL_DIA_VIGENTE', 'John', 'Lennon', '9900000049', 'pmora0049@example.invalid', '3009000049', 'Calle 59 # 14-59 (prueba mora)', 'SIM-OLT-01', 1001, '0/1/0', 4, '100.64.200.6', '48575443A0000031', 'svc_9a7675583e', 1, 2, 11, 0, -4, 29, -19),
  (50, 'PMORA-0050', 'AL_DIA_VIGENTE', 'Juan', 'Cuadrado', '9900000050', 'pmora0050@example.invalid', '3009000050', 'Calle 60 # 15-60 (prueba mora)', 'SIM-OLT-02', 1002, '0/1/0', 4, '100.64.204.6', '48575443A0000032', 'svc_cabb91dfb4', 2, 1, 14, 0, -5, 20, -19.5),
  (51, 'PMORA-0051', 'AL_DIA_VIGENTE', 'Hannibal', 'Lecter', '9900000051', 'pmora0051@example.invalid', '3009000051', 'Calle 61 # 16-61 (prueba mora)', 'SIM-OLT-03', 1003, '0/1/0', 4, '100.64.208.6', '48575443A0000033', 'svc_c1ec859282', 0, 2, 18, 0, -6, 21, -20),
  (52, 'PMORA-0052', 'AL_DIA_VIGENTE', 'Chespirito', 'Gómez', '9900000052', 'pmora0052@example.invalid', '3009000052', 'Calle 62 # 17-62 (prueba mora)', 'SIM-OLT-01', 1001, '0/1/1', 4, '100.64.201.6', '48575443A0000034', 'svc_04ef09371f', 1, 1, 9, 0, -7, 22, -20.5),
  (53, 'PMORA-0053', 'AL_DIA_VIGENTE', 'Jorge', 'Celedón', '9900000053', 'pmora0053@example.invalid', '3009000053', 'Calle 63 # 18-63 (prueba mora)', 'SIM-OLT-02', 1002, '0/1/1', 4, '100.64.205.6', '48575443A0000035', 'svc_aff6ac0f48', 2, 2, 18, 0, -8, 23, -21),
  (54, 'PMORA-0054', 'AL_DIA_VIGENTE', 'Stephen', 'Hawking', '9900000054', 'pmora0054@example.invalid', '3009000054', 'Calle 64 # 19-64 (prueba mora)', 'SIM-OLT-03', 1003, '0/1/1', 4, '100.64.209.6', '48575443A0000036', 'svc_b7074fef4d', 0, 1, 8, 0, -3, 24, -21.5),
  (55, 'PMORA-0055', 'AL_DIA_VIGENTE', 'Loki', 'Laufeyson', '9900000055', 'pmora0055@example.invalid', '3009000055', 'Calle 65 # 20-65 (prueba mora)', 'SIM-OLT-01', 1001, '0/2/0', 4, '100.64.202.6', '48575443A0000037', 'svc_b9eee8092d', 1, 2, 19, 0, -4, 25, -22),
  (56, 'PMORA-0056', 'AL_DIA_VIGENTE', 'Becky', 'G', '9900000056', 'pmora0056@example.invalid', '3009000056', 'Calle 66 # 21-66 (prueba mora)', 'SIM-OLT-02', 1002, '0/2/0', 4, '100.64.206.6', '48575443A0000038', 'svc_73f199c442', 2, 1, 11, 0, -5, 26, -19),
  (57, 'PMORA-0057', 'AL_DIA_VIGENTE', 'David', 'Beckham', '9900000057', 'pmora0057@example.invalid', '3009000057', 'Calle 67 # 22-67 (prueba mora)', 'SIM-OLT-03', 1003, '0/2/0', 4, '100.64.210.6', '48575443A0000039', 'svc_63a1234d2b', 0, 2, 20, 0, -6, 27, -19.5),
  (58, 'PMORA-0058', 'AL_DIA_VIGENTE', 'Paul', 'McCartney', '9900000058', 'pmora0058@example.invalid', '3009000058', 'Calle 68 # 23-68 (prueba mora)', 'SIM-OLT-01', 1001, '0/2/1', 4, '100.64.203.6', '48575443A000003A', 'svc_ef1e55b1e3', 1, 1, 11, 0, -7, 28, -20),
  (59, 'PMORA-0059', 'AL_DIA_VIGENTE', 'Fernando', 'Alonso', '9900000059', 'pmora0059@example.invalid', '3009000059', 'Calle 69 # 24-69 (prueba mora)', 'SIM-OLT-02', 1002, '0/2/1', 4, '100.64.207.6', '48575443A000003B', 'svc_eafa657d24', 2, 2, 8, 0, -8, 29, -20.5),
  (60, 'PMORA-0060', 'AL_DIA_VIGENTE', 'Vito', 'Corleone', '9900000060', 'pmora0060@example.invalid', '3009000060', 'Calle 70 # 25-10 (prueba mora)', 'SIM-OLT-03', 1003, '0/2/1', 4, '100.64.211.6', '48575443A000003C', 'svc_6dc8b08ae7', 0, 1, 20, 0, -3, 20, -21),
  (61, 'PMORA-0061', 'AL_DIA_VIGENTE', 'Pepe', 'Aguilar', '9900000061', 'pmora0061@example.invalid', '3009000061', 'Calle 71 # 26-11 (prueba mora)', 'SIM-OLT-01', 1001, '0/1/0', 5, '100.64.200.7', '48575443A000003D', 'svc_48fc78ef2a', 1, 2, 8, 0, -4, 21, -21.5),
  (62, 'PMORA-0062', 'AL_DIA_VIGENTE', 'Pete', 'Sampras', '9900000062', 'pmora0062@example.invalid', '3009000062', 'Calle 72 # 27-12 (prueba mora)', 'SIM-OLT-02', 1002, '0/1/0', 5, '100.64.204.7', '48575443A000003E', 'svc_0392e4d46e', 2, 1, 10, 0, -5, 22, -22),
  (63, 'PMORA-0063', 'AL_DIA_VIGENTE', 'Shania', 'Twain', '9900000063', 'pmora0063@example.invalid', '3009000063', 'Calle 73 # 28-13 (prueba mora)', 'SIM-OLT-03', 1003, '0/1/0', 5, '100.64.208.7', '48575443A000003F', 'svc_308e8f4e9a', 0, 2, 17, 0, -6, 23, -19),
  (64, 'PMORA-0064', 'AL_DIA_VIGENTE', 'Yuri', 'Gagarin', '9900000064', 'pmora0064@example.invalid', '3009000064', 'Calle 74 # 29-14 (prueba mora)', 'SIM-OLT-01', 1001, '0/1/1', 5, '100.64.201.7', '48575443A0000040', 'svc_f905a6f978', 1, 1, 14, 0, -7, 24, -19.5),
  (65, 'PMORA-0065', 'AL_DIA_VIGENTE', 'Fito', 'Páez', '9900000065', 'pmora0065@example.invalid', '3009000065', 'Calle 75 # 30-15 (prueba mora)', 'SIM-OLT-02', 1002, '0/1/1', 5, '100.64.205.7', '48575443A0000041', 'svc_d25957692b', 2, 2, 18, 0, -8, 25, -20),
  (66, 'PMORA-0066', 'AL_DIA_VIGENTE', 'Marbelle', 'Cabrera', '9900000066', 'pmora0066@example.invalid', '3009000066', 'Calle 76 # 31-16 (prueba mora)', 'SIM-OLT-03', 1003, '0/1/1', 5, '100.64.209.7', '48575443A0000042', 'svc_da410476dd', 0, 1, 10, 0, -3, 26, -20.5),
  (67, 'PMORA-0067', 'AL_DIA_VIGENTE', 'Tadej', 'Pogačar', '9900000067', 'pmora0067@example.invalid', '3009000067', 'Calle 77 # 32-17 (prueba mora)', 'SIM-OLT-01', 1001, '0/2/0', 5, '100.64.202.7', '48575443A0000043', 'svc_af388f98b7', 1, 2, 19, 0, -4, 27, -21),
  (68, 'PMORA-0068', 'AL_DIA_VIGENTE', 'Kobe', 'Bryant', '9900000068', 'pmora0068@example.invalid', '3009000068', 'Calle 78 # 33-18 (prueba mora)', 'SIM-OLT-02', 1002, '0/2/0', 5, '100.64.206.7', '48575443A0000044', 'svc_96d8cad312', 2, 1, 19, 0, -5, 28, -21.5),
  (69, 'PMORA-0069', 'POR_CORTAR', 'Chris', 'Hemsworth', '9900000069', 'pmora0069@example.invalid', '3009000069', 'Calle 79 # 34-19 (prueba mora)', 'SIM-OLT-03', 1003, '0/2/0', 5, '100.64.210.7', '48575443A0000045', 'svc_105b402ca8', 0, 2, -10, 0, -6, 29, -22),
  (70, 'PMORA-0070', 'POR_CORTAR', 'Arya', 'Stark', '9900000070', 'pmora0070@example.invalid', '3009000070', 'Calle 80 # 35-20 (prueba mora)', 'SIM-OLT-01', 1001, '0/2/1', 5, '100.64.203.7', '48575443A0000046', 'svc_d25a80e194', 1, 1, -10, 0, -7, 20, -19),
  (71, 'PMORA-0071', 'POR_CORTAR', 'Jacques', 'Cousteau', '9900000071', 'pmora0071@example.invalid', '3009000071', 'Calle 81 # 36-21 (prueba mora)', 'SIM-OLT-02', 1002, '0/2/1', 5, '100.64.207.7', '48575443A0000047', 'svc_866ae5d4fa', 2, 2, -5, 0, -8, 21, -19.5),
  (72, 'PMORA-0072', 'POR_CORTAR', 'Dr.', 'Dre', '9900000072', 'pmora0072@example.invalid', '3009000072', 'Calle 82 # 37-22 (prueba mora)', 'SIM-OLT-03', 1003, '0/2/1', 5, '100.64.211.7', '48575443A0000048', 'svc_3e28f75223', 0, 1, -8, 0, -3, 22, -20),
  (73, 'PMORA-0073', 'POR_CORTAR', 'Justin', 'Bieber', '9900000073', 'pmora0073@example.invalid', '3009000073', 'Calle 83 # 38-23 (prueba mora)', 'SIM-OLT-01', 1001, '0/1/0', 6, '100.64.200.8', '48575443A0000049', 'svc_0119651982', 1, 2, -9, 0, -4, 23, -20.5),
  (74, 'PMORA-0074', 'POR_CORTAR', 'Jon', 'Snow', '9900000074', 'pmora0074@example.invalid', '3009000074', 'Calle 84 # 39-24 (prueba mora)', 'SIM-OLT-02', 1002, '0/1/0', 6, '100.64.204.8', '48575443A000004A', 'svc_1501b92488', 2, 1, -11, 0, -5, 24, -21),
  (75, 'PMORA-0075', 'POR_CORTAR', 'Guillermo', 'del Toro', '9900000075', 'pmora0075@example.invalid', '3009000075', 'Calle 85 # 40-25 (prueba mora)', 'SIM-OLT-03', 1003, '0/1/0', 6, '100.64.208.8', '48575443A000004B', 'svc_4eb9f7595a', 0, 2, -6, 0, -6, 25, -21.5),
  (76, 'PMORA-0076', 'POR_CORTAR', 'Raphael', 'Martos', '9900000076', 'pmora0076@example.invalid', '3009000076', 'Calle 86 # 41-26 (prueba mora)', 'SIM-OLT-01', 1001, '0/1/1', 6, '100.64.201.8', '48575443A000004C', 'svc_64276628c7', 1, 1, -5, 0, -7, 26, -22),
  (77, 'PMORA-0077', 'POR_CORTAR', 'Leonard', 'Hofstadter', '9900000077', 'pmora0077@example.invalid', '3009000077', 'Calle 87 # 42-27 (prueba mora)', 'SIM-OLT-02', 1002, '0/1/1', 6, '100.64.205.8', '48575443A000004D', 'svc_03ad8b9a2a', 2, 2, -5, 0, -8, 27, -19),
  (78, 'PMORA-0078', 'POR_CORTAR', 'Doraemon', 'Nobi', '9900000078', 'pmora0078@example.invalid', '3009000078', 'Calle 88 # 43-28 (prueba mora)', 'SIM-OLT-03', 1003, '0/1/1', 6, '100.64.209.8', '48575443A000004E', 'svc_fc332c77e5', 0, 1, -5, 0, -3, 28, -19.5),
  (79, 'PMORA-0079', 'POR_CORTAR', 'Clint', 'Eastwood', '9900000079', 'pmora0079@example.invalid', '3009000079', 'Calle 89 # 44-29 (prueba mora)', 'SIM-OLT-01', 1001, '0/2/0', 6, '100.64.202.8', '48575443A000004F', 'svc_beb6f1d308', 1, 2, -10, 0, -4, 29, -20),
  (80, 'PMORA-0080', 'POR_CORTAR', 'Carla', 'Morrison', '9900000080', 'pmora0080@example.invalid', '3009000080', 'Calle 10 # 5-30 (prueba mora)', 'SIM-OLT-02', 1002, '0/2/0', 6, '100.64.206.8', '48575443A0000050', 'svc_6bf0d28782', 2, 1, -8, 0, -5, 20, -20.5),
  (81, 'PMORA-0081', 'POR_CORTAR', 'Marie', 'Curie', '9900000081', 'pmora0081@example.invalid', '3009000081', 'Calle 11 # 6-31 (prueba mora)', 'SIM-OLT-03', 1003, '0/2/0', 6, '100.64.210.8', '48575443A0000051', 'svc_abb9d87588', 0, 2, -12, 0, -6, 21, -21),
  (82, 'PMORA-0082', 'POR_CORTAR', 'Myke', 'Towers', '9900000082', 'pmora0082@example.invalid', '3009000082', 'Calle 12 # 7-32 (prueba mora)', 'SIM-OLT-01', 1001, '0/2/1', 6, '100.64.203.8', '48575443A0000052', 'svc_9ce641317e', 1, 1, -9, 0, -7, 22, -21.5),
  (83, 'PMORA-0083', 'POR_CORTAR', 'Gerard', 'Piqué', '9900000083', 'pmora0083@example.invalid', '3009000083', 'Calle 13 # 8-33 (prueba mora)', 'SIM-OLT-02', 1002, '0/2/1', 6, '100.64.207.8', '48575443A0000053', 'svc_b90c585a19', 2, 2, -12, 0, -8, 23, -22),
  (84, 'PMORA-0084', 'POR_CORTAR', 'Lupita', 'D''Alessio', '9900000084', 'pmora0084@example.invalid', '3009000084', 'Calle 14 # 9-34 (prueba mora)', 'SIM-OLT-03', 1003, '0/2/1', 6, '100.64.211.8', '48575443A0000054', 'svc_2b71266a47', 0, 1, -12, 0, -3, 24, -19),
  (85, 'PMORA-0085', 'POR_CORTAR', 'Rafael', 'Orozco', '9900000085', 'pmora0085@example.invalid', '3009000085', 'Calle 15 # 10-35 (prueba mora)', 'SIM-OLT-01', 1001, '0/1/0', 7, '100.64.200.9', '48575443A0000055', 'svc_dc315d6d9a', 1, 2, -10, 0, -4, 25, -19.5),
  (86, 'PMORA-0086', 'POR_CORTAR', 'Diego', 'Luna', '9900000086', 'pmora0086@example.invalid', '3009000086', 'Calle 16 # 11-36 (prueba mora)', 'SIM-OLT-02', 1002, '0/1/0', 7, '100.64.204.9', '48575443A0000056', 'svc_1c2d122388', 2, 1, -12, 0, -5, 26, -20),
  (87, 'PMORA-0087', 'POR_CORTAR', 'Sasha', 'Sokol', '9900000087', 'pmora0087@example.invalid', '3009000087', 'Calle 17 # 12-37 (prueba mora)', 'SIM-OLT-03', 1003, '0/1/0', 7, '100.64.208.9', '48575443A0000057', 'svc_be8b3fb494', 0, 2, -11, 0, -6, 27, -20.5),
  (88, 'PMORA-0088', 'POR_CORTAR', 'Daniel', 'Craig', '9900000088', 'pmora0088@example.invalid', '3009000088', 'Calle 18 # 13-38 (prueba mora)', 'SIM-OLT-01', 1001, '0/1/1', 7, '100.64.201.9', '48575443A0000058', 'svc_e9f5166d44', 1, 1, -8, 0, -7, 28, -21),
  (89, 'PMORA-0089', 'POR_CORTAR', 'Ana', 'de Armas', '9900000089', 'pmora0089@example.invalid', '3009000089', 'Calle 19 # 14-39 (prueba mora)', 'SIM-OLT-02', 1002, '0/1/1', 7, '100.64.205.9', '48575443A0000059', 'svc_1402e83be8', 2, 2, -6, 0, -8, 29, -21.5),
  (90, 'PMORA-0090', 'POR_CORTAR', 'Iván', 'Villazón', '9900000090', 'pmora0090@example.invalid', '3009000090', 'Calle 20 # 15-40 (prueba mora)', 'SIM-OLT-03', 1003, '0/1/1', 7, '100.64.209.9', '48575443A000005A', 'svc_19b1e3517a', 0, 1, -9, 0, -3, 20, -22),
  (91, 'PMORA-0091', 'POR_CORTAR', 'John', 'Travolta', '9900000091', 'pmora0091@example.invalid', '3009000091', 'Calle 21 # 16-41 (prueba mora)', 'SIM-OLT-01', 1001, '0/2/0', 7, '100.64.202.9', '48575443A000005B', 'svc_357ac5f573', 1, 2, -6, 0, -4, 21, -19),
  (92, 'PMORA-0092', 'POR_CORTAR', 'Dua', 'Lipa', '9900000092', 'pmora0092@example.invalid', '3009000092', 'Calle 22 # 17-42 (prueba mora)', 'SIM-OLT-02', 1002, '0/2/0', 7, '100.64.206.9', '48575443A000005C', 'svc_5b386e602b', 2, 1, -9, 0, -5, 22, -19.5),
  (93, 'PMORA-0093', 'POR_CORTAR', 'Hal', 'Jordan', '9900000093', 'pmora0093@example.invalid', '3009000093', 'Calle 23 # 18-43 (prueba mora)', 'SIM-OLT-03', 1003, '0/2/0', 7, '100.64.210.9', '48575443A000005D', 'svc_d2c92ba289', 0, 2, -11, 0, -6, 23, -20),
  (94, 'PMORA-0094', 'POR_CORTAR', 'Lando', 'Norris', '9900000094', 'pmora0094@example.invalid', '3009000094', 'Calle 24 # 19-44 (prueba mora)', 'SIM-OLT-01', 1001, '0/2/1', 7, '100.64.203.9', '48575443A000005E', 'svc_a583580157', 1, 1, -5, 0, -7, 24, -20.5),
  (95, 'PMORA-0095', 'POR_CORTAR', 'Gandalf', 'el Gris', '9900000095', 'pmora0095@example.invalid', '3009000095', 'Calle 25 # 20-45 (prueba mora)', 'SIM-OLT-02', 1002, '0/2/1', 7, '100.64.207.9', '48575443A000005F', 'svc_049bd7050b', 2, 2, -7, 0, -8, 25, -21),
  (96, 'PMORA-0096', 'POR_CORTAR', 'Anthony', 'Hopkins', '9900000096', 'pmora0096@example.invalid', '3009000096', 'Calle 26 # 21-46 (prueba mora)', 'SIM-OLT-03', 1003, '0/2/1', 7, '100.64.211.9', '48575443A0000060', 'svc_fc0a343bf1', 0, 1, -12, 0, -3, 26, -21.5),
  (97, 'PMORA-0097', 'POR_CORTAR', 'Wanda', 'Maximoff', '9900000097', 'pmora0097@example.invalid', '3009000097', 'Calle 27 # 22-47 (prueba mora)', 'SIM-OLT-01', 1001, '0/1/0', 8, '100.64.200.10', '48575443A0000061', 'svc_dcc8439dd5', 1, 2, -8, 0, -4, 27, -22),
  (98, 'PMORA-0098', 'POR_CORTAR', 'Charles', 'Leclerc', '9900000098', 'pmora0098@example.invalid', '3009000098', 'Calle 28 # 23-48 (prueba mora)', 'SIM-OLT-02', 1002, '0/1/0', 8, '100.64.204.10', '48575443A0000062', 'svc_003d06b353', 2, 1, -11, 0, -5, 28, -19),
  (99, 'PMORA-0099', 'POR_CORTAR', 'Aníbal', 'Velásquez', '9900000099', 'pmora0099@example.invalid', '3009000099', 'Calle 29 # 24-49 (prueba mora)', 'SIM-OLT-03', 1003, '0/1/0', 8, '100.64.208.10', '48575443A0000063', 'svc_71dfd9ccf2', 0, 2, -11, 0, -6, 29, -19.5),
  (100, 'PMORA-0100', 'POR_CORTAR', 'Doja', 'Cat', '9900000100', 'pmora0100@example.invalid', '3009000100', 'Calle 30 # 25-50 (prueba mora)', 'SIM-OLT-01', 1001, '0/1/1', 8, '100.64.201.10', '48575443A0000064', 'svc_d9be86466c', 1, 1, -5, 0, -7, 20, -20),
  (101, 'PMORA-0101', 'POR_CORTAR', 'Oprah', 'Winfrey', '9900000101', 'pmora0101@example.invalid', '3009000101', 'Calle 31 # 26-51 (prueba mora)', 'SIM-OLT-02', 1002, '0/1/1', 8, '100.64.205.10', '48575443A0000065', 'svc_b5aaf243ea', 2, 2, -6, 0, -8, 21, -20.5),
  (102, 'PMORA-0102', 'POR_CORTAR', 'Jason', 'Todd', '9900000102', 'pmora0102@example.invalid', '3009000102', 'Calle 32 # 27-52 (prueba mora)', 'SIM-OLT-03', 1003, '0/1/1', 8, '100.64.209.10', '48575443A0000066', 'svc_78317d7eec', 0, 1, -6, 0, -3, 22, -21),
  (103, 'PMORA-0103', 'POR_CORTAR', 'Miles', 'Morales', '9900000103', 'pmora0103@example.invalid', '3009000103', 'Calle 33 # 28-53 (prueba mora)', 'SIM-OLT-01', 1001, '0/2/0', 8, '100.64.202.10', '48575443A0000067', 'svc_5ab6de779d', 1, 2, -7, 0, -4, 23, -21.5),
  (104, 'PMORA-0104', 'POR_CORTAR', 'Samsagaz', 'Gamyi', '9900000104', 'pmora0104@example.invalid', '3009000104', 'Calle 34 # 29-54 (prueba mora)', 'SIM-OLT-02', 1002, '0/2/0', 8, '100.64.206.10', '48575443A0000068', 'svc_9fbf2c64f7', 2, 1, -9, 0, -5, 24, -22),
  (105, 'PMORA-0105', 'POR_CORTAR', 'Al', 'Pacino', '9900000105', 'pmora0105@example.invalid', '3009000105', 'Calle 35 # 30-55 (prueba mora)', 'SIM-OLT-03', 1003, '0/2/0', 8, '100.64.210.10', '48575443A0000069', 'svc_0bc3022097', 0, 2, -10, 0, -6, 25, -19),
  (106, 'PMORA-0106', 'POR_CORTAR', 'Octavio', 'Paz', '9900000106', 'pmora0106@example.invalid', '3009000106', 'Calle 36 # 31-56 (prueba mora)', 'SIM-OLT-01', 1001, '0/2/1', 8, '100.64.203.10', '48575443A000006A', 'svc_2d4f4ec320', 1, 1, -6, 0, -7, 26, -19.5),
  (107, 'PMORA-0107', 'POR_CORTAR', 'Diomedes', 'Díaz', '9900000107', 'pmora0107@example.invalid', '3009000107', 'Calle 37 # 32-57 (prueba mora)', 'SIM-OLT-02', 1002, '0/2/1', 8, '100.64.207.10', '48575443A000006B', 'svc_9abec594e7', 2, 2, -11, 0, -8, 27, -20),
  (108, 'PMORA-0108', 'POR_CORTAR', 'Bart', 'Simpson', '9900000108', 'pmora0108@example.invalid', '3009000108', 'Calle 38 # 33-58 (prueba mora)', 'SIM-OLT-03', 1003, '0/2/1', 8, '100.64.211.10', '48575443A000006C', 'svc_cc302fb472', 0, 1, -9, 0, -3, 28, -20.5),
  (109, 'PMORA-0109', 'POR_CORTAR', 'Margot', 'Robbie', '9900000109', 'pmora0109@example.invalid', '3009000109', 'Calle 39 # 34-59 (prueba mora)', 'SIM-OLT-01', 1001, '0/1/0', 9, '100.64.200.11', '48575443A000006D', 'svc_008eb60212', 1, 2, -7, 0, -4, 29, -21),
  (110, 'PMORA-0110', 'EN_GRACIA', 'Profesor', 'Jirafales', '9900000110', 'pmora0110@example.invalid', '3009000110', 'Calle 40 # 35-60 (prueba mora)', 'SIM-OLT-02', 1002, '0/1/0', 9, '100.64.204.11', '48575443A000006E', 'svc_532ad28bd5', 2, 1, -1, 0, -5, 20, -21.5),
  (111, 'PMORA-0111', 'EN_GRACIA', 'Cecilia', 'Roth', '9900000111', 'pmora0111@example.invalid', '3009000111', 'Calle 41 # 36-61 (prueba mora)', 'SIM-OLT-03', 1003, '0/1/0', 9, '100.64.208.11', '48575443A000006F', 'svc_7455ee0d49', 0, 2, -3, 0, -6, 21, -22),
  (112, 'PMORA-0112', 'EN_GRACIA', 'Patrick', 'Bateman', '9900000112', 'pmora0112@example.invalid', '3009000112', 'Calle 42 # 37-62 (prueba mora)', 'SIM-OLT-01', 1001, '0/1/1', 9, '100.64.201.11', '48575443A0000070', 'svc_583d61a35c', 1, 1, -3, 0, -7, 22, -19),
  (113, 'PMORA-0113', 'EN_GRACIA', 'Serena', 'Williams', '9900000113', 'pmora0113@example.invalid', '3009000113', 'Calle 43 # 38-63 (prueba mora)', 'SIM-OLT-02', 1002, '0/1/1', 9, '100.64.205.11', '48575443A0000071', 'svc_3ccdc942a6', 2, 2, -3, 0, -8, 23, -19.5),
  (114, 'PMORA-0114', 'EN_GRACIA', 'Monica', 'Geller', '9900000114', 'pmora0114@example.invalid', '3009000114', 'Calle 44 # 39-64 (prueba mora)', 'SIM-OLT-03', 1003, '0/1/1', 9, '100.64.209.11', '48575443A0000072', 'svc_6b8a8b5638', 0, 1, -3, 0, -3, 24, -20),
  (115, 'PMORA-0115', 'EN_GRACIA', 'Ellen', 'Ripley', '9900000115', 'pmora0115@example.invalid', '3009000115', 'Calle 45 # 40-65 (prueba mora)', 'SIM-OLT-01', 1001, '0/2/0', 9, '100.64.202.11', '48575443A0000073', 'svc_b18306e577', 1, 2, -3, 0, -4, 25, -20.5),
  (116, 'PMORA-0116', 'EN_GRACIA', 'Floyd', 'Mayweather', '9900000116', 'pmora0116@example.invalid', '3009000116', 'Calle 46 # 41-66 (prueba mora)', 'SIM-OLT-02', 1002, '0/2/0', 9, '100.64.206.11', '48575443A0000074', 'svc_bbbf7fdeaf', 2, 1, -1, 0, -5, 26, -21),
  (117, 'PMORA-0117', 'EN_GRACIA', 'Jorge Luis', 'Borges', '9900000117', 'pmora0117@example.invalid', '3009000117', 'Calle 47 # 42-67 (prueba mora)', 'SIM-OLT-03', 1003, '0/2/0', 9, '100.64.210.11', '48575443A0000075', 'svc_fab833e829', 0, 2, -2, 0, -6, 27, -21.5),
  (118, 'PMORA-0118', 'EN_GRACIA', 'Peter', 'Manjarrés', '9900000118', 'pmora0118@example.invalid', '3009000118', 'Calle 48 # 43-68 (prueba mora)', 'SIM-OLT-01', 1001, '0/2/1', 9, '100.64.203.11', '48575443A0000076', 'svc_b6706ef1fd', 1, 1, -2, 0, -7, 28, -22),
  (119, 'PMORA-0119', 'EN_GRACIA', 'Daniel', 'Ricciardo', '9900000119', 'pmora0119@example.invalid', '3009000119', 'Calle 49 # 44-69 (prueba mora)', 'SIM-OLT-02', 1002, '0/2/1', 9, '100.64.207.11', '48575443A0000077', 'svc_ba578da5f5', 2, 2, -3, 0, -8, 29, -19),
  (120, 'PMORA-0120', 'EN_GRACIA', 'Shuri', 'Udaku', '9900000120', 'pmora0120@example.invalid', '3009000120', 'Calle 50 # 5-10 (prueba mora)', 'SIM-OLT-03', 1003, '0/2/1', 9, '100.64.211.11', '48575443A0000078', 'svc_19d0437c27', 0, 1, -1, 0, -3, 20, -19.5),
  (121, 'PMORA-0121', 'EN_GRACIA', 'Simba', 'León', '9900000121', 'pmora0121@example.invalid', '3009000121', 'Calle 51 # 6-11 (prueba mora)', 'SIM-OLT-01', 1001, '0/1/0', 10, '100.64.200.12', '48575443A0000079', 'svc_91884134db', 1, 2, -2, 0, -4, 21, -20),
  (122, 'PMORA-0122', 'EN_GRACIA', 'Joe', 'Arroyo', '9900000122', 'pmora0122@example.invalid', '3009000122', 'Calle 52 # 7-12 (prueba mora)', 'SIM-OLT-02', 1002, '0/1/0', 10, '100.64.204.12', '48575443A000007A', 'svc_193dcb4435', 2, 1, -2, 0, -5, 22, -20.5),
  (123, 'PMORA-0123', 'EN_GRACIA', 'Sylvester', 'Stallone', '9900000123', 'pmora0123@example.invalid', '3009000123', 'Calle 53 # 8-13 (prueba mora)', 'SIM-OLT-03', 1003, '0/1/0', 10, '100.64.208.12', '48575443A000007B', 'svc_118edc8b0a', 0, 2, -2, 0, -6, 23, -21),
  (124, 'PMORA-0124', 'SIN_PREAVISO', 'Óscar', 'De La Hoya', '9900000124', 'pmora0124@example.invalid', '3009000124', 'Calle 54 # 9-14 (prueba mora)', 'SIM-OLT-01', 1001, '0/1/1', 10, '100.64.201.12', '48575443A000007C', 'svc_c3455e9867', 1, 1, -6, 0, -7, 24, -21.5),
  (125, 'PMORA-0125', 'SIN_PREAVISO', 'Pablo', 'Alborán', '9900000125', 'pmora0125@example.invalid', '3009000125', 'Calle 55 # 10-15 (prueba mora)', 'SIM-OLT-02', 1002, '0/1/1', 10, '100.64.205.12', '48575443A000007D', 'svc_8e88e39fb0', 2, 2, -6, 0, -8, 25, -22),
  (126, 'PMORA-0126', 'SIN_PREAVISO', 'Hugo', 'Sánchez', '9900000126', 'pmora0126@example.invalid', '3009000126', 'Calle 56 # 11-16 (prueba mora)', 'SIM-OLT-03', 1003, '0/1/1', 10, '100.64.209.12', '48575443A000007E', 'svc_cedc29e1cf', 0, 1, -10, 0, -3, 26, -19),
  (127, 'PMORA-0127', 'SIN_PREAVISO', 'Roger', 'Moore', '9900000127', 'pmora0127@example.invalid', '3009000127', 'Calle 57 # 12-17 (prueba mora)', 'SIM-OLT-01', 1001, '0/2/0', 10, '100.64.202.12', '48575443A000007F', 'svc_67eaf9a0a5', 1, 2, -7, 0, -4, 27, -19.5),
  (128, 'PMORA-0128', 'SIN_PREAVISO', 'Nicki', 'Minaj', '9900000128', 'pmora0128@example.invalid', '3009000128', 'Calle 58 # 13-18 (prueba mora)', 'SIM-OLT-02', 1002, '0/2/0', 10, '100.64.206.12', '48575443A0000080', 'svc_2709c6fdc6', 2, 1, -9, 0, -5, 28, -20),
  (129, 'PMORA-0129', 'SIN_PREAVISO', 'Martín', 'Elías', '9900000129', 'pmora0129@example.invalid', '3009000129', 'Calle 59 # 14-19 (prueba mora)', 'SIM-OLT-03', 1003, '0/2/0', 10, '100.64.210.12', '48575443A0000081', 'svc_48719bb8c5', 0, 2, -5, 0, -6, 29, -20.5),
  (130, 'PMORA-0130', 'SIN_PREAVISO', 'Teófilo', 'Gutiérrez', '9900000130', 'pmora0130@example.invalid', '3009000130', 'Calle 60 # 15-20 (prueba mora)', 'SIM-OLT-01', 1001, '0/2/1', 10, '100.64.203.12', '48575443A0000082', 'svc_8d4790078c', 1, 1, -6, 0, -7, 20, -21),
  (131, 'PMORA-0131', 'SIN_PREAVISO', 'Harleen', 'Quinzel', '9900000131', 'pmora0131@example.invalid', '3009000131', 'Calle 61 # 16-21 (prueba mora)', 'SIM-OLT-02', 1002, '0/2/1', 10, '100.64.207.12', '48575443A0000083', 'svc_57b7651472', 2, 2, -8, 0, -8, 21, -21.5),
  (132, 'PMORA-0132', 'SIN_PREAVISO', 'Sergio', 'Ramos', '9900000132', 'pmora0132@example.invalid', '3009000132', 'Calle 62 # 17-22 (prueba mora)', 'SIM-OLT-03', 1003, '0/2/1', 10, '100.64.211.12', '48575443A0000084', 'svc_a94fe11ad7', 0, 1, -7, 0, -3, 22, -22),
  (133, 'PMORA-0133', 'SIN_PREAVISO', 'Harrison', 'Ford', '9900000133', 'pmora0133@example.invalid', '3009000133', 'Calle 63 # 18-23 (prueba mora)', 'SIM-OLT-01', 1001, '0/1/0', 11, '100.64.200.13', '48575443A0000085', 'svc_6ce293ccb8', 1, 2, -7, 0, -4, 23, -19),
  (134, 'PMORA-0134', 'PROMESA_VIGENTE', 'Joaquin', 'Phoenix', '9900000134', 'pmora0134@example.invalid', '3009000134', 'Calle 64 # 19-24 (prueba mora)', 'SIM-OLT-02', 1002, '0/1/0', 11, '100.64.204.13', '48575443A0000086', 'svc_06f35f0735', 2, 1, -2, 6, -5, 24, -19.5),
  (135, 'PMORA-0135', 'PROMESA_VIGENTE', 'Carl', 'Sagan', '9900000135', 'pmora0135@example.invalid', '3009000135', 'Calle 65 # 20-25 (prueba mora)', 'SIM-OLT-03', 1003, '0/1/0', 11, '100.64.208.13', '48575443A0000087', 'svc_57e8ef34de', 0, 2, -6, 2, -6, 25, -20),
  (136, 'PMORA-0136', 'PROMESA_VIGENTE', 'Giannis', 'Antetokounmpo', '9900000136', 'pmora0136@example.invalid', '3009000136', 'Calle 66 # 21-26 (prueba mora)', 'SIM-OLT-01', 1001, '0/1/1', 11, '100.64.201.13', '48575443A0000088', 'svc_42e5fd5e51', 1, 1, -2, 7, -7, 26, -20.5),
  (137, 'PMORA-0137', 'PROMESA_VIGENTE', 'Jay-Z', 'Carter', '9900000137', 'pmora0137@example.invalid', '3009000137', 'Calle 67 # 22-27 (prueba mora)', 'SIM-OLT-02', 1002, '0/1/1', 11, '100.64.205.13', '48575443A0000089', 'svc_bfe6bb7ef4', 2, 2, -7, 3, -8, 27, -21),
  (138, 'PMORA-0138', 'PROMESA_VIGENTE', 'Marlon', 'Brando', '9900000138', 'pmora0138@example.invalid', '3009000138', 'Calle 68 # 23-28 (prueba mora)', 'SIM-OLT-03', 1003, '0/1/1', 11, '100.64.209.13', '48575443A000008A', 'svc_bfa8e7227c', 0, 1, -7, 8, -3, 28, -21.5),
  (139, 'PMORA-0139', 'PROMESA_VIGENTE', 'Miguel Ángel', 'López', '9900000139', 'pmora0139@example.invalid', '3009000139', 'Calle 69 # 24-29 (prueba mora)', 'SIM-OLT-01', 1001, '0/2/0', 11, '100.64.202.13', '48575443A000008B', 'svc_a5f03ca97d', 1, 2, -4, 4, -4, 29, -22),
  (140, 'PMORA-0140', 'PROMESA_VIGENTE', 'Andrés', 'Iniesta', '9900000140', 'pmora0140@example.invalid', '3009000140', 'Calle 70 # 25-30 (prueba mora)', 'SIM-OLT-02', 1002, '0/2/0', 11, '100.64.206.13', '48575443A000008C', 'svc_f58b9b6d89', 2, 1, -3, 9, -5, 20, -19),
  (141, 'PMORA-0141', 'PROMESA_VIGENTE', 'Shaquille', 'O''Neal', '9900000141', 'pmora0141@example.invalid', '3009000141', 'Calle 71 # 26-31 (prueba mora)', 'SIM-OLT-03', 1003, '0/2/0', 11, '100.64.210.13', '48575443A000008D', 'svc_c69e669b1a', 0, 2, -8, 5, -6, 21, -19.5),
  (142, 'PMORA-0142', 'PROMESA_VIGENTE', 'Juan', 'Gabriel', '9900000142', 'pmora0142@example.invalid', '3009000142', 'Calle 72 # 27-32 (prueba mora)', 'SIM-OLT-01', 1001, '0/2/1', 11, '100.64.203.13', '48575443A000008E', 'svc_644ff11786', 1, 1, -8, 10, -7, 22, -20),
  (143, 'PMORA-0143', 'PROMESA_VIGENTE', 'Andrés', 'Cepeda', '9900000143', 'pmora0143@example.invalid', '3009000143', 'Calle 73 # 28-33 (prueba mora)', 'SIM-OLT-02', 1002, '0/2/1', 11, '100.64.207.13', '48575443A000008F', 'svc_46e7e72866', 2, 2, -7, 6, -8, 23, -20.5),
  (144, 'PMORA-0144', 'PROMESA_VIGENTE', 'Shrek', 'Ogro', '9900000144', 'pmora0144@example.invalid', '3009000144', 'Calle 74 # 29-34 (prueba mora)', 'SIM-OLT-03', 1003, '0/2/1', 11, '100.64.211.13', '48575443A0000090', 'svc_2097e1b80a', 0, 1, -5, 2, -3, 24, -21),
  (145, 'PMORA-0145', 'PROMESA_VIGENTE', 'Oswald', 'Cobblepot', '9900000145', 'pmora0145@example.invalid', '3009000145', 'Calle 75 # 30-35 (prueba mora)', 'SIM-OLT-01', 1001, '0/1/0', 12, '100.64.200.14', '48575443A0000091', 'svc_02f9a7901f', 1, 2, -6, 7, -4, 25, -21.5),
  (146, 'PMORA-0146', 'PROMESA_VIGENTE', 'Kenia', 'Os', '9900000146', 'pmora0146@example.invalid', '3009000146', 'Calle 76 # 31-36 (prueba mora)', 'SIM-OLT-02', 1002, '0/1/0', 12, '100.64.204.14', '48575443A0000092', 'svc_383f3347cd', 2, 1, -4, 3, -5, 26, -22),
  (147, 'PMORA-0147', 'PROMESA_VIGENTE', 'Post', 'Malone', '9900000147', 'pmora0147@example.invalid', '3009000147', 'Calle 77 # 32-37 (prueba mora)', 'SIM-OLT-03', 1003, '0/1/0', 12, '100.64.208.14', '48575443A0000093', 'svc_a747737d43', 0, 2, -9, 8, -6, 27, -19),
  (148, 'PMORA-0148', 'PROMESA_VIGENTE', 'Juan Pablo', 'Montoya', '9900000148', 'pmora0148@example.invalid', '3009000148', 'Calle 78 # 33-38 (prueba mora)', 'SIM-OLT-01', 1001, '0/1/1', 12, '100.64.201.14', '48575443A0000094', 'svc_c31e262cbc', 1, 1, -2, 4, -7, 28, -19.5),
  (149, 'PMORA-0149', 'PROMESA_VIGENTE', 'Rocky', 'Balboa', '9900000149', 'pmora0149@example.invalid', '3009000149', 'Calle 79 # 34-39 (prueba mora)', 'SIM-OLT-02', 1002, '0/1/1', 12, '100.64.205.14', '48575443A0000095', 'svc_feb4122c8d', 2, 2, -2, 9, -8, 29, -20),
  (150, 'PMORA-0150', 'PROMESA_INCUMPLIDA', 'Marc', 'Márquez', '9900000150', 'pmora0150@example.invalid', '3009000150', 'Calle 80 # 35-40 (prueba mora)', 'SIM-OLT-03', 1003, '0/1/1', 12, '100.64.209.14', '48575443A0000096', 'svc_705b525b60', 0, 1, -8, -1, -3, 20, -20.5),
  (151, 'PMORA-0151', 'PROMESA_INCUMPLIDA', 'Pedro', 'Fernández', '9900000151', 'pmora0151@example.invalid', '3009000151', 'Calle 81 # 36-41 (prueba mora)', 'SIM-OLT-01', 1001, '0/2/0', 12, '100.64.202.14', '48575443A0000097', 'svc_5e148de1c6', 1, 2, -11, -2, -4, 21, -21),
  (152, 'PMORA-0152', 'PROMESA_INCUMPLIDA', 'Gloria', 'Estefan', '9900000152', 'pmora0152@example.invalid', '3009000152', 'Calle 82 # 37-42 (prueba mora)', 'SIM-OLT-02', 1002, '0/2/0', 12, '100.64.206.14', '48575443A0000098', 'svc_ff9f1635c1', 2, 1, -13, -3, -5, 22, -21.5),
  (153, 'PMORA-0153', 'PROMESA_INCUMPLIDA', 'Beatriz', 'Pinzón', '9900000153', 'pmora0153@example.invalid', '3009000153', 'Calle 83 # 38-43 (prueba mora)', 'SIM-OLT-03', 1003, '0/2/0', 12, '100.64.210.14', '48575443A0000099', 'svc_d841d39f1c', 0, 2, -13, -1, -6, 23, -22),
  (154, 'PMORA-0154', 'PROMESA_INCUMPLIDA', 'Mulan', 'Fa', '9900000154', 'pmora0154@example.invalid', '3009000154', 'Calle 84 # 39-44 (prueba mora)', 'SIM-OLT-01', 1001, '0/2/1', 12, '100.64.203.14', '48575443A000009A', 'svc_471f02597d', 1, 1, -8, -2, -7, 24, -19),
  (155, 'PMORA-0155', 'PROMESA_INCUMPLIDA', 'Dirk', 'Nowitzki', '9900000155', 'pmora0155@example.invalid', '3009000155', 'Calle 85 # 40-45 (prueba mora)', 'SIM-OLT-02', 1002, '0/2/1', 12, '100.64.207.14', '48575443A000009B', 'svc_d90bc1f68b', 2, 2, -12, -3, -8, 25, -19.5),
  (156, 'PMORA-0156', 'SUSPENDIDO_MORA', 'Ronaldinho', 'Gaúcho', '9900000156', 'pmora0156@example.invalid', '3009000156', 'Calle 86 # 41-46 (prueba mora)', 'SIM-OLT-03', 1003, '0/2/1', 12, '100.64.211.14', '48575443A000009C', 'svc_2e1c549ea8', 0, 1, -12, 0, -3, 26, -20),
  (157, 'PMORA-0157', 'SUSPENDIDO_MORA', 'Sebastián', 'Yatra', '9900000157', 'pmora0157@example.invalid', '3009000157', 'Calle 87 # 42-47 (prueba mora)', 'SIM-OLT-01', 1001, '0/1/0', 13, '100.64.200.15', '48575443A000009D', 'svc_30b128dbd0', 1, 2, -9, 0, -4, 27, -20.5),
  (158, 'PMORA-0158', 'SUSPENDIDO_MORA', 'Carlos', 'Alcaraz', '9900000158', 'pmora0158@example.invalid', '3009000158', 'Calle 88 # 43-48 (prueba mora)', 'SIM-OLT-02', 1002, '0/1/0', 13, '100.64.204.15', '48575443A000009E', 'svc_b547d68ae6', 2, 1, -11, 0, -5, 28, -21),
  (159, 'PMORA-0159', 'SUSPENDIDO_MORA', 'Jackie', 'Stewart', '9900000159', 'pmora0159@example.invalid', '3009000159', 'Calle 89 # 44-49 (prueba mora)', 'SIM-OLT-03', 1003, '0/1/0', 13, '100.64.208.15', '48575443A000009F', 'svc_b32dd4cf0e', 0, 2, -13, 0, -6, 29, -21.5),
  (160, 'PMORA-0160', 'SUSPENDIDO_MORA', 'Kaká', 'Leite', '9900000160', 'pmora0160@example.invalid', '3009000160', 'Calle 10 # 5-50 (prueba mora)', 'SIM-OLT-01', 1001, '0/1/1', 13, '100.64.201.15', '48575443A00000A0', 'svc_ffade3352a', 1, 1, -9, 0, -7, 20, -22),
  (161, 'PMORA-0161', 'SUSPENDIDO_MORA', 'Dexter', 'Morgan', '9900000161', 'pmora0161@example.invalid', '3009000161', 'Calle 11 # 6-51 (prueba mora)', 'SIM-OLT-02', 1002, '0/1/1', 13, '100.64.205.15', '48575443A00000A1', 'svc_c4cbf7aabe', 2, 2, -11, 0, -8, 21, -19),
  (162, 'PMORA-0162', 'SUSPENDIDO_MORA', 'Tito', 'Puente', '9900000162', 'pmora0162@example.invalid', '3009000162', 'Calle 12 # 7-52 (prueba mora)', 'SIM-OLT-03', 1003, '0/1/1', 13, '100.64.209.15', '48575443A00000A2', 'svc_306bdbde24', 0, 1, -11, 0, -3, 22, -19.5),
  (163, 'PMORA-0163', 'SUSPENDIDO_MORA', 'Morty', 'Smith', '9900000163', 'pmora0163@example.invalid', '3009000163', 'Calle 13 # 8-53 (prueba mora)', 'SIM-OLT-01', 1001, '0/2/0', 13, '100.64.202.15', '48575443A00000A3', 'svc_62d6aabca6', 1, 2, -11, 0, -4, 23, -20),
  (164, 'PMORA-0164', 'SUSPENDIDO_MORA', 'Junior', 'H', '9900000164', 'pmora0164@example.invalid', '3009000164', 'Calle 14 # 9-54 (prueba mora)', 'SIM-OLT-02', 1002, '0/2/0', 13, '100.64.206.15', '48575443A00000A4', 'svc_c6cbb929bd', 2, 1, -10, 0, -5, 24, -20.5),
  (165, 'PMORA-0165', 'SUSPENDIDO_MORA', 'Ricky', 'Martin', '9900000165', 'pmora0165@example.invalid', '3009000165', 'Calle 15 # 10-55 (prueba mora)', 'SIM-OLT-03', 1003, '0/2/0', 13, '100.64.210.15', '48575443A00000A5', 'svc_39a8af1119', 0, 2, -9, 0, -6, 25, -21),
  (166, 'PMORA-0166', 'SUSPENDIDO_MORA', 'Joel', 'Miller', '9900000166', 'pmora0166@example.invalid', '3009000166', 'Calle 16 # 11-56 (prueba mora)', 'SIM-OLT-01', 1001, '0/2/1', 13, '100.64.203.15', '48575443A00000A6', 'svc_fafa0aba95', 1, 1, -10, 0, -7, 26, -21.5),
  (167, 'PMORA-0167', 'SUSPENDIDO_MORA', 'Lady', 'Gaga', '9900000167', 'pmora0167@example.invalid', '3009000167', 'Calle 17 # 12-57 (prueba mora)', 'SIM-OLT-02', 1002, '0/2/1', 13, '100.64.207.15', '48575443A00000A7', 'svc_b86995ba57', 2, 2, -10, 0, -8, 27, -22),
  (168, 'PMORA-0168', 'SUSPENDIDO_MORA', 'Cuco', 'Hernández', '9900000168', 'pmora0168@example.invalid', '3009000168', 'Calle 18 # 13-58 (prueba mora)', 'SIM-OLT-03', 1003, '0/2/1', 13, '100.64.211.15', '48575443A00000A8', 'svc_7f9cb65f95', 0, 1, -11, 0, -3, 28, -19),
  (169, 'PMORA-0169', 'SUSPENDIDO_MORA', 'James', 'Bond', '9900000169', 'pmora0169@example.invalid', '3009000169', 'Calle 19 # 14-59 (prueba mora)', 'SIM-OLT-01', 1001, '0/1/0', 14, '100.64.200.16', '48575443A00000A9', 'svc_d883cbb98f', 1, 2, -12, 0, -4, 29, -19.5),
  (170, 'PMORA-0170', 'SUSPENDIDO_MORA', 'Logan', 'Howlett', '9900000170', 'pmora0170@example.invalid', '3009000170', 'Calle 20 # 15-60 (prueba mora)', 'SIM-OLT-02', 1002, '0/1/0', 14, '100.64.204.16', '48575443A00000AA', 'svc_26fcaaea43', 2, 1, -10, 0, -5, 20, -20),
  (171, 'PMORA-0171', 'SUSPENDIDO_MORA', 'Nobita', 'Nobi', '9900000171', 'pmora0171@example.invalid', '3009000171', 'Calle 21 # 16-61 (prueba mora)', 'SIM-OLT-03', 1003, '0/1/0', 14, '100.64.208.16', '48575443A00000AB', 'svc_fc7913eca4', 0, 2, -12, 0, -6, 21, -20.5),
  (172, 'PMORA-0172', 'SUSPENDIDO_MORA', 'Clark', 'Kent', '9900000172', 'pmora0172@example.invalid', '3009000172', 'Calle 22 # 17-62 (prueba mora)', 'SIM-OLT-01', 1001, '0/1/1', 14, '100.64.201.16', '48575443A00000AC', 'svc_d0d9762a6f', 1, 1, -13, 0, -7, 22, -21),
  (173, 'PMORA-0173', 'SUSPENDIDO_MORA', 'Ron', 'Weasley', '9900000173', 'pmora0173@example.invalid', '3009000173', 'Calle 23 # 18-63 (prueba mora)', 'SIM-OLT-02', 1002, '0/1/1', 14, '100.64.205.16', '48575443A00000AD', 'svc_ec226c9600', 2, 2, -9, 0, -8, 23, -21.5),
  (174, 'PMORA-0174', 'SUSPENDIDO_MORA', 'Kevin', 'De Bruyne', '9900000174', 'pmora0174@example.invalid', '3009000174', 'Calle 24 # 19-64 (prueba mora)', 'SIM-OLT-03', 1003, '0/1/1', 14, '100.64.209.16', '48575443A00000AE', 'svc_a105347e3d', 0, 1, -12, 0, -3, 24, -22),
  (175, 'PMORA-0175', 'SUSPENDIDO_MORA', 'Billy', 'Batson', '9900000175', 'pmora0175@example.invalid', '3009000175', 'Calle 25 # 20-65 (prueba mora)', 'SIM-OLT-01', 1001, '0/2/0', 14, '100.64.202.16', '48575443A00000AF', 'svc_d59c997ef7', 1, 2, -13, 0, -4, 25, -19),
  (176, 'PMORA-0176', 'SUSPENDIDO_MORA', 'Tiger', 'Woods', '9900000176', 'pmora0176@example.invalid', '3009000176', 'Calle 26 # 21-66 (prueba mora)', 'SIM-OLT-02', 1002, '0/2/0', 14, '100.64.206.16', '48575443A00000B0', 'svc_b8fb40b437', 2, 1, -13, 0, -5, 26, -19.5),
  (177, 'PMORA-0177', 'SUSPENDIDO_MORA', 'Mark', 'Cavendish', '9900000177', 'pmora0177@example.invalid', '3009000177', 'Calle 27 # 22-67 (prueba mora)', 'SIM-OLT-03', 1003, '0/2/0', 14, '100.64.210.16', '48575443A00000B1', 'svc_d1a0bbb01e', 0, 2, -12, 0, -6, 27, -20),
  (178, 'PMORA-0178', 'SUSPENDIDO_MORA', 'Anahí', 'Puente', '9900000178', 'pmora0178@example.invalid', '3009000178', 'Calle 28 # 23-68 (prueba mora)', 'SIM-OLT-01', 1001, '0/2/1', 14, '100.64.203.16', '48575443A00000B2', 'svc_9f11280a23', 1, 1, -13, 0, -7, 28, -20.5),
  (179, 'PMORA-0179', 'SUSPENDIDO_MORA', 'Charlie', 'Brown', '9900000179', 'pmora0179@example.invalid', '3009000179', 'Calle 29 # 24-69 (prueba mora)', 'SIM-OLT-02', 1002, '0/2/1', 14, '100.64.207.16', '48575443A00000B3', 'svc_44eb1e7e0e', 2, 2, -10, 0, -8, 29, -21),
  (180, 'PMORA-0180', 'SUSPENDIDO_MORA', 'Alejandro', 'Sanz', '9900000180', 'pmora0180@example.invalid', '3009000180', 'Calle 30 # 25-10 (prueba mora)', 'SIM-OLT-03', 1003, '0/2/1', 14, '100.64.211.16', '48575443A00000B4', 'svc_867f4cfcbf', 0, 1, -9, 0, -3, 20, -21.5),
  (181, 'PMORA-0181', 'SUSPENDIDO_MORA', 'Yeison', 'Jiménez', '9900000181', 'pmora0181@example.invalid', '3009000181', 'Calle 31 # 26-11 (prueba mora)', 'SIM-OLT-01', 1001, '0/1/0', 15, '100.64.200.17', '48575443A00000B5', 'svc_df2c5bdfe3', 1, 2, -10, 0, -4, 21, -22),
  (182, 'PMORA-0182', 'SUSPENDIDO_PARCIAL', 'Mick', 'Jagger', '9900000182', 'pmora0182@example.invalid', '3009000182', 'Calle 32 # 27-12 (prueba mora)', 'SIM-OLT-02', 1002, '0/1/0', 15, '100.64.204.17', '48575443A00000B6', 'svc_412f256cea', 2, 1, -9, 0, -5, 22, -19),
  (183, 'PMORA-0183', 'SUSPENDIDO_PARCIAL', 'Residente', 'Pérez', '9900000183', 'pmora0183@example.invalid', '3009000183', 'Calle 33 # 28-13 (prueba mora)', 'SIM-OLT-03', 1003, '0/1/0', 15, '100.64.208.17', '48575443A00000B7', 'svc_fd24aec80b', 0, 2, -11, 0, -6, 23, -19.5),
  (184, 'PMORA-0184', 'SUSPENDIDO_PARCIAL', 'Jessi', 'Uribe', '9900000184', 'pmora0184@example.invalid', '3009000184', 'Calle 34 # 29-14 (prueba mora)', 'SIM-OLT-01', 1001, '0/1/1', 15, '100.64.201.17', '48575443A00000B8', 'svc_0c71d00552', 1, 1, -9, 0, -7, 24, -20),
  (185, 'PMORA-0185', 'SUSPENDIDO_PARCIAL', 'Sean', 'Connery', '9900000185', 'pmora0185@example.invalid', '3009000185', 'Calle 35 # 30-15 (prueba mora)', 'SIM-OLT-02', 1002, '0/1/1', 15, '100.64.205.17', '48575443A00000B9', 'svc_b893f8f914', 2, 2, -10, 0, -8, 25, -20.5),
  (186, 'PMORA-0186', 'SUSPENDIDO_PARCIAL', 'Kevin', 'McCallister', '9900000186', 'pmora0186@example.invalid', '3009000186', 'Calle 36 # 31-16 (prueba mora)', 'SIM-OLT-03', 1003, '0/1/1', 15, '100.64.209.17', '48575443A00000BA', 'svc_f0c7f0a676', 0, 1, -11, 0, -3, 26, -21),
  (187, 'PMORA-0187', 'SUSPENDIDO_PARCIAL', 'Dory', 'Pez', '9900000187', 'pmora0187@example.invalid', '3009000187', 'Calle 37 # 32-17 (prueba mora)', 'SIM-OLT-01', 1001, '0/2/0', 15, '100.64.202.17', '48575443A00000BB', 'svc_79213f27d2', 1, 2, -9, 0, -4, 27, -21.5),
  (188, 'PMORA-0188', 'CONGELADO', 'Salvador', 'Dalí', '9900000188', 'pmora0188@example.invalid', '3009000188', 'Calle 38 # 33-18 (prueba mora)', 'SIM-OLT-02', 1002, '0/2/0', 15, '100.64.206.17', '48575443A00000BC', 'svc_ae1a76252d', 2, 1, 3, 0, -5, 28, -22),
  (189, 'PMORA-0189', 'CONGELADO', 'Obi-Wan', 'Kenobi', '9900000189', 'pmora0189@example.invalid', '3009000189', 'Calle 39 # 34-19 (prueba mora)', 'SIM-OLT-03', 1003, '0/2/0', 15, '100.64.210.17', '48575443A00000BD', 'svc_d80fca92ee', 0, 2, 6, 0, -6, 29, -19),
  (190, 'PMORA-0190', 'CONGELADO', 'Ronaldo', 'Nazário', '9900000190', 'pmora0190@example.invalid', '3009000190', 'Calle 40 # 35-20 (prueba mora)', 'SIM-OLT-01', 1001, '0/2/1', 15, '100.64.203.17', '48575443A00000BE', 'svc_2d70a89657', 1, 1, 13, 0, -7, 20, -19.5),
  (191, 'PMORA-0191', 'CONGELADO', 'Adam', 'Sandler', '9900000191', 'pmora0191@example.invalid', '3009000191', 'Calle 41 # 36-21 (prueba mora)', 'SIM-OLT-02', 1002, '0/2/1', 15, '100.64.207.17', '48575443A00000BF', 'svc_2b5b53f760', 2, 2, 2, 0, -8, 21, -20),
  (192, 'PMORA-0192', 'CONGELADO', 'Hugh', 'Jackman', '9900000192', 'pmora0192@example.invalid', '3009000192', 'Calle 42 # 37-22 (prueba mora)', 'SIM-OLT-03', 1003, '0/2/1', 15, '100.64.211.17', '48575443A00000C0', 'svc_b700c3dbf6', 0, 1, 4, 0, -3, 22, -20.5),
  (193, 'PMORA-0193', 'CONGELADO', 'Penélope', 'Cruz', '9900000193', 'pmora0193@example.invalid', '3009000193', 'Calle 43 # 38-23 (prueba mora)', 'SIM-OLT-01', 1001, '0/1/0', 16, '100.64.200.18', '48575443A00000C1', 'svc_78d409decc', 1, 2, 11, 0, -4, 23, -21),
  (194, 'PMORA-0194', 'CONGELADO', 'George', 'Russell', '9900000194', 'pmora0194@example.invalid', '3009000194', 'Calle 44 # 39-24 (prueba mora)', 'SIM-OLT-02', 1002, '0/1/0', 16, '100.64.204.18', '48575443A00000C2', 'svc_f354c7d21c', 2, 1, 16, 0, -5, 24, -21.5),
  (195, 'PMORA-0195', 'CONGELADO', 'Jennifer', 'López', '9900000195', 'pmora0195@example.invalid', '3009000195', 'Calle 45 # 40-25 (prueba mora)', 'SIM-OLT-03', 1003, '0/1/0', 16, '100.64.208.18', '48575443A00000C3', 'svc_7cf9ca0428', 0, 2, 1, 0, -6, 25, -22),
  (196, 'PMORA-0196', 'CONGELADO', 'Poncho', 'Zuleta', '9900000196', 'pmora0196@example.invalid', '3009000196', 'Calle 46 # 41-26 (prueba mora)', 'SIM-OLT-01', 1001, '0/1/1', 16, '100.64.201.18', '48575443A00000C4', 'svc_02de983a70', 1, 1, 19, 0, -7, 26, -19),
  (197, 'PMORA-0197', 'CONGELADO_CON_DEUDA', 'Nikola', 'Tesla', '9900000197', 'pmora0197@example.invalid', '3009000197', 'Calle 47 # 42-27 (prueba mora)', 'SIM-OLT-02', 1002, '0/1/1', 16, '100.64.205.18', '48575443A00000C5', 'svc_d0bfaffcc4', 2, 2, -7, 0, -8, 27, -19.5),
  (198, 'PMORA-0198', 'CONGELADO_CON_DEUDA', 'James', 'Rodríguez', '9900000198', 'pmora0198@example.invalid', '3009000198', 'Calle 48 # 43-28 (prueba mora)', 'SIM-OLT-03', 1003, '0/1/1', 16, '100.64.209.18', '48575443A00000C6', 'svc_5d04664d31', 0, 1, -9, 0, -3, 28, -20),
  (199, 'PMORA-0199', 'CONGELADO_CON_DEUDA', 'Snoop', 'Dogg', '9900000199', 'pmora0199@example.invalid', '3009000199', 'Calle 49 # 44-29 (prueba mora)', 'SIM-OLT-01', 1001, '0/2/0', 16, '100.64.202.18', '48575443A00000C7', 'svc_ed94dfcdd2', 1, 2, -7, 0, -4, 29, -20.5),
  (200, 'PMORA-0200', 'CONGELADO_CON_DEUDA', 'Enrique', 'Iglesias', '9900000200', 'pmora0200@example.invalid', '3009000200', 'Calle 50 # 5-30 (prueba mora)', 'SIM-OLT-02', 1002, '0/2/0', 16, '100.64.206.18', '48575443A00000C8', 'svc_e1e9966c20', 2, 1, -7, 0, -5, 20, -21);

-- Derivados: identificadores, fechas y banderas por categoria.
CREATE TEMP TABLE _c ON COMMIT DROP AS
SELECT l.*, p.tenant_id, p.template_id, p.grace, p.min_notice, p.cut_time, p.muni, p.barrio, p.area_id,
       pl.id AS plan_id, pl.nombre AS plan_nombre, pl.bng AS plan_bng, pl.precio AS price,
       pg_temp.uid('pmora:cli:' || l.n) AS client_id,
       pg_temp.uid('pmora:con:' || l.n) AS contract_id,
       pg_temp.uid('pmora:itm:' || l.n) AS item_id,
       pg_temp.uid('pmora:ins:' || l.n) AS inst_id,
       pg_temp.uid('pmora:ts:'  || l.n) AS ts_id,
       pg_temp.uid('pmora:sch:' || l.n) AS sched_id,
       pg_temp.uid('pmora:sub:' || l.n) AS sub_id,
       pg_temp.uid('pmora:frz:' || l.n) AS freeze_id,
       pg_temp.uid('pmora:tkt:' || l.n) AS ticket_id,
       pg_temp.uid('pmora:win:' || l.n) AS window_id,
       pg_temp.uid('pmora:inv:' || l.n || ':' || l.hist) AS cur_inv_id,
       (current_date + l.due_off) AS due_date,
       (current_date + l.due_off - 29) AS s_date,
       (l.cat NOT IN ('AL_DIA_PAGADA', 'CONGELADO')) AS abierta,
       (l.cat IN ('POR_CORTAR', 'EN_GRACIA', 'PROMESA_VIGENTE', 'PROMESA_INCUMPLIDA', 'SUSPENDIDO_MORA', 'SUSPENDIDO_PARCIAL', 'CONGELADO_CON_DEUDA')) AS con_aviso,
       (l.cat IN ('SUSPENDIDO_MORA', 'SUSPENDIDO_PARCIAL')) AS cortado,
       (l.cat IN ('CONGELADO', 'CONGELADO_CON_DEUDA')) AS congelado
  FROM _lote l CROSS JOIN _p p
  JOIN _plan pl ON pl.idx = l.plan_idx;

-- Reloj de corte con la misma regla del motor (buildClock): fin de gracia = vencimiento + 1 + gracia; con promesa vigente
-- el corte es a las 00:00 del dia siguiente a la promesa; si no, a la hora de corte configurada.
ALTER TABLE _c ADD COLUMN grace_until date, ADD COLUMN ext boolean, ADD COLUMN cut_date date, ADD COLUMN cut_at timestamptz, ADD COLUMN lifecycle text;
UPDATE _c SET grace_until = due_date + 1 + grace;
UPDATE _c SET ext = (cat = 'PROMESA_VIGENTE' AND grace_until <= current_date + prom_off);
UPDATE _c SET cut_date = CASE WHEN ext THEN current_date + prom_off + 1 ELSE grace_until END;
UPDATE _c SET cut_at = ((cut_date + CASE WHEN ext THEN time '00:00' ELSE cut_time END)::timestamp) AT TIME ZONE 'America/Bogota';
UPDATE _c SET lifecycle = CASE WHEN cortado THEN 'SUSPENDED'
                               WHEN NOT abierta OR cat = 'AL_DIA_VIGENTE' THEN 'ACTIVE'
                               WHEN current_date >= grace_until THEN 'IN_GRACE'
                               ELSE 'DUE' END;

-- ── 3. Clientes, contratos, items e instalaciones ───────────────────────────────────────────────────────────
INSERT INTO clients (id, "personType", "idType", "idNumber", zone, address, "firstName", "lastName", "fullName", email, "phoneNumber",
                     tenant_id, "municipalityId", "neighborhoodId", origin, "dataTreatmentAuthorized", "dataTreatmentAuthorizedAt")
SELECT client_id, 'individual', 'cc', cedula, 'urban', direccion, nombre, apellido, nombre || ' ' || apellido, email, tel,
       tenant_id, muni, barrio, 'ERP', true, now()
  FROM _c;

INSERT INTO contracts (id, tenant_id, "contractNumber", status, stratum, address, "clientId", "clientRef", signed, "metodoPago", "tipoPersona",
                       "serviceZone", "municipalityId", "neighborhoodId", "emailServicio", "celularServicio", "tipoContratacion", "tipoConexion",
                       "syncStatus", "genProyectoId", "tipoContratoId", "ivaType", "ivaPercentageApplied", "diasVencimiento",
                       "fechaInicioFacturacion", "installationDate", "fechaFirmaContrato", observations,
                       "freezeStatus", "freezeId", "freezeFechaInicio", "freezeFechaFin", "freezeRedEstado")
SELECT contract_id, tenant_id, num, 'INSTALLED', 2, direccion, client_id, client_id::text, true, 'EFECTIVO', 'natural',
       'urban', muni, barrio, email, tel, 'BANDA_ANCHA', 'FTTH',
       'NOT_REQUIRED', 1, 1, 'EXENTO', 0, 15,
       (s_date - make_interval(months => hist))::date, (s_date - make_interval(months => hist))::timestamptz, (s_date - make_interval(months => hist))::timestamptz,
       'PMORA|' || cat,
       CASE WHEN congelado THEN 'ACTIVO' ELSE 'NINGUNO' END,
       CASE WHEN congelado THEN freeze_id END,
       CASE WHEN congelado THEN current_date + frz_ini END,
       CASE WHEN congelado THEN current_date + frz_fin END,
       CASE WHEN congelado THEN 'CORTADO' END
  FROM _c;

INSERT INTO contract_items (id, contract_id, plan_id, price, quantity, "isActive", tenant_id)
SELECT item_id, contract_id, plan_id, price, 1, true, tenant_id FROM _c;

INSERT INTO installations (id, "contractId", "tenantId", status, "scheduledAt", "startedAt", "completedAt", "passedToOperationsAt")
SELECT inst_id, contract_id, tenant_id, 'INSTALLED',
       (s_date - make_interval(months => hist))::timestamptz, (s_date - make_interval(months => hist))::timestamptz,
       (s_date - make_interval(months => hist))::timestamptz, ((s_date - 2) - make_interval(months => hist))::timestamptz
  FROM _c;

-- ── 4. Servicio tecnico GPON: mismo SN, OLT, PON, IP e id svc_... que el servicio del simulador ──────────────
INSERT INTO technical_services (id, tenant_id, "contractRef", status, "connectionType", "installationId", "ontSn", "oltId",
                                frame, slot, port, "ontId", vlan, svlan, "ipAddress", "oltPath", "bngServiceId", "provisionedAt",
                                "rxPower", "txPower", "suspensionReason", "suspendedAt", "suspensionRefType", "suspensionRefId")
SELECT c.ts_id, c.tenant_id, c.contract_id::text,
       CASE WHEN c.cortado OR c.congelado THEN 'SUSPENDED' ELSE 'ACTIVE' END::technical_service_status,
       'FTTH_GPON', c.inst_id, c.sn, o.id,
       0, split_part(c.pon, '/', 2)::smallint, split_part(c.pon, '/', 3)::smallint, c.ont_id,
       100 + split_part(c.pon, '/', 2)::int * 16 + split_part(c.pon, '/', 3)::int, c.svlan, c.ip::inet, c.pon, c.bng,
       (c.s_date - make_interval(months => c.hist))::timestamptz,
       c.rx, 2.0,
       CASE WHEN c.cortado THEN 'ARREARS' WHEN c.congelado THEN 'TEMPORARY_FREEZE' END::technical_service_suspension_reason_enum,
       CASE WHEN c.cortado THEN c.cut_at WHEN c.congelado THEN (current_date + c.frz_ini)::timestamptz END,
       CASE WHEN c.cortado THEN 'SERVICE_SUBSCRIPTION' WHEN c.congelado THEN 'CONTRACT_FREEZE' END,
       CASE WHEN c.cortado THEN c.sub_id WHEN c.congelado THEN c.freeze_id END
  FROM _c c
  JOIN olts o ON o."tenantId" = c.tenant_id AND o.name = c.olt;

-- Sub-servicio INTERNET: la identidad de red que el motor usa para cortar y reconectar (sin el: NO_BNG_IDENTITY).
INSERT INTO sub_services (tenant_id, "technicalServiceId", type, status, details)
SELECT ts.tenant_id, ts.id, 'INTERNET', ts.status,
       jsonb_build_object('bngIp', host(ts."ipAddress"), 'bngRef', ts."bngServiceId", 'bngCvlan', ts.vlan, 'bngError', NULL,
                          'bngIface', 'vlan' || ts.vlan, 'bngSvlan', ts.svlan, 'onuState', 'ONLINE', 'provider', 'dtvsol-bng',
                          'bngPlanName', sp.bng_plan_name, 'bngServiceId', ts."bngServiceId", 'provisionedAt', ts."provisionedAt",
                          'provisionState', 'ACTIVE', 'bngServiceState', CASE WHEN ts.status = 'SUSPENDED' THEN 'suspended' ELSE 'active' END,
                          'bngServiceExisting', true)
  FROM technical_services ts
  JOIN contracts c ON c.id::text = ts."contractRef" AND c."contractNumber" LIKE 'PMORA-%'
  JOIN contract_items ci ON ci.contract_id = c.id
  JOIN service_plans sp ON sp.id = ci.plan_id;

-- MAC del servicio, igual a la que el BNG devuelve en "active": con ella el modulo mass-events (detector de caidas) asocia
-- cada servicio de la red con su contrato (ges_service_link_state se arma desde technical_services.mac + OLT + frame/slot/port).
UPDATE technical_services ts SET mac = v.mac
  FROM (VALUES
    ('48575443A0000001', '52:DB:6E:32:01:8F'),
    ('48575443A0000002', '66:20:AA:CF:07:07'),
    ('48575443A0000003', 'A6:F2:07:C2:97:88'),
    ('48575443A0000004', 'F6:6B:50:64:A0:03'),
    ('48575443A0000005', '32:1D:50:54:D2:58'),
    ('48575443A0000006', '6E:80:DD:B3:89:AA'),
    ('48575443A0000007', 'E2:5B:BF:35:CD:79'),
    ('48575443A0000008', 'A6:06:23:10:65:45'),
    ('48575443A0000009', '76:39:11:33:B1:F4'),
    ('48575443A000000A', '9E:F1:E0:1C:CB:96'),
    ('48575443A000000B', 'E6:9D:02:DE:F2:CC'),
    ('48575443A000000C', '06:8C:D7:94:45:6A'),
    ('48575443A000000D', '46:8F:89:5D:18:CF'),
    ('48575443A000000E', '8A:DB:E7:A6:69:B9'),
    ('48575443A000000F', 'C2:93:5C:56:D3:D6'),
    ('48575443A0000010', '52:31:BE:B4:F6:03'),
    ('48575443A0000011', '66:58:2B:55:EC:3C'),
    ('48575443A0000012', '82:A1:D0:C0:23:8B'),
    ('48575443A0000013', '7E:7C:91:DA:B6:49'),
    ('48575443A0000014', 'CE:8E:F3:3F:45:8C'),
    ('48575443A0000015', '1E:A0:85:7C:F7:F2'),
    ('48575443A0000016', 'E2:0D:71:7E:EF:C8'),
    ('48575443A0000017', '3E:95:A9:98:85:3E'),
    ('48575443A0000018', '06:1D:37:2F:12:6C'),
    ('48575443A0000019', 'F6:67:74:49:23:46'),
    ('48575443A000001A', '8E:07:C0:AC:11:CA'),
    ('48575443A000001B', '66:59:FB:6E:EA:15'),
    ('48575443A000001C', '0E:C3:85:FF:03:C4'),
    ('48575443A000001D', '26:A0:6C:FF:74:B6'),
    ('48575443A000001E', 'C6:70:DA:E3:A4:F9'),
    ('48575443A000001F', 'BE:82:8F:90:AA:C6'),
    ('48575443A0000020', '6A:E6:B7:8E:11:E2'),
    ('48575443A0000021', '36:85:29:F7:74:E4'),
    ('48575443A0000022', '56:74:6C:44:D8:82'),
    ('48575443A0000023', 'C6:73:AD:9B:77:A5'),
    ('48575443A0000024', '32:64:27:42:9D:54'),
    ('48575443A0000025', '56:03:6D:3B:D3:1E'),
    ('48575443A0000026', '6A:04:36:3E:45:DC'),
    ('48575443A0000027', '46:17:94:A8:92:2E'),
    ('48575443A0000028', '7E:D1:A0:20:8F:3D'),
    ('48575443A0000029', '1A:BF:14:FC:EA:60'),
    ('48575443A000002A', '1E:81:96:D8:85:65'),
    ('48575443A000002B', 'B6:A6:21:CF:A8:47'),
    ('48575443A000002C', '02:91:B6:73:F5:72'),
    ('48575443A000002D', 'CE:0C:82:86:72:AF'),
    ('48575443A000002E', 'C6:50:95:07:0E:CF'),
    ('48575443A000002F', '32:61:8D:BA:57:CD'),
    ('48575443A0000030', '3E:A7:70:29:E2:35'),
    ('48575443A0000031', '96:5F:42:AD:5F:FF'),
    ('48575443A0000032', '0E:44:C8:BD:B4:62'),
    ('48575443A0000033', '3A:4F:C4:BC:60:18'),
    ('48575443A0000034', '16:B5:58:3E:69:36'),
    ('48575443A0000035', 'E2:EB:31:40:9C:96'),
    ('48575443A0000036', 'D2:CF:6C:2C:E0:D0'),
    ('48575443A0000037', '06:91:02:B0:71:3B'),
    ('48575443A0000038', '66:5C:3D:7B:03:D1'),
    ('48575443A0000039', '36:73:96:EC:18:F3'),
    ('48575443A000003A', '32:03:AA:80:D3:1E'),
    ('48575443A000003B', '5E:89:A7:17:19:A5'),
    ('48575443A000003C', '96:D0:06:BC:A9:B1'),
    ('48575443A000003D', '52:3D:8E:DA:F6:8D'),
    ('48575443A000003E', '9A:41:A0:05:7D:C9'),
    ('48575443A000003F', '2A:06:C2:68:6E:60'),
    ('48575443A0000040', 'C2:C4:2F:77:64:67'),
    ('48575443A0000041', '82:57:88:A5:2B:76'),
    ('48575443A0000042', '82:FE:4E:C2:82:82'),
    ('48575443A0000043', '16:56:17:0A:B8:72'),
    ('48575443A0000044', 'BE:BF:25:B5:F4:7E'),
    ('48575443A0000045', 'D6:81:C1:DB:67:2E'),
    ('48575443A0000046', '62:14:E8:A8:ED:BB'),
    ('48575443A0000047', '4E:4B:BE:E3:3B:72'),
    ('48575443A0000048', '1E:82:1A:E3:9A:C4'),
    ('48575443A0000049', '3E:61:2E:6E:AB:CD'),
    ('48575443A000004A', '66:5F:0C:4C:EA:DD'),
    ('48575443A000004B', 'FE:E3:87:6E:05:2D'),
    ('48575443A000004C', '76:6B:04:F6:F8:18'),
    ('48575443A000004D', '86:56:DE:6F:31:A6'),
    ('48575443A000004E', 'EE:35:6C:51:D3:9F'),
    ('48575443A000004F', '4E:92:2F:7B:91:7D'),
    ('48575443A0000050', '12:1B:CA:2E:FB:F3'),
    ('48575443A0000051', 'A6:7C:05:67:4E:2B'),
    ('48575443A0000052', '36:AB:D0:5A:41:89'),
    ('48575443A0000053', '56:01:19:2C:85:93'),
    ('48575443A0000054', '4E:61:E6:8C:52:27'),
    ('48575443A0000055', '7E:1B:1E:D0:D2:47'),
    ('48575443A0000056', '32:56:AF:B2:8E:32'),
    ('48575443A0000057', 'F2:D8:34:EA:01:9D'),
    ('48575443A0000058', 'EA:A5:2F:2B:7F:FB'),
    ('48575443A0000059', '6A:0A:B3:F6:E4:C4'),
    ('48575443A000005A', '6E:AA:1E:08:C2:D2'),
    ('48575443A000005B', 'C6:52:2C:04:C0:56'),
    ('48575443A000005C', '12:6B:A7:7E:78:A7'),
    ('48575443A000005D', '82:70:FE:4B:DD:24'),
    ('48575443A000005E', '46:7F:9C:B0:C1:95'),
    ('48575443A000005F', '8E:0E:40:4C:E4:43'),
    ('48575443A0000060', '8E:05:A6:78:46:19'),
    ('48575443A0000061', '2E:D0:11:8D:54:76'),
    ('48575443A0000062', '16:E0:4D:F4:98:08'),
    ('48575443A0000063', 'D2:3E:82:AA:59:A9'),
    ('48575443A0000064', '0A:9F:CD:58:8E:93'),
    ('48575443A0000065', '1E:FE:7A:64:4D:B6'),
    ('48575443A0000066', '1E:91:36:46:55:A2'),
    ('48575443A0000067', '8E:73:CA:74:8F:F5'),
    ('48575443A0000068', '76:15:41:E1:7C:3F'),
    ('48575443A0000069', 'FE:4B:6E:0B:98:D1'),
    ('48575443A000006A', 'AE:EA:D2:3C:A8:A3'),
    ('48575443A000006B', 'FA:FB:DD:25:D1:E1'),
    ('48575443A000006C', '6E:30:9D:D6:C4:D5'),
    ('48575443A000006D', 'E6:A6:91:4C:E5:D5'),
    ('48575443A000006E', '86:EF:E9:41:1A:AA'),
    ('48575443A000006F', '16:9D:83:61:E6:74'),
    ('48575443A0000070', 'CE:9F:62:11:7F:73'),
    ('48575443A0000071', '22:0E:62:21:A5:86'),
    ('48575443A0000072', '66:8D:88:FE:F4:76'),
    ('48575443A0000073', '66:3C:79:52:3F:18'),
    ('48575443A0000074', '36:FB:E3:1E:A3:01'),
    ('48575443A0000075', '22:7B:1E:8F:A9:9A'),
    ('48575443A0000076', '02:DB:E1:A5:EE:B4'),
    ('48575443A0000077', 'CA:CF:34:61:D5:5E'),
    ('48575443A0000078', '22:55:D4:4B:BE:18'),
    ('48575443A0000079', '5A:DF:7F:E6:BE:B6'),
    ('48575443A000007A', 'B6:A9:F8:78:12:CE'),
    ('48575443A000007B', '82:F7:E3:21:05:12'),
    ('48575443A000007C', '92:0D:00:DB:C4:C9'),
    ('48575443A000007D', 'AA:4A:0B:85:A1:3C'),
    ('48575443A000007E', '4E:66:22:D5:8B:C8'),
    ('48575443A000007F', '76:A1:FD:29:E5:3F'),
    ('48575443A0000080', 'EE:25:F8:BF:76:59'),
    ('48575443A0000081', '22:F0:E9:0B:79:34'),
    ('48575443A0000082', 'A2:85:C4:74:41:CF'),
    ('48575443A0000083', 'CA:7D:27:48:AD:5C'),
    ('48575443A0000084', '76:8C:81:48:7C:C2'),
    ('48575443A0000085', 'BA:C8:E9:B0:EC:8A'),
    ('48575443A0000086', 'C2:C6:19:36:37:61'),
    ('48575443A0000087', '56:4C:13:19:2D:F2'),
    ('48575443A0000088', '66:C6:22:71:81:87'),
    ('48575443A0000089', 'C6:87:F5:E2:AF:51'),
    ('48575443A000008A', 'CA:CE:7B:BF:49:DE'),
    ('48575443A000008B', 'C6:DC:FA:34:92:81'),
    ('48575443A000008C', 'A6:B6:A1:CD:AA:91'),
    ('48575443A000008D', '5A:7B:B6:14:3E:02'),
    ('48575443A000008E', '06:27:52:91:57:83'),
    ('48575443A000008F', '5E:EE:AE:EA:31:58'),
    ('48575443A0000090', '12:C2:23:B6:83:FC'),
    ('48575443A0000091', '0E:F9:C3:F3:D3:2B'),
    ('48575443A0000092', '76:C0:76:3B:44:CF'),
    ('48575443A0000093', '86:64:95:61:08:89'),
    ('48575443A0000094', '06:97:2B:C3:A9:6E'),
    ('48575443A0000095', 'CE:1A:9F:CE:D1:94'),
    ('48575443A0000096', '82:D8:00:A0:6E:DF'),
    ('48575443A0000097', '12:D1:C2:71:90:F8'),
    ('48575443A0000098', 'FA:B8:97:F7:0A:32'),
    ('48575443A0000099', '2A:F0:FE:30:AC:4D'),
    ('48575443A000009A', 'FE:4D:10:38:9C:E2'),
    ('48575443A000009B', '4A:96:32:17:29:A6'),
    ('48575443A000009C', '4E:B3:BF:FE:1D:1D'),
    ('48575443A000009D', 'CE:E7:40:23:3B:80'),
    ('48575443A000009E', 'A2:4D:3A:FE:68:BA'),
    ('48575443A000009F', '22:CC:6F:0A:7C:E6'),
    ('48575443A00000A0', '72:C4:2E:80:C6:07'),
    ('48575443A00000A1', '12:0E:43:C0:D8:7A'),
    ('48575443A00000A2', 'FE:B9:3C:83:C3:66'),
    ('48575443A00000A3', 'BE:E1:C9:1E:C9:D1'),
    ('48575443A00000A4', '0A:4D:2B:B2:51:6C'),
    ('48575443A00000A5', 'BA:BA:F2:98:63:91'),
    ('48575443A00000A6', 'C2:D2:6E:41:B1:75'),
    ('48575443A00000A7', 'A6:79:CE:12:E9:4D'),
    ('48575443A00000A8', '66:3A:54:D3:04:13'),
    ('48575443A00000A9', '9E:C4:21:D1:5F:A1'),
    ('48575443A00000AA', '3A:BD:7A:88:FA:A0'),
    ('48575443A00000AB', '12:F5:6E:21:6B:30'),
    ('48575443A00000AC', '22:91:89:FD:10:82'),
    ('48575443A00000AD', 'A6:A3:19:4F:77:41'),
    ('48575443A00000AE', '7A:43:BE:5E:D9:75'),
    ('48575443A00000AF', 'B2:3F:60:D2:70:21'),
    ('48575443A00000B0', '12:3B:07:E9:5C:C7'),
    ('48575443A00000B1', '32:CE:D4:E5:CF:41'),
    ('48575443A00000B2', 'D6:CE:A6:3F:2A:89'),
    ('48575443A00000B3', 'BA:B8:F2:60:39:38'),
    ('48575443A00000B4', 'FA:FB:39:2D:46:B9'),
    ('48575443A00000B5', 'CA:14:7D:01:5C:45'),
    ('48575443A00000B6', '66:4A:5A:81:07:58'),
    ('48575443A00000B7', '32:A9:E2:C9:CD:38'),
    ('48575443A00000B8', '7A:90:76:12:A2:FA'),
    ('48575443A00000B9', '4E:EE:87:09:34:6A'),
    ('48575443A00000BA', 'E2:87:F0:D7:B5:E3'),
    ('48575443A00000BB', 'F2:B3:6C:2A:68:82'),
    ('48575443A00000BC', '1E:8A:97:5F:F3:FD'),
    ('48575443A00000BD', '4E:15:B4:6C:70:71'),
    ('48575443A00000BE', 'DE:CC:90:9B:E4:55'),
    ('48575443A00000BF', '76:9E:B2:CE:D3:6B'),
    ('48575443A00000C0', 'F2:8C:E4:B4:24:7E'),
    ('48575443A00000C1', 'FA:D7:A1:B5:59:34'),
    ('48575443A00000C2', '06:02:AE:B7:C8:48'),
    ('48575443A00000C3', '6A:06:C1:F8:95:55'),
    ('48575443A00000C4', '66:8C:34:FE:0F:03'),
    ('48575443A00000C5', '1A:5B:16:AD:98:A2'),
    ('48575443A00000C6', '36:B9:E4:62:38:AA'),
    ('48575443A00000C7', 'CA:BB:BE:FD:9D:4E'),
    ('48575443A00000C8', 'E6:A6:48:10:D4:E0')
  ) AS v(sn, mac)
 WHERE ts."ontSn" = v.sn AND ts."contractRef" IN (SELECT id::text FROM contracts WHERE "contractNumber" LIKE 'PMORA-%');

-- ── 4b. Lo que deja una instalacion hecha a mano: acta inicial, ubicacion SERVICIO, OT de instalacion y puerto NAP ──
DO $$
DECLARE libres int; necesarios int;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM alm_type_locations WHERE nombre = 'SERVICIO') THEN
    RAISE EXCEPTION 'Falta el tipo de ubicacion SERVICIO en alm_type_locations';
  END IF;
  SELECT count(*) INTO necesarios FROM _c;
  SELECT count(*) INTO libres FROM nap_ports np WHERE np."tenantId" = (SELECT tenant_id FROM _p) AND np.status = 'FREE';
  IF libres < necesarios THEN
    RAISE EXCEPTION 'Faltan puertos NAP libres: el lote necesita % y el tenant tiene %', necesarios, libres;
  END IF;
END $$;

INSERT INTO initial_acts (id, "contractId", ssid, "wifiPassword", observations, "tenantId")
SELECT pg_temp.uid('pmora:act:' || n), contract_id, 'PMORA-' || lpad(n::text, 4, '0'), 'pmora' || lpad(n::text, 4, '0'),
       'Acta inicial de prueba (lote PMORA)', tenant_id
  FROM _c;

INSERT INTO alm_locations (id, alm_type_locations_id, tenant_id, contract_id)
SELECT pg_temp.uid('pmora:loc:' || n), (SELECT id FROM alm_type_locations WHERE nombre = 'SERVICIO'), tenant_id, contract_id
  FROM _c;

INSERT INTO "orderWorks" (id, code, title, description, type, priority, status, "scheduledAt", "completedAt", address, "tenantsId", "customerId",
                          "installationId", "contractId", origin)
SELECT pg_temp.uid('pmora:ot:' || n), 'OT-PM' || lpad(n::text, 4, '0'), 'Instalacion del servicio (lote PMORA)',
       'OT de instalacion generada por el lote PMORA.', 'INSTALACIÓN'::"orderWorks_type_enum", 'NORMAL'::"orderWorks_priority_enum",
       'COMPLETADO'::"orderWorks_status_enum", (s_date - make_interval(months => hist))::timestamptz,
       (s_date - make_interval(months => hist))::timestamptz + interval '3 hours', direccion, tenant_id, client_id, inst_id, contract_id, 'OPERATIONS'
  FROM _c;

-- Un puerto NAP libre por contrato (en orden de caja y numero de puerto); el puerto pasa a OCCUPIED.
CREATE TEMP TABLE _nap ON COMMIT DROP AS
SELECT c.n, np.id AS port_id
  FROM (SELECT n, row_number() OVER (ORDER BY n) AS rn FROM _c) c
  JOIN (SELECT np.id, row_number() OVER (ORDER BY nb.name, np."portNumber") AS rn
          FROM nap_ports np JOIN nap_boxes nb ON nb.id = np."napBoxId"
         WHERE np."tenantId" = (SELECT tenant_id FROM _p) AND np.status = 'FREE') np ON np.rn = c.rn;

INSERT INTO contract_nap_ports (id, "technicalServiceID", "installationId", "napPortId", "assignedAt", status, "tenantId", "contractRef")
SELECT pg_temp.uid('pmora:nap:' || c.n), c.ts_id, c.inst_id, k.port_id, (c.s_date - make_interval(months => c.hist))::timestamp, 'ACTIVE', c.tenant_id, c.contract_id::text
  FROM _c c JOIN _nap k ON k.n = c.n;

UPDATE nap_ports SET status = 'OCCUPIED' WHERE id IN (SELECT port_id FROM _nap);

-- ── 5. Ciclo de facturacion ─────────────────────────────────────────────────────────────────────────────────
-- El periodo vigente empieza 29 dias antes de su vencimiento; la factura siguiente se emite despues de hoy.
INSERT INTO billing_schedules (id, tenant_id, contract_id, template_id, anchor_date, mode, next_period_index, next_period_start, next_period_end,
                               next_issue_on, cutover_period_start, last_billed_period_start, service_activated_on, origin, activation_evidence)
SELECT sched_id, tenant_id, contract_id, template_id,
       (s_date - make_interval(months => hist))::date, 'ACTIVE', hist + 1,
       (s_date + interval '1 month')::date, (s_date + interval '2 months' - interval '1 day')::date,
       (s_date + interval '1 month' + interval '15 days')::date,
       (s_date - make_interval(months => hist))::date, s_date, (s_date - make_interval(months => hist))::date, 'ERP',
       jsonb_build_object('rule', 'MAX_RED_ACTA', 'schemaVersion', 1, 'connectionType', 'FTTH_GPON', 'seed', 'PMORA')
  FROM _c;

-- ── 6. Facturas: 1 o 2 de historial (pagadas) y la vigente segun la categoria ───────────────────────────────
CREATE TEMP TABLE _inv ON COMMIT DROP AS
SELECT c.n, c.num, c.tenant_id, c.contract_id, c.client_id, c.sched_id, c.item_id, c.cat, c.email, c.plan_nombre, c.price, c.grace, c.min_notice,
       k AS idx, (k = c.hist) AS vigente,
       pg_temp.uid('pmora:inv:' || c.n || ':' || k) AS inv_id,
       (c.s_date - make_interval(months => c.hist - k))::date AS s_k,
       CASE WHEN k = c.hist THEN c.due_date ELSE (c.s_date - make_interval(months => c.hist - k))::date + 29 END AS due_k,
       CASE WHEN k < c.hist THEN 'PAID'
            WHEN c.cat IN ('AL_DIA_PAGADA', 'CONGELADO') THEN 'PAID'
            WHEN c.cat = 'AL_DIA_VIGENTE' THEN 'PENDING'
            WHEN c.cat = 'SUSPENDIDO_PARCIAL' THEN 'PARTIAL'
            ELSE 'OVERDUE' END AS st
  FROM _c c
 CROSS JOIN LATERAL generate_series(0, c.hist) k;
ALTER TABLE _inv ADD COLUMN pagado numeric, ADD COLUMN saldo numeric, ADD COLUMN pago_at timestamptz;
UPDATE _inv SET pagado = CASE st WHEN 'PAID' THEN price WHEN 'PARTIAL' THEN price / 2 ELSE 0 END;
UPDATE _inv SET saldo = price - pagado;
UPDATE _inv SET pago_at = CASE st WHEN 'PAID' THEN ((s_k + 3) + time '10:00')::timestamp AT TIME ZONE 'America/Bogota'
                                  WHEN 'PARTIAL' THEN ((due_k - 1) + time '10:00')::timestamp AT TIME ZONE 'America/Bogota' END;

INSERT INTO bill_invoice (id, tenant_id, client_id, contract_id, invoice_number, payment_reference, year, month, issue_date, due_date, status,
                          subtotal, tax_total, total, balance, is_pos, source, billing_schedule_id, period_index, periodo_inicio, periodo_fin,
                          cut_date, issued_at, delivered_at, paid_at, document_type, fiscal_status, metadata)
SELECT inv_id, tenant_id, client_id, contract_id, 'INT-PM' || lpad(n::text, 4, '0') || '-' || idx, 'INT-PM' || lpad(n::text, 4, '0') || '-' || idx,
       extract(year FROM s_k)::int, extract(month FROM s_k)::int, s_k, due_k, st::bill_invoice_status_enum,
       price, 0, price, saldo, false, 'NATIVE', sched_id, idx, s_k, (s_k + interval '1 month' - interval '1 day')::date,
       (s_k + interval '1 month' - interval '1 day')::date,
       (s_k + time '08:00')::timestamp AT TIME ZONE 'America/Bogota',
       ((s_k + time '08:00')::timestamp AT TIME ZONE 'America/Bogota') + interval '1 hour',
       CASE WHEN st = 'PAID' THEN pago_at END, 'INTERNAL', 'NOT_REQUIRED',
       jsonb_build_object('engine', 'native-v1', 'seed', 'PMORA', 'terms', jsonb_build_object(
         'graceDays', grace, 'billingMode', 'ADVANCE', 'monthEndRule', 'CLAMP_TO_MONTH_END', 'minNoticeDays', min_notice,
         'issueOffsetDays', 15, 'paymentTermDays', 30))
  FROM _inv;

INSERT INTO bill_invoice_item (invoice_id, description, quantity, unit_price, total_amount, tax_amount, discount_amount, contract_item_id, metadata)
SELECT inv_id, plan_nombre, 1, price, price, 0, 0, item_id, jsonb_build_object('kind', 'SERVICE', 'oneTime', false, 'taxRate', 0, 'sourceId', item_id)
  FROM _inv;

INSERT INTO bill_invoice_tax (invoice_id, tax_code, name, rate, base_amount, tax_amount, included)
SELECT inv_id, 'IVA', 'IVA 0%', 0, price, 0, true FROM _inv;

INSERT INTO invoice_deliveries (tenant_id, invoice_id, channel, recipient, subject, message_id, status, sent_at, delivered_at, last_event, created_at, updated_at)
SELECT tenant_id, inv_id, 'EMAIL', email, 'Documento de cobro de servicios INT-PM' || lpad(n::text, 4, '0') || '-' || idx,
       'pmora-' || n || '-' || idx, 'DELIVERED',
       ((s_k + time '08:00')::timestamp AT TIME ZONE 'America/Bogota') + interval '1 hour',
       ((s_k + time '08:00')::timestamp AT TIME ZONE 'America/Bogota') + interval '1 hour', 'delivered',
       ((s_k + time '08:00')::timestamp AT TIME ZONE 'America/Bogota') + interval '1 hour',
       ((s_k + time '08:00')::timestamp AT TIME ZONE 'America/Bogota') + interval '1 hour'
  FROM _inv;

-- Recibos y pagos de las facturas pagadas (y del abono de las parciales).
INSERT INTO bill_receipt (id, tenant_id, client_id, invoice_id, receipt_number, receipt_date, status, total_amount, notes, "createdAt", "updatedAt", contract_id)
SELECT pg_temp.uid('pmora:rec:' || n || ':' || idx), tenant_id, client_id, inv_id, 'PMREC-' || lpad(n::text, 4, '0') || '-' || idx,
       (pago_at AT TIME ZONE 'America/Bogota')::date, 'POSTED', pagado, 'Pago de prueba (lote PMORA)', pago_at, pago_at, contract_id
  FROM _inv WHERE pagado > 0;

INSERT INTO bill_payment (tenant_id, invoice_id, receipt_id, amount, payment_date, method, reference, status, "createdAt", "updatedAt")
SELECT tenant_id, inv_id, pg_temp.uid('pmora:rec:' || n || ':' || idx), pagado, pago_at, 'EFECTIVO', 'PMREC-' || lpad(n::text, 4, '0') || '-' || idx,
       'SUCCESS', pago_at, pago_at
  FROM _inv WHERE pagado > 0;

-- ── 7. Suscripcion del motor de mora (control_plane SINERGY) ────────────────────────────────────────────────
INSERT INTO service_subscriptions (id, tenant_id, contract_ref, contract_id, lifecycle_status, billing_type, control_plane, current_invoice_id,
                                   due_date, grace_until, scheduled_cut_at, network_desired_state, network_sync_status, last_network_action_at,
                                   suspended_at, last_transition_at, active, created_at, updated_at)
SELECT sub_id, tenant_id, contract_id::text, contract_id, lifecycle::lifecycle_status_enum, 'POSTPAGO_VENCIDO', 'SINERGY', cur_inv_id,
       CASE WHEN abierta THEN due_date END, CASE WHEN abierta THEN grace_until END, CASE WHEN abierta THEN cut_at END,
       CASE WHEN cortado THEN 'CUT' ELSE 'FULL' END::network_desired_state_enum, 'SYNCED',
       CASE WHEN cortado THEN cut_at END, CASE WHEN cortado THEN cut_at END,
       CASE WHEN cortado THEN cut_at ELSE (s_date - make_interval(months => hist))::timestamptz END, true,
       (s_date - make_interval(months => hist))::timestamptz, now()
  FROM _c;

-- Preaviso de suspension ya enviado (7 dias antes del vencimiento), para las categorias que lo tienen.
INSERT INTO notification_dispatches (tenant_id, subscription_id, contract_ref, tipo, canal, target, rendered_subject, rendered_body, body_hash,
                                     status, sent_at, provider_message_id, related_period, invoice_ref, created_at)
SELECT tenant_id, sub_id, contract_id::text, 'SUSPENSION_NOTICE', 'EMAIL', email,
       'Aviso previo de suspension del servicio - Contrato ' || num, 'Aviso de prueba generado por el lote PMORA.',
       md5(num) || md5(num || 'aviso'), 'SENT',
       ((due_date - 7) + time '09:00')::timestamp AT TIME ZONE 'America/Bogota', 'pmora-aviso-' || n,
       to_char(due_date, 'YYYY-MM-DD'), cur_inv_id::text, ((due_date - 7) + time '09:00')::timestamp AT TIME ZONE 'America/Bogota'
  FROM _c WHERE con_aviso;

-- ── 8. Promesas de pago ─────────────────────────────────────────────────────────────────────────────────────
INSERT INTO billing_payment_promises (tenant_id, contract_id, invoice_id, promised_on, amount, status, notes, resolved_at, created_at, updated_at)
SELECT tenant_id, contract_id, cur_inv_id, current_date + prom_off, price,
       CASE cat WHEN 'PROMESA_VIGENTE' THEN 'PENDING' ELSE 'BROKEN' END::billing_payment_promise_status_enum,
       'Promesa de prueba (lote PMORA)', CASE cat WHEN 'PROMESA_INCUMPLIDA' THEN now() END, now() - interval '5 days', now() - interval '5 days'
  FROM _c WHERE cat IN ('PROMESA_VIGENTE', 'PROMESA_INCUMPLIDA');

-- ── 9. Ventana sin servicio del corte por mora ──────────────────────────────────────────────────────────────
INSERT INTO service_suspension_events (id, tenant_id, contract_ref, contract_id, tipo, fecha_inicio, fecha_fin, motivo, fuente, created_at)
SELECT window_id, tenant_id, contract_id::text, contract_id, 'SUSPENSION_MORA', (cut_at AT TIME ZONE 'America/Bogota')::date, NULL,
       'Corte automatico por mora - control de ciclo de vida.', 'LIFECYCLE', cut_at
  FROM _c WHERE cortado;

-- Bitacora legal del corte: la intencion y la confirmacion de la red.
INSERT INTO subscription_lifecycle_events (tenant_id, subscription_id, contract_ref, contract_id, from_status, to_status, trigger, network_action,
                                           network_action_result, reason, metadata, created_at)
SELECT tenant_id, sub_id, contract_id::text, contract_id, 'IN_GRACE', 'SUSPENDED', 'CUT_EXECUTED', 'SUSPEND', 'PENDING',
       'Corte por mora (datos de prueba del lote PMORA).', jsonb_build_object('seed', 'PMORA', 'controlPlane', 'SINERGY'), cut_at
  FROM _c WHERE cortado;

INSERT INTO subscription_lifecycle_events (tenant_id, subscription_id, contract_ref, contract_id, from_status, to_status, trigger, network_action,
                                           network_action_result, reason, metadata, created_at)
SELECT tenant_id, sub_id, contract_id::text, contract_id, 'IN_GRACE', 'SUSPENDED', 'NETWORK_CONFIRMED', 'SUSPEND', 'SUCCESS',
       'Corte aplicado en el BNG (datos de prueba del lote PMORA).', jsonb_build_object('seed', 'PMORA', 'networkOutcome', 'CONFIRMED'), cut_at + interval '1 minute'
  FROM _c WHERE cortado;

-- ── 10. Congelamientos (SAC): ticket, ventana, congelamiento activo con la red ya cortada ───────────────────
INSERT INTO tickets (id, radicado, titulo, descripcion, tipo, prioridad, estado, origen, tenant_id, area_id, cliente_id, "contractId", "tiposCambioSac")
SELECT ticket_id, 'PMORA-TKT-' || lpad(n::text, 4, '0'), 'Congelamiento temporal (lote PMORA)',
       'Congelamiento de prueba generado por el lote PMORA.', 'cambioCondicionesSac', 'media', 'en_gestion', 'sistema',
       tenant_id, area_id, client_id, contract_id, ARRAY['CONGELAMIENTO_TEMPORAL']
  FROM _c WHERE congelado;

INSERT INTO service_suspension_events (id, tenant_id, contract_ref, contract_id, tipo, fecha_inicio, fecha_fin, motivo, fuente, created_at)
SELECT window_id, tenant_id, contract_id::text, contract_id, 'SUSPENSION_TEMPORAL', current_date + frz_ini, current_date + frz_fin,
       'Congelamiento temporal (lote PMORA).', 'SAC', (current_date + frz_ini)::timestamptz
  FROM _c WHERE congelado;

INSERT INTO contract_freezes (id, "tenantId", "ticketId", "contractId", "fechaInicio", "fechaFin", estado, motivo, "suspensionEventId", "ejecutadoEn",
                              "redEstado", "redDriver", "redIntentos", "redCortadaEn")
SELECT freeze_id, tenant_id, ticket_id, contract_id, current_date + frz_ini, current_date + frz_fin, 'ACTIVO', 'Congelamiento de prueba (lote PMORA)',
       window_id, (current_date + frz_ini)::timestamptz, 'CORTADO', 'BNG_GPON', 1, (current_date + frz_ini)::timestamptz
  FROM _c WHERE congelado;

-- ── 11. Resumen ─────────────────────────────────────────────────────────────────────────────────────────────
\echo
\echo '== Lote creado (contratos por categoria y estado del motor) =='
SELECT split_part(c.observations, '|', 2) AS categoria, s.lifecycle_status AS estado_motor, s.network_desired_state AS red_deseada,
       ts.status AS servicio_tecnico, count(*) AS contratos
  FROM contracts c
  JOIN service_subscriptions s ON s.contract_id = c.id
  JOIN technical_services ts ON ts."contractRef" = c.id::text
 WHERE c."contractNumber" LIKE 'PMORA-%'
 GROUP BY 1, 2, 3, 4 ORDER BY 1, 2;

\echo
\echo '== Registros relacionados creados (esperado: uno por contrato) =='
SELECT (SELECT count(*) FROM contracts WHERE "contractNumber" LIKE 'PMORA-%') AS contratos,
       (SELECT count(*) FROM installations i JOIN contracts c ON c.id = i."contractId" WHERE c."contractNumber" LIKE 'PMORA-%') AS instalaciones,
       (SELECT count(*) FROM initial_acts a JOIN contracts c ON c.id = a."contractId" WHERE c."contractNumber" LIKE 'PMORA-%') AS actas,
       (SELECT count(*) FROM alm_locations l JOIN contracts c ON c.id = l.contract_id WHERE c."contractNumber" LIKE 'PMORA-%') AS ubicaciones,
       (SELECT count(*) FROM "orderWorks" o WHERE o.code LIKE 'OT-PM%') AS ot_instalacion,
       (SELECT count(*) FROM contract_nap_ports n JOIN contracts c ON c.id::text = n."contractRef" WHERE c."contractNumber" LIKE 'PMORA-%') AS puertos_nap,
       (SELECT count(*) FROM billing_schedules b JOIN contracts c ON c.id = b.contract_id WHERE c."contractNumber" LIKE 'PMORA-%') AS ciclos,
       (SELECT count(*) FROM service_subscriptions s JOIN contracts c ON c.id = s.contract_id WHERE c."contractNumber" LIKE 'PMORA-%') AS suscripciones;

\echo
\echo '== Contratos por OLT y PON =='
SELECT o.name AS olt, ts."oltPath" AS pon, count(*) AS contratos
  FROM contracts c JOIN technical_services ts ON ts."contractRef" = c.id::text JOIN olts o ON o.id = ts."oltId"
 WHERE c."contractNumber" LIKE 'PMORA-%' GROUP BY 1, 2 ORDER BY 1, 2;

\if :{?simular}
  \echo
  \echo 'SIMULACION: todo se deshizo (ROLLBACK). Quite -v simular=1 para crear el lote.'
  ROLLBACK;
\else
  COMMIT;
  \echo
  \echo 'Lote creado en el ERP. Si lo aplico a mano, falta el simulador: node M3-cargar-simulador.mjs --solo-simulador'
\endif
