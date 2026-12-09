# Notzara — Contexto del proyecto (índice)

Carpeta para copiar como `context/` en la raíz del repo. Es la fuente de verdad
para humanos e IA: si un prompt o una pantalla contradice una RN, gana la RN;
si contradice la BD reajustada, gana la BD reajustada.

## Reglas que mandan sobre cualquier archivo anterior

- **Notzara** es el nombre final; Avori/Avorie fue provisional. Mensualia aportó planes/cuotas y YaCobré catálogo/pedido/entrega.
- Stack cerrado: Next.js + React + TypeScript estricto, monolito modular Node.js, PostgreSQL + Prisma, Zod, outbox en PostgreSQL + worker, Standard Webhooks. **Docker** es el entorno estándar (ver `10-docker-y-entornos.md`).
- La base de datos reajustada manda sobre diseños anteriores: no existe `COVERED`; aportación y solicitud CoDi son entidades/estados separados; el QR/push se crea **al abrir el enlace de pago**, no al dividir; expiración **600 s** (Pey: 0 o mínimo 360, nunca 300).
- Dinero en **centavos enteros** (`bigint` en BD). A Pey se envía en pesos decimales solo desde el adaptador.
- Notzara no custodia ni reparte dinero: cada aportación va directo a la cuenta receptora. Sin webhook firmado y conciliado no hay beneficio (RN-04).
- Pey: ya hay cuenta y API key. Se usa la **cuenta de prueba de Pey, que no regresa dinero**, con transferencias de **$0.01 MXN**. No se pudo crear a tiempo la cuenta propia del comercio; la demo corre con la de prueba. No hay sandbox separado: es producción con $0.01. Nunca escribir la API key real en el repo, prompts, logs ni documentos; solo nombres de variables de entorno.


## Orden de lectura

| Archivo | Para qué |
|---|---|
| [01-producto-y-alcance.md](01-producto-y-alcance.md) | Qué es, MVP, demo, fuera de alcance |
| [02-glosario-y-actores.md](02-glosario-y-actores.md) | Lenguaje común y actores |
| [03-casos-de-uso.md](03-casos-de-uso.md) | CU-01 a CU-26 |
| [04-requerimientos-funcionales.md](04-requerimientos-funcionales.md) | RF-01 a RF-49 y RNF |
| [05-reglas-de-negocio.md](05-reglas-de-negocio.md) | RN-01 a RN-26 e invariantes |
| [06-base-de-datos-y-rls.md](06-base-de-datos-y-rls.md) | 22 tablas, estados, RLS, funciones |
| [07-arquitectura-backend.md](07-arquitectura-backend.md) | 15 módulos, capas, transacciones |
| [08-openapi-y-contratos.md](08-openapi-y-contratos.md) | OpenAPI 3.1, 59 operaciones, errores |
| [09-integracion-pey-y-webhooks.md](09-integracion-pey-y-webhooks.md) | Pey, QR/push, webhook, cuenta de prueba $0.01 |
| [10-docker-y-entornos.md](10-docker-y-entornos.md) | Docker Compose, env, migraciones |
| [11-seguridad-y-privacidad.md](11-seguridad-y-privacidad.md) | Secretos, roles, datos mínimos |
| [12-pruebas-y-criterios-de-aceptacion.md](12-pruebas-y-criterios-de-aceptacion.md) | Pruebas, demo, definition of done |
| [13-decisiones-abiertas-y-riesgos.md](13-decisiones-abiertas-y-riesgos.md) | H-01 a H-16, supuestos, riesgos |

## Fuentes (no copiar secretos de ninguna)

Propuesta final Avori/Notzara, Mensualia, YaCobré, CU/RF/RN (16 pp.),
diseño BD/backend (36 pp.), verificación y BD reajustada (22 tablas, 42 pruebas
en PostgreSQL 16), arquitectura backend + OpenAPI (31 pp., 59 operaciones).
Este paquete resume y reconcilia; ante duda de detalle fino, manda el
documento fuente citado en cada archivo.
