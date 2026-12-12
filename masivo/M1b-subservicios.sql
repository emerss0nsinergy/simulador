-- M1b. Sub-servicio INTERNET de cada servicio tecnico del lote PMORA. Sin el, el motor no resuelve la identidad de red
-- ("El servicio tecnico no tiene un sub-servicio INTERNET" / NO_BNG_IDENTITY) y no puede cortar ni reconectar.
-- M1 ya lo crea; este script solo repara un lote cargado con una version anterior de M1. Es idempotente.
-- Uso: docker exec -i erpsinergy-backend-postgres psql -U erp_user -d erp_sinergy -v ON_ERROR_STOP=1 < M1b-subservicios.sql

BEGIN;
SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', true);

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
  JOIN service_plans sp ON sp.id = ci.plan_id
 WHERE NOT EXISTS (SELECT 1 FROM sub_services s WHERE s."technicalServiceId" = ts.id AND s.type = 'INTERNET');

SELECT count(*) AS subservicios_internet_del_lote
  FROM sub_services s JOIN technical_services ts ON ts.id = s."technicalServiceId" JOIN contracts c ON c.id::text = ts."contractRef"
 WHERE c."contractNumber" LIKE 'PMORA-%' AND s.type = 'INTERNET';
COMMIT;
