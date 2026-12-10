# Notzara — Guion de Demo, Checklist de Entrega, Respaldo y Protocolo \$0.01 MXN

> Todos los montos en código y base de datos se manejan en **centavos enteros (`bigint`)**. Las pruebas automatizadas y la demo de 3 minutos en este hito corren exclusivamente con `PEY_CLIENT=fake`. **La cuenta de prueba de Pey NO regresa dinero.**

---

## 1. Guion de demo de 3 minutos (`PEY_CLIENT=fake`)

Ejecución automatizada completa en Docker:

```bash
docker compose up -d --build --wait
docker compose run --rm migrate
docker compose exec -e ALLOW_DEMO_SEED=true app npm run seed
docker compose --profile tools run --rm --build tools npm run test:demo
```

Secuencia demostrada por [`demo-3min.test.mjs`](../tests/e2e/demo-3min.test.mjs):

1. **Criterio 1 — Comercio piloto activo y cuenta receptora demo (`0:00–0:20`)**:
   - Sesión de `pilot:owner` sobre `Fonda Notzara Piloto` (`active`), con `Cuenta de prueba Pey ($0.01 MXN)` marcada `is_test_account: true` y `status: "active"`.
2. **Criterio 2 — Compra dividida \$120 = 3 × \$40 sin cobros previos (`0:20–0:45`)**:
   - `POST /api/v1/purchases` (`12000` centavos, `parts_count: 3`, `Idempotency-Key`) crea 3 aportaciones `pending` de `4000` centavos y `0` registros en `payment_request`.
   - `GET /api/v1/purchases/{id}/progress` reporta `confirmed_centavos: 0`, `remaining_centavos: 12000`, `status: "open"`, conectado al stream SSE en vivo `GET /api/v1/purchases/{id}/events`.
3. **Criterio 3 — Dos aportaciones confirmadas → `partial` (`0:45–1:15`)**:
   - Al abrir cada enlace de pago (`POST /api/pay/{token}/payment-requests`) se genera un QR CoDi con expiración `600 s`.
   - Los webhooks firmados confirman ambas aportaciones; SSE emite `progress` y el tablero refleja `confirmed_centavos: 8000`, `remaining_centavos: 4000`, `status: "partial"`. Intentar entregar en este estado devuelve `422 PURCHASE_NOT_PAID`.
4. **Criterio 4 — Familiar a distancia, cierre `paid`, comprobante y entrega única (`1:15–1:50`)**:
   - El familiar abre el tercer enlace sin crear cuenta, otorga consentimiento (`POST /api/pay/{token}/consent`), abre su QR y paga; el webhook confirma `12000` exactos → evento SSE `paid` → comprobante público en `GET /api/pay/{token}/receipt` (`4000` centavos) → entrega única (`POST /delivery` → `201 delivered`; repetir devuelve `200 created: false`).
5. **Criterio 5 — Unidad solidaria de canje único (`1:50–2:15`)**:
   - Compra `kind: "solidary"` pasa a `paid`, genera unidad `available` anónima (`SOL-...`), se canjea una vez (`POST /api/v1/solidary-units/redeem`) y el segundo intento se rechaza con `409 SOLIDARY_UNIT_NOT_AVAILABLE`.
6. **Criterio 6 — Cuota del siguiente periodo (`2:15–2:35`)**:
   - `POST /api/v1/subscriptions/{id}/installments` con `Idempotency-Key` genera la compra del periodo una sola vez (repetir devuelve `200 created: false`) con `0` solicitudes CoDi hasta recibir autorización nueva.
7. **Criterio 7 — Control, concurrencia y guion escalado 3 × \$0.01 (`2:35–3:00`)**:
   - Webhook reenviado → `duplicate`; segundo `transactionId` → `duplicate`; segundo pago real sobre QR ya pagado → `excess` y caso de Revisión; monto alterado → `discrepancy` en Revisión sin marcar `paid`; dos webhooks concurrentes → solo 1 aplicado.
   - Guion escalado paralelo con `Aportación demo escalada ($0.01 MXN)`: `3 = 1 + 1 + 1` centavos (`$0.03 MXN`), avance `0 → 1 → 2 → 3`, recibo de `1` centavo, entrega y CSV (`amount_centavos = 1`).

---

## 2. Checklist de entrega técnica (verificado en Docker)

