import "server-only";
import { cache } from "react";
import { consulta, transaccion } from "@/lib/db";
import { tasaUsdCop, tasaDelMes } from "@/lib/fx";
import { calcLLC, calcCOL } from "@/lib/facturacion-calc";
import { primerDiaMes, mesActualISO } from "@/lib/facturacion";
import { calcularPnL, proyeccionLeadtionMes } from "@/lib/pnl";
import { CC_VALIDA_SQL } from "@/lib/comercial";

export interface EgresoRow {
  id: number;
  mes: string;
  concepto: string;
  marca: string | null;
  fecha: string | null;
  valorUsd: number;
  valorCop: number | null;
  afectaUtilidad: boolean;
  categoria: string | null;
  subcategoria: string | null;
  automatico: boolean;
  /** Con qué se pagó (tarjeta/cuenta). */
  medioPago?: string | null;
}

/**
 * Egresos automáticos del mes en curso/futuro. Dos partes:
 *  1) FIJOS (nómina + gastos): snapshot 1 sola vez (editable después; `resyncFijos
 *     MesActual` los refresca cuando cambias los catálogos).
 *  2) AUTO LEADTION (comisiones CS, referidos, API WhatsApp): se REFRESCAN en cada
 *     lectura desde su fuente (motor de comisiones, afiliados, clientes) para que
 *     estén siempre al día. No hace backfill de meses pasados.
 */
/**
 * Cuota mensual del crédito (Libre Inversión Bancolombia, en COP) como egreso fijo
 * del mes. Es fija y se paga cada mes, así que entra con los demás fijos.
 */
async function insertarCreditoDelMes(primer: string, tasa: number, q: typeof consulta = consulta) {
  await q(
    `insert into public.egreso_mensual (mes, concepto, marca, valor_usd, valor_cop, afecta_utilidad, categoria, subcategoria)
     select $1, 'Cuota crédito · ' || nombre, 'TRD', round((cuota/$2::numeric)::numeric,2), cuota, true, 'fijo', 'credito'
       from public.credito where activo and coalesce(cuota,0) > 0`,
    [primer, tasa],
  );
}

/**
 * Nómina FREELANCE del mes: pagos puntuales a colaboradores sin salario fijo
 * (valor_nomina = 0) que tienen un registro en REG (reg_pago) ese mes — p. ej.
 * Úrsula. Se reflejan como línea de nómina en Egresos (igual que un salario). Es la
 * contraparte en Egresos del pago que se agrega desde la ficha de Nómina. Solo
 * INSERTA (el que llama ya borró las filas 'fijo' del mes, o usa el sync dedicado).
 */
async function insertarNominaFreelance(primer: string, tasa: number, q: typeof consulta = consulta) {
  await q(
    `insert into public.egreso_mensual (mes, concepto, marca, valor_usd, valor_cop, afecta_utilidad, categoria, subcategoria)
     select $1, c.nombre, coalesce(c.area,'Freelance'),
            round((p.pago_fijo/$2::numeric)::numeric,2), p.pago_fijo, true, 'fijo', 'nomina'
       from public.reg_pago p
       join public.colaboradores c on c.id = p.colaborador_id
      where p.mes = $1 and coalesce(c.valor_nomina,0) = 0 and coalesce(p.pago_fijo,0) > 0`,
    [primer, tasa],
  );
}

/**
 * Sincroniza la nómina freelance de un mes (cualquiera, pasado o en curso) en
 * Egresos: borra las líneas de nómina freelance de ese mes y las reinserta desde
 * REG. No toca la nómina de salario fijo. La usa la ficha de Nómina al agregar un
 * pago puntual para que aparezca en Egresos y en el cuadro de nómina de ese mes.
 */
export async function sincronizarNominaFreelanceMes(mes: string): Promise<void> {
  const primer = primerDiaMes(mes);
  const { cop: tasa } = await tasaUsdCop();
  await consulta(
    `delete from public.egreso_mensual em
       using public.colaboradores c
      where em.mes = $1 and em.categoria = 'fijo' and em.subcategoria = 'nomina'
        and em.concepto = c.nombre and coalesce(c.valor_nomina,0) = 0`,
    [primer],
  );
  await insertarNominaFreelance(primer, tasa);
}

