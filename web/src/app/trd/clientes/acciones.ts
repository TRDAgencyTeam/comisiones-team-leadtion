"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { consulta } from "@/lib/db";
import { soloAdmin } from "@/lib/sesion";
import { primerDiaMes, asegurarItemDetalle } from "@/lib/facturacion";
import { tasaUsdCop } from "@/lib/fx";
import { asegurarIngresoMedio } from "@/lib/egresos";
import { calcLLC, MEDIOS } from "@/lib/facturacion-calc";
import { crearClienteCompleto, recomputarPagosDeCliente, type NuevoClienteInput } from "@/app/membresias/acciones";
import { registrarComisionComercial, COMERCIAL_DESDE } from "@/lib/comercial";
import { calcularMora } from "@/lib/mora";
import { hoyISO, mesHoyISO } from "@/lib/fecha";
import { flash } from "@/lib/flash";
import { parseMonto } from "@/lib/numero";

// Montos en formato colombiano ("1.234,56", "623.000", "12,71"): ver lib/numero.ts.
const n = (v: FormDataEntryValue | null): number => parseMonto(v);
const txt = (v: FormDataEntryValue | null): string | null => {
  const s = String(v ?? "").trim();
  return s === "" ? null : s;
};
/** Suma `d` meses a un "YYYY-MM" (o "YYYY-MM-..") y devuelve "YYYY-MM". */
const sumarMesISO = (mes: string, d: number): string => {
  const [a, m] = mes.slice(0, 7).split("-").map(Number);
  const x = new Date(a!, (m! - 1) + d, 1);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}`;
};

function parse(formData: FormData) {
  const entidad = String(formData.get("entidad") ?? "LLC") === "COL" ? "COL" : "LLC";
  const clienteId = formData.get("clienteId") ? Number(formData.get("clienteId")) : null;
  const clienteNombre = String(formData.get("clienteNombre") ?? "").trim();
  const mrrRaw = txt(formData.get("mrr"));
  const mrr = mrrRaw ? Math.round(Number(mrrRaw)) : null;
  const reserva = String(formData.get("reserva")) === "1";
  const servicios = txt(formData.get("servicios"));
  const precioDesglose = txt(formData.get("precioDesglose"));
  const facturado = n(formData.get("facturado"));
  const medio = txt(formData.get("medio"));
  const fechaFactura = txt(formData.get("fechaFactura"));
  const fechaPago = txt(formData.get("fechaPago"));
  const ivaRaw = txt(formData.get("ivaPct"));
  const ivaPct = ivaRaw != null ? Number(ivaRaw.replace(/[^\d.]/g, "")) : entidad === "COL" ? 19 : 0;
  const estado = String(formData.get("estado") ?? "por_facturar");
  const recurrente = String(formData.get("recurrente")) === "1";
  return { entidad, clienteId, clienteNombre, mrr, reserva, recurrente, servicios, precioDesglose, facturado, medio, fechaFactura, fechaPago, ivaPct, estado };
}

const MES_LARGO = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];

/**
 * Sincroniza el egreso de TERCERIZACIÓN de una factura (único caso: grabación de
 * contenido, con proveedor en EE.UU.). Es DINÁMICA y va ligada a la factura
 * (`factura_origen_id`):
 *  - Borra el egreso anterior de esa factura y lo recrea desde sus servicios.
 *  - Si la factura está ANULADA no crea nada (queda sin egreso).
 *  - Un servicio es tercerizado si tiene `costo_persona` > 0 (ej. grabación Miami
 *    $100/h, Orlando $85/h). El costo depende de la ciudad = servicio distinto.
 *  - Horas = valor cobrado al cliente ÷ precio por hora (mínimo `min_meses` horas,
 *    grabación = 3). Egreso = horas × costo_persona.
 *  - Toma los servicios de las LÍNEAS de la factura (factura_item) si las hay; si no,
 *    del servicio principal. Así cubre "servicio adicional dentro de una factura".
 * Egreso: "{Servicio} / {cliente} {Mes} {Año}", marca TRD, medio Bank of America,
 * fecha = la de la factura, afecta la utilidad. Al borrar la factura, el FK en cascada
 * borra el egreso solo.
 */
async function sincronizarTercerizacionFactura(facturaId: number | null) {
  if (!facturaId) return;
  await consulta(`delete from public.egreso_mensual where factura_origen_id = $1`, [facturaId]);
  const fr = await consulta(
    `select to_char(mes,'YYYY-MM-01') mes, cliente_nombre, entidad, estado, servicio_clave,
            coalesce(facturado,0)::float facturado, tasa, to_char(fecha_factura,'YYYY-MM-DD') ff
       from public.factura_mensual where id = $1`, [facturaId]);
  const f = fr[0] as Record<string, unknown> | undefined;
  if (!f || f.estado === "anulado") return; // anulada → sin egreso
  const mes = String(f.mes);
  const cliente = String(f.cliente_nombre ?? "—");
  const esCol = String(f.entidad) === "COL";
  const tasa = f.tasa != null ? Number(f.tasa) : 0;
  const items = await consulta(
    `select servicio_clave, coalesce(monto,0)::float monto from public.factura_item
      where factura_id = $1 and servicio_clave is not null`, [facturaId]);
  const lineas = items.length > 0
    ? (items as Record<string, unknown>[]).map((it) => ({ clave: String(it.servicio_clave), monto: Number(it.monto) }))
    : (f.servicio_clave ? [{ clave: String(f.servicio_clave), monto: Number(f.facturado) }] : []);
  const [y, m] = mes.split("-").map(Number);
  const fecha = /^\d{4}-\d{2}-\d{2}$/.test(String(f.ff ?? "")) ? String(f.ff) : hoyISO();
  for (const l of lineas) {
    const sc = await consulta(
      `select nombre, coalesce(costo_persona,0)::float costo, coalesce(precio_persona,0)::float precio,
              coalesce(min_meses,1) mm from public.servicio_catalogo where clave = $1`, [l.clave]);
    const s = sc[0] as Record<string, unknown> | undefined;
    const costo = Number(s?.costo ?? 0);
    if (costo <= 0) continue; // no tercerizado
    const precio = Number(s?.precio ?? 0);
    const montoUsd = esCol && tasa > 0 ? l.monto / tasa : l.monto;
    const minH = Math.max(1, Number(s?.mm ?? 1));
    const horas = precio > 0 ? Math.max(minH, Math.round(montoUsd / precio)) : minH;
    const total = Math.round(costo * horas * 100) / 100;
    if (total <= 0) continue;
    const base = String(s?.nombre ?? "Servicio").replace(/\s*\([^)]*\)\s*$/, "").trim();
    const concepto = `${base} / ${cliente} ${MES_LARGO[(m ?? 1) - 1]} ${y}`;
    await consulta(
      `insert into public.egreso_mensual (mes, concepto, marca, fecha, valor_usd, medio_pago, afecta_utilidad, categoria, factura_origen_id)
       values ($1,$2,'TRD',$3,$4,'Bank of America',true,'variable',$5)`,
      [mes, concepto, fecha, total, facturaId],
    );
  }
}

const SERVICIOS_LEADTION = ["agente_ai", "reactivacion", "level_up"];

/** Si el servicio facturado es de Leadtion (Agente IA / Reactivación / Level Up) y
 *  el cliente es del maestro, registra el servicio en Membresías (cliente_servicios)
 *  para que corra su flujo de cobros y aparezca en el módulo, y MARCA al cliente como
 *  miembro Leadtion reflejando el plan en su hoja de vida (es_leadtion, plan_tipo,
 *  tipo_cliente). Idempotente por (cliente, tipo, mes). */
async function registrarServicioLeadtion(clienteId: number | null, servicioClave: string | null, mes: string, monto: number, cuotasN: number = 1, cuotasValoresCsv: string | null = null) {
  if (!clienteId || !servicioClave || !SERVICIOS_LEADTION.includes(servicioClave)) return;
  const mesIni = `${mes.slice(0, 7)}-01`;
  const dup = await consulta(
    `select 1 from public.cliente_servicios where cliente_id=$1 and tipo_servicio=$2 and mes_inicio=$3 limit 1`,
    [clienteId, servicioClave, mesIni],
  );
  // Comprar un servicio Leadtion vuelve miembro al cliente y refleja el plan en su
  // ficha (sin quitarle el flag de agencia si ya lo era: la agencia manda su $0).
  await consulta(
    `update public.clientes
        set es_leadtion = true, plan_tipo = $2,
            tipo_cliente = case when coalesce(es_agencia,false) then tipo_cliente else 'servicio' end,
            estado_actualizado_en = now()
      where id = $1`,
    [clienteId, servicioClave],
  );
  if (!dup.length) {
    await consulta(
      `insert into public.cliente_servicios (cliente_id, tipo_servicio, mes_inicio, fecha_compra, precio_mes1, cuotas_n, cuotas_valores)
       values ($1,$2,$3,$3,$4,$5,$6)`,
      [clienteId, servicioClave, mesIni, monto > 0 ? monto : null, Math.max(1, Math.floor(cuotasN || 1)), cuotasValoresCsv],
    );
  }
  await recomputarPagosDeCliente(clienteId);
  revalidatePath(`/membresias/${clienteId}`);
  revalidatePath("/membresias/clientes");
  revalidatePath("/membresias/dashboard");
  revalidatePath("/trd/clientes");
}

/** Un plan de marketing con Leadtion incluida (catálogo `incluye_leadtion`) también
 *  vuelve miembro Leadtion al cliente, pero con la licencia INCLUIDA ($0, la paga el
 *  marketing). Social media / SEO / hosting / etc. NO aplican. */
async function marcarMiembroPorMarketing(clienteId: number | null, servicioClave: string | null) {
  if (!clienteId || !servicioClave || SERVICIOS_LEADTION.includes(servicioClave)) return;
  const cat = await consulta(`select coalesce(incluye_leadtion,false) il from public.servicio_catalogo where clave=$1`, [servicioClave]);
  if (!cat.length || !Boolean((cat[0] as Record<string, unknown>).il)) return;
  await consulta(
    `update public.clientes
        set es_leadtion = true, es_agencia = true, incluye_crm_en_marketing = true,
            valor_licencia_general = 0, soporte_valor = 0,
            agencia_desde = coalesce(agencia_desde, current_date), estado_actualizado_en = now()
      where id = $1`,
    [clienteId],
  );
  revalidatePath(`/membresias/${clienteId}`);
  revalidatePath("/membresias/clientes");
  revalidatePath("/membresias/dashboard");
}

export async function crearFactura(formData: FormData) {
  await soloAdmin();
  const mes = primerDiaMes(String(formData.get("mes") ?? ""));
  const d = parse(formData);
  const back = `/trd/clientes/facturacion?mes=${mes.slice(0, 7)}`;
  if (!d.clienteNombre) redirect(`/trd/clientes/nuevo?mes=${mes.slice(0, 7)}&error=` + encodeURIComponent("El nombre del cliente es obligatorio."));
  const servicioClave = txt(formData.get("servicioClave"));
  const tasaVal = d.entidad === "COL" ? (await tasaUsdCop()).cop : null;
  const fRows = await consulta(
    `insert into public.factura_mensual
       (mes, entidad, cliente_id, cliente_nombre, mrr, reserva, recurrente, servicios, precio_desglose,
        facturado, medio, fecha_factura, fecha_pago, iva_pct, estado, servicio_clave, tasa, mes_contrato)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) returning id`,
    [mes, d.entidad, d.clienteId, d.clienteNombre, d.mrr, d.reserva, d.recurrente, d.servicios, d.precioDesglose,
     d.facturado, d.medio, d.fechaFactura, d.fechaPago, d.ivaPct, d.estado, servicioClave, tasaVal, d.recurrente ? 1 : null],
  );
  await sincronizarTercerizacionFactura(fRows[0]?.id != null ? Number(fRows[0]!.id) : null);
  // Si es un servicio Leadtion de un cliente del maestro, sincroniza Membresías.
  await registrarServicioLeadtion(d.clienteId, servicioClave, mes, d.facturado);
  // Si es un plan de marketing con Leadtion incluida, lo vuelve miembro (licencia $0).
  await marcarMiembroPorMarketing(d.clienteId, servicioClave);
  await flash("¡Buen trabajo!", "caja");
  revalidatePath("/trd/clientes");
  revalidatePath("/trd/clientes/facturacion");
  redirect(back);
}

export async function editarFactura(formData: FormData) {
  await soloAdmin();
  const id = Number(formData.get("id"));
  const d = parse(formData);
  await consulta(
    `update public.factura_mensual
        set entidad=$2, cliente_id=$3, cliente_nombre=$4, mrr=$5, reserva=$6, recurrente=$7, servicios=$8,
            precio_desglose=$9, facturado=$10, medio=$11, fecha_factura=$12, fecha_pago=$13,
            iva_pct=$14, estado=$15, actualizado_en=now()
      where id=$1`,
    [id, d.entidad, d.clienteId, d.clienteNombre, d.mrr, d.reserva, d.recurrente, d.servicios, d.precioDesglose,
     d.facturado, d.medio, d.fechaFactura, d.fechaPago, d.ivaPct, d.estado],
  );
  await sincronizarTercerizacionFactura(id);
  await flash("Actualizado");
  revalidatePath("/trd/clientes");
  revalidatePath("/trd/clientes/facturacion");
  redirect(`/trd/clientes/${id}`);
}

/**
 * 2º PASO — Nuevo cliente EN CASCADA desde el CATÁLOGO de servicios: crea el
 * cliente completo (→ Membresías, Afiliados, CS) y su primera factura del mes.
 * La recurrencia, referido, reserva y CS se derivan del servicio elegido.
 */
export async function crearClienteCascada(formData: FormData) {
  await soloAdmin();
  const mes = primerDiaMes(String(formData.get("mes") ?? ""));
  const nombre = String(formData.get("nombre") ?? "").trim();
  const eligioExistente = !!(Number(formData.get("clienteExistenteId")) || 0);
  const back = `/trd/clientes/facturacion?mes=${mes.slice(0, 7)}`;
  if (!nombre && !eligioExistente) redirect(`${back}&error=` + encodeURIComponent("El nombre es obligatorio."));

  const entidad = String(formData.get("entidad") ?? "LLC") === "COL" ? "COL" : "LLC";
  const servicioClave = String(formData.get("servicioClave") ?? "").trim();
  const fechaActivacion = String(formData.get("fechaActivacion") ?? "").trim() || `${mes.slice(0, 7)}-01`;
  const asignados = formData.getAll("asignados").map((v) => Number(v)).filter(Boolean);
  const comercialIds = formData.getAll("comercialIds").map((v) => Number(v)).filter(Boolean);
  const afiliadoRef = String(formData.get("afiliadoRef") ?? "").trim() || null;
  const medio = txt(formData.get("medio")) ?? (entidad === "COL" ? "bancolombia" : "stripe");
  const estado = String(formData.get("estado") ?? "por_facturar");
  const pagoUnico = String(formData.get("pagoUnico")) === "1";
  const vigenciaMeses = Math.min(Math.max(Number(formData.get("vigenciaMeses")) || 0, 0), 24);

  const cuotasN = Math.min(Math.max(Number(formData.get("cuotas")) || 1, 1), 12);
  const precios = Array.from({ length: Math.max(4, cuotasN) }, (_, i) => n(formData.get(`precioMes${i + 1}`)));

  // Deriva reglas del catálogo (no confiamos en flags del cliente).
  const cat = await consulta(
    `select nombre, categoria, recurrente, aplica_reserva, incluye_leadtion,
            coalesce(comisiona_comercial,true) comisiona_comercial
       from public.servicio_catalogo where clave = $1`,
    [servicioClave],
  );
  const c = cat[0] as Record<string, unknown> | undefined;
  const categoria = String(c?.categoria ?? "agencia");
  const incluyeLeadtion = Boolean(c?.incluye_leadtion);
  const comisionaComercial = c?.comisiona_comercial !== false; // excluidos: hosting, dominio, grabación, camp 90/10
  // "Agencia" (Leadtion incluida) SOLO si el servicio realmente lleva Leadtion
  // (ej. Plan Marketing Ads+IA+CRM). Social media/SEO/Canva → NO es cuenta Leadtion.
  const esAgencia = categoria === "agencia" && incluyeLeadtion;
  const recurrente = Boolean(c?.recurrente);
  // Pago único: un plan recurrente vendido en UN solo pago. La factura NO es
  // recurrente (no se autogenera cada mes); el cliente cuenta como usuario Leadtion
  // pero sin cobro mensual, y se guarda su ventana de servicio para la renovación.
  const esPagoUnico = pagoUnico && recurrente && vigenciaMeses > 0;
  const facturaRecurrente = recurrente && !esPagoUnico;
  const nombreServicio = String(c?.nombre ?? servicioClave);
  const reserva = Boolean(c?.aplica_reserva) && String(formData.get("reserva")) === "1";
  const planLeadtion = ["agente_ai", "reactivacion", "level_up"].includes(servicioClave) ? servicioClave : null;

  // Cuotas: pago único dividido en N meses. Aplica a cualquier pago único (incluida
  // Reactivación, que puede venderse en cuotas distintas, ej. $1300 = 500+400+400),
  // excepto por-persona. Agente IA / Level Up / Reactivación conservan su membresía.
  const personas = Number(formData.get("personas") ?? 0);
  const materializarCuotas = cuotasN > 1 && !recurrente && personas <= 0;
  const totalVenta = precios.slice(0, cuotasN).reduce((s, p) => s + (p || 0), 0);
  // El "precio mes 1" del servicio en Membresías = el pago REAL del primer mes (la 1ª
  // cuota si hay cuotas), NO el total. El calendario de Membresías reparte cada cuota
  // en su mes (igual que Facturación): cuotas_n + cuotas_valores (valores exactos). El
  // TOTAL se usa aparte para la comisión (afiliados/comercial), no como cobro del mes 1.
  const cuotasNServicio = materializarCuotas ? cuotasN : 1;
  const precioMes1Servicio = precios[0] || 0;
  const cuotasValoresCsv = materializarCuotas ? precios.slice(0, cuotasN).map((p) => Math.round(p || 0)).join(",") : null;
  const precioTotalServicio = materializarCuotas ? totalVenta : (precios[0] || 0);

  // ¿Reutilizar un cliente que ya existe? (evita duplicados como el caso Liliana).
  // 1) si el usuario eligió uno del buscador; 2) si el nombre normalizado coincide.
  let existenteId = Number(formData.get("clienteExistenteId")) || null;
  if (!existenteId) {
    const m = await consulta(
      `select id from public.clientes where lower(trim(nombre)) = lower(trim($1)) and estado_actual <> 'cancelado' order by id limit 1`,
      [nombre],
    );
    if (m.length) existenteId = Number(m[0]!.id);
  }

  // La comisión comercial SOLO aplica a clientes NUEVOS (no reutilizados/existentes).
  const esClienteNuevo = !existenteId;

  let clienteId: number;
  let nombreFactura = nombre;
  if (existenteId) {
    clienteId = existenteId;
    const row = await consulta(`select nombre from public.clientes where id = $1`, [clienteId]);
    if (row.length) nombreFactura = String(row[0]!.nombre); // usa el nombre ya guardado
    if (esAgencia) {
      // Agencia incluye la licencia/soporte de Leadtion → se ponen en $0 (no doble cobro).
      await consulta(
        `update public.clientes set es_agencia = true, incluye_crm_en_marketing = true,
            valor_licencia_general = 0, soporte_valor = 0,
            agencia_desde = coalesce(agencia_desde, $2), estado_actualizado_en = now() where id = $1`,
        [clienteId, fechaActivacion],
      );
    }
    // Marca Leadtion si el servicio lo lleva (nunca lo quita a un miembro existente).
    if (incluyeLeadtion) await consulta(`update public.clientes set es_leadtion = true where id = $1`, [clienteId]);
    // Si el servicio elegido es un servicio Leadtion (Agente IA / Reactivación / Level Up),
    // regístralo en Membresías para que corra su flujo de cobros y refleje el plan.
    if (planLeadtion) await registrarServicioLeadtion(clienteId, planLeadtion, mes, precioMes1Servicio, cuotasNServicio, cuotasValoresCsv);
    for (const colId of asignados) {
      await consulta(`insert into public.cliente_colaboradores (cliente_id, colaborador_id) values ($1,$2) on conflict do nothing`, [clienteId, colId]);
    }
    revalidatePath("/membresias/clientes");
    revalidatePath("/cs");
  } else {
    const datos: NuevoClienteInput = {
      nombre, fechaActivacion,
      tipoCliente: planLeadtion ? "servicio" : esAgencia ? "agencia" : "estandar",
      esAgencia, planTipo: planLeadtion,
      soporteValor: null, apiEstado: "ninguna", apiValor: null, bono: null,
      precioMes1: precioMes1Servicio || null,
      cuotasN: cuotasNServicio, cuotasValoresCsv, precioTotalServicio,
      reserva, fechaInicioReal: null,
      // Solo un miembro Leadtion real (licencia propia, no agencia) lleva los $69.
      // Servicios GHL / no-Leadtion NO tienen licencia.
      valorLicencia: !esAgencia && (incluyeLeadtion || !!planLeadtion) ? 69 : 0,
      asignados, afiliadoRef, origen: "Madre / Clientes",
      // Miembro Leadtion si el plan de marketing lo incluye O si compró un servicio Leadtion.
      esLeadtion: incluyeLeadtion || !!planLeadtion,
    };
    clienteId = await crearClienteCompleto(datos);
  }

  // Pago único: etiqueta el cliente como usuario Leadtion SIN cobro mensual y guarda
  // su ventana (vence_el = activación + vigencia). El costo de API ($10/mes) sigue
  // contando porque queda con api_estado='incluida' (la API viene en la licencia).
  const venceEl = esPagoUnico ? await (async () => {
    // to_char: pg devuelve la columna date como objeto Date; String(Date) daría el
    // formato local ("Tue Feb 16"), inválido para ::date. Lo formateamos a texto.
    const r = await consulta(`select to_char((($1::date) + ($2 || ' months')::interval), 'YYYY-MM-DD') d`, [fechaActivacion, vigenciaMeses]);
    return String(r[0]!.d);
  })() : null;
  if (esPagoUnico) {
    await consulta(
      `update public.clientes
          set pago_unico=true, vigencia_meses=$2, vence_el=$3,
              es_leadtion=true, es_agencia=false, incluye_crm_en_marketing=false,
              api_estado = case when coalesce(api_estado,'ninguna')='ninguna' then 'incluida' else api_estado end,
              valor_licencia_general=0, soporte_valor=0, estado_actualizado_en=now()
        where id=$1`,
      [clienteId, vigenciaMeses, venceEl],
    );
    revalidatePath("/membresias/clientes");
    revalidatePath("/cs");
  }

  const ivaPct = entidad === "COL" ? 19 : 0;
  const tasaVal = entidad === "COL" ? (await tasaUsdCop()).cop : null;
  const facturado = precios[0] ?? 0;
  const pre = entidad === "COL" ? "$" : "US$";
  const fmtTot = `${pre}${Math.round(totalVenta).toLocaleString("es-CO")}`;

  let facturaId: number | null = null;
  if (materializarCuotas) {
    for (let i = 0; i < cuotasN; i++) {
      const mesCuota = sumarMesISO(mes, i); // "YYYY-MM"
      const valorCuota = precios[i] ?? 0;
      const rows = await consulta(
        `insert into public.factura_mensual
           (mes, entidad, cliente_id, cliente_nombre, reserva, recurrente, servicios, precio_desglose,
            facturado, medio, iva_pct, estado, mes_contrato, servicio_clave, tasa, en_cuotas)
         values ($1,$2,$3,$4,$5,false,$6,$7,$8,$9,$10,$11,$12,$13,$14,true) returning id`,
        [`${mesCuota}-01`, entidad, clienteId, nombreFactura, reserva, nombreServicio,
         `Cuota ${i + 1} de ${cuotasN} · total ${fmtTot}`, valorCuota, medio, ivaPct,
         i === 0 ? estado : "por_facturar", i + 1, servicioClave, tasaVal],
      );
      if (i === 0) facturaId = rows[0]?.id != null ? Number(rows[0]!.id) : null;
    }
  } else {
    const desglose = personas > 0
      ? `${personas} personas × $${Math.round((facturado || 0) / personas)}`
      : (precios.filter((p) => p > 0).map((p, i) => `$${p} (mes ${i + 1})`).join(" · ") || null);
    // Fee recurrente (mes 2 en adelante): lo que se cobrará al autogenerar los meses
    // siguientes. Es la 2ª cuota del plan (ej. $897 del Plan Marketing), no el mes 1.
    // Si no hay 2º valor, se mantiene el del mes 1 (planes de monto fijo).
    const mrrVal = facturaRecurrente ? (precios[1] && precios[1] > 0 ? precios[1] : facturado) : null;
    const serviciosFactura = esPagoUnico ? `${nombreServicio} · pago único (${vigenciaMeses} meses)` : nombreServicio;
    const facRows = await consulta(
      `insert into public.factura_mensual
         (mes, entidad, cliente_id, cliente_nombre, reserva, recurrente, servicios, precio_desglose,
          facturado, medio, iva_pct, estado, mes_contrato, servicio_clave, tasa, mrr, pago_unico, vence_el)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,1,$13,$14,$15,$16,$17) returning id`,
      [mes, entidad, clienteId, nombreFactura, reserva, facturaRecurrente, serviciosFactura, desglose,
       facturado, medio, ivaPct, estado, servicioClave, tasaVal, mrrVal, esPagoUnico, venceEl],
    );
    facturaId = facRows[0]?.id != null ? Number(facRows[0]!.id) : null;
  }
  await sincronizarTercerizacionFactura(facturaId);

  // Comisión del equipo comercial: 10% de la venta neta, SOLO si es cliente NUEVO
  // y el admin marcó al comercial. Una vez, sobre el TOTAL de la venta (todas las
  // cuotas). En PAGO ÚNICO la base es el valor dividido entre los meses de servicio
  // (ej. $3.950 a 4 meses → base $987,5), según la regla de Mauro.
  const ventaNeta = esPagoUnico && vigenciaMeses > 0
    ? Math.round((facturado / vigenciaMeses) * 100) / 100
    : materializarCuotas ? totalVenta : facturado;
  if (esClienteNuevo && comisionaComercial && facturaId && comercialIds.length && mes.slice(0, 7) >= COMERCIAL_DESDE) {
    for (const colId of comercialIds) {
      await registrarComisionComercial({
        clienteId, facturaId, colaboradorId: colId, mes: mes.slice(0, 7), facturado: ventaNeta, medio,
      });
    }
    revalidatePath("/comercial");
  }

  await flash("¡Buen trabajo!", "caja");
  revalidatePath("/trd/clientes");
  revalidatePath("/trd/clientes/facturacion");
  redirect(`/trd/clientes/facturacion?mes=${mes.slice(0, 7)}`);
}

/* --- Egresos e ingresos del mes ------------------------------------------- */
/** Medios de pago activos (para el selector del popup de egreso). */
export async function mediosPagoActivos(): Promise<string[]> {
  await soloAdmin();
  const rows = await consulta(`select nombre from public.medio_pago where activo order by orden, nombre`);
  return rows.map((r: Record<string, unknown>) => String(r.nombre));
}

/** Medio elegido en el popup. "Otro" con nombre nuevo → se agrega al catálogo para la próxima. */
async function medioPagoDe(formData: FormData): Promise<string | null> {
  let medio = txt(formData.get("medioPago"));
  if (medio === "__otro") {
    medio = txt(formData.get("medioPagoNuevo"));
    if (medio) await consulta(`insert into public.medio_pago (nombre) values ($1) on conflict (nombre) do nothing`, [medio]);
  }
  return medio;
}

export async function crearEgreso(formData: FormData) {
  await soloAdmin();
  const mes = primerDiaMes(String(formData.get("mes") ?? ""));
  const concepto = String(formData.get("concepto") ?? "").trim();
  const back = `/trd/clientes/egresos?mes=${mes.slice(0, 7)}`;
  if (!concepto) redirect(`${back}&error=` + encodeURIComponent("El concepto es obligatorio."));
  const marca = txt(formData.get("marca"));
  const fecha = txt(formData.get("fecha"));
  let valorUsd = n(formData.get("valorUsd"));
  const valorCop = txt(formData.get("valorCop")) ? n(formData.get("valorCop")) : null;
  // Se puede ingresar COP o USD; si solo hay COP, se calcula el USD con la tasa del día.
  if (!valorUsd && valorCop) { const { cop: tasa } = await tasaUsdCop(); valorUsd = Math.round((valorCop / tasa) * 100) / 100; }
  const afectaUtilidad = String(formData.get("afectaUtilidad")) === "1";
  const categoria = txt(formData.get("categoria"));
  const subcategoria = txt(formData.get("subcategoria"));
  const medioPago = await medioPagoDe(formData);
  await consulta(
    `insert into public.egreso_mensual (mes, concepto, marca, fecha, valor_usd, valor_cop, afecta_utilidad, categoria, subcategoria, medio_pago)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [mes, concepto, marca, fecha, valorUsd, valorCop, afectaUtilidad, categoria, subcategoria, medioPago],
  );
  revalidatePath("/trd/clientes/egresos");
  revalidatePath("/trd/clientes");
  redirect(back);
}

