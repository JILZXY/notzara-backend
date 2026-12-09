# 06 · Base de datos y RLS (reajustada, manda sobre diseños anteriores)

PostgreSQL 16, esquema `app`, 22 tablas, probado con 42 comprobaciones +
concurrencia. Dinero `bigint` centavos CHECK > 0. Toda tabla de negocio
lleva `merchant_id` y FK compuestas `(id, merchant_id)` para impedir cruces
entre comercios. `timestamptz` en todo; periodos en America/Mexico_City.
Nombres en inglés snake_case singular; `purchase` porque `order` es reservada.

## Tablas

`merchant`, `app_user`, `merchant_member`, `merchant_bank_account`,
`person`, `consent`, `product`, `plan`, `subscription`, `purchase`,
`purchase_item`, `contribution`, `payment_request`, `webhook_event`,
`payment_tx`, `review_case`, `delivery`, `solidary_unit`, `payer_link`,
`outbox`, `audit_event`, `status_transition`.

Restricciones clave: una cuenta activa por comercio (índice parcial);
`pey_bank_account_id` único y solo `clabe_last4`; teléfono E.164 único por
comercio; un consentimiento vigente por persona/finalidad; plan día 1–28;
una suscripción viva por plan+beneficiario; UNIQUE(suscripción, periodo);
UNIQUE(merchant_id, idempotency_key); renglones y aportaciones vivas suman
el total (trigger diferido); una solicitud viva por aportación y `num_ref`
único entre vivas; `pey_resource_id` único; UNIQUE(webhook_id);
UNIQUE(pey_transaction_id); una transacción `applied` por aportación;
un caso abierto por transacción/motivo; UNIQUE(purchase_id) en delivery;
código solidario único; solo hash del token en payer_link; UNIQUE(event_key)
en outbox; auditoría inmutable con cadena de hash.

## Estados (un solo vocabulario)

- `purchase`: open, partial, paid, delivered, cancelled, expired, review.
  **Sin COVERED** (H-01). paid→delivered es la única salida de paid.
- `contribution`: pending, paid, review, cancelled.
- `payment_request`: pending, requested, creation_unknown, paid, expired,
  review, cancelled. Separado de contribution (H-02).
- `solidary_unit`: available, redeemed, void.
Transiciones en `status_transition` + trigger; un paid no vuelve a open.

## Roles y RLS

| Rol | Uso | Puede | No puede |
|---|---|---|---|
| `notzara_owner` | migraciones | crear objetos/funciones | ser usado por servicios |
| `notzara_app` | API comercio | leer/escribir su comercio vía RLS, ejecutar funciones de negocio | escribir status de dinero, borrar finanzas, escribir auditoría, leer payload webhook |
| `notzara_system` | webhook/worker | solo ejecutar funciones (`apply_payment_event`, `claim_outbox`, `expire_due`, `generate_installments`, etc.) | acceso directo a tablas |

Contexto por transacción: `app.use_tenant(user_id, merchant_id)` comprueba
membresía y usa `set_config(..., true)` (compatible con pooler transaccional).
Políticas `tenant_isolation` en 18 tablas de negocio; restrictivas owner/admin
en product/plan/subscription/cuenta; permisos por columna en compras/
aportaciones/solicitudes. Vistas `v_purchase_progress` y `v_review_queue`
con `security_invoker`. NOTIFY solo con identificadores; SSE refiltra.

Límite honesto: RLS con variables de sesión protege de errores de la app,
no de inyección SQL arbitraria con el rol app; por eso Prisma parametrizado,
mínimo privilegio y funciones críticas independientes de esa variable.

## Funciones de BD (API interna)

`use_tenant`, `ensure_user`, `create_merchant`, `mark_request_requested`,
`mark_request_unknown`, `cancel_purchase`, `register_delivery`,
`redeem_unit`, `resolve_review`, `anonymize_person`, `verify_audit_chain`,
`apply_payment_event`, `claim_outbox`, `finish_outbox`, `expire_due`,
`generate_installments`, `activate_bank_account`, `list_unknown_requests`,
`purge_webhook_payloads`. Prisma: modelos con `db pull`; RLS/triggers/
funciones/permisos en migraciones SQL manuales; no `migrate dev` a ciegas.
Estados de dinero solo por funciones vía `$queryRaw` parametrizado.