export const asegurarEgresosFijosDelMes = cache(async (mes: string): Promise<number> => {
  const primer = primerDiaMes(mes);
  // Lo lento (tasa en vivo, P&L de Leadtion) se calcula ANTES de tomar el candado.
  const enCurso = primer >= primerDiaMes(mesActualISO());
  const tasa = enCurso ? (await tasaUsdCop()).cop : 0;
  const pnl = mes.slice(0, 7) === mesActualISO() ? await calcularPnL() : null;

  // Todo el "borrar y volver a insertar" va en UNA transacción con candado por mes:
  // dos pantallas abiertas a la vez (Resumen, Egresos, Liquidación) no duplican filas.
  return transaccion(async (q) => {
  // 0) COMISIONES EQUIPO COMERCIAL: egreso derivado de `comision_comercial` del mes.
  //    Aplica a CUALQUIER mes (una venta pasada deja su comisión en su propio mes),
  //    por eso va antes del corte de backfill. Es agencia-wide (NO Operación Leadtion).
  await q(`delete from public.egreso_mensual where mes = $1 and categoria = 'comision_comercial'`, [primer]);
  {
    // Una fila por comercial: concepto = su nombre, marca = "N cuentas".
    const cc = await q(
      `select co.nombre, count(*)::int n, coalesce(sum(cc.monto_usd),0)::float t
         from public.comision_comercial cc
         join public.colaboradores co on co.id = cc.colaborador_id
        where to_char(cc.mes,'YYYY-MM') = $1 and ${CC_VALIDA_SQL}
        group by co.nombre order by t desc`,
      [mes.slice(0, 7)],
    );
    for (const row of cc as Record<string, unknown>[]) {
      const t = Number(row.t ?? 0);
      if (t <= 0) continue;
      await q(
        `insert into public.egreso_mensual (mes, concepto, marca, valor_usd, afecta_utilidad, categoria)
         values ($1, $2, $3, $4, true, 'comision_comercial')`,
        [primer, String(row.nombre), `${Number(row.n)} cuenta${Number(row.n) === 1 ? "" : "s"}`, Math.round(t * 100) / 100],
      );
    }
  }

  if (!enCurso) return 0; // no backfill histórico (fijos)

  // 1) FIJOS: snapshot 1 vez.
  const yaFijo = await q(`select 1 from public.egreso_mensual where mes = $1 and categoria = 'fijo' limit 1`, [primer]);
  if (yaFijo.length === 0) {
    await q(
      `insert into public.egreso_mensual (mes, concepto, marca, valor_usd, valor_cop, afecta_utilidad, categoria, subcategoria)
       select $1, nombre, coalesce(area,'Equipo'),
              round((coalesce(case when to_char(fecha_inicio_contrato,'YYYY-MM')=to_char($1::date,'YYYY-MM') and valor_primer_mes is not null then valor_primer_mes else valor_nomina end,0)/$2::numeric)::numeric,2),
              coalesce(case when to_char(fecha_inicio_contrato,'YYYY-MM')=to_char($1::date,'YYYY-MM') and valor_primer_mes is not null then valor_primer_mes else valor_nomina end,0),
              true, 'fijo', 'nomina'
         from public.colaboradores where activo and coalesce(valor_nomina,0) > 0`,
      [primer, tasa],
    );
    // "share" = valor mensual × % que asume la empresa. Las herramientas POR PERSONA
    // (por_persona) multiplican el valor por el nº de personas activas en nómina fija.
    await q(
      `insert into public.egreso_mensual (mes, concepto, marca, valor_usd, valor_cop, afecta_utilidad, categoria, subcategoria, gasto_fijo_id)
       select $1, nombre, 'TRD',
          round(( ((valor * case when por_persona then (select count(*) from public.colaboradores where activo and coalesce(valor_nomina,0)>0) else 1 end) / case when recurrencia='anual' then 12 when recurrencia='diario' then (1.0/30) else 1 end)
                  * (coalesce(porcentaje_reparto,100)/100.0)
                  / case when moneda='COP' then $2::numeric else 1 end )::numeric, 2),
          case when moneda='COP'
               then round(( ((valor * case when por_persona then (select count(*) from public.colaboradores where activo and coalesce(valor_nomina,0)>0) else 1 end) / case when recurrencia='anual' then 12 when recurrencia='diario' then (1.0/30) else 1 end)
                            * (coalesce(porcentaje_reparto,100)/100.0) )::numeric, 2)
               else null end,
          true, 'fijo', categoria, id
         from public.gasto_fijo
        where activo and afecta_utilidad and categoria <> 'paso_dinero'
          and (recurrencia='mensual' or (recurrencia='anual' and amortizar) or recurrencia='diario')`,
      [primer, tasa],
    );
    await insertarCreditoDelMes(primer, tasa, q);
    await insertarNominaFreelance(primer, tasa, q);
  }

  // 2) AUTO LEADTION (solo mes en curso): comisiones CS, comisiones afiliados y API
  //    incluida se toman del P&L NATIVO de Leadtion (calcularPnL), así Egresos cuadra
  //    con el dashboard de Leadtion. NO se toma GoHighLevel (ya está en Herramientas)
  //    ni la nómina de pnl (la madre tiene la suya). Se refrescan en cada lectura.
  await q(`delete from public.egreso_mensual where mes = $1 and categoria in ('comision','referido','api')`, [primer]);
  if (pnl) {
    if (pnl.costos.comisionesCS > 0) {
      await q(
        `insert into public.egreso_mensual (mes, concepto, marca, valor_usd, afecta_utilidad, categoria)
         values ($1, 'Comisiones CS Team', 'Leadtion', $2, true, 'comision')`,
        [primer, pnl.costos.comisionesCS],
      );
    }
    if (pnl.costos.comisionesAfiliados > 0) {
      await q(
        `insert into public.egreso_mensual (mes, concepto, marca, valor_usd, afecta_utilidad, categoria)
         values ($1, 'Comisiones afiliados (Leadtion)', 'Leadtion', $2, true, 'referido')`,
        [primer, pnl.costos.comisionesAfiliados],
      );
    }
    if (pnl.costos.apisIncluidas > 0) {
      await q(
        `insert into public.egreso_mensual (mes, concepto, marca, valor_usd, afecta_utilidad, categoria)
         values ($1, $2, 'Leadtion', $3, true, 'api')`,
        [primer, `API WhatsApp (${pnl.costos.apisIncluidasCuentas} cuentas × $10)`, pnl.costos.apisIncluidas],
      );
    }
  }
  return 1;
  }, `egresos-auto:${primer}`);
});
/**
 * Al agregar una persona (colaborador) o un gasto fijo (herramienta/operativo) en
 * su catálogo madre, refleja esa línea en el MES EN CURSO si ese mes ya tiene el
 * snapshot de fijos (para que aparezca de una en Egresos). No toca meses pasados;
 * los meses futuros la toman solos al abrirse (asegurarEgresosFijosDelMes).
 */