export async function editarEgreso(formData: FormData) {
  await soloAdmin();
  const id = Number(formData.get("id"));
  const concepto = String(formData.get("concepto") ?? "").trim();
  if (!concepto) return;
  const marca = txt(formData.get("marca"));
  let valorUsd = n(formData.get("valorUsd"));
  const valorCop = txt(formData.get("valorCop")) ? n(formData.get("valorCop")) : null;
  if (!valorUsd && valorCop) { const { cop: tasa } = await tasaUsdCop(); valorUsd = Math.round((valorCop / tasa) * 100) / 100; }
  const medioPago = await medioPagoDe(formData);
  await consulta(
    `update public.egreso_mensual set concepto=$2, marca=$3, valor_usd=$4, valor_cop=$5, medio_pago=$6 where id=$1`,
    [id, concepto, marca, valorUsd, valorCop, medioPago],
  );
  await flash("Actualizado");
  revalidatePath("/trd/clientes/egresos");
  revalidatePath("/trd/clientes");
}

export async function eliminarEgreso(formData: FormData) {
  await soloAdmin();
  const id = Number(formData.get("id"));
  await consulta(`delete from public.egreso_mensual where id=$1`, [id]);
  revalidatePath("/trd/clientes/egresos");
  revalidatePath("/trd/clientes");
}

