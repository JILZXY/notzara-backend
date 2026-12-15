# Verificación del flujo real de Notzara

Los pagos usan únicamente la API real de Pey. La cuenta de prueba opera en producción y no devuelve dinero. No existe un modo de pagos simulado ni una demo automatizada que fabrique pagos o webhooks exitosos.

## Preparación

1. Configura en el `.env` privado `PEY_CLIENT=real`, `PEY_API_KEY`, `PEY_WEBHOOK_SECRET` y `PEY_BANK_ACCOUNT_ID` si Pey requiere un override de cuenta.
2. Configura Redis, PostgreSQL y Resend según `.env.example`.
3. Arranca los servicios con Docker Compose y verifica `/healthz` y `/readyz`.
4. Registra una cuenta real en la aplicación, verifica su correo y crea el comercio desde esa sesión.
5. Registra la cuenta receptora bancaria que Pey debe usar. No utilices IDs, cuentas o usuarios de demostración.

## Prueba controlada

Antes de iniciar, define y registra el presupuesto máximo. Para una primera comprobación, limita la prueba a un solo pago de `$0.01 MXN` si esa cuenta y Pey lo permiten. El importe no se reembolsa.

1. Crea una compra y un enlace desde la aplicación.
2. Abre el enlace para generar el QR CoDi real.
3. Realiza el pago desde la aplicación bancaria autorizada.
4. Confirma que el webhook firmado llegó y que el backend validó el `transactionId`, el importe, la cuenta receptora y la referencia consultando a Pey.
5. Verifica el estado final en la API y registra el `payment_request_id`, `purchase_id`, `transactionId` y resultado sin guardar credenciales ni datos bancarios completos.

Nunca marques una compra como pagada desde el cliente ni reintentes un pago con resultado incierto antes de consultar el estado en Pey.

## Respaldo y restauración de PostgreSQL 16

Crear un respaldo:

```bash
mkdir -p backups
docker compose exec -T db pg_dump -U notzara_owner -d notzara -Fc > backups/notzara.dump
```

Restaurar y verificar en una base temporal:

```bash
docker compose exec -T db createdb -U notzara_owner notzara_restore_check
docker compose exec -T db pg_restore -U notzara_owner -d notzara_restore_check --no-owner /tmp/notzara.dump
docker compose exec -T db psql -U notzara_owner -d notzara_restore_check -c "SELECT m.name, (app.verify_audit_chain(m.id)).* FROM app.merchant m;"
docker compose exec -T db dropdb -U notzara_owner notzara_restore_check
```