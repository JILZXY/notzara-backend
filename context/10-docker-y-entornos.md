# 10 · Docker y entornos

Docker es obligatorio para dev y despliegue de la demo: mismo entorno para
todo el equipo, PostgreSQL 16 real (RLS/funciones no se prueban en SQLite).

## Servicios (docker compose)

| Servicio | Imagen/build | Rol |
|---|---|---|
| `db` | `postgres:16` | BD, volumen `pgdata`, healthcheck `pg_isready`, puerto 5432 solo en dev |
| `migrate` | misma imagen app, perfil/init | aplica migraciones Prisma + SQL manual (roles, RLS, funciones) como `notzara_owner`, termina y sale |
| `app` | Dockerfile multi-stage Node, usuario no-root | Next.js API/UI, puerto 3000, healthcheck `/healthz`, depende de db sana + migrate OK |
| `worker` | misma imagen, comando worker | outbox, expire_due, cuotas, conciliación; rol `notzara_system` |

Red interna de compose; solo `app` expone puerto. En producción/demo pública,
HTTPS delante de `app` (el webhook necesita URL pública); BD sin puerto público.
Volúmenes: `pgdata` persistente; código montado solo en dev (override), nunca
en imagen de demo. `.dockerignore` excluye `.env`, `node_modules`, `.git`.

## Variables de entorno (nombres, sin valores reales)

`DATABASE_URL` (app, rol notzara_app), `DATABASE_URL_SYSTEM`
(notzara_system), `DATABASE_URL_OWNER` (solo migrate), `PEY_API_KEY`,
`PEY_WEBHOOK_SECRET`, `PEY_BANK_ACCOUNT_ID` (opcional), `PEY_CLIENT=fake|real`,
`PUBLIC_BASE_URL`, `AUTH_*` según proveedor elegido, `NODE_ENV`, `PORT`.
`.env.example` con nombres y valores ficticios; `.env` en `.gitignore`.
Cambiar `PEY_CLIENT=fake` permite desarrollar sin gastar $0.01.

## Comandos estándar

```bash
cp .env.example .env   # completar localmente, nunca commitear
docker compose up --build
docker compose ps      # db/app/worker healthy
docker compose logs -f app worker
docker compose exec app npm test
docker compose down    # conserva pgdata; down -v solo si se quiere borrar dev
```

Migraciones: versionadas en repo; `migrate` idempotente; seed de demo
separado y explícito (comercio piloto + cuenta de prueba marcada como tal,
catálogo, plan), nunca seed automático en producción. Respaldo antes de la
demo y prueba de restauración. Dos entornos: desarrollo y demostración,
bases separadas.
