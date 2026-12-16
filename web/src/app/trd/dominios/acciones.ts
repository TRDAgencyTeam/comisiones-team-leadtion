"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { soloAdmin } from "@/lib/sesion";
import { flash } from "@/lib/flash";
import { consulta } from "@/lib/db";
import { asegurarEsquemaDominios } from "@/lib/dominios";

const limpiar = (v: FormDataEntryValue | null) => String(v ?? "").trim() || null;
const fecha = (v: FormDataEntryValue | null) => { const s = String(v ?? "").trim(); return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null; };
const cobrableDe = (v: FormDataEntryValue | null): boolean | null => {
  const s = String(v ?? "").trim();
  return s === "si" ? true : s === "no" ? false : null; // "" / "revisar" → null
};

/** Crea o actualiza un registro de dominio/hosting. */
export async function guardarDominio(formData: FormData) {
  await soloAdmin();
  await asegurarEsquemaDominios();
  const id = Number(formData.get("id")) || 0;
  const dominio = limpiar(formData.get("dominio"));
  const proveedor = String(formData.get("proveedor") ?? "").trim();
  if (!dominio || !["siteground", "hostinger", "lovable"].includes(proveedor)) { await flash("Dominio y proveedor son obligatorios"); return; }
  const vals = {
    dominio,
    proveedor,
    cuenta: limpiar(formData.get("cuenta")),
    tipo: String(formData.get("tipo") ?? "dominio").trim() === "hosting" ? "hosting" : "dominio",
    plan: limpiar(formData.get("plan")),
    fecha_renovacion: fecha(formData.get("fecha_renovacion")),
    autorenovacion: String(formData.get("autorenovacion") ?? "") === "on",
    cobrable: cobrableDe(formData.get("cobrable")),
    cliente_nombre: limpiar(formData.get("cliente_nombre")),
    estado: ["activo", "caducado", "pausado"].includes(String(formData.get("estado"))) ? String(formData.get("estado")) : "activo",
    nota: limpiar(formData.get("nota")),
  };

  if (id > 0) {
    await consulta(
      `update public.dominio_hosting set dominio=$2, proveedor=$3, cuenta=$4, tipo=$5, plan=$6,
              fecha_renovacion=$7, autorenovacion=$8, cobrable=$9, cliente_nombre=$10, estado=$11, nota=$12
        where id=$1`,
      [id, vals.dominio, vals.proveedor, vals.cuenta, vals.tipo, vals.plan, vals.fecha_renovacion,
       vals.autorenovacion, vals.cobrable, vals.cliente_nombre, vals.estado, vals.nota],
    );
  } else {
    await consulta(
      `insert into public.dominio_hosting (dominio, proveedor, cuenta, tipo, plan, fecha_renovacion, autorenovacion, cobrable, cliente_nombre, estado, nota)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       on conflict (lower(dominio), proveedor, coalesce(cuenta,'')) do update
         set tipo=excluded.tipo, plan=excluded.plan, fecha_renovacion=excluded.fecha_renovacion,
             autorenovacion=excluded.autorenovacion, cobrable=excluded.cobrable,
             cliente_nombre=excluded.cliente_nombre, estado=excluded.estado, nota=excluded.nota`,
      [vals.dominio, vals.proveedor, vals.cuenta, vals.tipo, vals.plan, vals.fecha_renovacion,
       vals.autorenovacion, vals.cobrable, vals.cliente_nombre, vals.estado, vals.nota],
    );
  }
  await flash("Guardado");
  revalidatePath("/trd/dominios");
  redirect("/trd/dominios");
}

export async function eliminarDominio(formData: FormData) {
  await soloAdmin();
  const id = Number(formData.get("id"));
  if (id > 0) await consulta(`delete from public.dominio_hosting where id=$1`, [id]);
  await flash("Eliminado");
  revalidatePath("/trd/dominios");
}

