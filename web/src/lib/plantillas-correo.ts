/**
 * Plantillas de los correos de COBRO (recordatorios 1/2/3 y revisión de pagos), por marca.
 * Módulo PURO (sin server-only): lo usan el servidor para enviar y el editor del panel
 * para la vista previa en vivo. El diseño (logo, colores, botón, estructura) es fijo;
 * solo el TEXTO es editable desde "Plantillas de correo" y se guarda en
 * public.plantilla_correo (si no hay fila, se usan los textos por defecto de aquí).
 */

export type MarcaCobro = "leadtion" | "trd";
export type TipoPlantilla = "cobro1" | "cobro2" | "cobro3" | "revision";

export interface TextosPlantilla {
  asunto: string;
  encabezado: string; // etiqueta pequeña sobre el saludo
  mensaje: string;    // cuerpo; cada línea en blanco separa párrafos
  boton: string;      // texto del botón de pago
  pie: string;        // nota final
  firma: string;      // despedida (puede tener saltos de línea)
}

export const CAMPOS: { campo: keyof TextosPlantilla; label: string; multilinea: boolean }[] = [
  { campo: "asunto", label: "Asunto", multilinea: false },
  { campo: "encabezado", label: "Encabezado", multilinea: false },
  { campo: "mensaje", label: "Mensaje", multilinea: true },
  { campo: "boton", label: "Texto del botón", multilinea: false },
  { campo: "pie", label: "Nota final", multilinea: true },
  { campo: "firma", label: "Despedida", multilinea: true },
];

export const clavePlantilla = (tipo: TipoPlantilla, marca: MarcaCobro) => `${tipo}_${marca}`;

export const TIPOS: { tipo: TipoPlantilla; nombre: string; cuando: string }[] = [
  { tipo: "cobro1", nombre: "Primer recordatorio", cuando: "Primer aviso tras un cobro fallido" },
  { tipo: "cobro2", nombre: "Segundo recordatorio", cuando: "Segundo aviso si sigue sin pagar" },
  { tipo: "cobro3", nombre: "Último recordatorio", cuando: "Tercer y último aviso" },
  { tipo: "revision", nombre: "Revisión de pagos", cuando: "Pagos que vienen fallando hace meses" },
];

export const NOMBRE_MARCA: Record<MarcaCobro, string> = { leadtion: "Leadtion", trd: "TRD Agency" };

export const VARIABLES: { v: string; desc: string; soloRevision?: boolean }[] = [
  { v: "{nombre}", desc: "Primer nombre del cliente" },
  { v: "{servicio}", desc: "Servicio según Facturación (en negrita)" },
  { v: "{monto}", desc: "Monto pendiente (en negrita)" },
  { v: "{marca}", desc: "Leadtion o TRD Agency" },
  { v: "{desde}", desc: "Mes desde el que fallan los pagos", soloRevision: true },
  { v: "{correo_contacto}", desc: "Correo de Contabilidad (enlace)" },
];

const PIE_COBRO = "Si ya realizaste el pago, puedes ignorar este mensaje. Para cualquier consulta, escríbenos a {correo_contacto}.";
const PIE_REV = "Si ya realizaste el pago o consideras que se trata de un error, por favor escríbenos a {correo_contacto} y lo revisamos juntos.";
const FIRMA = "Saludos,\nEquipo {marca}";