export async function sincronizarFijoMesActual(tipo: "nomina" | "gasto", id: number): Promise<void> {
  const primer = primerDiaMes(mesActualISO());
  const ya = await consulta(`select 1 from public.egreso_mensual where mes = $1 and categoria = 'fijo' limit 1`, [primer]);
  if (ya.length === 0) return; // el mes aún no tiene snapshot: lo tomará al abrir Egresos
  const { cop: tasa } = await tasaUsdCop();
  if (tipo === "nomina") {
    await consulta(
      `insert into public.egreso_mensual (mes, concepto, marca, valor_usd, valor_cop, afecta_utilidad, categoria, subcategoria)
       select $1, nombre, coalesce(area,'Equipo'),
              round((coalesce(case when to_char(fecha_inicio_contrato,'YYYY-MM')=to_char($1::date,'YYYY-MM') and valor_primer_mes is not null then valor_primer_mes else valor_nomina end,0)/$2::numeric)::numeric,2),
              coalesce(case when to_char(fecha_inicio_contrato,'YYYY-MM')=to_char($1::date,'YYYY-MM') and valor_primer_mes is not null then valor_primer_mes else valor_nomina end,0),
              true, 'fijo', 'nomina'
         from public.colaboradores where id = $3 and activo and coalesce(valor_nomina,0) > 0`,
      [primer, tasa, id],
    );
  } else {
    await consulta(
      `insert into public.egreso_mensual (mes, concepto, marca, valor_usd, valor_cop, afecta_utilidad, categoria, subcategoria, gasto_fijo_id)
       select $1, nombre, 'TRD',
          round(( ((valor * case when por_persona then (select count(*) from public.colaboradores where activo and coalesce(valor_nomina,0)>0) else 1 end) / case when recurrencia='anual' then 12 when recurrencia='diario' then (1.0/30) else 1 end)
                  * (coalesce(porcentaje_reparto,100)/100.0) / case when moneda='COP' then $2::numeric else 1 end )::numeric, 2),
          case when moneda='COP'
               then round(( ((valor * case when por_persona then (select count(*) from public.colaboradores where activo and coalesce(valor_nomina,0)>0) else 1 end) / case when recurrencia='anual' then 12 when recurrencia='diario' then (1.0/30) else 1 end)
                            * (coalesce(porcentaje_reparto,100)/100.0) )::numeric, 2)
               else null end,
          true, 'fijo', categoria, id
         from public.gasto_fijo
        where id = $3 and activo and afecta_utilidad and categoria <> 'paso_dinero'
          and (recurrencia='mensual' or (recurrencia='anual' and amortizar) or recurrencia='diario')`,
      [primer, tasa, id],
    );
  }
}