- [x] `docker compose up -d --build --wait`: servicios `db`, `app`, `worker` en `healthy`; `migrate` en `Exited (0)` con `001`–`019` aplicadas.
- [x] Sin secretos en código, tests, logs ni documentos (solo nombres de env vars).
- [x] Dinero en centavos enteros (`bigint` en BD, JSON entero `*_centavos`, pesos decimales aislados en adaptador Pey).
- [x] Sin estado `COVERED` en PostgreSQL, Prisma, DTOs ni `openapi.yaml`.
- [x] Aportación y solicitud CoDi separadas; QR generado únicamente al abrir enlace (expiración estándar `600 s`, nunca `300 s`).
- [x] Firma Standard Webhooks verificada sobre bytes crudos antes de tocar BD; consulta a Pey fuera de transacción; `apply_payment_event` bajo `notzara_system`.
- [x] RLS y mínimo privilegio (`notzara_app` no modifica estados financieros; `notzara_system` sin acceso directo a tablas; `withTenant` obligatorio).
- [x] SSE `GET /api/v1/purchases/{id}/events` filtrado por `(merchant_id, purchase_id)` sobre `LISTEN notzara_progress`, con `v_purchase_progress` como única fuente de verdad.
- [x] Contrato OpenAPI 3.1 `1.0.0` validado (`npm run lint:openapi` y `npm run test:contract`), errores RFC 9457 sin fugas de SQL/Pey/secretos.
- [x] Pruebas completas en Docker: `npm test` (smoke), `test:unit`, `test:db` (T1–T17), `test:contract`, `test:e2e` (incluyendo `demo-3min.test.mjs`).

---

## 3. Respaldo y restauración PostgreSQL 16 en Docker

### Crear respaldo binario (`pg_dump -Fc`)

```bash
mkdir -p backups
docker compose exec -T db pg_dump -U notzara_owner -d notzara -Fc > backups/notzara_$(date +%Y%m%d_%H%M%S).dump
```

En Windows PowerShell:

```powershell
New-Item -ItemType Directory -Force -Path backups | Out-Null
$stamp = Get-Date -Format "yyyyMMdd_HHmmss"
docker compose exec -T db pg_dump -U notzara_owner -d notzara -Fc --file "/tmp/notzara_$stamp.dump"
docker compose cp "db:/tmp/notzara_$stamp.dump" "backups/notzara_$stamp.dump"
```

### Restaurar y verificar integridad en base temporal

```bash
docker compose exec -T db createdb -U notzara_owner notzara_restore_check
docker compose exec -T db pg_restore -U notzara_owner -d notzara_restore_check --no-owner /tmp/notzara.dump
docker compose exec -T db psql -U notzara_owner -d notzara_restore_check -c "SELECT m.name, (app.verify_audit_chain(m.id)).* FROM app.merchant m;"
docker compose exec -T db dropdb -U notzara_owner notzara_restore_check
```

---

## 4. Protocolo y registro de presupuesto para prueba real final (\$0.01 MXN)

> **Advertencia**: La cuenta de prueba de Pey opera sobre producción sin reembolso automático. **No ejecutes pagos reales en CI ni repitas cobros a ciegas.**

Pasos obligatorios **solo cuando se autorice la prueba real final**:

1. En `.env` local (nunca versionado ni compartido en chat/repo), configurar:
   - `PEY_CLIENT=real`
   - `PEY_API_KEY=<credencial del servidor>`
   - `PEY_WEBHOOK_SECRET=<secreto whsec_ del servidor>`
   - `PEY_BANK_ACCOUNT_ID` es opcional; déjalo vacío para usar la cuenta CoDi vinculada a la API key (solo se envía a Pey si lo defines)
2. Ejecutar `docker compose up -d --build --wait` y `docker compose exec -e ALLOW_DEMO_SEED=true app npm run seed`.
3. Definir explícitamente el presupuesto máximo antes de cobrar (ej. 1 pago de `$0.01` = `1` centavo, o guion escalado `$0.03` = `3 × $0.01`) y registrar cada intento en la tabla siguiente:

| Fecha (UTC) | Hito / Escenario | `purchase_id` / `payment_request_id` | `transactionId` Pey | Monto (centavos) | Acumulado (centavos) | Resultado |
|---|---|---|---:|---:|---:|---|
| 2026-12-10 05:04 | Hito único $0.01 MXN (QR CoDi, `Aportación demo escalada`) | `payment_request_id` 1a7f35f8-c330-4b39-8ede-ba3aff2861f1 | 01M9F5DM660J67CHWQ0756XQY3 | 1 | 1 | Pagado; webhook `codi.qr.payment_received` procesado (HTTP 200), referencia 2244626 |
