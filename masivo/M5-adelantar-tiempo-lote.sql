-- M5. Maquina del tiempo del lote PMORA: corre N dias hacia atras el vencimiento de las facturas abiertas
-- (y todo lo que depende de esa fecha) para que el motor de mora las evalue como si hubiera pasado ese tiempo,
-- y pide la reevaluacion inmediata. Es lo mismo que hace A-vencer-factura.sql, pero para muchos contratos.
--
-- Uso:
--   docker exec -i erpsinergy-backend-postgres psql -U erp_user -d erp_sinergy -v dias=7 -v categoria=POR_CORTAR < M5-adelantar-tiempo-lote.sql
-- Variables (todas opcionales):
--   dias=N          dias que se adelanta el tiempo (por defecto 7)
--   categoria=X     solo esa categoria (por defecto todas las del lote que tengan factura abierta)
--   simular=1       muestra lo que haria y termina con ROLLBACK
-- Que mueve: due_date de las facturas abiertas, las fechas de la suscripcion (vencimiento, fin de gracia, corte), la fecha
-- prometida de las promesas PENDING y la fecha del preaviso enviado (para que siga valiendo para el nuevo vencimiento).
-- No toca contratos suspendidos por mora, congelados ni facturas pagadas. Se puede repetir (acumula los dias).
-- Recuerde: un contrato en gracia o con promesa se corta a las 00:00 del dia siguiente a su fecha limite.

\set ON_ERROR_STOP on
\if :{?dias}
\else
  \set dias 7
\endif
\if :{?categoria}
\else
  \set categoria ''
\endif

BEGIN;
SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', true);

CREATE TEMP TABLE _objetivo ON COMMIT DROP AS
SELECT c.id AS contract_id, s.id AS sub_id, split_part(c.observations, '|', 2) AS categoria
  FROM contracts c
  JOIN service_subscriptions s ON s.contract_id = c.id
 WHERE c."contractNumber" LIKE 'PMORA-%'
   AND s.lifecycle_status IN ('ACTIVE', 'DUE', 'IN_GRACE')
   AND (:'categoria' = '' OR split_part(c.observations, '|', 2) = :'categoria')
   AND EXISTS (SELECT 1 FROM bill_invoice i WHERE i.contract_id = c.id AND i.status IN ('PENDING', 'PARTIAL', 'OVERDUE'));

-- El preaviso ya enviado vale para el vencimiento anterior (la tabla es append-only, no se edita): se agrega uno nuevo
-- para el vencimiento corrido, con la fecha de envio corrida los mismos dias. Los contratos sin preaviso siguen sin el.
INSERT INTO notification_dispatches (tenant_id, subscription_id, contract_ref, tipo, canal, target, rendered_subject, rendered_body, body_hash,
                                     status, sent_at, provider_message_id, related_period, invoice_ref, created_at)
SELECT n.tenant_id, n.subscription_id, n.contract_ref, n.tipo, n.canal, n.target, n.rendered_subject, n.rendered_body,
       md5(n.body_hash || to_char(s.due_date - :dias::int, 'YYYY-MM-DD')) || md5(n.contract_ref || :dias::text),
       n.status, n.sent_at - make_interval(days => :dias::int), n.provider_message_id || '-t' || :dias::text,
       to_char(s.due_date - :dias::int, 'YYYY-MM-DD'), n.invoice_ref, n.created_at - make_interval(days => :dias::int)
  FROM notification_dispatches n
  JOIN service_subscriptions s ON s.id = n.subscription_id
  JOIN _objetivo o ON o.sub_id = s.id
 WHERE n.tipo = 'SUSPENSION_NOTICE' AND n.status IN ('SENT', 'DELIVERED')
   AND n.related_period = to_char(s.due_date, 'YYYY-MM-DD') AND s.due_date IS NOT NULL;

UPDATE bill_invoice i
   SET due_date = i.due_date - :dias::int,
       delivered_at = coalesce(i.delivered_at, now() - interval '10 days')
  FROM _objetivo o
 WHERE i.contract_id = o.contract_id AND i.status IN ('PENDING', 'PARTIAL', 'OVERDUE');

UPDATE billing_payment_promises p
   SET promised_on = p.promised_on - :dias::int
  FROM _objetivo o
 WHERE p.contract_id = o.contract_id AND p.status = 'PENDING';

UPDATE service_subscriptions s
   SET due_date = s.due_date - :dias::int,
       grace_until = s.grace_until - :dias::int,
       scheduled_cut_at = s.scheduled_cut_at - make_interval(days => :dias::int),
       reevaluate_requested_at = now()
  FROM _objetivo o
 WHERE s.id = o.sub_id;

\echo
\echo '== Contratos adelantados por categoria =='
SELECT categoria, count(*) AS contratos FROM _objetivo GROUP BY 1 ORDER BY 1;

\if :{?simular}
  \echo '>> SIMULACION: ROLLBACK (no se cambio nada).'
  ROLLBACK;
\else
  COMMIT;
  \echo '>> Listo. El motor los evalua en el siguiente minuto; los cortes los aplica el tick.'
\endif
