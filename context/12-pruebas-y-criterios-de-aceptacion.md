# 12 · Pruebas y criterios de aceptación

## Capas

1. **Unitarias:** división/residuo centavos, conversión adaptador Pey,
   Zod, máquina de estados, clasificación de pagos.
2. **Integración BD (Docker, PostgreSQL real):** RLS T1, sumas exactas,
   una solicitud viva, sin atajos de estado, dedupe webhook/transaction,
   cierre paid, entrega única, solidario, cuotas idempotentes, auditoría,
   pago tardío, outbox sin doble entrega, anonimización. Referencia: las
   42 comprobaciones de la BD reajustada deben seguir pasando.
3. **Contrato:** OpenAPI válido, respuestas contra esquemas, errores 9457,
   enums sin COVERED, SSE.
4. **E2E con Pey falso:** demo completa 3×, duplicados, excedente,
   creation_unknown, firma inválida, expiración/reemisión.
5. **E2E real $0.01 (cuenta de prueba, sin reembolso):** un pago mínimo de
   principio a fin por hito, con presupuesto y registro de transactionId.
   No usar pagos reales como test repetible de CI.

## Criterios de la demo (en orden)

1. Comercio piloto activo con cuenta de prueba receptora identificada.
2. Compra dividida en 3; avance faltante total.
3. Dos aportaciones confirmadas; avance parcial exacto.
4. Familiar paga la tercera por enlace; suma exacta → paid; recién entonces
   entrega habilitada y registrada una vez.
5. Unidad solidaria pagada, canjeada, segundo canje rechazado.
6. Cuota siguiente periodo generada una vez, esperando autorización propia.
7. Control: webhook reenviado no duplica; pago discrepante queda en Revisión.

Con montos reales de prueba, escalar a $0.01 por aportación (ver 01/09).
Definition of done de cada prompt: código + tests en Docker + contrato
actualizado + resumen de archivos/comandos + qué quedó fuera.