/**
 * Re-sincroniza los egresos FIJOS del MES EN CURSO con la fuente (colaboradores +
 * gasto_fijo). Se llama tras crear/editar/activar/eliminar en Nómina, Herramientas
 * u Operativos, para que los cambios (área, salario, valor, activo) se reflejen ya
 * en Egresos y en el total del mes. NO toca meses pasados. Solo actúa si el mes ya
 * fue snapshotteado (si no, `asegurarEgresosFijosDelMes` lo tomará fresco al abrir,
 * incluyendo comisiones/referidos).
 */
export async function resyncFijosMesActual(): Promise<void> {
  const primer = primerDiaMes(mesActualISO());
  const ya = await consulta(`select 1 from public.egreso_mensual where mes = $1 and categoria = 'fijo' limit 1`, [primer]);
  if (ya.length === 0) return;
  const { cop: tasa } = await tasaUsdCop();
  await consulta(`delete from public.egreso_mensual where mes = $1 and categoria = 'fijo'`, [primer]);
  await consulta(
    `insert into public.egreso_mensual (mes, concepto, marca, valor_usd, valor_cop, afecta_utilidad, categoria, subcategoria)
     select $1, nombre, coalesce(area,'Equipo'), round((valor_nomina/$2::numeric)::numeric,2), valor_nomina, true, 'fijo', 'nomina'
       from public.colaboradores where activo and coalesce(valor_nomina,0) > 0`,
    [primer, tasa],
  );
  await consulta(
    `insert into public.egreso_mensual (mes, concepto, marca, valor_usd, valor_cop, afecta_utilidad, categoria, subcategoria, gasto_fijo_id)
     select $1, nombre, 'TRD',
        round(( ((valor * case when por_persona then (select count(*) from public.colaboradores where activo and coalesce(valor_nomina,0)>0) else 1 end) / case when recurrencia='anual' then 12 when recurrencia='diario' then (1.0/30) else 1 end)
                * (coalesce(porcentaje_reparto,100)/100.0)
                / case when moneda='COP' then $2::numeric else 1 end )::numeric, 2),
        case when moneda='COP'
             then round(( ((valor * case when por_persona then (select count(*) from public.colaboradores where activo and coalesce(valor_nomina,0)>0) else 1 end) / case when recurrencia='anual' then 12 when recurrencia='diario' then (1.0/30) else 1 end)
                          * (coalesce(porcentaje_reparto,100)/100.0) )::numeric, 2)
             else null end,
        true, 'fijo', categoria, id
       from public.gasto_fijo
      where activo and afecta_utilidad and categoria <> 'paso_dinero'
        and (recurrencia='mensual' or (recurrencia='anual' and amortizar) or recurrencia='diario')`,
    [primer, tasa],
  );
  await insertarCreditoDelMes(primer, tasa);
  await insertarNominaFreelance(primer, tasa);
}

export interface IngresoRow {
  id: number;
  mes: string;
  concepto: string;
  fecha: string | null;
  /** NETO que entra (ya sin comisión de pasarela): es lo que suman Resumen, P&L e informe. */
  valorUsd: number;
  /** Lo que pagó el cliente antes de la pasarela (null en ingresos viejos). */
  brutoUsd: number | null;
  medio: string | null;
  categoria: string | null;
}

const num = (v: unknown): number => (v == null ? 0 : Number(v));
const toISO = (v: unknown): string | null =>
  v == null ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export async function egresosDelMes(mes: string): Promise<EgresoRow[]> {
  const rows = await consulta(
    `select * from public.egreso_mensual where mes = $1 order by afecta_utilidad desc, valor_usd desc`,
    [primerDiaMes(mes)],
  );
  return rows.map((r: Record<string, unknown>) => ({
    id: Number(r.id), mes: toISO(r.mes)!.slice(0, 7), concepto: String(r.concepto),
    marca: (r.marca as string) ?? null, fecha: toISO(r.fecha), valorUsd: num(r.valor_usd),
    valorCop: r.valor_cop != null ? Number(r.valor_cop) : null,
    afectaUtilidad: Boolean(r.afecta_utilidad), categoria: (r.categoria as string) ?? null,
    subcategoria: (r.subcategoria as string) ?? null,
    automatico: Boolean(r.automatico),
    medioPago: (r.medio_pago as string) ?? null,
  }));
}