export const DEFAULTS: Record<string, TextosPlantilla> = {
  cobro1_leadtion: {
    asunto: "Recordatorio de pago · {marca}", encabezado: "Recordatorio de pago",
    mensaje: "Te escribimos para informarte que no fue posible procesar el pago de {servicio} por {monto}. Para evitar cualquier interrupción en tu servicio de Leadtion, por favor actualiza tu método de pago en el siguiente enlace.",
    boton: "Actualizar método de pago", pie: PIE_COBRO, firma: FIRMA,
  },
  cobro1_trd: {
    asunto: "Recordatorio de pago · {marca}", encabezado: "Recordatorio de pago",
    mensaje: "Te escribimos para informarte que no fue posible procesar el pago de {servicio} por {monto}. Para evitar cualquier interrupción en tus servicios con TRD Agency —y la generación de intereses de mora por el pago pendiente—, por favor actualiza tu método de pago en el siguiente enlace.",
    boton: "Actualizar método de pago", pie: PIE_COBRO, firma: FIRMA,
  },
  cobro2_leadtion: {
    asunto: "Segundo recordatorio · pago pendiente · {marca}", encabezado: "Segundo recordatorio",
    mensaje: "Queremos recordarte que aún no hemos podido procesar el pago de {servicio} por {monto}. Para evitar la suspensión de tu servicio de Leadtion, te pedimos actualizar tu método de pago a la mayor brevedad.",
    boton: "Actualizar método de pago", pie: PIE_COBRO, firma: FIRMA,
  },
  cobro2_trd: {
    asunto: "Segundo recordatorio · pago pendiente · {marca}", encabezado: "Segundo recordatorio",
    mensaje: "Queremos recordarte que aún no hemos podido procesar el pago de {servicio} por {monto}. Para evitar la suspensión de tus servicios con TRD Agency, te pedimos actualizar tu método de pago a la mayor brevedad. Ten en cuenta que, de mantenerse el pago pendiente, se generarán intereses de mora que se sumarán al valor adeudado.",
    boton: "Actualizar método de pago", pie: PIE_COBRO, firma: FIRMA,
  },
  cobro3_leadtion: {
    asunto: "Último recordatorio · pago pendiente · {marca}", encabezado: "Último recordatorio",
    mensaje: "Este es el último recordatorio sobre el pago pendiente de {servicio} por {monto}. Si no se regulariza en los próximos días, se suspenderá el acceso a tu servicio de Leadtion y, de continuar sin pago, la cuenta podría desactivarse, con la consiguiente pérdida del proceso y de la información almacenada en ella. Queremos evitar que eso ocurra: puedes actualizar tu método de pago en el siguiente enlace. Si ya realizaste el pago o tienes algún inconveniente, por favor contáctanos.",
    boton: "Actualizar método de pago", pie: PIE_COBRO, firma: FIRMA,
  },
  cobro3_trd: {
    asunto: "Último recordatorio · pago pendiente · {marca}", encabezado: "Último recordatorio",
    mensaje: "Este es el último recordatorio sobre el pago pendiente de {servicio} por {monto}. Si no se regulariza en los próximos días, se suspenderá el acceso a tus servicios con TRD Agency y se aplicarán los intereses de mora correspondientes sobre el saldo pendiente. Para evitarlo, actualiza tu método de pago en el siguiente enlace. Si ya realizaste el pago o tienes algún inconveniente, por favor contáctanos.",
    boton: "Actualizar método de pago", pie: PIE_COBRO, firma: FIRMA,
  },
  revision_leadtion: {
    asunto: "Revisión de tu cuenta · pagos pendientes desde {desde} · {marca}", encabezado: "Revisión de pagos",
    mensaje: "Al revisar tu cuenta, notamos que los pagos de {servicio} presentan errores desde {desde} y no se han podido procesar, con un total pendiente de {monto}. Para poder mantener tu servicio de Leadtion y evitar inconvenientes con tu cuenta, necesitamos de tu intervención para regularizar los pagos pendientes.",
    boton: "Pagar ahora", pie: PIE_REV, firma: FIRMA,
  },
  revision_trd: {
    asunto: "Revisión de tu cuenta · pagos pendientes desde {desde} · {marca}", encabezado: "Revisión de pagos",
    mensaje: "Al revisar tu cuenta, notamos que los pagos de {servicio} presentan errores desde {desde} y no se han podido procesar, con un total pendiente de {monto}. Para poder mantener tus servicios con TRD Agency y evitar inconvenientes con tu cuenta, necesitamos de tu intervención para regularizar los pagos pendientes.",
    boton: "Pagar ahora", pie: PIE_REV, firma: FIRMA,
  },
};

export const CLAVES = Object.keys(DEFAULTS);

/** Variables usadas en un texto que NO existen (para avisar en el editor). */
export function variablesDesconocidas(texto: string, tipo: TipoPlantilla): string[] {
  const validas = new Set(VARIABLES.filter((x) => tipo === "revision" || !x.soloRevision).map((x) => x.v));
  return [...new Set(texto.match(/\{[^{}]*\}/g) ?? [])].filter((v) => !validas.has(v));
}

export interface DatosCorreo {
  nombre: string;
  marca: MarcaCobro;
  concepto: string;
  monto: number;
  moneda: string;
  hostedUrl: string | null;
  motivoTexto?: string | null;
  desde?: string;
  correoContacto: string;
  baseUrl: string;
}

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const fmtMonto = (n: number, moneda: string) =>
  new Intl.NumberFormat("es-CO", { style: "currency", currency: (moneda || "usd").toUpperCase(), maximumFractionDigits: 2 }).format(n);

/** Limpia la descripción cruda de Stripe: quita "1 × " y "(at $197.00 / month)". */
export const limpiarConcepto = (c: string) =>
  (c || "").replace(/^\s*\d+\s*[×x]\s*/i, "").replace(/\s*\(\s*at\s+\$?[\d.,]+\s*\/\s*\w+\s*\)\s*$/i, "").trim();

