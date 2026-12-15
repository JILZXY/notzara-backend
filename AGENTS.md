# Instrucciones de Codex — notzara-backend

Lee primero context/00-indice.md y docs/ARQUITECTURA-BACKEND-OPENAPI.pdf. Usa los documentos existentes en context/ como contexto detallado; no copies su contenido a nuevas guías. El PDF es la referencia de diseño y trazabilidad; el YAML es el contrato máquina-legible.

## Fuentes de verdad

- openapi.yaml define el contrato HTTP implementable. El PDF explica su diseño y muestra solo un extracto.
- Código, tests y package.json definen comportamiento y comandos implementados.
- prisma/schema.prisma y prisma/sql/ son las fuentes del modelo/migraciones actuales.
- context/13-decisiones-abiertas-y-riesgos.md registra decisiones aún no resueltas.

## Reglas de cambio

- Preserva la arquitectura y el avance existentes; inspecciona git status antes de editar.
- No inventes rutas, esquemas, políticas de pago, respuestas de pey ni comandos.
- Si cambias una ruta o un esquema, actualiza y valida openapi.yaml con el tooling ya configurado.
- Si cambias el modelo DB, usa migraciones versionadas y coordina con su responsable.
- Mantén API keys, secreto webhook, credenciales DB y datos sensibles fuera de Git, logs y respuestas.
- Backend decide la confirmación y los estados financieros. No confíes en señales del frontend.
- Antes de cambios que afecten dinero, webhooks, RLS o privacidad, resume impacto y archivos previstos.
- Ejecuta solo comandos existentes en package.json/README y reporta su resultado. No hagas commit/push salvo instrucción explícita.