export async function otrosIngresosDelMes(mes: string): Promise<IngresoRow[]> {
  const rows = await consulta(
    `select * from public.ingreso_mensual where mes = $1 order by valor_usd desc`,
    [primerDiaMes(mes)],
  );
  return rows.map((r: Record<string, unknown>) => ({
    id: Number(r.id), mes: toISO(r.mes)!.slice(0, 7), concepto: String(r.concepto),
    fecha: toISO(r.fecha), valorUsd: num(r.valor_usd), categoria: (r.categoria as string) ?? null,
    brutoUsd: r.bruto_usd != null ? Number(r.bruto_usd) : null, medio: (r.medio as string) ?? null,
  }));
}

/** Migración 0076 (idempotente): medio de pago y valor bruto de los otros ingresos. */
export async function asegurarIngresoMedio(): Promise<void> {
  await consulta(`alter table public.ingreso_mensual add column if not exists medio text`);
  await consulta(`alter table public.ingreso_mensual add column if not exists bruto_usd numeric(14,2)`);
}

export interface ResumenMes {
  tasa: number;
  ingresos: {
    clientesUsa: number;
    clientesCol: number;
    /** Colombia en pesos: antes de IVA (lo que es ingreso), IVA (se cobra, no es ganancia) y total cobrado. */
    colombiaCop: { antes: number; iva: number; conIva: number };
    otros: IngresoRow[];
    /** Ingreso Leadtion de membresías + soporte (licencias estándar y con soporte);
     *  NO incluye servicios (esos se facturan por la LLC). = dato del dashboard. */
    leadtion: number;
    /** Ganancia de las APIs de WhatsApp vendidas ($2 por cuenta). Automático desde Membresías. */
    apiVendida: number;
    apiVendidaCuentas: number;
    /** Reselling reportado (manual, categoría 'reselling' en otros ingresos). */
    reselling: number;
    total: number;
    porFuente: { etiqueta: string; valor: number }[];
  };
  egresos: {
    afectanUtilidad: EgresoRow[];
    saleDeCaja: EgresoRow[];
    totalAfectan: number;
    totalCaja: number;
  };
  /** Recurrencia de la facturación de clientes (base fija vs. del momento), en USD neto. */
  recurrencia: { fijaNeto: number; fijaClientes: number; momentoNeto: number; momentoClientes: number };
  utilidadBruta: number;
  diezmo: number;
  utilidadNeta: number;
  margen: number;
  /** Inversiones y gastos con la utilidad (incluye diezmo) según el cuadro oficial
   *  (caja_mensual) si el mes tiene fila; si no, el total de caja computado. */
  cajaOficial: number;
}

const DIEZMO_PCT = 0.1;

/**
 * Resumen del mes (cuadro madre): ingresos por cliente (facturas neto) + otros
 * ingresos, menos egresos que afectan la utilidad → utilidad bruta − diezmo
 * (automático 10%, sale de caja) → utilidad neta. Los egresos "sale de caja"
 * (incluido el diezmo) no bajan la utilidad; bajan la caja.
 */
