# 01 · Producto y alcance

## Reglas que mandan sobre cualquier archivo anterior

- **Notzara** es el nombre final; Avori/Avorie fue provisional. Mensualia aportó planes/cuotas y YaCobré catálogo/pedido/entrega.
- Stack cerrado: Next.js + React + TypeScript estricto, monolito modular Node.js, PostgreSQL + Prisma, Zod, outbox en PostgreSQL + worker, Standard Webhooks. **Docker** es el entorno estándar (ver `10-docker-y-entornos.md`).
- La base de datos reajustada manda sobre diseños anteriores: no existe `COVERED`; aportación y solicitud CoDi son entidades/estados separados; el QR/push se crea **al abrir el enlace de pago**, no al dividir; expiración **600 s** (Pey: 0 o mínimo 360, nunca 300).
- Dinero en **centavos enteros** (`bigint` en BD). A Pey se envía en pesos decimales solo desde el adaptador.
- Notzara no custodia ni reparte dinero: cada aportación va directo a la cuenta receptora. Sin webhook firmado y conciliado no hay beneficio (RN-04).
- Pey: ya hay cuenta y API key. Se usa la **cuenta de prueba de Pey, que no regresa dinero**, con transferencias de **$0.01 MXN**. No se pudo crear a tiempo la cuenta propia del comercio; la demo corre con la de prueba. No hay sandbox separado: es producción con $0.01. Nunca escribir la API key real en el repo, prompts, logs ni documentos; solo nombres de variables de entorno.


## Qué es

Plataforma web de cobro CoDi para **pagar entre varios, por un familiar
autorizado o en beneficio de otra persona** (unidad solidaria), además de
**cuotas por periodo**. Separa tres papeles: quien recibe, quien(es) paga(n)
y el comercio que cobra. El comercio ve confirmado y faltante en vivo.

Primeros usos: fondas/comercios de barrio; academias, clubes y talleres.
Accesibilidad en todos los recorridos (texto ampliable, contraste, controles
grandes, lector de pantalla, avisos visuales/sonoros).

## MVP (dentro)

Un comercio piloto; catálogo breve y planes; compra dividida en partes
iguales; familiar pagador; unidad solidaria con canje único; cuotas por
periodo; cobro QR/push/enlace vía Pey; confirmación solo por webhook;
avance en vivo (SSE); entrega/canje; revisión de discrepancias/excedentes;
equipo con roles; enlace de pagador sin cuenta; consentimiento; conciliación
de dudosos; recordatorios acotados; anonimización; salud operativa.

## Fuera del MVP

Varios comercios en producción a escala, partes desiguales a medida,
devolución automática, pago grupal atómico, dispersión/custodia de fondos,
recordatorios multicanal, app nativa, registro de pago en efectivo (choca
con RN-04; si algún día entra, tabla propia y aprobación del propietario),
facturación electrónica. El pagador/beneficiario no crea cuenta (RN-20).

## Demo de 3 minutos (guion y montos reales)

Narrativa: compra de $120 en 3 × $40; dos pagan en el lugar, un familiar
cubre la tercera a distancia; al sumar exacto se habilita la entrega; luego
unidad solidaria pagada y canjeada (segundo canje rechazado) y cuota del
siguiente periodo esperando autorización propia.

**Montos con la cuenta de prueba de Pey:** esa cuenta no regresa dinero y
se prueba con $0.01 MXN. Por tanto la demo real se escala (p. ej. total
$0.03 = 3 × $0.01) o se muestra la narrativa $120 con cliente Pey falso y
se hace **un** pago real de $0.01 como evidencia. Nunca prometer reembolso
ni repetir pagos reales para “probar otra vez” sin registrar transactionId
y costo acumulado. Ver `09-integracion-pey-y-webhooks.md` y
`12-pruebas-y-criterios-de-aceptacion.md`.
