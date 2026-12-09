# 08 · OpenAPI y contratos

OpenAPI **3.1**, 59 operaciones en `paths` + webhook entrante de Pey en
`webhooks:` (no es endpoint invocable por clientes) + sondas `/healthz` y
`/readyz`. El archivo `openapi.yaml` del repo es el contrato; este MD resume
reglas. Si código y contrato difieren, se corrige uno de los dos en el mismo
cambio, nunca se deja divergencia silenciosa.

## Superficies y seguridad

Tres `securitySchemes` separados: sesión del comercio, token de enlace del
pagador y firma del webhook/sistema. Ningún secreto Pey en DTOs, ejemplos,
logs ni errores. Dinero: entero con sufijo `_centavos` en cada campo.
Enums generados desde los ENUM de PostgreSQL; `COVERED` no existe en ningún
esquema ni ejemplo. Fechas `date-time` UTC; periodos America/Mexico_City.

## Grupos de operaciones (ver contrato para el detalle de las 59)

- Comercio/equipo/cuenta: `/api/v1/merchants`, `/api/v1/members`,
  `/api/v1/bank-accounts...`
- Catálogo/planes/suscripciones/personas: `/api/v1/products`, `/plans`,
  `/subscriptions`, `/people`, `/people/{id}/consents`, `/people/{id}/anonymize`
- Compras/aportaciones/avance: `/api/v1/purchases`, `/purchases/{id}/cancel`,
  `/purchases/{id}/progress`, `/purchases/{id}/events` (SSE), contribuciones
- Pagador sin cuenta: `GET/POST /api/pay/{token}...` (ver, consentir, crear
  solicitud al abrir, comprobante)
- Revisión/solidario/operación: `/api/v1/reviews`, `/reviews/{id}/resolve`,
  `/solidary-units`, `/exports/payments.csv`, `/health/operations`
- Sistema: `POST /api/webhooks/pey` (declarado en `webhooks:`)

## Reglas transversales

- `Idempotency-Key` obligatorio en crear compra y generación manual de cuota.
- Errores RFC 9457 Problem Details: `type/title/status/detail/instance` +
  `code` estable + `trace_id`. Códigos p. ej. `LIVE_REQUEST_EXISTS`,
  `PAYMENT_CREATION_UNKNOWN`, `CONSENT_REQUIRED`, `ACCOUNT_NOT_ACTIVE`,
  `VALIDATION_ERROR`, `CONFLICT`, `NOT_FOUND` (sin filtrar si es de otro
  comercio). Nunca filtrar mensaje PostgreSQL ni cuerpo Pey.
- Paginación por cursor (`limit` máx. 100, `cursor` opaco, `items` +
  `next_cursor`), sin offset.
- ETag/`If-Match` (412) en lecturas editables de catálogo/planes/personas.
- Sin DELETE financiero; desactivar/revocar/anular son cambios de estado.
- SSE documentado como stream: eventos `progress|paid|review_opened|delivered`;
  el payload no es fuente de verdad, el cliente relee progreso.
- Validación Zod en entrada y salida; DTO externo ≠ modelo de dominio.