export async function resumenDelMes(mes: string): Promise<ResumenMes> {
  await asegurarEgresosFijosDelMes(mes); // fijos del mes en curso/futuro (idempotente)
  const primer = primerDiaMes(mes);
  const [facturas, fx, otros, egresos, cajaSnap] = await Promise.all([
    consulta(`select entidad, facturado, medio, iva_pct, estado, tasa, recurrente from public.factura_mensual where mes = $1`, [primer]),
    tasaDelMes(mes), // meses liquidados → tasa pactada fija; en curso → viva
    otrosIngresosDelMes(mes),
    egresosDelMes(mes),
    consulta(`select inversiones from public.caja_mensual where mes = $1`, [primer]),
  ]);
  const tasa = fx.cop;

  let clientesUsa = 0, clientesCol = 0;
  const colombiaCop = { antes: 0, iva: 0, conIva: 0 };
  // Recurrencia: separa la facturación de clientes recurrentes (base fija) vs del momento.
  let fijaNeto = 0, fijaN = 0, momentoNeto = 0, momentoN = 0;
  for (const f of facturas as Record<string, unknown>[]) {
    if (String(f.estado) === "anulado") continue;
    const neto = f.entidad === "LLC"
      ? calcLLC(num(f.facturado), (f.medio as string) ?? null).neto
      : calcCOL(num(f.facturado), num(f.iva_pct), f.tasa != null ? Number(f.tasa) : tasa).netoUsd;
    if (f.entidad === "LLC") clientesUsa += neto;
    else {
      clientesCol += neto;
      const c = calcCOL(num(f.facturado), num(f.iva_pct), 1);
      colombiaCop.antes += num(f.facturado); colombiaCop.iva += c.iva; colombiaCop.conIva += c.copConIva;
    }
    if (Boolean(f.recurrente)) { fijaNeto += neto; fijaN += 1; } else { momentoNeto += neto; momentoN += 1; }
  }
  clientesUsa = r2(clientesUsa); clientesCol = r2(clientesCol);
  fijaNeto = r2(fijaNeto); momentoNeto = r2(momentoNeto);
  // Reselling (manual) va en su propia línea; el resto de "otros" queda aparte.
  const reselling = r2(otros.filter((o) => o.categoria === "reselling").reduce((s, o) => s + o.valorUsd, 0));
  const otrosSinResel = otros.filter((o) => o.categoria !== "reselling");
  const otrosTotal = r2(otrosSinResel.reduce((s, x) => s + x.valorUsd, 0));

  // Ingreso Leadtion automático (licencias+soporte, API vendida): en vivo para el
  // mes en curso/futuro; los meses cerrados leen la foto guardada (leadtion_mes).
  const { leadtion, apiVendida, apiVendidaCuentas } = await leadtionDelMes(mes);
  const totalIngresos = r2(clientesUsa + clientesCol + otrosTotal + reselling + leadtion + apiVendida);

  const afectan = egresos.filter((e) => e.afectaUtilidad);
  const caja = egresos.filter((e) => !e.afectaUtilidad);
  const totalAfectan = r2(afectan.reduce((s, e) => s + e.valorUsd, 0));

  const utilidadBruta = r2(totalIngresos - totalAfectan);
  const diezmo = r2(Math.max(0, utilidadBruta) * DIEZMO_PCT);
  const utilidadNeta = r2(utilidadBruta - diezmo);
  const margen = totalIngresos > 0 ? r2((utilidadNeta / totalIngresos) * 100) : 0;

  // Diezmo automático como línea "sale de caja" (virtual, no se guarda).
  const diezmoRow: EgresoRow = {
    id: -1, mes: mes.slice(0, 7), concepto: "Diezmo (10% sobre utilidad)", marca: "TRD",
    fecha: null, valorUsd: diezmo, valorCop: null, afectaUtilidad: false, categoria: "diezmo", subcategoria: null, automatico: true,
  };
  const totalCaja = r2(caja.reduce((s, e) => s + e.valorUsd, 0) + diezmo);
  const cajaOficial = (cajaSnap as Record<string, unknown>[]).length
    ? num((cajaSnap as Record<string, unknown>[])[0]!.inversiones) : totalCaja;

  return {
    tasa,
    ingresos: {
      clientesUsa, clientesCol, colombiaCop, otros: otrosSinResel, leadtion, apiVendida, apiVendidaCuentas, reselling, total: totalIngresos,
      porFuente: [
        { etiqueta: "Clientes USA", valor: clientesUsa },
        { etiqueta: "Clientes Colombia", valor: clientesCol },
        { etiqueta: "Leadtion (membresías + soporte)", valor: leadtion },
        { etiqueta: "API WhatsApp vendida", valor: apiVendida },
        { etiqueta: "Reselling (Leadtion)", valor: reselling },
        ...otrosSinResel.map((o) => ({ etiqueta: o.concepto, valor: o.valorUsd })),
      ].filter((x) => x.valor > 0),
    },
    egresos: { afectanUtilidad: afectan, saleDeCaja: [diezmoRow, ...caja], totalAfectan, totalCaja },
    recurrencia: { fijaNeto, fijaClientes: fijaN, momentoNeto, momentoClientes: momentoN },
    utilidadBruta, diezmo, utilidadNeta, margen, cajaOficial,
  };
}

/** "Sandra Guerra PA", "Sandra Guerra (Reactivación)", "Wilmar Sosa LLC" → misma persona. */
export const claveCliente = (n: string) =>
  n.replace(/\([^)]*\)/g, " ").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/\b(llc|p\.?a\.?)(?=\s|$)/g, " ").replace(/\s+/g, " ").trim();

interface LeadtionMes { leadtion: number; apiVendida: number; apiVendidaCuentas: number }

/**
 * Calcula en vivo el ingreso Leadtion automático de un mes desde Membresías.
 * - API WhatsApp vendida: INGRESO BRUTO ($12/cuenta) de las cuentas vendida activas.
 *   Su costo ($10 c/u) va en el egreso "API WhatsApp", no neteado aquí.
 * - MEMBRESÍAS + SOPORTE (licencias): estándar + con soporte de todas las cuentas
 *   activas. Es el dato del dashboard de Membresías, menos las membresías que ya van
 *   dentro de una factura del mes. NO incluye servicios
 *   (Agente IA / Reactivación): esos se facturan por la LLC y ya están en la
 *   Facturación del mes (contarlos aquí duplicaría).
 * Es foto de HOY: solo vale para el mes en curso (o el que acaba de cerrar).
 */