/**
 * Acción rápida de renovación (sin editar), desde el popup al pasar el cursor:
 *  - renovo       → renovó; adelanta la fecha de renovación +1 año (vuelve a avisar el próximo).
 *  - pago_agencia → renovó pero lo asume TRD; marca no-cobrable y adelanta +1 año.
 *  - no_renovo    → no renovó; queda en la lista pero sin aviso ni cobro futuro.
 *  - pendiente    → deshace (vuelve a pendiente, sin mover la fecha).
 */
export async function marcarRenovacion(formData: FormData) {
  await soloAdmin();
  await asegurarEsquemaDominios();
  const id = Number(formData.get("id"));
  const accion = String(formData.get("accion") ?? "");
  if (!id || !["renovo", "pago_agencia", "no_renovo", "pendiente"].includes(accion)) return;
  const valor = Number(String(formData.get("valor") ?? "").replace(/[^0-9.]/g, ""));
  const valorOk = Number.isFinite(valor) && valor > 0 ? valor : null;
  const moneda = String(formData.get("moneda") ?? "USD").toUpperCase() === "COP" ? "COP" : "USD";

  if (accion === "renovo") {
    // Renovó: lo cobra el cliente (resuelve "por revisar") y adelanta la fecha +1 año.
    await consulta(
      `update public.dominio_hosting
          set renovacion_estado='renovo', renovacion_gestionada_en=current_date, estado='activo', cobrable=true,
              fecha_renovacion = case when fecha_renovacion is not null then fecha_renovacion + interval '1 year' else fecha_renovacion end
        where id=$1`, [id]);
    await consulta(
      `insert into public.dominio_renovacion (dominio_id, resultado, valor, moneda, cobrable) values ($1,'renovo',$2,$3,true)`,
      [id, valorOk, moneda]);
  } else if (accion === "pago_agencia") {
    // Renovó pero lo asume TRD: no-cobrable y adelanta la fecha +1 año.
    await consulta(
      `update public.dominio_hosting
          set renovacion_estado='pago_agencia', renovacion_gestionada_en=current_date, estado='activo', cobrable=false,
              fecha_renovacion = case when fecha_renovacion is not null then fecha_renovacion + interval '1 year' else fecha_renovacion end
        where id=$1`, [id]);
    await consulta(
      `insert into public.dominio_renovacion (dominio_id, resultado, valor, moneda, cobrable) values ($1,'pago_agencia',$2,$3,false)`,
      [id, valorOk, moneda]);
  } else if (accion === "no_renovo") {
    await consulta(
      `update public.dominio_hosting
          set renovacion_estado='no_renovo', renovacion_gestionada_en=current_date
        where id=$1`, [id]);
    await consulta(
      `insert into public.dominio_renovacion (dominio_id, resultado, valor, moneda) values ($1,'no_renovo',null,$2)`,
      [id, moneda]);
  } else {
    await consulta(
      `update public.dominio_hosting set renovacion_estado='pendiente', renovacion_gestionada_en=null where id=$1`, [id]);
  }
  await flash("Actualizado");
  revalidatePath("/trd/dominios");
}

// ── Datos iniciales leídos de las cuentas (SiteGround, Hostinger, Lovable). Idempotente:
//    se puede volver a ejecutar sin duplicar (conflict por dominio+proveedor+cuenta). El
//    "cobrable" y el cliente quedan por revisar (null) salvo lo que Mauro ya confirmó.
//    SiteGround muestra "sitio creado" (no renovación): esa fecha va en la nota, no en
//    fecha_renovacion (Mauro la completa con la de facturación de SiteGround).
interface SeedRow { d: string; prov: string; cta: string | null; tipo: string; plan?: string; ren?: string; auto?: boolean; cobra?: boolean | null; estado?: string; nota?: string; }

const SG_V1 = "cuentas.trd@gmail.com";
const SG_V2 = "dominios.trd@gmail.com";
const HOST_MOV = "movalle@turincondigital.com";
const HOST_MAU = "cuentas.mauricio@hotmail.com";
const HOST_DOM = "dominios.trd@gmail.com";

