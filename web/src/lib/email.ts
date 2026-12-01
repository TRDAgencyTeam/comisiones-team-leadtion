import "server-only";

/**
 * Envío de correo transaccional vía Resend (API REST, sin SDK).
 *
 * Config por variables de entorno (NUNCA en el código):
 *   RESEND_API_KEY  → la API key de Resend (https://resend.com/api-keys)
 *   RESEND_FROM     → remitente verificado, ej. "TRD Investment <pagos@tudominio.com>"
 *
 * Si faltan las variables, lanza un error claro para que el usuario configure el
 * proveedor (no revienta el resto de la app).
 */

export interface CorreoParams {
  to: string | string[];
  subject: string;
  html: string;
  replyTo?: string;
  bcc?: string | string[]; // copia oculta (el destinatario no la ve)
}

/** Correo al que responden los colaboradores (configurable por env). */
export const REPLY_TO = process.env.REPLY_TO_EMAIL || "contable@turincondigital.com";

/** Logo de la agencia para los correos. Se fija al asset de producción (verificado:
 *  200 image/png, PNG válido, sin redirección). NO se usa EMAIL_LOGO_URL porque estaba
 *  apuntando a una URL rota y hacía salir el logo cortado; para cambiarlo, edita esta
 *  constante con la URL http(s) de una imagen pública real. */
const LOGO_EMAIL = "https://leadtionteam.vercel.app/brand/trd/trd-logo-black.png";

/** Encabezado con el logo de la agencia para los correos. */
function encabezadoEmail(): string {
  return `<img src="${LOGO_EMAIL}" alt="TRD Investment" height="38" style="height:38px;margin-bottom:10px" />`;
}

export function emailConfigurado(): boolean {
  return !!process.env.RESEND_API_KEY && !!process.env.RESEND_FROM;
}

/** URL base de la app (para enlaces en correos, ej. el portal de firma). */
export const BASE_URL = process.env.NEXT_PUBLIC_APP_URL || "https://leadtionteam.vercel.app";

/** Correo de solicitud de firma de contrato que recibe el cliente. */
export function plantillaContratoFirma(d: { nombre: string; titulo: string; enlace: string; venceTexto: string }): { subject: string; html: string } {
  const subject = "Revisa y firma aquí · Contrato de servicio — TRD Agency / Leadtion";
  const html = `
  <div style="font-family:'Poppins',Arial,sans-serif;background:#f1f2f6;padding:26px">
    <div style="max-width:560px;margin:0 auto;background:#fff;border-radius:14px;overflow:hidden;box-shadow:0 4px 18px rgba(0,0,0,.08)">
      <div style="background:#141320;padding:26px 20px;text-align:center">
        <img src="${BASE_URL}/brand/trd/trd-logo-white.png" alt="TRD Agency" height="40" style="height:40px;vertical-align:middle;margin:0 14px" />
        <img src="${BASE_URL}/brand/leadtion-logo-white.png" alt="Leadtion" height="32" style="height:32px;vertical-align:middle;margin:0 14px" />
      </div>
      <div style="padding:28px 30px;color:#3a3a48;font-size:15px;line-height:1.6">
        <p>¡Hola, <b>${d.nombre}</b>! 👋</p>
        <p>Por favor firma la siguiente propuesta comercial, la cual fue conversada y revisada contigo, para darle comienzo a este magnífico proceso.</p>
        <div style="text-align:center;margin:24px 0">
          <a href="${d.enlace}" style="display:inline-block;background:#6d5ac0;color:#fff;text-decoration:none;font-weight:700;padding:14px 26px;border-radius:11px;font-size:16px">Revisar y firmar el contrato →</a>
        </div>
        <p style="font-size:13px;color:#8a8a9a;text-align:center">Este enlace es personal y ${d.venceTexto}.</p>
      </div>
      <div style="background:#f7f6fb;padding:16px 24px;font-size:12px;color:#9a9ab0;text-align:center;line-height:1.5">
        Firma digital con sello de tiempo y UUID.<br/>TRD Investment LLC · Sheridan, Wyoming (EE. UU.) · Si no esperabas este correo, ignóralo.
      </div>
    </div>
  </div>`;
  return { subject, html };
}

