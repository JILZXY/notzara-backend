# 02 · Glosario y actores

## Glosario operativo

| Término | Definición |
|---|---|
| Compra (`purchase`) | Pedido o cuota a cubrir; total en centavos, comercio, estado. Unidad que pasa a `paid`. |
| Aportación (`contribution`) | Parte del total asignada a un pagador; se confirma por separado. Estados: `pending/paid/review/cancelled`. |
| Solicitud CoDi (`payment_request`) | Cobro QR/push/enlace creado en Pey para una aportación. Estados: `pending/requested/creation_unknown/paid/expired/review/cancelled`. Una aportación puede tener varias solicitudes en el tiempo, una viva a la vez. |
| Cuota | Compra recurrente de un periodo generada desde un plan/suscripción. |
| Plan / Suscripción | Plantilla de cuota (monto, día 1–28) / vínculo plan+beneficiario (+pagador/consentimiento). |
| Beneficiario | Recibe producto/beneficio; puede no pagar ni operar app bancaria. |
| Pagador/Aportante | Autoriza en su banco; sin cuenta Notzara. |
| Familiar/Responsable | Pagador autorizado a distancia por el beneficiario. |
| Unidad solidaria | Producto pagado para un tercero; disponible tras confirmación; canje único; sin datos del receptor. |
| Enlace de pago (`payer_link`) | Primer contacto sin cuenta; token ≥128 bits, solo hash en BD. Al abrirlo se crea la solicitud CoDi. |
| Conciliación | Comprobar monto, referencia, cuenta y transacción contra lo esperado. |
| Revisión (`review_case`) | Espera humana ante discrepancia/excedente/huérfano. Nada en revisión libera beneficio. |
| Outbox | Tareas transaccionales que el worker ejecuta tras el commit. |
| Persona (`person`) vs usuario (`app_user`) | Pagadores/beneficiarios sin cuenta vs personal del comercio que inicia sesión. No mezclarlos (H-03). |

## Actores

| Actor | Objetivo y límites |
|---|---|
| Comercio (owner/admin/staff) | Catálogo, planes, compras, avance, entrega. Owner gestiona equipo/cuenta; admin resuelve revisiones; staff no resuelve revisiones ni crea planes. |
| Pagador/Aportante | Autoriza su parte en su banco. Sin registro. |
| Beneficiario | Recibe; puede no tener app bancaria. |
| Familiar/Responsable | Revisa concepto/monto y paga a distancia tras enlace/consentimiento. |
| Pey (externo) | Crea QR/push, procesa con el banco, notifica webhook firmado. |
| CoDi/banco (externo) | Autorización y liquidación directa a la cuenta receptora. |
| Sistema/Worker | Expira, genera cuotas, concilia dudosos, procesa outbox. Nunca crea cobros por su cuenta en conciliación. |
