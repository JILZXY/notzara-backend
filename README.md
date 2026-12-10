# Notzara Backend

**Pagos divididos, pagos por familiares autorizados, unidades solidarias y cuotas por periodo con CoDi.**

Notzara es una plataforma de coordinación de cobros pensada para pequeños comercios en México. Permite dividir una compra en partes iguales, que un familiar autorizado pague a distancia, que un cliente deje pagada una unidad solidaria para canje único o cobrar cuotas periódicas desde suscripciones.

Cada aportación va **directo a la cuenta bancaria receptora del comercio** vía CoDi/Pey. Notzara no custodia, acumula ni reparte dinero; coordina el flujo y muestra confirmado, pendiente y faltante en vivo.

---

## Stack tecnológico

| Capa | Tecnología |
|---|---|
| Framework | Next.js 15 + React 19 + TypeScript estricto |
| Arquitectura | Monolito modular en Node.js (`src/modules/*`) |
| Base de datos | PostgreSQL 16 + Prisma + RLS y funciones de mínimo privilegio |
| Validación y contrato | Zod (entrada y salida) + OpenAPI 3.1 ([openapi.yaml](./openapi.yaml)) |
| Procesamiento asíncrono | Outbox transaccional en PostgreSQL + worker dedicado |
| Pagos y webhooks | Adaptador Pey (cliente `fake` y `real`) + Standard Webhooks |
| Tiempo real | PostgreSQL `LISTEN/NOTIFY` + Server-Sent Events (SSE) |
| Ejecución | Docker + Docker Compose |

## Principios e invariantes

- **Dinero en centavos enteros** (`bigint` en PostgreSQL y enteros `*_centavos` en API); la conversión a pesos decimales ocurre únicamente dentro del adaptador Pey.
- **Sin estado `COVERED`**: las compras avanzan `open → partial → paid → delivered` (o `cancelled` / `expired` / `review`).
- **Aportación y solicitud CoDi separadas**: dividir una compra no llama a Pey; el QR se crea al abrir el enlace de pago con expiración estándar de `600 s`.
- **Confirmación solo por webhook**: firma Standard Webhooks verificada sobre cuerpo crudo, verificación contra Pey fuera de transacción y aplicación atómica mediante `app.apply_payment_event` bajo el rol `notzara_system`.
- **Aislamiento y mínimo privilegio**: RLS + `withTenant` en toda consulta; el rol `notzara_app` no escribe estados financieros directamente y `notzara_system` no tiene acceso directo a tablas.
- **Secretos solo en variables de entorno**: nunca se guardan credenciales reales en código, tests, logs ni documentos.

---

## Requisitos previos

- **Docker** y **Docker Compose** (v2+).
- No es necesario instalar Node.js ni PostgreSQL en el equipo anfitrión: todo corre dentro de contenedores Docker.

---

## Cómo levantar el proyecto en Docker

### 1. Clonar el repositorio y configurar variables de entorno

```bash
git clone https://github.com/JILZXY/notzara-backend.git
cd notzara-backend
cp .env.example .env
```

> En Windows PowerShell puedes usar `Copy-Item .env.example .env`.
> Por defecto `.env.example` usa `PEY_CLIENT=fake` y `AUTH_PROVIDER=fake` para desarrollar y probar localmente sin gastos reales. **Nunca commitees `.env` ni claves reales.**

### 2. Construir y levantar los servicios

```bash
docker compose up -d --build --wait
```

Esto inicia y espera a que queden saludables (`healthy`):

- `db`: PostgreSQL 16 (mapeado localmente a `127.0.0.1:5433` vía `compose.override.yaml` para no chocar con un PostgreSQL local en `5432`).
- `migrate`: aplica las migraciones SQL manuales (`prisma/sql/001` a `019`), roles de mínimo privilegio y políticas RLS, y termina con código `0`.
- `app`: servidor Next.js en `http://localhost:3000`.
- `worker`: procesador de outbox, vencimientos (`expire_due`), generación de cuotas, conciliación de `creation_unknown` y purga de payloads antiguos.

Verifica el estado de los contenedores y sondas de salud:

```bash
docker compose ps -a
curl http://localhost:3000/healthz
curl http://localhost:3000/readyz
```

### 3. Cargar datos iniciales del comercio piloto (seed)

```bash
docker compose exec -e ALLOW_DEMO_SEED=true app npm run seed
```

Esto crea de forma idempotente `Fonda Notzara Piloto`, usuarios piloto (`pilot:owner`, `pilot:admin`, `pilot:staff`), la cuenta receptora de prueba (`is_test_account: true`), productos (`Comida corrida piloto` y `Aportación demo escalada ($0.01 MXN)`), plan y suscripción demo.

---

## Cómo ejecutar pruebas y validaciones en Docker

### Pruebas smoke dentro de `app`

```bash
docker compose exec app npm test
```

### Suite completa de calidad, contrato, BD y E2E en `tools`

```bash
docker compose --profile tools run --rm --build tools sh -c "npx prisma validate && npm run lint && npm run typecheck && npm run lint:openapi && npm run test:unit && npm run test:db && npm run test:contract && npm run test:e2e"
```

### Ejecutar únicamente la demo automatizada de 3 minutos y el guion 3 × \$0.01 (`PEY_CLIENT=fake`)

```bash
docker compose --profile tools run --rm tools npm run test:demo
```

Para detalles del guion de demo, checklist de entrega, respaldo/restauración de PostgreSQL y protocolo para la prueba real final de `$0.01 MXN` (sin reembolso), consulta [docs/DEMO-Y-ENTREGA.md](./docs/DEMO-Y-ENTREGA.md).

---

## Estructura del proyecto

```text
context/     Documentación de producto, CU, RF, RN, BD/RLS, arquitectura y contratos
docs/        Guion de demo, checklist de entrega, respaldos y protocolo $0.01
prisma/      Esquema Prisma y migraciones SQL manuales (001–019) con RLS y funciones
src/
  app/       Route Handlers Next.js (/api/v1/*, /api/pay/*, /api/webhooks/pey, /healthz, /readyz)
  lib/       BD (withTenant), env, auth, HTTP/RFC 9457/Zod DTO, adaptador Pey, Standard Webhooks y validador OpenAPI
  modules/   15 módulos de dominio (identity, merchants, bank-accounts, catalog, plans, people,
             purchases, contributions, payer-links, payments, webhooks, delivery, reviews, progress, platform)
  scripts/   migrate, seed y validate-openapi
  worker/    Bucle de worker (outbox SKIP LOCKED, expiración, cuotas, conciliación y purga)
tests/       Pruebas smoke, unitarias, BD (T1–T17), contrato OpenAPI y E2E
openapi.yaml Contrato OpenAPI 3.1.0 completo
```

---

## Nota sobre Pey real (\$0.01 MXN)

La cuenta de prueba de Pey opera sobre producción y **no regresa dinero**. Por defecto el proyecto corre con `PEY_CLIENT=fake`. Para realizar una prueba real puntual cuando corresponda, configura únicamente en tu `.env` local (no versionado) `PEY_CLIENT=real`, `PEY_API_KEY`, y `PEY_WEBHOOK_SECRET` (`PEY_BANK_ACCOUNT_ID` es opcional: si se omite, Pey usa la cuenta CoDi vinculada a la API key), y registra el presupuesto y `transactionId` conforme a [docs/DEMO-Y-ENTREGA.md](./docs/DEMO-Y-ENTREGA.md).