/** Marca con la que sale el correo de cobro (según el servicio del cliente). */
export type MarcaCobro = "leadtion" | "trd";

const usdCobro = (n: number, moneda: string) =>
  new Intl.NumberFormat("es-CO", { style: "currency", currency: (moneda || "usd").toUpperCase(), maximumFractionDigits: 2 }).format(n);

const LOGO_LEADTION = `${BASE_URL}/brand/leadtion-logo-black.png`;

/**
 * Correo de RECUPERACIÓN de cobro (dunning): la tarjeta del cliente falló. Siempre con
 * tono AMIGABLE (un recordatorio, no un cobro agresivo). Cambia según:
 *  - `marca`: Leadtion (membresías/soporte, el cliente conoce Leadtion) o TRD Agency
 *    (planes de marketing, el cliente conoce TRD) → logo + voz distintos.
 *  - `nivel` (1/2/3): 1 primer recordatorio · 2 segundo aviso (puede pausarse) · 3 último.
 *  - `motivoTexto`: motivo suave del rechazo (opcional), ej. "parece que tu tarjeta no
 *    tiene fondos".
 * El botón lleva al enlace SEGURO de Stripe (nunca pedimos datos de tarjeta por correo).
 */
export function plantillaCobroFallido(d: {
  nombre: string;
  marca: MarcaCobro;
  nivel: 1 | 2 | 3;
  conSoporte?: boolean;
  concepto: string;
  monto: number;
  moneda: string;
  hostedUrl: string | null;
  motivoTexto?: string | null;
}): { subject: string; html: string } {
  const primer = d.nombre.trim().split(/\s+/)[0] || d.nombre;
  const montoTxt = d.monto > 0 ? usdCobro(d.monto, d.moneda) : null;
  const esLeadtion = d.marca === "leadtion";
  const marcaNombre = esLeadtion ? "Leadtion" : "TRD Agency";
  const logo = esLeadtion ? LOGO_LEADTION : LOGO_EMAIL;
  // Cómo nos referimos a lo que el cliente tiene con nosotros, según la marca.
  const elServicio = esLeadtion ? "tu servicio de Leadtion" : "tus servicios con TRD Agency";
  // Limpia la descripción cruda de Stripe: quita "1 × " y "(at $197.00 / month)".
  const concepto = (d.concepto || "")
    .replace(/^\s*\d+\s*[×x]\s*/i, "")
    .replace(/\s*\(\s*at\s+\$?[\d.,]+\s*\/\s*\w+\s*\)\s*$/i, "")
    .trim();
  const refPago = [concepto || null, montoTxt ? `por ${montoTxt}` : null].filter(Boolean).join(" ");

  const nivelTxt: Record<1 | 2 | 3, { etiqueta: string; subject: string; mensaje: string }> = {
    1: {
      etiqueta: "Recordatorio de pago",
      subject: `Recordatorio de pago · ${marcaNombre}`,
      mensaje: esLeadtion
        ? `Te escribimos para informarte que no fue posible procesar el pago${refPago ? ` de <b>${refPago}</b>` : ""}. Para evitar cualquier interrupción en ${elServicio}, por favor actualiza tu método de pago en el siguiente enlace.`
        : `Te escribimos para informarte que no fue posible procesar el pago${refPago ? ` de <b>${refPago}</b>` : ""}. Para evitar cualquier interrupción en ${elServicio} —y la generación de intereses de mora por el pago pendiente—, por favor actualiza tu método de pago en el siguiente enlace.`,
    },
    2: {
      etiqueta: "Segundo recordatorio",
      subject: `Segundo recordatorio · pago pendiente · ${marcaNombre}`,
      mensaje: esLeadtion
        ? `Queremos recordarte que aún no hemos podido procesar el pago${refPago ? ` de <b>${refPago}</b>` : ""}. Para evitar la suspensión de ${elServicio}, te pedimos actualizar tu método de pago a la mayor brevedad.`
        : `Queremos recordarte que aún no hemos podido procesar el pago${refPago ? ` de <b>${refPago}</b>` : ""}. Para evitar la suspensión de ${elServicio}, te pedimos actualizar tu método de pago a la mayor brevedad. Ten en cuenta que, de mantenerse el pago pendiente, se generarán intereses de mora que se sumarán al valor adeudado.`,
    },
    3: {
      etiqueta: "Último recordatorio",
      subject: `Último recordatorio · pago pendiente · ${marcaNombre}`,
      mensaje: esLeadtion
        ? `Este es el último recordatorio sobre el pago pendiente${refPago ? ` de <b>${refPago}</b>` : ""}. Si no se regulariza en los próximos días, se suspenderá el acceso a ${elServicio} y, de continuar sin pago, la cuenta podría desactivarse, con la consiguiente pérdida del proceso y de la información almacenada en ella. Queremos evitar que eso ocurra: puedes actualizar tu método de pago en el siguiente enlace. Si ya realizaste el pago o tienes algún inconveniente, por favor contáctanos.`
        : `Este es el último recordatorio sobre el pago pendiente${refPago ? ` de <b>${refPago}</b>` : ""}. Si no se regulariza en los próximos días, se suspenderá el acceso a ${elServicio} y se aplicarán los intereses de mora correspondientes sobre el saldo pendiente. Para evitarlo, actualiza tu método de pago en el siguiente enlace. Si ya realizaste el pago o tienes algún inconveniente, por favor contáctanos.`,
    },
  };
  const nv = nivelTxt[d.nivel];
  const subject = nv.subject;

  const motivoLinea = d.motivoTexto
    ? `<p style="font-size:14px;color:#586274;background:#f6f6f9;border-left:3px solid #d0d0dc;border-radius:6px;padding:10px 14px;margin:16px 0">Motivo informado: ${d.motivoTexto}.</p>`
    : "";

  const colorBtn = esLeadtion ? "#6d5ac0" : "#141320";
  const boton = d.hostedUrl
    ? `<div style="text-align:center;margin:24px 0">
         <a href="${d.hostedUrl}" style="display:inline-block;background:${colorBtn};color:#fff;text-decoration:none;font-weight:700;padding:14px 28px;border-radius:10px;font-size:15px">Actualizar método de pago</a>
       </div>
       <p style="font-size:12px;color:#8a8a9a;text-align:center">Pago seguro gestionado por Stripe. No compartas este enlace.</p>`
    : `<p style="font-size:14px;color:#586274">Por favor responde este correo y con gusto te ayudamos a actualizar tu método de pago.</p>`;

  const html = `
  <div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;color:#141922">
    <img src="${logo}" alt="${marcaNombre}" height="38" style="height:38px;margin-bottom:14px" />
    <p style="font-size:12px;letter-spacing:.4px;color:#9a9ab0;text-transform:uppercase;margin:0 0 10px">${nv.etiqueta}</p>
    <p style="font-size:15px;line-height:1.6">Hola ${primer},</p>
    <p style="font-size:15px;line-height:1.6">${nv.mensaje}</p>
    ${motivoLinea}
    ${boton}
    <p style="font-size:13px;color:#586274;margin-top:16px">Si ya realizaste el pago, puedes ignorar este mensaje. Para cualquier consulta, escríbenos a <a href="mailto:${REPLY_TO}" style="color:#2e2a6e">${REPLY_TO}</a>.</p>
    <p style="font-size:14px;margin-top:16px">Saludos,<br/><strong>Equipo ${marcaNombre}</strong></p>
  </div>`;
  return { subject, html };
}

