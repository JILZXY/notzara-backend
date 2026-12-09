# 11 · Seguridad y privacidad

- **Secretos:** API key Pey y secreto webhook solo en variables de entorno
  del servidor/gestor de secretos. Nunca en navegador, repo, logs, errores,
  auditoría ni prompts. Rotación prevista; secreto webhook se muestra una vez.
- **Sesión/roles:** sesión HttpOnly/Secure/SameSite; autorización por rol y
  recurso en cada operación; no confiar en IDs del cliente; CSRF si aplica
  cookie. Owner/admin/staff reforzados por políticas RLS restrictivas.
- **Aislamiento:** RLS + FK compuestas + use_tenant por transacción (RN-21).
  Prueba obligatoria: comercio B no ve ni inserta datos de A (T1).
- **Mínimo privilegio:** notzara_app no escribe estados de dinero;
  notzara_system solo ejecuta funciones; owner solo migra.
- **Enlace pagador:** token ≥128 bits, solo hash SHA-256 en BD, vencimiento,
  revocación, rate limit. No exponer datos del beneficiario más allá del concepto.
- **Datos mínimos:** nombre/contacto solo si el flujo lo requiere; teléfono
  E.164; CLABE solo last4; anonimato solidario; anonimización conserva
  finanzas (RN-24); payload webhook con purga a 30 días (retención a definir
  con asesoría legal).
- **Consentimiento:** por finalidad, con canal y versión de política;
  retiro efectivo antes de cada push/recordatorio.
- **Auditoría:** cadena de hash por comercio, inmutable, sin secretos en
  `detail`; `verify_audit_chain` en salud operativa.
- **Errores/logs:** RFC 9457 sin filtrar SQL/Pey; logs estructurados con
  trace_id y requestId Pey, sin CLABE completa ni tokens.
