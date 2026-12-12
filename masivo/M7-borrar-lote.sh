#!/usr/bin/env bash
# M7. Borra el lote PMORA del ERP (solo desarrollo): servicios tecnicos, contratos y todo lo que cuelga de ellos, clientes y planes del lote.
# Los servicios del simulador se borran aparte: node M3-cargar-simulador.mjs --borrar
#   Simulacion (no borra nada):   bash M7-borrar-lote.sh
#   Borrado real:                 bash M7-borrar-lote.sh SI
#   Tambien las OLT SIM-OLT-02/03: bash M7-borrar-lote.sh SI OLTS
#   Otra cantidad de contratos:   CANTIDAD=150 bash M7-borrar-lote.sh SI
set -euo pipefail
cd "$(dirname "$0")"

CANTIDAD="${CANTIDAD:-150}"
LISTA="$(seq -f 'PMORA-%04g' 1 "$CANTIDAD" | paste -sd,)"
PSQL=(docker exec -i erpsinergy-backend-postgres psql -U erp_user -d erp_sinergy -v ON_ERROR_STOP=1)

confirmar=()
if [ "${1:-}" = "SI" ]; then confirmar=(-v confirmar=SI); fi
olts=()
if [ "${2:-}" = "OLTS" ]; then olts=(-v olts=si); fi

echo "== Fase 1: servicios tecnicos del lote =="
"${PSQL[@]}" -v fase=antes "${confirmar[@]}" < M7-residuos-lote.sql

echo "== Fase 2: contratos del lote y todo lo que cuelga de ellos =="
"${PSQL[@]}" -v "contratos=$LISTA" "${confirmar[@]}" < ../../disenos/activos/2026-12-03-vaciado-contratos-prueba.sql | tail -32

echo "== Fase 3: clientes, planes y OLT del lote =="
"${PSQL[@]}" -v fase=despues "${olts[@]}" "${confirmar[@]}" < M7-residuos-lote.sql