async function leadtionEnVivo(mes: string): Promise<LeadtionMes> {
  const [av, lineas, facturadas] = await Promise.all([
    consulta(
      `select coalesce(sum(api_valor) filter (where api_estado='vendida' and estado_actual='activo' and es_leadtion),0)::float ing,
              count(*) filter (where api_estado='vendida' and estado_actual='activo' and es_leadtion)::int n
         from public.clientes`,
    ),
    proyeccionLeadtionMes(mes.slice(0, 7)),
    // Membresías que YA van dentro de una factura del mes (ej. Wilmar): ese dinero entra
    // por la factura, así que se descuenta de la proyección para no contarlo dos veces.
    consulta(
      `select f.cliente_id, f.cliente_nombre, sum(i.monto)::float monto
         from public.factura_item i join public.factura_mensual f on f.id = i.factura_id
        where f.mes = $1 and coalesce(f.estado,'') <> 'anulado' and i.servicio_clave = 'membresia' and i.monto > 0
        group by f.cliente_id, f.cliente_nombre`,
      [primerDiaMes(mes)],
    ),
  ]);
  const licencias = lineas.filter((l) => l.categoria === "estandar" || l.categoria === "soporte");
  let yaFacturado = 0;
  for (const f of facturadas as Record<string, unknown>[]) {
    const l = licencias.find((x) => f.cliente_id != null ? x.clienteId === Number(f.cliente_id) : claveCliente(x.nombre) === claveCliente(String(f.cliente_nombre ?? "")));
    if (l) yaFacturado += Math.min(l.valor, Number(f.monto));
  }
  const ing = Number((av[0] as Record<string, unknown>)?.ing ?? 0);
  const apiVendidaCuentas = Number((av[0] as Record<string, unknown>)?.n ?? 0);
  return {
    leadtion: r2(licencias.reduce((s, l) => s + l.valor, 0) - yaFacturado),
    apiVendida: r2(ing), // ingreso bruto ($12 c/u); el costo $10 va en el egreso "API WhatsApp"
    apiVendidaCuentas,
  };
}

/** Guarda la foto del mes. `sobrescribir=false` solo la crea si no existe (cron). */
export async function guardarLeadtionMes(mes: string, sobrescribir = true): Promise<LeadtionMes> {
  const v = await leadtionEnVivo(mes);
  await consulta(
    `insert into public.leadtion_mes (mes, leadtion, api_vendida, api_cuentas, actualizado)
     values ($1, $2, $3, $4, now())
     on conflict (mes) do ${sobrescribir ? "update set leadtion = excluded.leadtion, api_vendida = excluded.api_vendida, api_cuentas = excluded.api_cuentas, actualizado = now()" : "nothing"}`,
    [primerDiaMes(mes), v.leadtion, v.apiVendida, v.apiVendidaCuentas],
  );
  return v;
}

/** Mes en curso: en vivo y actualiza la foto. Futuro: en vivo. Pasado: la foto (0 si no hay). */
async function leadtionDelMes(mes: string): Promise<LeadtionMes> {
  const ym = mes.slice(0, 7), actual = mesActualISO();
  if (ym === actual) return guardarLeadtionMes(ym);
  if (ym > actual) return leadtionEnVivo(ym);
  const rows = await consulta(`select leadtion, api_vendida, api_cuentas from public.leadtion_mes where mes = $1`, [primerDiaMes(ym)]);
  const r = rows[0] as Record<string, unknown> | undefined;
  return { leadtion: num(r?.leadtion), apiVendida: num(r?.api_vendida), apiVendidaCuentas: Number(r?.api_cuentas ?? 0) };
}

export interface RecurrenciaMes { mes: string; fija: number; momento: number }

/**
 * Tendencia de recurrencia de los últimos `n` meses (incluye el mes en curso):
 * facturación NETA de clientes recurrentes (base fija) vs. del momento, por mes.
 * Sale de `factura_mensual.recurrente` — datos históricos reales, sin snapshots.
 */
