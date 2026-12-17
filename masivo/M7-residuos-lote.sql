-- M7. Limpieza de lo que el vaciado de contratos (disenos/activos/2026-12-03-vaciado-contratos-prueba.sql) no alcanza:
-- puertos NAP y servicios tecnicos (su contractRef es texto, sin FK), clientes del lote, planes "PM Internet ..." y, si se pide, las OLT.
-- No se usa solo: lo ejecuta M7-borrar-lote.sh en dos fases (antes y despues del vaciado).
--
--   fase=antes     borra los servicios tecnicos de los contratos PMORA (necesita que los contratos aun existan)
--   fase=despues   borra clientes del lote sin contratos, planes del lote sin uso y, con olts=si, SIM-OLT-02 y SIM-OLT-03 sin uso
--   confirmar=SI   sin esto termina con ROLLBACK (simulacion)

\set ON_ERROR_STOP on
\if :{?fase}
\else
  \echo 'Falta la fase: -v fase=antes o -v fase=despues'
  \quit
\endif

BEGIN;
SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', true);

\if :{?fase}
SELECT (:'fase' = 'antes') AS es_antes \gset
\endif

\if :es_antes
  -- Puertos NAP del lote: se borra la asignacion y el puerto vuelve a FREE (la asignacion apunta al servicio tecnico).
  WITH n AS (
    DELETE FROM contract_nap_ports k
     USING contracts c
     WHERE k."contractRef" = c.id::text AND c."contractNumber" LIKE 'PMORA-%'
    RETURNING k."napPortId")
  UPDATE nap_ports SET status = 'FREE' WHERE id IN (SELECT "napPortId" FROM n);

  WITH d AS (
    DELETE FROM technical_services ts
     USING contracts c
     WHERE ts."contractRef" = c.id::text AND c."contractNumber" LIKE 'PMORA-%'
    RETURNING 1)
  SELECT count(*) AS servicios_tecnicos_borrados FROM d;
\else
  WITH d AS (
    DELETE FROM clients cl
     WHERE cl."idNumber" ~ '^99[0-9]{8}$' AND cl.address LIKE '%(prueba mora)%'
       AND NOT EXISTS (SELECT 1 FROM contracts c WHERE c."clientId" = cl.id)
    RETURNING 1)
  SELECT count(*) AS clientes_borrados FROM d;

  WITH d AS (
    DELETE FROM service_plans p
     WHERE p.name LIKE 'PM Internet %'
       AND NOT EXISTS (SELECT 1 FROM contract_items ci WHERE ci.plan_id = p.id)
    RETURNING 1)
  SELECT count(*) AS planes_borrados FROM d;

  \if :{?olts}
    WITH d AS (
      DELETE FROM olts o
       WHERE o.name IN ('SIM-OLT-02', 'SIM-OLT-03')
         AND NOT EXISTS (SELECT 1 FROM technical_services ts WHERE ts."oltId" = o.id)
      RETURNING 1)
    SELECT count(*) AS olts_borradas FROM d;
  \endif
\endif

\if :{?confirmar}
  SELECT (:'confirmar' = 'SI') AS ok \gset
\else
  \set ok f
\endif
\if :ok
  COMMIT;
  \echo '>> CONFIRMADO: COMMIT'
\else
  ROLLBACK;
  \echo '>> SIMULACION: ROLLBACK (no se borro nada).'
\endif