/**
 * Correo de REVISIÓN de pagos: distinto al recordatorio normal. Para clientes cuyos
 * pagos vienen fallando desde hace meses (p. ej. desde octubre). Informa de forma
 * profesional que se detectaron errores desde `desdeMes` y pide su intervención.
 */
export function plantillaRevisionPagos(d: {
  nombre: string;
  marca: MarcaCobro;
  concepto: string;
  monto: number;
  moneda: string;
  desdeMes: string;       // texto libre: "octubre", "octubre de 2025"…
  hostedUrl: string | null;
}): { subject: string; html: string } {
  const primer = d.nombre.trim().split(/\s+/)[0] || d.nombre;
  const montoTxt = d.monto > 0 ? usdCobro(d.monto, d.moneda) : null;
  const esLeadtion = d.marca === "leadtion";
  const marcaNombre = esLeadtion ? "Leadtion" : "TRD Agency";
  const logo = esLeadtion ? LOGO_LEADTION : LOGO_EMAIL;
  const elServicio = esLeadtion ? "tu servicio de Leadtion" : "tus servicios con TRD Agency";
  const concepto = (d.concepto || "")
    .replace(/^\s*\d+\s*[×x]\s*/i, "")
    .replace(/\s*\(\s*at\s+\$?[\d.,]+\s*\/\s*\w+\s*\)\s*$/i, "")
    .trim();
  const refPago = [concepto || null, montoTxt ? `(${montoTxt} mensual)` : null].filter(Boolean).join(" ");

  const subject = `Revisión de tu cuenta · pagos pendientes desde ${d.desdeMes} · ${marcaNombre}`;
  const colorBtn = esLeadtion ? "#6d5ac0" : "#141320";
  const boton = d.hostedUrl
    ? `<div style="text-align:center;margin:24px 0">
         <a href="${d.hostedUrl}" style="display:inline-block;background:${colorBtn};color:#fff;text-decoration:none;font-weight:700;padding:14px 28px;border-radius:10px;font-size:15px">Actualizar método de pago</a>
       </div>
       <p style="font-size:12px;color:#8a8a9a;text-align:center">Pago seguro gestionado por Stripe. No compartas este enlace.</p>`
    : `<p style="font-size:14px;color:#586274">Para regularizar tu cuenta, por favor responde a este correo o escríbenos a <a href="mailto:${REPLY_TO}" style="color:#2e2a6e">${REPLY_TO}</a> y te acompañamos en el proceso.</p>`;

  const html = `
  <div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;color:#141922">
    <img src="${logo}" alt="${marcaNombre}" height="38" style="height:38px;margin-bottom:14px" />
    <p style="font-size:12px;letter-spacing:.4px;color:#9a9ab0;text-transform:uppercase;margin:0 0 10px">Revisión de pagos</p>
    <p style="font-size:15px;line-height:1.6">Hola ${primer},</p>
    <p style="font-size:15px;line-height:1.6">Al revisar tu cuenta, notamos que los pagos${refPago ? ` de <b>${refPago}</b>` : ""} presentan errores desde <b>${d.desdeMes}</b> y no se han podido procesar. Para poder mantener ${elServicio} y evitar inconvenientes con tu cuenta, necesitamos de tu intervención para regularizar los pagos pendientes.</p>
    ${boton}
    <p style="font-size:13px;color:#586274;margin-top:16px">Si ya realizaste el pago o consideras que se trata de un error, por favor escríbenos a <a href="mailto:${REPLY_TO}" style="color:#2e2a6e">${REPLY_TO}</a> y lo revisamos juntos.</p>
    <p style="font-size:14px;margin-top:16px">Saludos,<br/><strong>Equipo ${marcaNombre}</strong></p>
  </div>`;
  return { subject, html };
}