/** Otro ingreso: se escribe lo que pagó el cliente (bruto); el neto descuenta la pasarela según el medio. */
function montosIngreso(formData: FormData) {
  const bruto = n(formData.get("valorUsd"));
  const m = txt(formData.get("medio"));
  const medio = MEDIOS.some((x) => x.value === m) ? m : null;
  return { bruto, medio, neto: calcLLC(bruto, medio).neto };
}

export async function crearIngreso(formData: FormData) {
  await soloAdmin();
  const mes = primerDiaMes(String(formData.get("mes") ?? ""));
  const concepto = String(formData.get("concepto") ?? "").trim();
  // Los otros ingresos se cargan en Facturación: se vuelve ahí (antes mandaba a Egresos).
  const back = `/trd/clientes/facturacion?mes=${mes.slice(0, 7)}`;
  if (!concepto) redirect(`${back}&error=` + encodeURIComponent("El concepto es obligatorio."));
  const { bruto, medio, neto } = montosIngreso(formData);
  const categoria = txt(formData.get("categoria"));
  await asegurarIngresoMedio();
  await consulta(
    `insert into public.ingreso_mensual (mes, concepto, valor_usd, categoria, medio, bruto_usd) values ($1,$2,$3,$4,$5,$6)`,
    [mes, concepto, neto, categoria, medio, bruto],
  );
  await flash("¡Buen trabajo!", "caja");
  revalidatePath("/trd/clientes/facturacion");
  revalidatePath("/trd/clientes");
  redirect(back);
}

