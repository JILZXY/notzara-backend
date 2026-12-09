# 07 · Arquitectura backend

## Reglas que mandan sobre cualquier archivo anterior

- **Notzara** es el nombre final; Avori/Avorie fue provisional. Mensualia aportó planes/cuotas y YaCobré catálogo/pedido/entrega.
- Stack cerrado: Next.js + React + TypeScript estricto, monolito modular Node.js, PostgreSQL + Prisma, Zod, outbox en PostgreSQL + worker, Standard Webhooks. **Docker** es el entorno estándar (ver `10-docker-y-entornos.md`).
- La base de datos reajustada manda sobre diseños anteriores: no existe `COVERED`; aportación y solicitud CoDi son entidades/estados separados; el QR/push se crea **al abrir el enlace de pago**, no al dividir; expiración **600 s** (Pey: 0 o mínimo 360, nunca 300).
- Dinero en **centavos enteros** (`bigint` en BD). A Pey se envía en pesos decimales solo desde el adaptador.
- Notzara no custodia ni reparte dinero: cada aportación va directo a la cuenta receptora. Sin webhook firmado y conciliado no hay beneficio (RN-04).
- Pey: ya hay cuenta y API key. Se usa la **cuenta de prueba de Pey, que no regresa dinero**, con transferencias de **$0.01 MXN**. No se pudo crear a tiempo la cuenta propia del comercio; la demo corre con la de prueba. No hay sandbox separado: es producción con $0.01. Nunca escribir la API key real en el repo, prompts, logs ni documentos; solo nombres de variables de entorno.


Monolito modular Next.js (Route Handlers + servicios) + worker separado en
el mismo repo/imagen. Tres superficies que nunca se mezclan: comercio
(sesión + use_tenant), pagador sin cuenta (token de enlace, solo hash) y
sistema (webhook/worker como `notzara_system`, sin sesión).

## 15 módulos (dueño de tablas y CU)

| Módulo | Tablas/funciones | CU |
|---|---|---|
| identity | app_user, merchant_member | CU-14 |
| merchants | merchant | CU-01 |
| bank-accounts | merchant_bank_account | CU-20 |
| catalog | product | CU-02/CU-10 |
| plans | plan, subscription | CU-02/CU-25 |
| people | person, consent, payer_link(emisión) | CU-05/CU-16/CU-23 |
| purchases | purchase, purchase_item, v_purchase_progress | CU-03/CU-08/CU-13 |
| contributions | contribution | CU-04/CU-18 |
| payer-links | payer_link | CU-15 |
| payments | payment_request + adaptador Pey | CU-06/CU-17/CU-19 |
| webhooks | webhook_event, payment_tx | CU-07 |
| delivery | delivery, solidary_unit | CU-09/CU-10/CU-26 |
| reviews | review_case, v_review_queue | CU-12 |
| progress | v_purchase_progress + NOTIFY/SSE | CU-08 |
| platform | outbox, audit_event, status_transition | CU-22/CU-24 |

## Capas y bordes

Route Handler: parsear, Zod, fijar tenant, llamar servicio, mapear error.
Servicio de módulo: orquestar CU, abrir transacción con withTenant, llamar
repositorios/funciones. Repositorio: solo tablas de su módulo con el cliente
de la transacción; nunca abre conexión propia. Adaptador Pey: único lugar
que conoce DTOs Pey y convierte centavos↔pesos. Dominio sin imports de
infraestructura; dependencias en un solo sentido; ningún módulo escribe
tablas de otro: llama su servicio o función de BD.

Estructura sugerida: `src/app/api/...` (rutas), `src/modules/<modulo>/`
(domain/application/infrastructure), `src/lib/db.ts` (withTenant, clientes
por rol), `src/lib/pey/` (PeyClient real/fake), `src/worker/` (bucle),
`prisma/` (schema + migraciones SQL manuales), `openapi.yaml`, `tests/`.

## Transacciones críticas

1. **Crear compra/aportaciones:** una transacción, total y suma verificados,
   idempotency-key; **sin llamada a Pey** (H-05).
2. **Abrir enlace → crear cobro:** insertar payment_request pending (una viva
   por aportación) → commit → llamar Pey fuera de transacción → marcar
   requested/creation_unknown por función. Timeout = creation_unknown.
3. **Webhook:** verificar firma (crudo) → verificar con Pey fuera de
   transacción (timeout corto) → `apply_payment_event` en transacción corta
   con bloqueo compra→aportación→solicitud → outbox+NOTIFY → 2xx.
4. **Entrega/canje:** guarda `paid`/`available` leída dentro de la función;
   idempotente.
5. **Cuota:** worker llama `generate_installments(fecha)`; UNIQUE +
   ON CONFLICT DO NOTHING; repetir no duplica.
6. **Worker:** claim_outbox con SKIP LOCKED, backoff exponencial, muerta tras
   8 intentos; trabajos: outbox, expire_due, generate_installments,
   conciliación de dudosos/unmatched. El worker nunca crea cobros al conciliar.