export async function enviarEmail({ to, subject, html, replyTo, bcc }: CorreoParams): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.RESEND_FROM;
  if (!apiKey || !from) {
    throw new Error(
      "Correo no configurado: falta RESEND_API_KEY y/o RESEND_FROM en las variables de entorno.",
    );
  }

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ from, to, subject, html, ...(replyTo ? { reply_to: replyTo } : {}), ...(bcc ? { bcc } : {}) }),
  });

  if (!res.ok) {
    const detalle = await res.text().catch(() => "");
    throw new Error(`Resend respondió ${res.status}: ${detalle.slice(0, 300)}`);
  }
}

const cop = (n: number) =>
  new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 }).format(n);

/** Arma el asunto + HTML del correo de pago a un colaborador. */
export function plantillaCorreoPago(datos: {
  nombre: string;
  mesLabel: string;
  pagoFijo: number;
  adicional?: number;
  adicionalDescripcion?: string | null;
  comision?: number;
  totalCuentaCobro: number;
  reteIca: number;
  reteRenta: number;
  valorGirar: number;
}): { subject: string; html: string } {
  const {
    nombre, mesLabel, pagoFijo, adicional = 0, adicionalDescripcion, comision = 0,
    totalCuentaCobro, reteIca, reteRenta, valorGirar,
  } = datos;
  const primerNombre = nombre.trim().split(/\s+/)[0] || nombre;
  const subject = `Comprobante de pago de nómina — ${mesLabel}`;

  const fila = (lbl: string, val: string, fuerte = false) =>
    `<tr>
       <td style="padding:8px 0;color:#586274;font-size:14px">${lbl}</td>
       <td style="padding:8px 0;text-align:right;font-size:14px;${fuerte ? "font-weight:700" : ""}">${val}</td>
     </tr>`;

  const html = `
  <div style="font-family:Arial,Helvetica,sans-serif;max-width:540px;margin:0 auto;color:#141922">
    ${encabezadoEmail()}
    <p style="font-size:15px">Hola ${primerNombre}, adjuntamos el comprobante y el desglose del pago de tu nómina. Gracias por el trabajo que haces.</p>
    <table style="width:100%;border-collapse:collapse;border-top:1px solid #e2e7ee;border-bottom:1px solid #e2e7ee;margin:14px 0">
      ${fila("Pago fijo", cop(pagoFijo))}
      ${adicional ? fila(`Adicional${adicionalDescripcion ? ` (${adicionalDescripcion})` : ""}`, cop(adicional)) : ""}
      ${comision ? fila("Comisión", cop(comision)) : ""}
      ${fila("Total cuenta de cobro", cop(totalCuentaCobro))}
      ${fila("Retención de ICA", cop(reteIca))}
      ${fila("Retención de renta", cop(reteRenta))}
      ${fila("Valor girado", cop(valorGirar), true)}
    </table>
    <p style="font-size:13px;color:#586274">Si tienes alguna pregunta o inconsistencia, responde este correo a <a href="mailto:${REPLY_TO}" style="color:#2e2a6e">${REPLY_TO}</a>.</p>
    <p style="font-size:15px;margin-top:18px">Bendiciones y éxitos en este mes, un abrazo,<br/><strong>Equipo TRD</strong></p>
  </div>`;
  return { subject, html };
}

