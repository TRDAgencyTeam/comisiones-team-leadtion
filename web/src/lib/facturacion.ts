import "server-only";
import { consulta } from "@/lib/db";
import { tasaDelMes } from "@/lib/fx";
import { mejorCliente } from "@/lib/stripe";
import { calcLLC, calcCOL, lineasDesdeTexto, type LineaServicio } from "@/lib/facturacion-calc";
import type { ServicioCatalogo } from "@/lib/catalogo-tipos";
import { mesHoyISO } from "@/lib/fecha";

export interface FacturaRow {
  id: number;
  mes: string;
  entidad: "LLC" | "COL";
  clienteId: number | null;
  clienteNombre: string;
  mrr: number | null;
  reserva: boolean;
  recurrente: boolean;
  servicios: string | null;
  precioDesglose: string | null;
  facturado: number;
  medio: string | null;
  fechaFactura: string | null;
  fechaPago: string | null;
  ivaPct: number;
  estado: string;
  mesContrato: number | null;
  servicioClave: string | null;
  tasa: number | null;
  enCuotas: boolean;
  pagoUnico: boolean;
  venceEl: string | null;
}

/** Catálogo de servicios (para el modal Nuevo cliente y la vista). */
export async function catalogoServicios(): Promise<ServicioCatalogo[]> {
  const rows = await consulta(
    `select clave, nombre, categoria, recurrente, precio_variable, precio_mes1, precio_resto,
            min_meses, aplica_cs, aplica_referido, aplica_reserva, por_persona, precio_persona, costo_persona, unidad
       from public.servicio_catalogo where activo = true order by orden, nombre`,
  );
  return rows.map((r: Record<string, unknown>) => ({
    clave: String(r.clave),
    nombre: String(r.nombre),
    categoria: r.categoria as ServicioCatalogo["categoria"],
    recurrente: Boolean(r.recurrente),
    precioVariable: Boolean(r.precio_variable),
    precioMes1: r.precio_mes1 != null ? Number(r.precio_mes1) : null,
    precioResto: r.precio_resto != null ? Number(r.precio_resto) : null,
    minMeses: Number(r.min_meses),
    aplicaCs: Boolean(r.aplica_cs),
    aplicaReferido: Boolean(r.aplica_referido),
    aplicaReserva: Boolean(r.aplica_reserva),
    porPersona: Boolean(r.por_persona),
    precioPersona: r.precio_persona != null ? Number(r.precio_persona) : null,
    costoPersona: r.costo_persona != null ? Number(r.costo_persona) : null,
    unidad: (r.unidad as string) ?? null,
  }));
}

const num = (v: unknown): number => (v == null ? 0 : Number(v));
const toISO = (v: unknown): string | null =>
  v == null ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);