export async function editarIngreso(formData: FormData) {
  await soloAdmin();
  const id = Number(formData.get("id"));
  const concepto = String(formData.get("concepto") ?? "").trim();
  const { bruto, medio, neto } = montosIngreso(formData);
  const categoria = txt(formData.get("categoria"));
  if (!concepto) return;
  await asegurarIngresoMedio();
  await consulta(
    `update public.ingreso_mensual set concepto=$2, valor_usd=$3, categoria=$4, medio=$5, bruto_usd=$6 where id=$1`,
    [id, concepto, neto, categoria, medio, bruto],
  );
  await flash("Actualizado");
  revalidatePath("/trd/clientes/facturacion");
  revalidatePath("/trd/clientes");
}

export async function eliminarIngreso(formData: FormData) {
  await soloAdmin();
  const id = Number(formData.get("id"));
  await consulta(`delete from public.ingreso_mensual where id=$1`, [id]);
  revalidatePath("/trd/clientes/egresos");
  revalidatePath("/trd/clientes/facturacion");
  revalidatePath("/trd/clientes");
}

/**
 * Reemplaza los servicios (líneas) de una factura y recalcula su total y texto.
 * Los servicios se eligen de la lista (catálogo), varios por cliente/mes.
 */
export async function guardarServiciosFactura(formData: FormData) {
  await soloAdmin();
  const facturaId = Number(formData.get("facturaId"));
  const claves = formData.getAll("itemClave").map((v) => String(v));
  const conceptos = formData.getAll("itemConcepto").map((v) => String(v).trim());
  const montos = formData.getAll("itemMonto").map((v) => n(v));
  const detalles = formData.getAll("itemDetalle").map((v) => String(v).trim());

  await asegurarItemDetalle();
  await consulta(`delete from public.factura_item where factura_id = $1`, [facturaId]);
  let total = 0; const nombres: string[] = []; let primerClave: string | null = null;
  for (let i = 0; i < conceptos.length; i++) {
    const concepto = conceptos[i] || "";
    const monto = montos[i] ?? 0;
    if (!concepto && !monto) continue;
    const clave = claves[i] || null;
    if (!primerClave && clave) primerClave = clave;
    total += monto;
    if (concepto) nombres.push(concepto);
    await consulta(
      `insert into public.factura_item (factura_id, servicio_clave, concepto, monto, orden, detalle) values ($1,$2,$3,$4,$5,$6)`,
      [facturaId, clave, concepto || "Servicio", monto, i, detalles[i] || null],
    );
  }
  await consulta(
    `update public.factura_mensual
        set facturado = $2, servicios = $3,
            servicio_clave = coalesce($4, servicio_clave), actualizado_en = now()
      where id = $1`,
    [facturaId, total, nombres.join(" + ") || null, primerClave],
  );
  // Recalcula el egreso de tercerización si alguna línea es un servicio tercerizado.
  await sincronizarTercerizacionFactura(facturaId);
  // Sincroniza a Membresías los ítems que sean servicios Leadtion.
  const fr = await consulta(`select cliente_id, to_char(mes,'YYYY-MM') mes from public.factura_mensual where id=$1`, [facturaId]);
  const cid = fr[0]?.cliente_id != null ? Number(fr[0]!.cliente_id) : null;
  const fmes = fr[0]?.mes ? String(fr[0]!.mes) : "";
  if (cid && fmes) {
    for (let i = 0; i < conceptos.length; i++) {
      const clave = claves[i] || "";
      if (SERVICIOS_LEADTION.includes(clave)) await registrarServicioLeadtion(cid, clave, fmes, montos[i] ?? 0);
      else await marcarMiembroPorMarketing(cid, clave);
    }
  }
  await flash("Actualizado");
  revalidatePath("/trd/clientes");
  revalidatePath("/trd/clientes/facturacion");
  redirect(`/trd/clientes/${facturaId}`);
}