export interface FacturaRecordatorio {
  clienteNombre: string;
  servicios: string | null;
  facturado: number;
  entidad: string;      // "LLC" | "COL"
  fecha: string;        // YYYY-MM-DD
}

const usdF = (n: number) => new Intl.NumberFormat("es-CO", { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(n);
const montoFactura = (f: FacturaRecordatorio) => (f.entidad === "COL" ? cop(f.facturado) : usdF(f.facturado));
const fechaCorta = (iso: string) => { const [, m, d] = iso.split("-"); return `${d}/${m}`; };

/**
 * Correo de recordatorio de facturación: facturas que hay que hacer mañana, hoy, o
 * que ya se vencieron sin facturar. Se envía a diario (8 a.m. Colombia) a la persona
 * encargada y al host. Secciones vacías no se muestran.
 */
export function plantillaRecordatorioFacturas(secciones: {
  manana: FacturaRecordatorio[];
  hoy: FacturaRecordatorio[];
  vencidas: FacturaRecordatorio[];
  fechaHoy: string;
}): { subject: string; html: string } {
  const { manana, hoy, vencidas, fechaHoy } = secciones;
  const total = manana.length + hoy.length + vencidas.length;
  const subject = vencidas.length
    ? `⚠️ Facturación: ${vencidas.length} vencida(s) + ${hoy.length + manana.length} por hacer`
    : hoy.length
      ? `Facturación de HOY: ${hoy.length} factura(s) por hacer`
      : `Recordatorio: ${total} factura(s) de facturación`;

  const tabla = (items: FacturaRecordatorio[], color: string) => `
    <table style="width:100%;border-collapse:collapse;margin:6px 0 16px">
      <thead><tr>
        <th style="text-align:left;font-size:12px;color:#8a93a3;padding:6px 8px;border-bottom:1px solid #e2e7ee">Cliente</th>
        <th style="text-align:left;font-size:12px;color:#8a93a3;padding:6px 8px;border-bottom:1px solid #e2e7ee">Servicio</th>
        <th style="text-align:right;font-size:12px;color:#8a93a3;padding:6px 8px;border-bottom:1px solid #e2e7ee">Monto</th>
        <th style="text-align:right;font-size:12px;color:#8a93a3;padding:6px 8px;border-bottom:1px solid #e2e7ee">Fecha</th>
      </tr></thead>
      <tbody>
        ${items.map((f) => `
          <tr style="border-left:3px solid ${color}">
            <td style="font-size:14px;padding:8px;border-bottom:1px solid #eef1f5;font-weight:600">${f.clienteNombre}</td>
            <td style="font-size:13px;padding:8px;border-bottom:1px solid #eef1f5;color:#586274">${(f.servicios ?? "—") || "—"}</td>
            <td style="font-size:14px;padding:8px;border-bottom:1px solid #eef1f5;text-align:right;white-space:nowrap">${montoFactura(f)}</td>
            <td style="font-size:14px;padding:8px;border-bottom:1px solid #eef1f5;text-align:right;white-space:nowrap">${fechaCorta(f.fecha)}</td>
          </tr>`).join("")}
      </tbody>
    </table>`;

  const seccion = (titulo: string, desc: string, items: FacturaRecordatorio[], color: string) =>
    items.length === 0 ? "" : `
      <div style="margin-top:18px">
        <div style="font-weight:700;font-size:15px;color:${color}">${titulo} <span style="color:#8a93a3;font-weight:600">(${items.length})</span></div>
        <div style="font-size:13px;color:#586274;margin:2px 0 4px">${desc}</div>
        ${tabla(items, color)}
      </div>`;

  const html = `
  <div style="font-family:Arial,Helvetica,sans-serif;max-width:600px;margin:0 auto;color:#141922">
    ${encabezadoEmail()}
    <p style="font-size:15px">Hola, este es el recordatorio de <strong>facturación</strong> del día (${fechaCorta(fechaHoy)}). Estas son las facturas pendientes por hacer:</p>
    ${seccion("🔴 Vencidas — no se facturaron", "Ya pasó su fecha y siguen sin marcarse como facturadas. Por favor, realízalas cuanto antes.", vencidas, "#dc2626")}
    ${seccion("🟡 Para HOY", "Hay que facturarlas hoy.", hoy, "#b45309")}
    ${seccion("🔵 Para mañana", "Prepáralas; se facturan mañana.", manana, "#2f6fd6")}
    <p style="font-size:13px;color:#586274;margin-top:18px">Cuando la hagas, márcala como <strong>Facturado</strong> en la plataforma para que deje de recordártela. Dudas: responde a <a href="mailto:${REPLY_TO}" style="color:#2e2a6e">${REPLY_TO}</a>.</p>
    <p style="font-size:14px;margin-top:14px"><strong>Equipo TRD</strong></p>
  </div>`;
  return { subject, html };
}
