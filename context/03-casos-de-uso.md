# 03 · Casos de uso CU-01 a CU-26

Ficha de cada CU: objetivo (no un clic), precondiciones, flujo principal,
alternativas de dinero, postcondiciones, aceptación y RF/RN ligados. Las
alternativas son parte del caso. Correcciones de la verificación ya
aplicadas: CU-04 no crea solicitudes al dividir (H-05); CU-05/CU-15 primer
contacto por enlace (H-16/RN-25); CU-07 verifica con Pey fuera de la
transacción (H-04); CU-01/CU-20 cuenta puede nacer `pending` (H-11).

| ID | Caso de uso | Actor | Prioridad |
|---|---|---|---|
| CU-01 | Registrar comercio y su cuenta receptora | Comercio | MVP |
| CU-02 | Publicar catálogo breve y/o plan de cuota | Comercio | MVP |
| CU-03 | Crear una compra o cuota | Comercio | MVP |
| CU-04 | Dividir una compra entre varios en partes iguales | Comercio/Pagador | MVP |
| CU-05 | Solicitar el pago a un familiar autorizado | Comercio/Beneficiario | MVP |
| CU-06 | Pagar una aportación con QR o push CoDi | Pagador | MVP |
| CU-07 | Confirmar un pago por webhook y conciliar | Sistema/Pey | MVP |
| CU-08 | Consultar avance: confirmado, pendiente y faltante | Comercio | MVP |
| CU-09 | Entregar el producto o habilitar el beneficio | Comercio | MVP |
| CU-10 | Crear y canjear una unidad solidaria una sola vez | Aportante/Comercio | MVP |
| CU-11 | Generar la cuota del siguiente periodo | Sistema/Comercio | MVP |
| CU-12 | Revisar un pago con discrepancia o excedente | Comercio | MVP |
| CU-13 | Cancelar o expirar una solicitud no pagada | Comercio/Sistema | MVP |
| CU-14 | Iniciar sesión y gestionar el equipo | Propietario | MVP |
| CU-15 | Abrir enlace de pago sin cuenta | Pagador/Familiar | MVP |
| CU-16 | Dar y retirar consentimiento | Pagador/Beneficiario | MVP |
| CU-17 | Conciliar cobros dudosos | Sistema/Comercio | MVP |
| CU-18 | Rebalancear aportaciones no pagadas | Comercio/Pagador | Siguiente |
| CU-19 | Recordar o reemitir una solicitud | Comercio/Sistema | MVP |
| CU-20 | Administrar la cuenta receptora | Propietario | MVP |
| CU-21 | Emitir comprobante al pagador | Sistema | Siguiente |
| CU-22 | Consultar historial y exportar | Comercio | Siguiente |
| CU-23 | Ejercer derechos sobre datos personales | Persona/Comercio | MVP |
| CU-24 | Vigilar la salud operativa | Equipo técnico | MVP |
| CU-25 | Gestionar suscripciones | Comercio | MVP |
| CU-26 | Anular o vencer unidades solidarias | Comercio | Después |

## Flujos que definen el MVP

- **CU-04 Dividir:** total en centavos, N aportaciones iguales (residuo a la
  última, visible antes de cobrar), cada una `pending` con su enlace. Sin
  llamada a Pey al dividir. Avance: open → partial → paid solo por suma exacta.
- **CU-15 + CU-06 Pagar:** abrir enlace muestra concepto/monto; en ese
  momento se crea la solicitud CoDi (QR 600 s o push si hay consentimiento).
  En el propio teléfono no se pide escanear la misma pantalla.
- **CU-05 Familiar:** comercio/beneficiario comparte enlace; aceptar ahí
  registra consentimiento; recién entonces puede haber push futuro.
- **CU-07 Confirmar:** firma sobre cuerpo crudo → dedupe webhook-id →
  verificación con Pey **antes** de abrir transacción → función
  `apply_payment_event` en transacción corta → dedupe transactionId →
  clasificación applied/excess/orphan/discrepancy → outbox + NOTIFY.
- **CU-09/CU-10 Cierre:** entrega/canje solo con `paid`/unidad `available`,
  una sola vez, segunda vez devuelve el registro existente.
- **CU-11/CU-25 Cuotas:** sin suscripción no hay cuota; generación
  idempotente por (suscripción, periodo); cada periodo, autorización nueva.
- **CU-12/CU-13/CU-17 Excepciones:** discrepancia/excedente/huérfano a
  Revisión; pago tardío exacto sobre solicitud vencida se acepta si la
  aportación sigue pending (RN-23); compra con pagos no se cancela sola
  (RN-26); dudosos se concilian consultando, nunca creando otro cobro.
- **CU-18/CU-21/CU-22/CU-26** son Siguiente/Después: no bloquear la demo,
  pero dejar bordes (estados y tablas ya los soportan).
