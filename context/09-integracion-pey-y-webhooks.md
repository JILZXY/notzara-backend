# 09 · Integración Pey y webhooks

## Cuenta y entorno (dato confirmado por Jeshua)

Ya hay cuenta y API key de Pey. Se usa la **cuenta de prueba de Pey, que no
regresa dinero**, transfiriendo **$0.01 MXN** por prueba real. Por tiempo no
se creó la cuenta propia del comercio. No hay sandbox separado: producción
con $0.01. Consecuencias: escalar montos de demo (3 × $0.01), presupuestar
cada pago real, registrar transactionId y no repetir pagos a ciegas.
En BD, la cuenta receptora del comercio piloto apunta a esa cuenta de
prueba y se marca explícitamente como prueba en configuración/seed; en
producción real RN-16 exige cuenta propia registrada y ACTIVE. Nunca
escribir la API key ni el secreto webhook en archivos: solo
`PEY_API_KEY`, `PEY_WEBHOOK_SECRET` y, opcionalmente, `PEY_BANK_ACCOUNT_ID` (override; si se omite Pey usa la cuenta vinculada a la API key) en `.env` local
(no versionado) y nombres en `.env.example`.

## Adaptador Pey (puerto propio)

Interfaz `PeyClient` con implementación real y falsa (tests/dev sin gastar
$0.01). Solo el adaptador conoce DTOs Pey y convierte centavos→pesos
decimales. Formato real del webhook no verificado del todo: aislarlo tras el
adaptador; ningún campo Pey aparece en el contrato público Notzara.

Crear QR: `POST https://api.pey.mx/codi/qr`, Bearer, body con `amount`
(pesos decimales, >0 para Notzara), `concept` ≤40, `expiration` (0 o ≥360),
`numRef` string 1–7 dígitos único entre solicitudes vivas, metadata con IDs
internos y `bankAccountId` solo si `PEY_BANK_ACCOUNT_ID` está definido (si
se omite, Pey usa la cuenta vinculada a la API key; el id guardado en BD no
se envía). Respuesta: `id` (IDC) y `qrString`.
Push: `POST /codi/pn` con `phoneNumber` de 10 dígitos (se normaliza desde
+52…), `expiration` ≥360 (omitido = 360), respuesta `transactionId` y
`codiId`; solo tras consentimiento (RN-08/RN-25).
Verificación: `GET /transaction/:id` (`status` PENDING|PAID, `payableId`,
`datePaid` en segundos Unix). Webhooks `codi.qr.payment_received` (con
`codiQrId`) y `codi.pn.payment_received` (recurso = `transactionId`): se
confirman siempre contra Pey; si Pey no encuentra o rechaza la transacción
el endpoint responde 503 y el webhook queda para reproceso, nunca
“procesado”. Sin idempotency key
en Pey: timeout = `creation_unknown`, conciliar consultando, no recrear.
Renderizar `qrString` tal cual, sin parsear/reformatear.

## Webhook (único camino a paid)

1. Leer cuerpo crudo; verificar Standard Webhooks (`webhook-id`,
   `webhook-timestamp`, `webhook-signature`) sobre bytes exactos, tolerancia
   corta. Firma inválida: rechazar sin tocar BD.
2. Confirmar con Pey (consulta de transacción: estado, monto, referencia,
   cuenta) **antes** de abrir transacción, timeout corto (H-04). Si Pey no
   responde: evento recibido/unmatched y reintento por worker.
3. `apply_payment_event` como `notzara_system`: dedupe webhook-id, buscar
   solicitud por recurso Pey (no por numRef), bloqueo en orden fijo,
   dedupe transactionId, clasificar applied/excess/orphan/discrepancy,
   actualizar estados, outbox, auditoría, NOTIFY con IDs.
4. Responder 2xx solo tras persistir; duplicado responde según política sin
   sumar. BD caída: no acusar éxito no persistido.

El QR puede pagarse más de una vez hasta expirar: segundo pago real =
excedente a Revisión. Pago tardío exacto: RN-23. Logs con `requestId` de
Pey si existe, nunca secretos ni CLABE completa (solo last4).