const SEED: SeedRow[] = [
  // SiteGround — TRD CLOUD V1 (cuentas.trd). "sitio creado" → nota.
  { d: "productsdigital.com.co", prov: "siteground", cta: SG_V1, tipo: "hosting", plan: "TRD CLOUD V1", nota: "Sitio creado 2024-01-24" },
  { d: "multiculturalmanagement.net", prov: "siteground", cta: SG_V1, tipo: "hosting", plan: "TRD CLOUD V1", nota: "Sitio creado 2023-12-21" },
  { d: "elements.coffee", prov: "siteground", cta: SG_V1, tipo: "hosting", plan: "TRD CLOUD V1", nota: "Sitio creado 2023-07-06" },
  { d: "trdagency.me", prov: "siteground", cta: SG_V1, tipo: "hosting", plan: "TRD CLOUD V1", cobra: false, nota: "Agencia · Sitio creado 2023-07-04" },
  { d: "samuraif.com", prov: "siteground", cta: SG_V1, tipo: "hosting", plan: "TRD CLOUD V1", nota: "Sitio creado 2023-06-27" },
  { d: "funmananamejor.org", prov: "siteground", cta: SG_V1, tipo: "hosting", plan: "TRD CLOUD V1", nota: "Sitio creado 2023-06-27" },
  { d: "lordandladybridal.co", prov: "siteground", cta: SG_V1, tipo: "hosting", plan: "TRD CLOUD V1", nota: "Sitio creado 2023-06-19" },
  { d: "turincondigital.com", prov: "siteground", cta: SG_V1, tipo: "hosting", plan: "TRD CLOUD V1", cobra: false, nota: "Agencia · Sitio creado 2023-06-16" },
  // SiteGround — TRD Cloud v2 (dominios.trd).
  { d: "palmbayspine.com", prov: "siteground", cta: SG_V2, tipo: "hosting", plan: "TRD Cloud v2", nota: "Sitio creado 2025-12-18" },
  { d: "leadtion.io", prov: "siteground", cta: SG_V2, tipo: "hosting", plan: "TRD Cloud v2", cobra: false, nota: "Agencia · Sitio creado 2025-08-07" },
  { d: "alternatorsandstarters.com", prov: "siteground", cta: SG_V2, tipo: "hosting", plan: "TRD Cloud v2", nota: "Sitio creado 2025-04-25" },
  { d: "lordbydavidcarvajal.com", prov: "siteground", cta: SG_V2, tipo: "hosting", plan: "TRD Cloud v2", nota: "Sitio creado 2025-03-25" },
  { d: "eliteagentskool.com", prov: "siteground", cta: SG_V2, tipo: "hosting", plan: "TRD Cloud v2", nota: "Sitio creado 2025-03-07" },
  { d: "strongstonecr.com", prov: "siteground", cta: SG_V2, tipo: "hosting", plan: "TRD Cloud v2", nota: "Sitio creado 2025-02-26" },
  { d: "fibraresin.com", prov: "siteground", cta: SG_V2, tipo: "hosting", plan: "TRD Cloud v2", nota: "Sitio creado 2025-01-17" },
  { d: "toribiolaw.com", prov: "siteground", cta: SG_V2, tipo: "hosting", plan: "TRD Cloud v2", nota: "Sitio creado 2024-10-23" },
  { d: "linacohenrealtor.com", prov: "siteground", cta: SG_V2, tipo: "hosting", plan: "TRD Cloud v2", nota: "Sitio creado 2024-06-13" },
  { d: "mauriciototalhealth.com", prov: "siteground", cta: SG_V2, tipo: "hosting", plan: "TRD Cloud v2", nota: "Sitio creado 2024-06-12" },
  { d: "dianayepes.com", prov: "siteground", cta: SG_V2, tipo: "hosting", plan: "TRD Cloud v2", nota: "Sitio creado 2024-05-02" },
  { d: "mythicalhotel.com", prov: "siteground", cta: SG_V2, tipo: "hosting", plan: "TRD Cloud v2", nota: "Sitio creado 2024-02-12" },
  // Hostinger — dominios (fecha de caducidad = renovación).
  { d: "soymaurovalle.com", prov: "hostinger", cta: HOST_MOV, tipo: "dominio", ren: "2029-10-09", auto: true, cobra: false, nota: "Agencia" },
  { d: "trdagency.me", prov: "hostinger", cta: HOST_MOV, tipo: "dominio", ren: "2027-11-25", auto: true, cobra: false, nota: "Agencia" },
  { d: "dianayepes.com", prov: "hostinger", cta: HOST_MAU, tipo: "dominio", ren: "2027-05-02", auto: true },
  { d: "mythicalhotel.com", prov: "hostinger", cta: HOST_MAU, tipo: "dominio", ren: "2027-02-12", auto: true },
  { d: "fibraresin.com", prov: "hostinger", cta: HOST_MAU, tipo: "dominio", ren: "2027-01-19", auto: true },
  { d: "funmananamejor.org", prov: "hostinger", cta: HOST_MAU, tipo: "dominio", ren: "2027-05-10", auto: true },
  { d: "lordandladybridal.co", prov: "hostinger", cta: HOST_MAU, tipo: "dominio", ren: "2027-02-27", auto: true },
  { d: "turincondigital.com", prov: "hostinger", cta: HOST_MAU, tipo: "dominio", ren: "2027-08-12", auto: true, cobra: false, nota: "Agencia" },
  { d: "karenmillaninvestment.com", prov: "hostinger", cta: HOST_DOM, tipo: "dominio", ren: "2026-10-23", auto: false, estado: "caducado", nota: "Caducado" },
  { d: "marioapineda.com", prov: "hostinger", cta: HOST_DOM, tipo: "dominio", ren: "2026-12-18", auto: false },
  { d: "ticketinaminutellc.com", prov: "hostinger", cta: HOST_DOM, tipo: "dominio", ren: "2026-12-18", auto: false },
  { d: "trdstaff.com", prov: "hostinger", cta: HOST_DOM, tipo: "dominio", ren: "2027-01-07", auto: false, cobra: false, nota: "Agencia" },
  { d: "gonzalomoralesinvestment.com", prov: "hostinger", cta: HOST_DOM, tipo: "dominio", ren: "2027-01-14", auto: true },
  { d: "leadtion.io", prov: "hostinger", cta: HOST_DOM, tipo: "dominio", ren: "2027-08-07", auto: true, cobra: false, nota: "Agencia" },
  { d: "lordbydavidcarvajal.com", prov: "hostinger", cta: HOST_DOM, tipo: "dominio", ren: "2027-03-14", auto: true },
  { d: "eliteagentskool.com", prov: "hostinger", cta: HOST_DOM, tipo: "dominio", ren: "2027-03-07", auto: true },
  { d: "strongstonecr.com", prov: "hostinger", cta: HOST_DOM, tipo: "dominio", auto: true, nota: "Fecha de caducidad por confirmar" },
  // Lovable — solo cflspineandjoint por ahora (hosting; ya cobrado 2026, renovar 2027).
  { d: "cflspineandjoint.com", prov: "lovable", cta: "Lovable", tipo: "hosting", ren: "2027-12-11", cobra: true, nota: "Registrado 2026-12-11; ya cobrado 2026; renovar 2027" },
];

export async function importarDatosIniciales() {
  await soloAdmin();
  await asegurarEsquemaDominios();
  let n = 0;
  for (const s of SEED) {
    await consulta(
      `insert into public.dominio_hosting (dominio, proveedor, cuenta, tipo, plan, fecha_renovacion, autorenovacion, cobrable, estado, nota)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       on conflict (lower(dominio), proveedor, coalesce(cuenta,'')) do nothing`,
      [s.d, s.prov, s.cta, s.tipo, s.plan ?? null, s.ren ?? null, s.auto ?? false,
       s.cobra === undefined ? null : s.cobra, s.estado ?? "activo", s.nota ?? null],
    );
    n++;
  }
  await flash(`Importados/verificados ${n} registros`);
  revalidatePath("/trd/dominios");
}