/** Sustituye variables. `html` = el resultado va en HTML (negritas, enlaces). */
function sustituir(texto: string, d: DatosCorreo, html: boolean): string {
  const primer = d.nombre.trim().split(/\s+/)[0] || d.nombre || "cliente";
  const servicio = limpiarConcepto(d.concepto) || "tu servicio";
  const monto = d.monto > 0 ? fmtMonto(d.monto, d.moneda) : "el valor pendiente";
  const vals: Record<string, [string, string]> = {
    "{nombre}": [primer, esc(primer)],
    "{servicio}": [servicio, `<b>${esc(servicio)}</b>`],
    "{monto}": [monto, `<b>${esc(monto)}</b>`],
    "{marca}": [NOMBRE_MARCA[d.marca], esc(NOMBRE_MARCA[d.marca])],
    "{desde}": [d.desde || "los últimos meses", `<b>${esc(d.desde || "los últimos meses")}</b>`],
    "{correo_contacto}": [d.correoContacto, `<a href="mailto:${esc(d.correoContacto)}" style="color:#2e2a6e">${esc(d.correoContacto)}</a>`],
  };
  const base = html ? esc(texto) : texto;
  return base.replace(/\{[a-z_]+\}/g, (m) => (vals[m] ? vals[m][html ? 1 : 0] : m));
}

const parrafos = (texto: string, d: DatosCorreo, estilo: string) =>
  texto.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean)
    .map((p) => `<p style="${estilo}">${sustituir(p, d, true).replace(/\n/g, "<br/>")}</p>`).join("");

/** Arma asunto + HTML del correo con los textos dados (editables) y el diseño fijo de la marca. */
export function renderCorreoCobro(t: TextosPlantilla, d: DatosCorreo): { subject: string; html: string } {
  const esLeadtion = d.marca === "leadtion";
  const logo = esLeadtion ? `${d.baseUrl}/brand/leadtion-logo-black.png` : `${d.baseUrl}/brand/trd/trd-logo-black.png`;
  const colorBtn = esLeadtion ? "#6d5ac0" : "#141320";
  const motivo = d.motivoTexto
    ? `<p style="font-size:14px;color:#586274;background:#f6f6f9;border-left:3px solid #d0d0dc;border-radius:6px;padding:10px 14px;margin:16px 0">Motivo informado: ${esc(d.motivoTexto)}.</p>`
    : "";
  const boton = d.hostedUrl
    ? `<div style="text-align:center;margin:24px 0">
         <a href="${esc(d.hostedUrl)}" style="display:inline-block;background:${colorBtn};color:#fff;text-decoration:none;font-weight:700;padding:14px 28px;border-radius:10px;font-size:15px">${sustituir(t.boton, d, true)}</a>
       </div>
       <p style="font-size:12px;color:#8a8a9a;text-align:center">Pago seguro gestionado por Stripe. No compartas este enlace.</p>`
    : `<p style="font-size:14px;color:#586274">Por favor responde este correo y con gusto te ayudamos a regularizar tu pago.</p>`;
  const html = `
  <div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;color:#141922">
    <img src="${logo}" alt="${NOMBRE_MARCA[d.marca]}" height="38" style="height:38px;margin-bottom:14px" />
    <p style="font-size:12px;letter-spacing:.4px;color:#9a9ab0;text-transform:uppercase;margin:0 0 10px">${sustituir(t.encabezado, d, true)}</p>
    <p style="font-size:15px;line-height:1.6">Hola ${esc(d.nombre.trim().split(/\s+/)[0] || "cliente")},</p>
    ${parrafos(t.mensaje, d, "font-size:15px;line-height:1.6")}
    ${motivo}
    ${boton}
    ${parrafos(t.pie, d, "font-size:13px;color:#586274;margin-top:16px")}
    <p style="font-size:14px;margin-top:16px">${sustituir(t.firma, d, true).replace(/\n/g, "<br/>").replace(/(Equipo [^<]+)$/, "<strong>$1</strong>")}</p>
  </div>`;
  return { subject: sustituir(t.asunto, d, false), html };
}

/** Datos de ejemplo para vista previa y correos de prueba. */
export const datosEjemplo = (marca: MarcaCobro, baseUrl: string, correoContacto: string): DatosCorreo => ({
  nombre: "Andrea",
  marca,
  concepto: marca === "trd" ? "Plan Marketing Ads + IA + CRM" : "Leadtion Soporte Estándar + Licencia",
  monto: marca === "trd" ? 1247 : 174,
  moneda: "usd",
  hostedUrl: "https://invoice.stripe.com/ejemplo",
  motivoTexto: "tu tarjeta no tiene fondos suficientes",
  desde: "octubre",
  correoContacto,
  baseUrl,
});