export async function tendenciaRecurrencia(mesFin: string, n = 6): Promise<RecurrenciaMes[]> {
  const [ay, am] = primerDiaMes(mesFin).split("-").map(Number);
  const inicio = new Date(Date.UTC(ay!, (am! - 1) - (n - 1), 1));
  const inicioISO = `${inicio.getUTCFullYear()}-${String(inicio.getUTCMonth() + 1).padStart(2, "0")}-01`;
  const finISO = primerDiaMes(mesFin);
  const [rows, fx] = await Promise.all([
    consulta(
      `select to_char(mes,'YYYY-MM') mes, entidad, facturado, medio, iva_pct, tasa, coalesce(recurrente,false) rec
         from public.factura_mensual
        where mes >= $1 and mes <= $2 and coalesce(estado,'') <> 'anulado'`,
      [inicioISO, finISO],
    ),
    tasaUsdCop(),
  ]);
  const mapa = new Map<string, RecurrenciaMes>();
  for (let i = 0; i < n; i++) {
    const d = new Date(Date.UTC(ay!, (am! - 1) - (n - 1) + i, 1));
    const k = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    mapa.set(k, { mes: k, fija: 0, momento: 0 });
  }
  for (const r of rows as Record<string, unknown>[]) {
    const k = String(r.mes);
    const row = mapa.get(k);
    if (!row) continue;
    const neto = r.entidad === "LLC"
      ? calcLLC(num(r.facturado), (r.medio as string) ?? null).neto
      : calcCOL(num(r.facturado), num(r.iva_pct), r.tasa != null ? Number(r.tasa) : fx.cop).netoUsd;
    if (Boolean(r.rec)) row.fija += neto; else row.momento += neto;
  }
  return [...mapa.values()].map((m) => ({ mes: m.mes, fija: r2(m.fija), momento: r2(m.momento) }));
}

export interface FilaCaja { mes: string; ingresos: number; egresos: number; utilidad: number; inversiones: number }
export interface FlujoCaja { filas: FilaCaja[]; utilAcum: number; invAcum: number; cajaDisponible: number }

/**
 * Caja LLC (espejo del cuadro del usuario). Por mes: ingresos, egresos,
 * utilidad (ingresos−egresos) e inversiones (salidas de caja). Usa la tabla
 * caja_mensual si el mes tiene fila; si no, lo calcula del sistema.
 * Caja disponible = Σ utilidad − Σ inversiones (desde enero).
 */
export async function flujoCaja(mesFin: string, desde = "2026-01"): Promise<FlujoCaja> {
  const [dy, dm] = desde.split("-").map(Number);
  const [fy, fm] = mesFin.split("-").map(Number);
  const meses: string[] = [];
  let y = dy!, m = dm!, guard = 0;
  while ((y < fy!) || (y === fy && m <= fm!)) {
    meses.push(`${y}-${String(m).padStart(2, "0")}`);
    m++; if (m > 12) { m = 1; y++; }
    if (++guard > 60) break;
  }
  const snap = await consulta(`select to_char(mes,'YYYY-MM') mes, ingresos, egresos, inversiones from public.caja_mensual`);
  const porMes = new Map<string, { ingresos: number; egresos: number; inversiones: number }>();
  for (const s of snap as Record<string, unknown>[]) {
    porMes.set(String(s.mes), { ingresos: num(s.ingresos), egresos: num(s.egresos), inversiones: num(s.inversiones) });
  }

  const filas: FilaCaja[] = [];
  let utilAcum = 0, invAcum = 0;
  for (const mm of meses) {
    let ingresos: number, egresos: number, inversiones: number;
    const s = porMes.get(mm);
    if (s) { ingresos = s.ingresos; egresos = s.egresos; inversiones = s.inversiones; }
    else {
      const r = await resumenDelMes(mm);
      ingresos = r.ingresos.total; egresos = r.egresos.totalAfectan; inversiones = r.egresos.totalCaja;
    }
    const utilidad = r2(ingresos - egresos);
    utilAcum = r2(utilAcum + utilidad);
    invAcum = r2(invAcum + inversiones);
    filas.push({ mes: mm, ingresos, egresos, utilidad, inversiones });
  }
  return { filas, utilAcum, invAcum, cajaDisponible: r2(utilAcum - invAcum) };
}

export interface PuntoMes { mes: string; ingresos: number; neta: number; egresosTotal: number; egresosUtilidad: number }

/** Serie por mes (últimos n) para las tendencias de ingresos y de egresos. */
export async function tendenciaMensual(mesFin: string, n = 8): Promise<PuntoMes[]> {
  const out: PuntoMes[] = [];
  const [ay, am] = primerDiaMes(mesFin).split("-").map(Number);
  const meses: string[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(ay!, am! - 1 - i, 1));
    meses.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
  }
  for (const m of meses) {
    const r = await resumenDelMes(m);
    out.push({
      mes: m, ingresos: r.ingresos.total, neta: r.utilidadNeta,
      egresosTotal: r2(r.egresos.totalAfectan + r.egresos.totalCaja), egresosUtilidad: r.egresos.totalAfectan,
    });
  }
  return out;
}
