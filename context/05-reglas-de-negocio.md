# 05 · Reglas de negocio RN-01 a RN-26

Invariantes: si un cambio rompe una RN, el cambio está mal. RN-01 a RN-20
del documento CU/RF/RN; RN-21 a RN-26 de la verificación.

| ID | Regla |
|---|---|
| RN-01 | No custodia ni reparte dinero; liquidación directa al comercio. |
| RN-02 | Centavos exactos; paid solo si suma confirmada = total. |
| RN-03 | PAID monotónico; evento tardío/duplicado no revierte. |
| RN-04 | Sin webhook válido y conciliado no hay beneficio. |
| RN-05 | QR vigente puede pagarse más de una vez; segundo pago real = excedente a Revisión. |
| RN-06 | Duplicado (mismo webhook-id) ≠ repetido (otro transactionId). |
| RN-07 | Duda de creación = creation_unknown; no duplicar cobro a ciegas. |
| RN-08 | Sin consentimiento no hay push; puede retirarse. |
| RN-09 | Sin cargo automático; cada periodo exige autorización nueva. |
| RN-10 | Secretos nunca fuera del servidor/logs/contrato. |
| RN-11 | Reparto MVP en partes iguales; desiguales fuera. |
| RN-12 | Beneficiario no necesita operar banco ni cuenta Notzara. |
| RN-13 | Expiración explícita; estándar 600 s; expirada no se reutiliza. |
| RN-14 | Entrega y canje una sola vez. |
| RN-15 | Anonimato del beneficiario solidario. |
| RN-16 | Cuenta destino registrada y ACTIVE manda; sin activa no hay cobro. |
| RN-17 | Un periodo, una cuota; periodos no se compensan. |
| RN-18 | Sin devolución automática; devuelve el comercio desde su banco. |
| RN-19 | Nada financiero se borra. |
| RN-20 | Cliente/pagador no crea cuenta en Notzara. |
| RN-21 | Aislamiento por comercio impuesto por RLS además de la app. |
| RN-22 | Token de enlace ≥128 bits; solo hash en BD; vence y se revoca. |
| RN-23 | Pago exacto sobre solicitud vencida se acepta si aportación sigue pending; sobre compra cancelled/expired va a Revisión y no la reabre. |
| RN-24 | Anonimizar contacto a petición; conservar finanzas/auditoría. |
| RN-25 | Primer contacto = enlace compartido; push solo tras consentimiento. |
| RN-26 | Compra con pagos confirmados no se cancela/vence sola: pasa a Revisión. |

## Matriz de fallos (respuesta exigida)

| Evento | Respuesta |
|---|---|
| Timeout creando QR/push | `creation_unknown`; conciliar, no recrear (RN-07) |
| Webhook duplicado | Dedupe webhook-id; no suma (RN-06) |
| Segundo pago mismo QR | Otro transactionId = excedente a Revisión (RN-05) |
| Monto/referencia/cuenta distinta | No PAID; evento guardado, Revisión (RN-02/RN-04/RN-16) |
| Firma inválida | Rechazar antes de tocar datos (RN-04/RN-10) |
| Pago tardío exacto, solicitud vencida | Aceptar si aportación pending (RN-23) |
| Pago sobre compra cancelled/expired | Huérfano a Revisión, no reabre (RN-23/RN-26) |
| Entrega/canje repetido | Idempotente, devuelve registro existente (RN-14) |
| BD caída en webhook | No confirmar éxito; reproceso idempotente |
| Push sin consentimiento | Prohibido; primer contacto por enlace (RN-08/RN-25) |

Regla de recuperación: ningún reintento crea un cobro si no se sabe si el
anterior existe; ningún reintento recontabiliza una transacción registrada;
toda discrepancia queda visible en Revisión con rastro.