/** Cambia solo el estado (semáforo) de una factura. */
export async function cambiarEstadoFactura(formData: FormData) {
  await soloAdmin();
  const id = Number(formData.get("id"));
  const estado = String(formData.get("estado"));
  const ok = ["pagado", "facturado", "por_facturar", "por_confirmar", "programado", "anulado"];
  if (!ok.includes(estado)) return;
  // Fecha del popup (hoy o personalizada) según el estado:
  //  pagado       → fecha de pago (y fecha de factura si faltaba)
  //  facturado    → fecha de factura
  //  por_facturar / programado → fecha prevista/programada de facturación
  // Al volver a un estado NO pagado se borra la fecha de pago (ya no está pagada).
  // "Hoy" = día de Colombia (la base está en UTC: de noche ya sería mañana).
  const leida = String(formData.get("fecha") ?? formData.get("fechaPago") ?? "");
  const fecha = /^\d{4}-\d{2}-\d{2}$/.test(leida) ? leida : null;
  const hoy = hoyISO();
  await consulta(
    `update public.factura_mensual
        set estado = $2,
            fecha_pago = case
              when $2 = 'pagado' then coalesce($3::date, fecha_pago, $4::date)
              when $2 in ('facturado','por_facturar','programado') then null
              else fecha_pago end,
            fecha_factura = case
              when $2 = 'pagado' then coalesce(fecha_factura, $3::date, $4::date)
              when $2 = 'facturado' then coalesce($3::date, fecha_factura, $4::date)
              when $2 in ('por_facturar','programado') then coalesce($3::date, fecha_factura)
              else fecha_factura end,
            actualizado_en = now()
      where id = $1`,
    [id, estado, fecha, hoy],
  );
  // Si se anula, el egreso de tercerización se quita; si vuelve a activo, se recrea.
  await sincronizarTercerizacionFactura(id);
  await flash("Actualizado");
  revalidatePath("/trd/clientes");
  revalidatePath("/trd/clientes/facturacion");
}

