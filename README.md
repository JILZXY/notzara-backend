# Notzara Backend

Backend de pagos para comercios en México. La aplicación usa autenticación con correo verificado y sesiones stateful; los pagos se crean y confirman exclusivamente mediante Pey real y webhooks verificados.

## Requisitos

- Docker y Docker Compose v2.
- Credenciales de PostgreSQL, Redis y Resend.
- `PEY_CLIENT=real`, `PEY_API_KEY` y `PEY_WEBHOOK_SECRET` del servidor. La cuenta de prueba de Pey opera en producción y los pagos no se reembolsan.

No hay proveedor de pagos falso, cuentas piloto ni seed de demostración. `.env.example` contiene solo valores de muestra; configura los secretos localmente y no los compartas ni los subas a Git.

## Levantar localmente

```bash
Copy-Item .env.example .env
docker compose up -d --build --wait
docker compose ps -a
```

Completa `.env` antes de levantar los servicios. Para desarrollo local usa los valores de PostgreSQL y Redis definidos por Compose, además de las credenciales reales de Pey y Resend. La API queda en `http://localhost:3000`.

El primer acceso se realiza por registro y verificación de correo. Cada usuario puede crear su comercio desde su cuenta; no existen usuarios de demostración.

## Verificaciones locales

```bash
npm run typecheck
npm run lint
npm run test:unit
npm run test:db
npm run test:contract
```

Las pruebas de pagos que generan solicitudes o requieren confirmación de una transacción deben ejecutarse con el proceso real de Pey y una transacción efectivamente pagada. No se simulan resultados de proveedor para completar compras.

## Flujo de pago real

1. El usuario se registra y verifica el correo con el mensaje enviado por Resend.
2. El usuario crea su comercio y registra una cuenta bancaria receptora válida.
3. El comercio crea la compra y comparte el enlace de pago.
4. Al abrir el enlace, el backend crea el QR CoDi mediante Pey.
5. El pagador realiza el pago desde su institución financiera.
6. Pey entrega el webhook firmado; el backend consulta la transacción directamente con Pey antes de confirmar el estado.

Para una prueba de bajo monto, define primero un presupuesto. La cuenta de prueba no reembolsa pagos. Revisa el procedimiento y registro de la prueba en [docs/DEMO-Y-ENTREGA.md](./docs/DEMO-Y-ENTREGA.md).

## Arquitectura

- Next.js, TypeScript, PostgreSQL, Prisma, RLS y funciones SQL versionadas.
- Redis para sesiones stateful y TTL de inactividad.
- Resend para verificación de correo.
- Pey real para QR, push, conciliación y verificación de transacciones.
- OpenAPI vigente: [openapi.yaml](./openapi.yaml).
- Contexto técnico e integración: `context/`.

No hagas commit ni push de archivos `.env`, credenciales, cookies o datos de pago.