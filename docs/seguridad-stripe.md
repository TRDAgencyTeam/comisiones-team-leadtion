# Seguridad de la integración con Stripe

Resumen de la postura de seguridad y los controles aplicados al conectar Stripe a la
plataforma (LEADTION / TRD Investment). Principio rector: **la plataforma solo recibe y
concilia; nunca cobra tarjetas ni guarda datos de tarjeta.**

## 1. Sin datos sensibles de tarjeta (sin alcance PCI)
- La plataforma no captura, procesa ni almacena números de tarjeta, CVV ni datos de pago.
- El cliente actualiza su método de pago y paga en páginas **alojadas por Stripe**
  (`hosted_invoice_url` / Customer Portal). Solo guardamos ese enlace, no la tarjeta.

## 2. Secretos (solo en variables de entorno)
- `STRIPE_SECRET_KEY` y `STRIPE_WEBHOOK_SECRET` viven **solo** en las variables de entorno
  de Vercel (Production/Preview) y en `web/.env.local` (local). **Nunca** en el repo.
- Ninguno es `NEXT_PUBLIC_*` (esos se exponen al navegador). Verificado.
- `.gitignore` ignora `.env` y `.env.*` (excepto `.env.example`), así que los secretos no
  se suben a git.
- `lib/stripe.ts`, `lib/stripe-sync.ts`, `lib/dunning.ts` llevan `import "server-only"`:
  el build falla si se importan desde un componente cliente.

## 3. Webhook público pero firmado
- `/api/stripe/webhook` es público en el middleware (Stripe no tiene sesión de usuario),
  pero **no queda abierto**: la ruta valida la firma con `STRIPE_WEBHOOK_SECRET` sobre el
  **cuerpo crudo** (`constructEventAsync`). Firma inválida → `400`. Sin config → `503`.
- **Idempotencia**: cada `event.id` se registra en `stripe_evento`; solo se procesa si no
  se había procesado con éxito (`procesado_en`). Un reintento de Stripe tras un fallo
  nuestro se reprocesa; uno ya exitoso se ignora.
- Si el procesamiento falla, se responde `500` (sin marcar procesado) para que Stripe
  reintente.

## 4. Acceso a datos (defensa en profundidad)
- La app accede a la base por `DATABASE_URL` (pool `pg`) con privilegios amplios; la
  protección efectiva es `soloAdmin()` (en cada server action) + el middleware fail-closed
  que manda a `/login` sin sesión.
- Las nuevas rutas respetan ese modelo: el webhook NO usa `soloAdmin` (se autentica por
  firma); todo lo demás (paneles, acciones) sigue detrás de `soloAdmin`.
- **Recomendado** (defensa en profundidad, pendiente de decisión del dueño): activar RLS
  en las tablas y usar un rol de base de datos de menor privilegio para la app.

## 5. Datos personales del cliente
- Al cliente solo se le envía su propio enlace de pago de Stripe y un correo
  transaccional. Al escalar a WhatsApp, los datos van **únicamente** al webhook de GHL del
  propio dueño (`GHL_DUNNING_WEBHOOK_URL`, configurado por él), no a terceros.
- El correo del cliente se guarda en `clientes.email` solo para enlazar el pago y avisarle.

## 6. Despliegue por fases y pruebas
- Primero con claves de **prueba** de Stripe (`sk_test_...`, `whsec_...` del endpoint de
  prueba) y Stripe CLI; solo cuando todo pase, claves **live** en Vercel y el endpoint real
  en el dashboard de Stripe.

## Variables de entorno nuevas (configurar en Vercel, server-only)
| Variable | Qué es |
| --- | --- |
| `STRIPE_SECRET_KEY` | Clave secreta de Stripe (`sk_live_...` / `sk_test_...`). |
| `STRIPE_WEBHOOK_SECRET` | Secreto del endpoint de webhook (`whsec_...`). |
| `GHL_DUNNING_WEBHOOK_URL` | Webhook del workflow de GHL para el WhatsApp de cobro. |
