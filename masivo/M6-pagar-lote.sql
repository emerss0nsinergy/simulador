-- M6. Paga por SQL las facturas abiertas de contratos del lote PMORA (recibo + pago + factura PAGADA) y pide la
-- reevaluacion. Sirve para probar reconexiones masivas: los contratos SUSPENDED del lote vuelven a ACTIVE en el
-- siguiente tick, que reconecta en el BNG (simulador) cada servicio.
--
-- Uso:
--   docker exec -i erpsinergy-backend-postgres psql -U erp_user -d erp_sinergy -v categoria=SUSPENDIDO_MORA < M6-pagar-lote.sql
-- Variables:
--   categoria=X   (obligatoria) categoria del lote a pagar; "TODAS" paga todo el lote
--   limite=N      pagar solo los N primeros contratos de la categoria (por numero de contrato)
--   antiguo=si    el recibo queda con mas de 48 h de antiguedad: se salta la espera de pago reciente del motor
--                 (equivale a B-quitar-espera-pago.sql). Sin esto, el motor espera esas 48 h antes de reconectar.
--   simular=1     muestra lo que haria y termina con ROLLBACK
-- Limite conocido: el pago se registra directo en las tablas; no pasa por caja ni por la pasarela, solo sirve para probar mora.
-- Las promesas PENDING de esos contratos quedan CUMPLIDAS (KEPT).

\set ON_ERROR_STOP on
\if :{?categoria}
\else
  \echo 'Falta la categoria: agregue -v categoria=SUSPENDIDO_MORA (o TODAS).'
  \quit
\endif
\if :{?limite}
\else
  \set limite 100000
\endif
\if :{?antiguo}
  \set horas 72
\else
  \set horas 0
\endif

BEGIN;
SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', true);
-- UUID determinista con version 4 y variante RFC 4122 (md5(...)::uuid a secas lo rechaza @IsUUID() de class-validator).
CREATE FUNCTION pg_temp.uid(seed text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT (substr(h, 1, 12) || '4' || substr(h, 14, 3)
          || substr('89ab', 1 + (get_byte(decode('0' || substr(h, 17, 1), 'hex'), 0) % 4), 1) || substr(h, 18, 15))::uuid
    FROM (SELECT md5(seed) AS h) x
$$;


CREATE TEMP TABLE _pagar ON COMMIT DROP AS
SELECT i.id AS inv_id, i.tenant_id, i.client_id, i.contract_id, i.invoice_number, i.balance AS monto, s.id AS sub_id,
       split_part(c.observations, '|', 2) AS categoria
  FROM contracts c
  JOIN service_subscriptions s ON s.contract_id = c.id
  JOIN bill_invoice i ON i.contract_id = c.id AND i.status IN ('PENDING', 'PARTIAL', 'OVERDUE') AND i.balance > 0
 WHERE c."contractNumber" IN (
         SELECT c2."contractNumber" FROM contracts c2
          WHERE c2."contractNumber" LIKE 'PMORA-%'
            AND (:'categoria' = 'TODAS' OR split_part(c2.observations, '|', 2) = :'categoria')
          ORDER BY c2."contractNumber" LIMIT :limite::int);

INSERT INTO bill_receipt (id, tenant_id, client_id, invoice_id, receipt_number, receipt_date, status, total_amount, notes, "createdAt", "updatedAt", contract_id)
SELECT pg_temp.uid('pmora:pago:' || inv_id), tenant_id, client_id, inv_id, 'PMPAGO-' || substr(md5(inv_id::text), 1, 10),
       current_date, 'POSTED', monto, 'Pago de prueba por SQL (lote PMORA)',
       now() - make_interval(hours => :horas::int), now() - make_interval(hours => :horas::int), contract_id
  FROM _pagar;

INSERT INTO bill_payment (tenant_id, invoice_id, receipt_id, amount, payment_date, method, reference, status, "createdAt", "updatedAt")
SELECT tenant_id, inv_id, pg_temp.uid('pmora:pago:' || inv_id), monto, now() - make_interval(hours => :horas::int), 'EFECTIVO',
       'PMPAGO-' || substr(md5(inv_id::text), 1, 10), 'SUCCESS', now() - make_interval(hours => :horas::int), now() - make_interval(hours => :horas::int)
  FROM _pagar;

UPDATE bill_invoice i
   SET status = 'PAID', balance = 0, paid_at = now() - make_interval(hours => :horas::int)
  FROM _pagar p WHERE i.id = p.inv_id;

UPDATE billing_payment_promises pr
   SET status = 'KEPT', resolved_at = now(), updated_at = now()
  FROM _pagar p WHERE pr.invoice_id = p.inv_id AND pr.status = 'PENDING';

UPDATE service_subscriptions s
   SET reevaluate_requested_at = now()
 WHERE s.id IN (SELECT sub_id FROM _pagar);

\echo
\echo '== Facturas pagadas por categoria =='
SELECT categoria, count(DISTINCT contract_id) AS contratos, count(*) AS facturas, sum(monto) AS total FROM _pagar GROUP BY 1 ORDER BY 1;

\if :{?simular}
  \echo '>> SIMULACION: ROLLBACK (no se cambio nada).'
  ROLLBACK;
\else
  COMMIT;
  \echo '>> Listo. Los SUSPENDED se reconectan en el siguiente tick (o en el barrido de reevaluacion, cada minuto).'
\endif
