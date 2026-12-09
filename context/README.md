# Notzara — paquete context/ + prompts/ para el back-end

Listo para copiar al repo del proyecto. Basado en la propuesta final
Notzara (Avori provisional; Mensualia/YaCobré inspiración), CU/RF/RN,
BD reajustada (22 tablas, RLS) y arquitectura backend + OpenAPI 3.1.

## Cómo copiar

```bash
# desde la raíz de tu repo
cp -R /ruta/a/notzara-context-y-prompts/context ./context
cp -R /ruta/a/notzara-context-y-prompts/prompts ./prompts
cp .env.example .env   # cuando el prompt 01 lo cree; completar localmente
```

No commitear `.env` ni ninguna API key. Ya hay cuenta y API key de Pey y se
usa la cuenta de prueba que no regresa dinero, con $0.01 MXN por prueba
real; no se creó la cuenta propia del comercio por tiempo.

## Orden de ejecución

1. Lee `context/00-indice.md`.
2. Ejecuta `prompts/01` a `prompts/12` en orden, pegando cada prompt completo
   en tu IDE y verificando su definition of done en Docker antes de seguir.
3. Pey falso para desarrollar; Pey real solo en los hitos indicados y con
   presupuesto de pagos de $0.01 registrado.

## Contenido

- `context/` — 14 archivos (00 a 13): producto, glosario, CU, RF, RN, BD/RLS,
  arquitectura, OpenAPI, Pey/webhooks, Docker, seguridad, pruebas, riesgos.
- `prompts/` — índice + 12 prompts autocontenidos para todo el back-end.
- `notzara-context-y-prompts.zip` — este mismo paquete comprimido.

## Supuestos explícitos

Demo real escalada a $0.01 por aportación (la narrativa $120 = 3×$40 se
muestra con cliente falso o como guion); cuenta receptora demo = cuenta de
prueba de Pey marcada como prueba, producción real exige cuenta propia
ACTIVE; proveedor de identidad abierto tras `auth_subject`; formato real
del webhook Pey tras el adaptador hasta confirmarlo con el pago de $0.01.
