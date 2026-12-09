# 13 · Decisiones abiertas, hallazgos y riesgos

## Hallazgos H-01 a H-16 ya resueltos en diseño (no reabrir sin evidencia)

H-01 sin COVERED · H-02 estados separados · H-03 tablas faltantes y
person≠app_user · H-04 verificar Pey fuera de transacción · H-05 QR al
abrir enlace · H-06 pago tardío RN-23 + una aplicada por aportación ·
H-07 comercio resuelto por recurso Pey + función mínimo privilegio ·
H-08 demo con cuenta de prueba $0.01 sin reembolso · H-09 expiración como
configuración (600 estándar) · H-10 numRef cíclico único entre vivas ·
H-11 cuenta pending/activación posterior · H-12 worker planificador +
CU-25 · H-13 NOTIFY IDs + SSE filtrado · H-14 pruebas RF-34/RN-10 ·
H-15 una versión canónica de documentos · H-16 primer contacto por enlace.

## Decisiones abiertas reales

- Proveedor de identidad (solo importa `auth_subject`), hosting, respaldos
  y gestor de secretos.
- Titular adulto/custodia de credenciales Pey; comercio piloto.
- Formato exacto del webhook Pey y unicidad de su resource id: no verificado
  en vivo; vive tras el adaptador y se confirma con el pago real de $0.01.
- Push vs enlace en el mismo teléfono según API activa; en MVP enlace manda.
- Retención legal de payloads/datos; vigencia de unidad solidaria.
- Cuenta propia del comercio: no creada por tiempo; demo con cuenta de
  prueba. Producción real exige cuenta propia ACTIVE (RN-16).

## Riesgos

Pey sin sandbox (cada prueba real cuesta y no regresa), webhook público
HTTPS necesario para E2E real, Prisma sin conocer RLS/permisos por columna
(migraciones SQL manuales), auditoría con candado por comercio (ok MVP,
revisar a escala), y alcance: CU Siguiente/Después no deben bloquear la
entrega del sábado 12 dic 2026.