export function primerDiaMes(mes: string): string {
  const m = /^(\d{4})-(\d{2})/.exec(mes);
  return m ? `${m[1]}-${m[2]}-01` : `${mesHoyISO()}-01`;
}
export function mesAnteriorISO(mes: string): string {
  const [a, m] = primerDiaMes(mes).split("-").map(Number);
  const d = new Date(a!, (m! - 1) - 1, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}
export function mesActualISO(): string {
  return mesHoyISO(); // hora Colombia (el servidor corre en UTC)
}

function mapRow(r: Record<string, unknown>): FacturaRow {
  return {
    id: Number(r.id),
    mes: toISO(r.mes)!.slice(0, 7),
    entidad: (r.entidad as "LLC" | "COL") ?? "LLC",
    clienteId: r.cliente_id != null ? Number(r.cliente_id) : null,
    clienteNombre: String(r.cliente_nombre),
    mrr: r.mrr != null ? Number(r.mrr) : null,
    reserva: Boolean(r.reserva),
    recurrente: Boolean(r.recurrente),
    servicios: (r.servicios as string) ?? null,
    precioDesglose: (r.precio_desglose as string) ?? null,
    facturado: num(r.facturado),
    medio: (r.medio as string) ?? null,
    fechaFactura: toISO(r.fecha_factura),
    fechaPago: toISO(r.fecha_pago),
    ivaPct: num(r.iva_pct),
    estado: String(r.estado),
    mesContrato: r.mes_contrato != null ? Number(r.mes_contrato) : null,
    servicioClave: (r.servicio_clave as string) ?? null,
    tasa: r.tasa != null ? Number(r.tasa) : null,
    enCuotas: Boolean(r.en_cuotas),
    pagoUnico: Boolean(r.pago_unico),
    venceEl: toISO(r.vence_el),
  };
}

/** Neto de una factura en USD (LLC: facturado−pasarela; COL: antes de IVA ÷ tasa). */
export function netoUsdDeFactura(f: FacturaRow, tasa: number): number {
  const t = f.tasa ?? tasa; // tasa histórica del mes si existe
  return f.entidad === "LLC" ? calcLLC(f.facturado, f.medio).neto : calcCOL(f.facturado, f.ivaPct, t).netoUsd;
}

/**
 * AUTO-GENERACIÓN de recurrentes: si el mes no tiene facturas aún, clona las
 * recurrentes del mes anterior (cliente no cancelado) como "por facturar".
 * Idempotente y seguro (solo actúa si el mes está vacío). Lo usa la vista (lazy)
 * y el cron del día 1.
 */
export async function asegurarRecurrentesDelMes(mes: string): Promise<number> {
  const primer = primerDiaMes(mes);
  const anterior = primerDiaMes(mesAnteriorISO(mes));
  // Solo se omite si YA hay recurrentes de este mes. Las facturas NO recurrentes
  // (ej. cuotas materializadas en meses futuros) no deben impedir generar los
  // recurrentes del mes. Una vez generados, el guard (recurrente=true) evita repetir.
  const yaHay = await consulta(`select 1 from public.factura_mensual where mes = $1 and recurrente = true limit 1`, [primer]);
  if (yaHay.length > 0) return 0;
  // Clona los recurrentes del mes anterior. mes_contrato +1; si supera el mínimo
  // del contrato (catálogo) justo en el mes siguiente → estado 'por_confirmar'
  // (aviso "¿Continúa?"). El precio del "resto" del catálogo se respeta si existe.
  const res = await consulta(
    `insert into public.factura_mensual
       (mes, entidad, cliente_id, cliente_nombre, mrr, reserva, recurrente, servicios, precio_desglose,
        facturado, medio, iva_pct, estado, mes_contrato, servicio_clave, fecha_factura)
     select $1, f.entidad, f.cliente_id, f.cliente_nombre, f.mrr, f.reserva, true, f.servicios, f.precio_desglose,
        coalesce(nullif(f.mrr, 0), f.facturado), f.medio, f.iva_pct,
        case when coalesce(f.mes_contrato,1) + 1 = coalesce(sc.min_meses, 4) + 1
             then 'por_confirmar' else 'por_facturar' end,
        coalesce(f.mes_contrato,1) + 1, f.servicio_clave,
        case when f.fecha_factura is not null
             then make_date(extract(year from $1::date)::int, extract(month from $1::date)::int,
                            least(extract(day from f.fecha_factura)::int, 28))
             else null end
       from public.factura_mensual f
       left join public.clientes c on c.id = f.cliente_id
       left join public.servicio_catalogo sc on sc.clave = f.servicio_clave
      where f.mes = $2 and f.recurrente = true and f.estado <> 'anulado'
        and (c.id is null or c.estado_actual = 'activo')
        and not exists (
          select 1 from public.clientes cx
           where f.cliente_id is null and cx.estado_actual <> 'activo'
             and translate(lower(trim(cx.nombre)), 'áéíóúüñÁÉÍÓÚÜÑ', 'aeiouunAEIOUUN')
               = translate(lower(trim(f.cliente_nombre)), 'áéíóúüñÁÉÍÓÚÜÑ', 'aeiouunAEIOUUN'))`,
    [primer, anterior],
  );

  // Copia las LÍNEAS (factura_item) del mes anterior a cada clon recién creado.
  // Sin esto, el clon se quedaba sin ítems y el detalle colapsaba varios servicios
  // en una sola línea no editable (bug de "Social Media Advance" sumado al plan).
  await consulta(
    `insert into public.factura_item (factura_id, servicio_clave, concepto, monto, orden)
     select fnew.id, it.servicio_clave, it.concepto, it.monto, it.orden
       from public.factura_item it
       join public.factura_mensual fold on fold.id = it.factura_id and fold.mes = $2 and fold.recurrente = true
       join public.factura_mensual fnew on fnew.mes = $1 and fnew.recurrente = true
            and ( (fnew.cliente_id is not null and fnew.cliente_id = fold.cliente_id)
                  or (fnew.cliente_id is null and fold.cliente_id is null
                      and translate(lower(trim(fnew.cliente_nombre)), 'áéíóúüñÁÉÍÓÚÜÑ', 'aeiouunAEIOUUN')
                        = translate(lower(trim(fold.cliente_nombre)), 'áéíóúüñÁÉÍÓÚÜÑ', 'aeiouunAEIOUUN')) )
      where not exists (select 1 from public.factura_item x where x.factura_id = fnew.id)`,
    [primer, anterior],
  );
  await quitarPuntualesDelClon(primer);
  await enlazarRecurrentesSinCliente(primer);
  return res.length ?? 0;
}

/** Servicios de cobro único: no se repiten en la mensualidad del mes siguiente. */
const SERVICIOS_PUNTUALES = ["diseno_landing", "renov_hosting", "renov_dominio", "hosting_cloud_12", "dominio_web_12"];

/**
 * Quita del clon las líneas de cobro único (landing, hosting, dominio) que venían en la
 * factura del mes anterior. Solo si las líneas restantes suman EXACTO lo que se va a
 * facturar; si no cuadra, no toca nada (alguien debe revisarlo).
 */
async function quitarPuntualesDelClon(primer: string): Promise<void> {
  const filas = (await consulta(
    `select f.id, coalesce(f.facturado,0)::float facturado, i.id item_id, i.servicio_clave, i.concepto, coalesce(i.monto,0)::float monto
       from public.factura_mensual f
       join public.factura_item i on i.factura_id = f.id
      where f.mes = $1 and f.recurrente = true
        and exists (select 1 from public.factura_item p where p.factura_id = f.id and p.servicio_clave = any($2::text[]))
      order by f.id, i.orden, i.id`,
    [primer, SERVICIOS_PUNTUALES],
  )) as Record<string, unknown>[];
  const porFactura = new Map<number, Record<string, unknown>[]>();
  for (const r of filas) porFactura.set(Number(r.id), [...(porFactura.get(Number(r.id)) ?? []), r]);
  for (const [id, items] of porFactura) {
    const quedan = items.filter((i) => !SERVICIOS_PUNTUALES.includes(String(i.servicio_clave)));
    const suma = quedan.reduce((s, i) => s + Number(i.monto), 0);
    if (!quedan.length || Math.abs(suma - Number(items[0]!.facturado)) > 0.01) continue;
    await consulta(
      `delete from public.factura_item where factura_id = $1 and servicio_clave = any($2::text[])`,
      [id, SERVICIOS_PUNTUALES],
    );
    await consulta(
      `update public.factura_mensual set servicios = $2, precio_desglose = $3 where id = $1`,
      [id, quedan.map((i) => String(i.concepto)).join(" + "), quedan.map((i) => `$${Number(i.monto)}`).join(" + ")],
    );
  }
}

/**
 * Enlaza a su ficha las recurrentes USA del mes que quedaron SIN cliente_id porque el
 * nombre no es idéntico ("Sandra Guerra PA" ↔ "Sandra Guerra"). Sin ese enlace, Stripe no
 * puede marcarlas como pagadas. Solo con coincidencia única y cliente activo; lo dudoso
 * queda como está. Va DESPUÉS de copiar las líneas, que se emparejan con el mes anterior.
 */
async function enlazarRecurrentesSinCliente(primer: string): Promise<void> {
  const sueltas = (await consulta(
    `select id, cliente_nombre from public.factura_mensual
      where mes = $1 and entidad = 'LLC' and recurrente = true and cliente_id is null and estado <> 'anulado'`,
    [primer],
  )) as Record<string, unknown>[];
  if (!sueltas.length) return;
  const fichas = ((await consulta(`select id, nombre, estado_actual from public.clientes`)) as Record<string, unknown>[])
    .map((c) => ({ id: Number(c.id), nombre: String(c.nombre), activo: c.estado_actual === "activo" }));
  for (const f of sueltas) {
    const hit = mejorCliente(String(f.cliente_nombre ?? ""), fichas);
    if (!hit || !fichas.find((c) => c.id === hit.id)?.activo) continue;
    await consulta(
      `update public.factura_mensual set cliente_id = $2, actualizado_en = now() where id = $1 and cliente_id is null`,
      [Number(f.id), hit.id],
    );
  }
}

/**
 * Repara meses ya creados ANTES del fix anterior: facturas recurrentes que quedaron
 * SIN líneas (factura_item) y por eso muestran todos los servicios colapsados en un
 * solo ítem no editable. Para cada una busca la factura anterior de la misma persona
 * cuyas líneas SUMEN EXACTO su total (así no cambia el valor, solo lo divide) y copia
 * esas líneas. Seguro e idempotente: solo actúa si faltan líneas y la suma cuadra.
 */
export async function repararItemsDelMes(mes: string): Promise<number> {
  const primer = primerDiaMes(mes);
  const faltan = await consulta(
    `select f.id, f.cliente_id, f.cliente_nombre, f.facturado
       from public.factura_mensual f
      where f.mes = $1 and f.recurrente = true and f.estado <> 'anulado'
        and not exists (select 1 from public.factura_item x where x.factura_id = f.id)`,
    [primer],
  );
  let reparadas = 0;
  for (const f of faltan as Record<string, unknown>[]) {
    const fid = Number(f.id);
    const total = Number(f.facturado ?? 0);
    const previas = await consulta(
      `select fp.id
         from public.factura_mensual fp
        where fp.mes < $1
          and ( ($2::bigint is not null and fp.cliente_id = $2)
                or ($2::bigint is null and translate(lower(trim(fp.cliente_nombre)),'áéíóúüñÁÉÍÓÚÜÑ','aeiouunAEIOUUN')
                      = translate(lower(trim($3)),'áéíóúüñÁÉÍÓÚÜÑ','aeiouunAEIOUUN')) )
          and exists (select 1 from public.factura_item x where x.factura_id = fp.id)
        order by fp.mes desc`,
      [primer, f.cliente_id ?? null, f.cliente_nombre ?? ""],
    );
    for (const pf of previas as Record<string, unknown>[]) {
      const items = await consulta(
        `select servicio_clave, concepto, monto, orden from public.factura_item where factura_id = $1 order by orden, id`,
        [Number(pf.id)],
      );
      const suma = (items as Record<string, unknown>[]).reduce((s, it) => s + num(it.monto), 0);
      if (items.length >= 2 && Math.abs(suma - total) < 0.5) {
        for (const it of items as Record<string, unknown>[]) {
          await consulta(
            `insert into public.factura_item (factura_id, servicio_clave, concepto, monto, orden) values ($1,$2,$3,$4,$5)`,
            [fid, (it.servicio_clave as string) ?? null, String(it.concepto), num(it.monto), Number(it.orden ?? 0)],
          );
        }
        reparadas++;
        break;
      }
    }
  }
  return reparadas;
}

export interface ServicioLeadtion { clienteNombre: string; concepto: string; esReactivacion: boolean; valorUsd: number; }
export interface MembresiasResumen { cuentas: number; totalUsd: number; }

const SRV_LABEL: Record<string, string> = { reactivacion: "Reactivación", agente_ai: "Agente IA", level_up: "Level Up" };

/** Servicios/soporte de Leadtion cobrados este mes (se jalan; no se re-escriben). */
export async function serviciosLeadtionDelMes(mes: string): Promise<ServicioLeadtion[]> {
  const primer = primerDiaMes(mes);
  const rows = await consulta(
    `select c.nombre, p.origen, p.valor,
            (select string_agg(distinct cs.tipo_servicio, ',') from public.cliente_servicios cs where cs.cliente_id = p.cliente_id) tipos
       from public.pagos_mensuales p
       join public.clientes c on c.id = p.cliente_id
      where p.mes = $1 and p.origen in ('servicio','soporte') and coalesce(p.valor,0) > 0
      order by c.nombre`,
    [primer],
  );
  return rows.map((r: Record<string, unknown>) => {
    const tipos = String(r.tipos ?? "");
    const esReactivacion = tipos.includes("reactivacion");
    const concepto = r.origen === "soporte"
      ? "Soporte"
      : tipos.split(",").filter(Boolean).map((t) => SRV_LABEL[t] ?? t).join(" + ") || "Servicio Leadtion";
    return { clienteNombre: String(r.nombre), concepto, esReactivacion, valorUsd: num(r.valor) };
  });
}

/** Resumen de cuentas Leadtion (membresías) del mes: # con cobro y total USD. */
export async function membresiasLeadtionDelMes(mes: string): Promise<MembresiasResumen> {
  const primer = primerDiaMes(mes);
  const r = await consulta(
    `select count(*)::int cuentas, coalesce(sum(valor),0)::float total
       from public.pagos_mensuales
      where mes = $1 and origen is null and coalesce(valor,0) > 0`,
    [primer],
  );
  return { cuentas: Number(r[0]!.cuentas), totalUsd: Number(r[0]!.total) };
}

export interface VistaFacturacion {
  tasa: number;
  recurrentes: FacturaRow[];
  enCuotas: FacturaRow[];
  delMomento: FacturaRow[];
  pagoUnico: FacturaRow[];
  leadtion: ServicioLeadtion[];
  membresias: MembresiasResumen;
  totales: {
    agenciaNetoUsd: number; pasarelaUsd: number; leadtionServiciosUsd: number;
    ingresosUsd: number; pendientes: number;
  };
}

export async function vistaFacturacion(mes: string): Promise<VistaFacturacion> {
  await asegurarRecurrentesDelMes(mes); // lazy: deja el mes listo
  await repararItemsDelMes(mes); // repara clones viejos sin líneas (servicios colapsados)
  const primer = primerDiaMes(mes);
  const [rows, fx, leadtion, membresias] = await Promise.all([
    consulta(`select * from public.factura_mensual where mes = $1
              order by recurrente desc, (mrr is null), mrr, cliente_nombre`, [primer]),
    tasaDelMes(mes),
    serviciosLeadtionDelMes(mes),
    membresiasLeadtionDelMes(mes),
  ]);
  const filas = rows.map(mapRow);
  const tasa = fx.cop;
  // Pago único (plan recurrente vendido en un solo pago): sección propia de
  // seguimiento de renovación; NO entra en recurrentes ni en "del momento".
  const pagoUnico = filas.filter((f) => f.pagoUnico);
  const enCuotas = filas.filter((f) => f.enCuotas && !f.pagoUnico);
  const recurrentes = filas.filter((f) => f.recurrente && !f.enCuotas && !f.pagoUnico);
  const delMomento = filas.filter((f) => !f.recurrente && !f.enCuotas && !f.pagoUnico);

  let agenciaNetoUsd = 0, pasarelaUsd = 0, pendientes = 0;
  for (const f of filas) {
    if (f.estado === "anulado") continue;
    if (f.entidad === "LLC") { const c = calcLLC(f.facturado, f.medio); agenciaNetoUsd += c.neto; pasarelaUsd += c.pasarela; }
    else agenciaNetoUsd += calcCOL(f.facturado, f.ivaPct, f.tasa ?? tasa).netoUsd;
    if (f.estado !== "pagado") pendientes += 1;
  }
  const leadtionServiciosUsd = leadtion.reduce((s, x) => s + x.valorUsd, 0);
  const r2 = (n: number) => Math.round(n * 100) / 100;
  return {
    tasa, recurrentes, enCuotas, delMomento, pagoUnico, leadtion, membresias,
    totales: {
      agenciaNetoUsd: r2(agenciaNetoUsd), pasarelaUsd: r2(pasarelaUsd), leadtionServiciosUsd: r2(leadtionServiciosUsd),
      ingresosUsd: r2(agenciaNetoUsd + leadtionServiciosUsd + membresias.totalUsd), pendientes,
    },
  };
}

export async function obtenerFactura(id: number): Promise<FacturaRow | null> {
  const rows = await consulta(`select * from public.factura_mensual where id = $1`, [id]);
  return rows.length ? mapRow(rows[0]!) : null;
}

export interface FacturaItem { id: number | null; servicioClave: string | null; concepto: string; monto: number; detalle?: string | null }

/** Columna `detalle` en factura_item (adicionales/upgrades por línea), auto-creada
 *  la primera vez. No depende de aplicar la migración a mano. */
let _itemDetalle = false;
export async function asegurarItemDetalle(): Promise<void> {
  if (_itemDetalle) return;
  await consulta(`alter table public.factura_item add column if not exists detalle text`).catch(() => {});
  _itemDetalle = true;
}

/** Servicios (líneas) de una factura. Si no tiene ítems, devuelve uno sintético
 *  a partir de la propia factura (para editarla y crear los ítems reales). */
export async function itemsDeFactura(f: FacturaRow): Promise<FacturaItem[]> {
  await asegurarItemDetalle();
  const rows = await consulta(
    `select id, servicio_clave, concepto, monto, detalle from public.factura_item where factura_id = $1 order by orden, id`,
    [f.id],
  );
  if (rows.length > 0) {
    return rows.map((r: Record<string, unknown>) => ({
      id: Number(r.id), servicioClave: (r.servicio_clave as string) ?? null,
      concepto: String(r.concepto), monto: num(r.monto), detalle: (r.detalle as string) ?? null,
    }));
  }
  // Sin ítems: si el texto importado trae cada servicio con su monto ("Meta Ads +
  // Google Ads" / "$345.000 + $590.000") se separa en líneas y se enlaza al catálogo
  // por nombre; si no, una sola línea con el total (paquete).
  const lineas = lineasDesdeTexto(f.servicios, f.precioDesglose, f.facturado);
  if (lineas.length > 1 && lineas.every((l) => l.monto != null)) {
    const cat = await consulta(`select clave, lower(nombre) nombre from public.servicio_catalogo where activo = true`);
    const porNombre = new Map(cat.map((c: Record<string, unknown>) => [String(c.nombre), String(c.clave)]));
    return lineas.map((l) => ({ id: null, servicioClave: porNombre.get(l.concepto.toLowerCase()) ?? null, concepto: l.concepto, monto: l.monto! }));
  }
  return [{ id: null, servicioClave: f.servicioClave, concepto: f.servicios ?? "Servicio", monto: f.facturado }];
}

/** Líneas (concepto + monto) de varias facturas, para el detalle al pasar el cursor
 *  en Facturación. Usa los ítems guardados; si no hay, las reconstruye del texto. */
export async function lineasDeFacturas(filas: FacturaRow[]): Promise<Map<number, LineaServicio[]>> {
  const out = new Map<number, LineaServicio[]>();
  if (!filas.length) return out;
  await asegurarItemDetalle();
  const rows = await consulta(
    `select factura_id, concepto, monto, detalle from public.factura_item where factura_id = any($1::bigint[]) order by factura_id, orden, id`,
    [filas.map((f) => f.id)],
  );
  for (const r of rows as Record<string, unknown>[]) {
    const id = Number(r.factura_id);
    if (!out.has(id)) out.set(id, []);
    out.get(id)!.push({ concepto: String(r.concepto), monto: num(r.monto), detalle: (r.detalle as string) ?? null });
  }
  for (const f of filas) if (!out.has(f.id)) out.set(f.id, lineasDesdeTexto(f.servicios, f.precioDesglose, f.facturado));
  return out;
}

/** Historial de todas las facturas de un cliente (por nombre), viejo→nuevo. */
export async function historialCliente(nombre: string): Promise<FacturaRow[]> {
  const rows = await consulta(
    `select * from public.factura_mensual where lower(trim(cliente_nombre)) = lower(trim($1)) order by mes`,
    [nombre],
  );
  return rows.map(mapRow);
}

/** Clientes existentes (para enlazar la factura con un cliente Leadtion/Membresías). */
export async function clientesParaFactura(): Promise<{ id: number; nombre: string }[]> {
  const rows = await consulta(`select id, nombre from public.clientes order by nombre`);
  return rows.map((r) => ({ id: Number(r.id), nombre: String(r.nombre) }));
}