export interface AnalisisCierre {
  facturaId: number;
  clienteNombre: string;
  entidad: string;
  agencia: { itemId: number | null; concepto: string; monto: number }[];
  leadtion: { clienteId: number; estado: string; valorUsd: number; esAgencia: boolean } | null;
}

/**
 * Analiza una factura antes del cierre: sus servicios de agencia (ítems o el
 * servicio combinado) y si el cliente está vinculado a una cuenta Leadtion
 * (maestro `clientes`, resuelto por cliente_id o por nombre) con su estado y valor.
 */
export async function analizarCierre(facturaId: number): Promise<AnalisisCierre | null> {
  await soloAdmin();
  const rows = await consulta(
    `select id, cliente_id, cliente_nombre, servicios, facturado, entidad from public.factura_mensual where id = $1`,
    [facturaId],
  );
  const f = rows[0] as Record<string, unknown> | undefined;
  if (!f) return null;
  const items = await consulta(`select id, concepto, monto from public.factura_item where factura_id = $1 order by orden, id`, [facturaId]);
  const agencia = items.length
    ? items.map((it: Record<string, unknown>) => ({ itemId: Number(it.id), concepto: String(it.concepto), monto: Number(it.monto) }))
    : [{ itemId: null, concepto: String(f.servicios ?? "Servicio"), monto: Number(f.facturado ?? 0) }];

  let cid = f.cliente_id != null ? Number(f.cliente_id) : null;
  if (!cid && f.cliente_nombre) {
    // Match insensible a acentos/mayúsculas ("María José Río" == "Maria Jose Rio").
    const m = await consulta(
      `select id from public.clientes
        where translate(lower(trim(nombre)), 'áéíóúüñÁÉÍÓÚÜÑ', 'aeiouunAEIOUUN')
            = translate(lower(trim($1)),     'áéíóúüñÁÉÍÓÚÜÑ', 'aeiouunAEIOUUN')
        order by id limit 1`,
      [f.cliente_nombre],
    );
    if (m.length) cid = Number(m[0]!.id);
  }
  let leadtion: AnalisisCierre["leadtion"] = null;
  if (cid) {
    const c = await consulta(`select estado_actual, valor_licencia_general, es_agencia from public.clientes where id = $1`, [cid]);
    if (c.length) {
      leadtion = {
        clienteId: cid, estado: String(c[0]!.estado_actual),
        valorUsd: c[0]!.valor_licencia_general != null ? Number(c[0]!.valor_licencia_general) : 0,
        esAgencia: Boolean(c[0]!.es_agencia),
      };
    }
  }
  return { facturaId, clienteNombre: String(f.cliente_nombre), entidad: String(f.entidad), agencia, leadtion };
}

