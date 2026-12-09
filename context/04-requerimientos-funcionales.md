# 04 · Requerimientos funcionales RF-01 a RF-49

Cada RF es verificable. RF-01 a RF-34 vienen del documento CU/RF/RN;
RF-35 a RF-49 de la verificación/BD reajustada. Montos siempre en centavos.

| ID | Requerimiento |
|---|---|
| RF-01 | Registrar comercio con datos mínimos; estado activo o incompleto. |
| RF-02 | Asociar una única cuenta receptora Pey y bloquear cobro si no está activa. |
| RF-03 | CRUD/desactivar productos con precio en centavos sin borrar historial. |
| RF-04 | Crear planes y asociar beneficiarios con consentimiento. |
| RF-05 | Crear compras desde catálogo/plan con total exacto en centavos. |
| RF-06 | Compra nace `open`, con vencimiento, comercio y beneficiario opcional. |
| RF-07 | Dividir en N partes iguales; residuo de centavos a la última, mostrado antes de cobrar. |
| RF-08 | Cada aportación independiente: monto, pagador, enlace y estado propios. |
| RF-09 | Recalcular avance tras cada confirmación: open/partial/paid. |
| RF-10 | Asociar compra a beneficiario distinto del pagador. |
| RF-11 | Enviar solicitud al familiar autorizado y registrar aceptación/denegación/silencio. |
| RF-12 | Crear aportación interna `pending` en transacción antes de Pey. |
| RF-13 | Crear QR/push en Pey al abrir enlace; guardar recurso, numRef, expiración y cuenta destino. |
| RF-14 | En el teléfono del pagador ofrecer enlace/push, no QR imposible de escanear. |
| RF-15 | Webhook dedicado; verificar firma sobre cuerpo crudo antes de procesar. |
| RF-16 | Deduplicar por webhook-id con UNIQUE en BD. |
| RF-17 | Confirmar contra Pey y validar monto/referencia/cuenta antes de PAID. |
| RF-18 | Deduplicar por transactionId con UNIQUE. |
| RF-19 | Timeout de creación → creation_unknown y conciliación, nunca recreación automática. |
| RF-20 | Outbox en la misma transacción del cambio de estado; worker después. |
| RF-21 | Tablero: confirmado, pendiente (solicitud vigente), faltante y estado por aportación, en vivo. |
| RF-22 | Seguimiento separado de vencidas y revisiones. |
| RF-23 | Habilitar entrega solo en compras paid. |
| RF-24 | Registrar entrega una sola vez con fecha y responsable; compra a delivered. |
| RF-25 | Unidades solidarias disponibles solo tras pago confirmado. |
| RF-26 | Canje de unidad solidaria como máximo una vez. |
| RF-27 | Generar cuota por periodo de forma idempotente. |
| RF-28 | Cada cuota exige solicitudes/autorizaciones nuevas. |
| RF-29 | Llevar a Revisión discrepancias, excedentes y segundos pagos reales con detalle. |
| RF-30 | Resolver revisión con acción, responsable y fecha en auditoría. |
| RF-31 | Expirar solicitudes y marcar compra expired cuando corresponda. |
| RF-32 | Cancelar compras no pagadas con motivo; nunca borrar finanzas. |
| RF-33 | Validar entrada/salida con Zod; separar dominio de DTO externo. |
| RF-34 | Aislamiento por comercio en toda consulta (RLS + app). |
| RF-35 | Inicio de sesión del personal del comercio. |
| RF-36 | Roles owner/admin/staff con permisos reforzados en BD. |
| RF-37 | Enlace de pago sin cuenta con token que vence. |
| RF-38 | Registrar consentimiento por finalidad. |
| RF-39 | Retirar consentimiento y validar antes de cada envío. |
| RF-40 | Conciliación por consulta para dudosos/unmatched/tardíos sin crear cobros. |
| RF-41 | Reasignar partes no pagadas sin tocar pagadas. |
| RF-42 | Recordatorio acotado con consentimiento y máximo por aportación. |
| RF-43 | Ciclo de vida de cuenta receptora: registrar/activar/reemplazar/desactivar. |
| RF-44 | Comprobante por enlace al pagador sin cuenta. |
| RF-45 | Historial y exportación CSV por periodo. |
| RF-46 | Anonimizar datos de contacto conservando finanzas. |
| RF-47 | Panel de salud: webhooks inválidos, outbox muerto, dudosos, unmatched, revisiones. |
| RF-48 | Ciclo de suscripción: alta, pausa y baja. |
| RF-49 | Anular/vencer unidad solidaria. |

## Requisitos no funcionales

- **Seguridad:** secretos solo en servidor; sesión segura; autorización por
  rol y recurso en cada operación; RLS como segunda barrera.
- **Idempotencia:** crear compra (Idempotency-Key), generar cuota, procesar
  webhook, entregar/canjear. Claves únicas en BD, no solo `if` en código.
- **Integridad:** transacciones PostgreSQL, FK compuestas con `merchant_id`,
  CHECK monto > 0, estados solo por funciones de mínimo privilegio.
- **Accesibilidad:** web ligera móvil, texto ampliable, contraste, controles
  grandes, lector de pantalla, aviso visual+sonoro al confirmar.
- **Privacidad:** datos mínimos, consentimiento previo a push, anonimato
  solidario, payload de webhook con retención/purga y acceso limitado.
- **Disponibilidad webhook:** HTTPS público; si BD no responde no se acusa
  éxito no persistido; reproceso idempotente.
- **Observabilidad:** auditoría con identificadores y resultado, sin secretos
  ni datos bancarios innecesarios; `trace_id` en errores.
- **Rendimiento demo:** avance refleja confirmación en pocos segundos desde
  el webhook; no se promete tiempo del banco.