/**
 * Confirma el cierre elegido en el popup: desactiva los servicios de agencia
 * marcados (anula la factura si quedan 0; si no, la reescribe con lo que queda) y,
 * si se desactivó Leadtion, cancela/pausa al cliente (→ Membresías y CS).
 */
export async function confirmarCierre(formData: FormData) {
  await soloAdmin();
  const facturaId = Number(formData.get("facturaId"));
  const anularFactura = String(formData.get("anularFactura")) === "1";
  const offItemIds = formData.getAll("offItem").map((v) => Number(v)).filter(Boolean);
  const clienteId = formData.get("clienteId") ? Number(formData.get("clienteId")) : null;
  // Resultado de la cuenta Leadtion: igual | licencia | soporte | pausar | cancelar
  const ltRes = String(formData.get("leadtionResultado") ?? "igual");
  const ltValor = n(formData.get("leadtionValor"));
  const motivo = txt(formData.get("motivo"));
  // Fecha exacta de cancelación (opcional); si viene vacía se usa la de hoy.
  const fechaCancelRaw = String(formData.get("fechaCancelacion") ?? "").trim();
  const fechaCancel = /^\d{4}-\d{2}-\d{2}$/.test(fechaCancelRaw) ? fechaCancelRaw : null;

  // Datos de la factura que se cierra (para la cascada de cuotas).
  const fRows = await consulta(
    `select cliente_id, cliente_nombre, coalesce(en_cuotas,false) en_cuotas from public.factura_mensual where id=$1`,
    [facturaId],
  );
  const fInfo = fRows[0] as Record<string, unknown> | undefined;
  const esCuota = Boolean(fInfo?.en_cuotas);
  let facturaAnulada = false;

  if (anularFactura) {
    await consulta(`update public.factura_mensual set estado='anulado', actualizado_en=now() where id=$1`, [facturaId]);
    facturaAnulada = true;
  } else if (offItemIds.length) {
    await consulta(`delete from public.factura_item where id = any($1::int[]) and factura_id=$2`, [offItemIds, facturaId]);
    const rest = await consulta(`select concepto, monto from public.factura_item where factura_id=$1 order by orden, id`, [facturaId]);
    if (rest.length === 0) {
      await consulta(`update public.factura_mensual set estado='anulado', actualizado_en=now() where id=$1`, [facturaId]);
      facturaAnulada = true;
    } else {
      const total = rest.reduce((s, r) => s + Number(r.monto), 0);
      const servicios = rest.map((r) => String(r.concepto)).join(" + ");
      await consulta(`update public.factura_mensual set facturado=$2, servicios=$3, actualizado_en=now() where id=$1`, [facturaId, total, servicios]);
    }
  }
  // Recalcula el egreso de tercerización (anulada → se quita; quedó con menos ítems → se ajusta).
  if (anularFactura || offItemIds.length) await sincronizarTercerizacionFactura(facturaId);

  // CASCADA DE CUOTAS: anular una cuota como cierre cancela el RESTO del plan de ese
  // cliente. Las cuotas son una factura pre-creada por cada mes, así que anular una sola
  // no evita que reaparezcan las demás (caso Marta). Empareja por cliente_id o, si no lo
  // tiene, por nombre (insensible a acentos). No toca las ya pagadas/anuladas.
  if (esCuota && facturaAnulada) {
    const cid = fInfo?.cliente_id != null ? Number(fInfo.cliente_id) : null;
    const nombre = String(fInfo?.cliente_nombre ?? "");
    await consulta(
      `update public.factura_mensual set estado='anulado', actualizado_en=now()
        where en_cuotas = true and id <> $1 and estado not in ('pagado','anulado')
          and ( ($2::bigint is not null and cliente_id = $2)
                or (cliente_id is null and translate(lower(trim(cliente_nombre)), 'áéíóúüñÁÉÍÓÚÜÑ','aeiouunAEIOUUN')
                      = translate(lower(trim($3)), 'áéíóúüñÁÉÍÓÚÜÑ','aeiouunAEIOUUN')) )`,
      [facturaId, cid, nombre],
    );
  }

  if (clienteId && ltRes !== "igual") {
    if (ltRes === "cancelar" || ltRes === "pausar") {
      const estado = ltRes === "pausar" ? "pausado" : "cancelado";
      await consulta(
        `update public.clientes
            set estado_actual=$2, motivo_estado=$3,
                fecha_cancelacion = case when $2='cancelado' then coalesce($4::date, current_date) else fecha_cancelacion end,
                fecha_pausa = case when $2='pausado' then coalesce($4::date, current_date) else fecha_pausa end,
                estado_actualizado_en=now()
          where id=$1`,
        [clienteId, estado, motivo, fechaCancel],
      );
      await consulta(`insert into public.cliente_estado_historial (cliente_id, estado, motivo) values ($1,$2,$3)`,
        [clienteId, estado, motivo ?? "Cierre desde Facturación (madre)"]);
    } else if (ltRes === "licencia" || ltRes === "soporte") {
      // Baja agencia y queda como miembro que paga: licencia $69 o soporte $X/mes.
      const valorMes = ltRes === "licencia" ? 69 : (ltValor > 0 ? ltValor : 69);
      await consulta(
        `update public.clientes
            set estado_actual='activo', es_agencia=false, incluye_crm_en_marketing=false,
                valor_licencia_general=69, fecha_pausa=null,
                soporte_valor = case when $2='soporte' then $3 else 0 end,
                estado_actualizado_en=now()
          where id=$1`,
        [clienteId, ltRes, ltRes === "soporte" ? valorMes : 0],
      );
      // Cobro mensual de ahí en adelante (mecanismo de Membresías: período de soporte indefinido).
      const desde = `${mesHoyISO()}-01`;
      await consulta(
        `insert into public.cliente_soportes (cliente_id, valor, desde, hasta, nota) values ($1,$2,$3,null,$4)`,
        [clienteId, valorMes, desde, ltRes === "licencia" ? "Solo licencia (cierre de agencia)" : "Plan de soporte (cierre de agencia)"],
      );
      await recomputarPagosDeCliente(clienteId);
      await consulta(`insert into public.cliente_estado_historial (cliente_id, estado, motivo) values ($1,'activo',$2)`,
        [clienteId, motivo ?? (ltRes === "licencia" ? "Queda solo con licencia $69" : `Queda con plan de soporte $${valorMes}`)]);
    }

    // CASCADA al cerrar: anula las facturas futuras no pagadas del cliente para que no
    // reaparezca el mes siguiente (incluye CUOTAS, que son una factura pre-creada por mes).
    //  - "cancelar": se va de todo → anula cualquier factura futura no pagada.
    //  - licencia/soporte/pausar (mantiene Leadtion): la relación TRD termina → anula las
    //    recurrentes y cuotas futuras (la cuenta Leadtion se gestiona en Membresías).
    const desdeMes = `${mesHoyISO()}-01`;
    const soloTrd = ltRes !== "cancelar";
    await consulta(
      `update public.factura_mensual
          set estado='anulado', actualizado_en=now()
        where cliente_id = $1 and mes >= $2::date
          and estado not in ('pagado','anulado')
          ${soloTrd ? "and (recurrente = true or en_cuotas = true)" : ""}`,
      [clienteId, desdeMes],
    );

    revalidatePath("/membresias/clientes");
    revalidatePath("/membresias/dashboard");
    revalidatePath(`/membresias/${clienteId}`);
    revalidatePath("/cs");
  }
  revalidatePath("/trd/clientes/facturacion");
  revalidatePath("/trd/clientes");
}

/**
 * Agrega una MULTA POR MORA sobre una factura vencida (manual, nunca automático).
 * Lee la fecha de factura y verifica que NO tenga pago registrado; calcula el valor
 * sugerido (1% por cada bloque de 5 días pasada la gracia de 5, sobre el valor sin
 * IVA) y crea un cobro propio. Para COL hereda el IVA de la factura original (se
 * recalcula solo sobre la base de la multa). El valor es editable (`monto`).
 */
export async function agregarMultaMora(formData: FormData) {
  await soloAdmin();
  const facturaId = Number(formData.get("facturaId"));
  const override = formData.get("monto") != null && String(formData.get("monto")).trim() !== ""
    ? parseMonto(formData.get("monto")) : null;
  const back = "/trd/clientes/facturacion";
  const rows = await consulta(
    `select id, entidad, cliente_id, cliente_nombre, facturado::float facturado, iva_pct::float iva_pct,
            to_char(fecha_factura,'YYYY-MM-DD') fecha_factura, fecha_pago, estado, tasa
       from public.factura_mensual where id = $1`,
    [facturaId],
  );
  const f = rows[0] as Record<string, unknown> | undefined;
  if (!f) redirect(`${back}?error=` + encodeURIComponent("Factura no encontrada."));
  if (f!.estado === "pagado" || f!.fecha_pago != null) {
    redirect(`${back}?error=` + encodeURIComponent("Esa factura ya tiene pago registrado: no aplica multa."));
  }
  if (!f!.fecha_factura) {
    redirect(`${back}?error=` + encodeURIComponent("La factura no tiene fecha de facturación para calcular la mora."));
  }
  const hoy = hoyISO();
  const ivaPct = Number(f!.iva_pct) || 0;
  const calc = calcularMora(Number(f!.facturado), ivaPct, String(f!.fecha_factura), hoy);
  const montoSinIva = override != null && override > 0 ? override : calc.montoSinIva;
  if (montoSinIva <= 0) {
    redirect(`${back}?error=` + encodeURIComponent(`Aún no hay mora (${calc.dias} días de atraso, dentro de la gracia de 5 días).`));
  }
  const entidad = String(f!.entidad);
  const pre = entidad === "COL" ? "$" : "US$";
  const servicios = `Multa por mora · factura #${facturaId}`;
  const desglose = `${calc.pct}% · ${calc.dias} días de atraso · ${pre}${Math.round(Number(f!.facturado)).toLocaleString("es-CO")}`;
  await consulta(
    `insert into public.factura_mensual
       (mes, entidad, cliente_id, cliente_nombre, reserva, recurrente, servicios, precio_desglose,
        facturado, medio, iva_pct, estado, fecha_factura, servicio_clave, tasa)
     values ($1,$2,$3,$4,false,false,$5,$6,$7,null,$8,'por_facturar',$9,'multa_mora',$10)`,
    [`${mesHoyISO()}-01`, entidad, f!.cliente_id ?? null, String(f!.cliente_nombre ?? "—"),
     servicios, desglose, montoSinIva, ivaPct, hoy, f!.tasa ?? null],
  );
  await flash("Multa agregada");
  revalidatePath("/trd/clientes/facturacion");
  revalidatePath("/trd/clientes");
  redirect(`${back}?mes=${mesHoyISO()}`);
}

export async function eliminarFactura(formData: FormData) {
  await soloAdmin();
  const id = Number(formData.get("id"));
  // La comisión comercial va enlazada a esta factura: si se borra, su comisión
  // pendiente se anula también (las ya pagadas se conservan: plata girada).
  await consulta(`delete from public.comision_comercial where factura_id=$1 and estado='pendiente'`, [id]);
  await consulta(`delete from public.factura_mensual where id=$1`, [id]);
  revalidatePath("/trd/clientes");
  revalidatePath("/trd/clientes/facturacion");
  revalidatePath("/comercial");
}

