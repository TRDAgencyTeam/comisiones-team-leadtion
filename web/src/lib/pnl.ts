import "server-only";
import { consulta } from "@/lib/db";
import { tasaDelMes } from "@/lib/fx";
import { dashboardAfiliados } from "@/lib/afiliados";
import { cargarResultados } from "@/lib/comisiones";
import { calendarioServicio, parseCuotasValores, SERVICIO_LABEL, type TipoServicio } from "@/lib/servicios";
import { mesHoyISO } from "@/lib/fecha";

/** P&L mensual del negocio Leadtion (ingresos vs costos, en USD). */

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** Devuelve el 'YYYY-MM' de sumar `n` meses a un 'YYYY-MM'. */
function mesConDesfaseMes(mesInicio: string, n: number): string {
  const [y, m] = mesInicio.split("-").map(Number);
  const d = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** Día de corte del cliente en un mes 'YYYY-MM' = día de su activación (acotado al
 *  último día del mes). Devuelve 'YYYY-MM-DD'. */
export function corteDelMesISO(mesYYYYMM: string, actIso: string | null): string {
  const [y, m] = mesYYYYMM.split("-").map(Number);
  const diasMes = new Date(Date.UTC(y!, m!, 0)).getUTCDate();
  const actDay = actIso ? Number(actIso.slice(8, 10)) : 1;
  const d = Math.min(actDay || 1, diasMes);
  return `${mesYYYYMM}-${String(d).padStart(2, "0")}`;
}

/** Un cliente CANCELADO no se cobra en un mes si canceló ANTES del corte de ese mes
 *  (la licencia/soporte se cobra el día de corte; si avisó/canceló antes, ese mes = $0). */
function cobraEsteMes(mes: string, actIso: string | null, cancelIso: string | null): boolean {
  if (!cancelIso) return true;
  return cancelIso >= corteDelMesISO(mes, actIso);
}

/** Último 'YYYY-MM' que se le cobra a un cliente cancelado (corte-consciente). */
export function ultimoMesCobrado(actIso: string | null, cancelIso: string | null): string | null {
  if (!cancelIso) return null;
  const cancelMes = cancelIso.slice(0, 7);
  return cancelIso >= corteDelMesISO(cancelMes, actIso) ? cancelMes : mesConDesfaseMes(cancelMes, -1);
}

export interface PnL {
  mes: string;
  tasa: { cop: number; enVivo: boolean };
  ingresos: {
    licencias: number;
    /**
     * Licencias cobradas ESTE mes, por ítem. Solo entran las cuentas a las que se
     * les cobra ese ítem este mes: las que están en servicio NO aparecen aquí (su
     * cobro está en Servicios). Agencia = cargo $0 (incluida en el marketing).
     */
    licenciasDetalle: {
      estandar: { n: number; total: number; clientes: { nombre: string; monto: number }[] };
      conSoporte: { n: number; total: number; clientes: { nombre: string; monto: number }[] };
      agencia: { n: number; total: number; clientes: { nombre: string }[] };
    };
    servicios: {
      agente_ai: number; reactivacion: number; level_up: number; total: number;
      detalle: { nombre: string; tipo: string; monto: number }[];
    };
    apiVendida: number; apiVendidaCuentas: number; apiVendidaGanancia: number;
    reselling: number; total: number;
  };
  costos: {
    nomina: number; ghl: number; apisIncluidas: number; apisIncluidasCuentas: number;
    comisionesAfiliados: number; comisionesCS: number; bonos: number; total: number;
    nominaDetalle: { nombre: string; cop: number; pct: number; usd: number }[];
  };
  neto: number;
  cuentasActivas: number;
}

export type CategoriaLeadtion = "estandar" | "soporte" | "servicio" | "agencia" | "pago_unico";
export interface LineaLeadtion {
  clienteId: number;
  nombre: string;
  esAgencia: boolean;
  /** En qué ítem cuenta ESTE cargo del mes. Un cliente puede generar varios cargos
   * (p. ej. reactivación mes 3 en "servicio" + Agente IA mes 3 en "soporte"). */
  categoria: CategoriaLeadtion;
  /** Monto de este cargo (cuenta una sola vez en su ítem). */
  valor: number;
  /** Tipo de servicio, solo cuando categoria = "servicio". */
  tipoServicio?: TipoServicio;
  /** De dónde salió el valor (para auditar). */
  fuenteValor?: string;
}

/**
 * Proyección del ingreso Leadtion del mes, POR CARGO (no por cliente): lo que se
 * cobra ese mes, clasificado en su ítem. No depende de que el cobro esté
 * registrado: una cuenta activa cuenta porque se cobrará según su corte.
 *
 * Reglas (confirmadas con Mauro):
 *  - Dentro de la ventana de un servicio manda el calendario, y cada mes cuenta
 *    en SU categoría: Agente IA mes 1 y Reactivación (todos los meses) = "servicio";
 *    Agente IA mes 3 = "soporte" (ya es su mensualidad); mes de garantía = $0 (no cuenta).
 *    Un cliente con dos servicios genera dos cargos (p. ej. $197 servicio + $157 soporte).
 *  - FUERA de toda ventana, la mensualidad base por VALOR: soporte explícito
 *    (cliente_soportes / soporte_valor) o valor_licencia_general > 69 (119/157) = "soporte";
 *    valor ≤ 69 (34/67/69) = "estandar"; sin valor = base $69 estándar.
 *  - `es_agencia` → un cargo "agencia" de $0 (la licencia va incluida en el marketing).
 */
interface PeriodoSoporte { desde: string; hasta: string | null; valor: number } // desde/hasta en 'YYYY-MM'
interface DatosLeadtion {
  clientes: Record<string, unknown>[];
  servicios: Record<string, unknown>[];
  soportesDe: Map<number, PeriodoSoporte[]>;
}

/** Valor de soporte EXPLÍCITO en un mes 'YYYY-MM' según los períodos (hasta null =
 *  indefinido). Devuelve el valor del período que cubre el mes (puede ser 0 = soporte
 *  DETENIDO), o null si no hay ningún período que lo cubra. Distinguir 0 de null es
 *  clave: un período en $0 corta el cobro (gana sobre el soporte del servicio y la
 *  base), mientras que "sin período" deja que el cálculo siga su curso normal. */
function soporteDelMes(periodos: PeriodoSoporte[] | undefined, mes: string): number | null {
  if (!periodos) return null;
  for (const p of periodos) {
    if (mes >= p.desde && mes <= (p.hasta ?? "9999-12")) return p.valor;
  }
  return null;
}

function agruparSoportes(rows: Record<string, unknown>[]): Map<number, PeriodoSoporte[]> {
  const m = new Map<number, PeriodoSoporte[]>();
  for (const s of rows) {
    const id = Number(s.cliente_id);
    const arr = m.get(id) ?? [];
    arr.push({ desde: String(s.desde), hasta: s.hasta ? String(s.hasta) : null, valor: Number(s.valor) });
    m.set(id, arr);
  }
  return m;
}

/** Asegura la columna agencia_hasta (migración 0073) una sola vez por instancia, para
 *  que el P&L no se caiga si la migración aún no se aplicó a mano. Idempotente. */
let esquemaAgenciaOk: Promise<void> | null = null;
function asegurarAgenciaHasta(): Promise<void> {
  if (!esquemaAgenciaOk) {
    esquemaAgenciaOk = consulta(`alter table public.clientes add column if not exists agencia_hasta date`)
      .then(() => undefined)
      .catch(() => undefined);
  }
  return esquemaAgenciaOk;
}

/** Trae UNA sola vez el maestro Leadtion (para clasificar uno o varios meses). */
async function fetchDatosLeadtion(): Promise<DatosLeadtion> {
  await asegurarAgenciaHasta();
  const [clientes, servicios, soportes] = await Promise.all([
    consulta(`select id, nombre, coalesce(es_agencia,false) es_agencia, coalesce(pago_unico,false) pago_unico,
                coalesce(soporte_valor,0) sop, coalesce(valor_licencia_general,0) licgen,
                to_char(fecha_activacion,'YYYY-MM') act, to_char(fecha_activacion,'YYYY-MM-DD') act_dia,
                to_char(agencia_desde,'YYYY-MM') ag_desde, to_char(agencia_hasta,'YYYY-MM') ag_hasta,
                to_char(fecha_cancelacion,'YYYY-MM-DD') cancel, to_char(fecha_pausa,'YYYY-MM-DD') pausa
                from public.clientes where estado_actual in ('activo','pausado') and es_leadtion`),
    consulta(`select cliente_id, tipo_servicio, to_char(mes_inicio,'YYYY-MM') mes_inicio, soporte_valor, precio_mes1, coalesce(cuotas_n,1) cuotas_n, cuotas_valores
                from public.cliente_servicios`),
    consulta(`select cliente_id, valor, to_char(desde,'YYYY-MM') desde, to_char(hasta,'YYYY-MM') hasta from public.cliente_soportes`),
  ]);
  return { clientes, servicios, soportesDe: agruparSoportes(soportes) };
}

/** Clasifica los cargos Leadtion de un mes a partir de datos ya cargados (sin DB). */
function clasificarCargosMes(d: DatosLeadtion, mes: string): LineaLeadtion[] {
  // Del calendario de cada servicio separamos la VENTA (mes 1, cuotas, reactivación)
  // del SOPORTE por defecto (ej. Agente IA mes 3 = $157). La venta manda siempre; el
  // soporte por defecto cede ante un período de soporte explícito (cliente_soportes).
  const ventaDe = new Map<number, { valor: number; tipoServicio: TipoServicio }[]>();
  const servSoporteDe = new Map<number, number>(); // soporte por defecto del servicio
  const enVentana = new Set<number>(); // tiene alguna entrada de calendario este mes (incl. garantía)
  for (const sv of d.servicios) {
    const tipo = String(sv.tipo_servicio) as TipoServicio;
    const cal = calendarioServicio(
      tipo,
      sv.soporte_valor == null ? null : Number(sv.soporte_valor),
      sv.precio_mes1 == null ? null : Number(sv.precio_mes1),
      sv.cuotas_n == null ? 1 : Number(sv.cuotas_n),
      parseCuotasValores(sv.cuotas_valores as string | null),
    );
    const inicio = (sv.mes_inicio instanceof Date ? sv.mes_inicio.toISOString() : String(sv.mes_inicio)).slice(0, 7);
    for (const e of cal) {
      if (mesConDesfaseMes(inicio, e.offset) !== mes) continue;
      const id = Number(sv.cliente_id);
      enVentana.add(id);
      if (e.categoria === "garantia" || e.valor <= 0) continue; // garantía: no genera cargo
      if (e.categoria === "soporte") {
        servSoporteDe.set(id, (servSoporteDe.get(id) ?? 0) + round2(e.valor));
      } else {
        const arr = ventaDe.get(id) ?? [];
        arr.push({ valor: round2(e.valor), tipoServicio: tipo });
        ventaDe.set(id, arr);
      }
    }
  }

  const lineas: LineaLeadtion[] = [];
  for (const c of d.clientes) {
    const id = Number(c.id);
    const nombre = String(c.nombre);
    const act = c.act ? String(c.act) : null;
    if (act != null && mes < act) continue; // aún no activo ese mes
    // Cancelado o PAUSADO antes del corte de este mes → no se cobra (ese mes queda en $0).
    // Fecha efectiva de baja = cancelación si está cancelado, o la fecha de pausa si está pausado.
    const bajaIso = ((c.cancel as string) ?? (c.pausa as string)) ?? null;
    if (!cobraEsteMes(mes, (c.act_dia as string) ?? null, bajaIso)) continue;

    // Pago único: el cliente cuenta como USUARIO Leadtion pero NO genera cobro mensual
    // (el ingreso entró una sola vez en su factura). El costo de API ($10) sí cuenta
    // aparte (apiIncluidaCount: cualquier activo con api_estado='incluida').
    if (Boolean(c.pago_unico)) {
      lineas.push({ clienteId: id, nombre, esAgencia: false, categoria: "pago_unico", valor: 0, fuenteValor: "pago único (sin cobro mensual)" });
      continue;
    }

    // Agencia por PERÍODO (corte-consciente): la licencia va incluida ($0) desde la
    // activación hasta agencia_hasta (primer mes SIN agencia; null = sigue). Así quitar
    // agencia NO reescribe los meses cerrados: los previos al corte siguen en $0 como
    // agencia, y desde el corte el cliente pasa a licencia/soporte normal. tuvoAgencia
    // cubre tanto a las agencias activas (es_agencia) como a las que ya cerraron (hasta).
    const agHasta = c.ag_hasta ? String(c.ag_hasta) : null;
    const tuvoAgencia = Boolean(c.es_agencia) || agHasta != null;
    if (tuvoAgencia && (agHasta == null || mes < agHasta)) {
      lineas.push({ clienteId: id, nombre, esAgencia: true, categoria: "agencia", valor: 0, fuenteValor: "incluida en marketing" });
      continue;
    }

    // 1) Venta de servicio este mes (mes 1 / cuota / reactivación) → manda siempre.
    const ventas = ventaDe.get(id);
    if (ventas && ventas.length > 0) {
      for (const v of ventas) {
        lineas.push({ clienteId: id, nombre, esAgencia: false, categoria: "servicio", valor: v.valor, tipoServicio: v.tipoServicio, fuenteValor: "calendario servicio" });
      }
      continue;
    }

    // 2) Período de soporte explícito (plan personalizado por fechas) → GANA sobre el
    //    soporte por defecto del servicio y sobre la garantía. Así se puede cambiar el
    //    plan de un cliente (ej. cancelar soporte y dejar licencia personalizada).
    const sopPeriodo = soporteDelMes(d.soportesDe.get(id), mes);
    if (sopPeriodo != null) {
      // Período explícito: si es > 0 genera el cargo de soporte; si es 0 el soporte
      // está DETENIDO para ese mes → no se cobra nada (y NO cae a la base $69).
      if (sopPeriodo > 0) {
        lineas.push({ clienteId: id, nombre, esAgencia: false, categoria: "soporte", valor: round2(sopPeriodo), fuenteValor: "cliente_soportes" });
      }
      continue;
    }

    // 3) Soporte por defecto del servicio (ej. Agente IA mes 3 $157) si no hay período.
    const servSop = servSoporteDe.get(id);
    if (servSop && servSop > 0) {
      lineas.push({ clienteId: id, nombre, esAgencia: false, categoria: "soporte", valor: round2(servSop), fuenteValor: "calendario servicio" });
      continue;
    }
    if (enVentana.has(id)) continue; // solo garantía este mes ($0)

    // 4) Fuera de ventana → mensualidad base: soporte del cliente, licencia o $69.
    const licgen = Number(c.licgen);
    const sopVal = Number(c.sop);
    if (sopVal > 0) {
      lineas.push({ clienteId: id, nombre, esAgencia: false, categoria: "soporte", valor: round2(sopVal), fuenteValor: "soporte_valor" });
    } else if (licgen > 0) {
      lineas.push({ clienteId: id, nombre, esAgencia: false, categoria: licgen <= 69 ? "estandar" : "soporte", valor: round2(licgen), fuenteValor: "valor_licencia_general" });
    } else {
      lineas.push({ clienteId: id, nombre, esAgencia: false, categoria: "estandar", valor: 69, fuenteValor: "base 69" });
    }
  }
  return lineas;
}

export async function proyeccionLeadtionMes(mes: string): Promise<LineaLeadtion[]> {
  return clasificarCargosMes(await fetchDatosLeadtion(), mes);
}

export interface MesHistorialCliente { mes: string; concepto: string; valor: number; categoria: CategoriaLeadtion | null }

/** Etiqueta legible del cargo de un mes (para el historial de un cliente). */
function conceptoLinea(l: LineaLeadtion): string {
  if (l.categoria === "servicio") return l.tipoServicio ? (SERVICIO_LABEL[l.tipoServicio] ?? "Servicio") : "Servicio";
  if (l.categoria === "soporte") return "Soporte";
  if (l.categoria === "agencia") return "Agencia (licencia incluida)";
  if (l.categoria === "pago_unico") return "Pago único (sin cobro mensual)";
  return "Licencia";
}

/**
 * Historial mensual de UN cliente según el MODELO DE CARGOS (fuente única): mes a
 * mes desde su activación hasta hoy (o hasta su cancelación), con lo que se le
 * cobra ese mes (servicio, soporte o licencia). Incluye la licencia mensual que
 * `pagos_mensuales` no persiste. Funciona aunque el cliente esté cancelado.
 */
export async function historialMensualCliente(clienteId: number): Promise<MesHistorialCliente[]> {
  await asegurarAgenciaHasta();
  const [cRows, sRows, sopRows, pagoRows] = await Promise.all([
    consulta(`select id, nombre, coalesce(es_agencia,false) es_agencia, coalesce(soporte_valor,0) sop,
                coalesce(valor_licencia_general,0) licgen, to_char(fecha_activacion,'YYYY-MM') act,
                to_char(fecha_activacion,'YYYY-MM-DD') act_dia, to_char(fecha_cancelacion,'YYYY-MM-DD') cancel,
                to_char(agencia_desde,'YYYY-MM') ag_desde, to_char(agencia_hasta,'YYYY-MM') ag_hasta,
                to_char(fecha_pausa,'YYYY-MM-DD') pausa
                from public.clientes where id=$1`, [clienteId]),
    consulta(`select cliente_id, tipo_servicio, to_char(mes_inicio,'YYYY-MM') mes_inicio, soporte_valor, precio_mes1, coalesce(cuotas_n,1) cuotas_n, cuotas_valores
                from public.cliente_servicios where cliente_id=$1`, [clienteId]),
    consulta(`select cliente_id, valor, to_char(desde,'YYYY-MM') desde, to_char(hasta,'YYYY-MM') hasta from public.cliente_soportes where cliente_id=$1`, [clienteId]),
    // Pagos REALES registrados (incl. importados de Stripe): mandan sobre la proyección.
    consulta(`select to_char(mes,'YYYY-MM') mes, valor, origen, detalle from public.pagos_mensuales where cliente_id=$1 and valor is not null`, [clienteId]),
  ]);
  const pagoReal = new Map<string, { valor: number; origen: string | null; detalle: string | null }>();
  for (const p of pagoRows as Record<string, unknown>[]) pagoReal.set(String(p.mes), { valor: Number(p.valor), origen: (p.origen as string) ?? null, detalle: (p.detalle as string) ?? null });
  const cli = cRows[0] as Record<string, unknown> | undefined;
  if (!cli || !cli.act) return [];
  const d: DatosLeadtion = { clientes: cRows as Record<string, unknown>[], servicios: sRows as Record<string, unknown>[], soportesDe: agruparSoportes(sopRows as Record<string, unknown>[]) };
  const act = String(cli.act).slice(0, 7);
  const hoy = mesHoyISO();
  // Si está cancelado o PAUSADO, el historial llega hasta el último mes COBRADO
  // (corte-consciente): si la baja fue antes del corte de ese mes, ese mes no se cobra.
  const bajaIso = ((cli.cancel as string) ?? (cli.pausa as string)) ?? null;
  const ultimo = ultimoMesCobrado((cli.act_dia as string) ?? null, bajaIso);
  const fin = ultimo && ultimo < hoy ? ultimo : hoy;
  const out: MesHistorialCliente[] = [];
  let mes = act, guard = 0;
  while (mes <= fin && guard++ < 72) {
    const real = pagoReal.get(mes);
    if (real && (real.origen === "stripe" || real.origen === "manual")) {
      // Pago real registrado (importado de Stripe o ajustado a mano): manda sobre la proyección.
      out.push({ mes, concepto: real.detalle || "Pago registrado (Stripe)", valor: round2(real.valor), categoria: null });
    } else {
      const lineas = clasificarCargosMes(d, mes);
      const valor = round2(lineas.reduce((s, l) => s + l.valor, 0));
      const concepto = lineas.length ? [...new Set(lineas.map(conceptoLinea))].join(" + ") : "Garantía";
      out.push({ mes, concepto, valor, categoria: lineas[0]?.categoria ?? null });
    }
    mes = mesConDesfaseMes(mes, 1);
  }
  return out;
}

export interface IngresoLeadtionMes { mes: string; licencia: number; servicio: number; total: number }

/**
 * Ingreso Leadtion de los últimos `nMeses` con el MISMO modelo de cargos que el
 * dashboard: licencia = estándar + soporte; servicio = servicios (Agente IA mes 1,
 * Reactivación, Level Up mes 1). El mes que un cliente está en servicio NO aporta
 * licencia (el valor full del servicio ya la incluye). Una sola carga de datos.
 */
export async function ingresosLeadtionPorMes(nMeses = 12): Promise<IngresoLeadtionMes[]> {
  const d = await fetchDatosLeadtion();
  const hoy = new Date();
  const out: IngresoLeadtionMes[] = [];
  for (let i = nMeses - 1; i >= 0; i--) {
    const dt = new Date(Date.UTC(hoy.getFullYear(), hoy.getMonth() - i, 1));
    const mes = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}`;
    const lineas = clasificarCargosMes(d, mes);
    let licencia = 0, servicio = 0;
    for (const l of lineas) {
      if (l.categoria === "servicio") servicio += l.valor;
      else if (l.categoria === "estandar" || l.categoria === "soporte") licencia += l.valor;
    }
    out.push({ mes, licencia: round2(licencia), servicio: round2(servicio), total: round2(licencia + servicio) });
  }
  return out;
}

export async function calcularPnL(now = new Date()): Promise<PnL> {
  const mes = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const finMes = new Date(now.getFullYear(), now.getMonth() + 1, 0).toISOString().slice(0, 10);

  const [fx, lineasLead, apiRows, cfgRows, reselRows, activasRows, bonoRows, afil, cs] = await Promise.all([
    tasaDelMes(mes), // mes liquidado → tasa pactada fija; en curso → viva
    // Ingreso Leadtion del mes por cargo (licencias, soporte y servicios).
    proyeccionLeadtionMes(mes),
    // API: cada cuenta con WhatsApp nos cuesta $10. "incluida" = API dentro del $69;
    // "vendida" = se revende a $12 (también cuesta $10); "ninguna" = SIN WhatsApp (NO
    // cuesta). Antes se asumía que toda cuenta tenía API; ahora 'ninguna' la excluye del
    // costo, para poder sacar las cuentas que no tienen WhatsApp activo.
    consulta(`select coalesce(sum(api_valor) filter (where api_estado='vendida' and estado_actual='activo' and es_leadtion),0)::float vendida_ingreso,
                     count(*) filter (where api_estado='vendida' and estado_actual='activo' and es_leadtion)::int vendida_n,
                     count(*) filter (where estado_actual='activo' and es_leadtion and api_estado='incluida')::int incluida
                from public.clientes`),
    consulta(`select clave, valor from public.config_negocio`),
    // Reselling: ahora se reporta en Facturación → otros ingresos (categoría 'reselling').
    consulta(`select coalesce(sum(valor_usd),0)::float monto from public.ingreso_mensual where categoria='reselling' and to_char(mes,'YYYY-MM')=$1`, [mes]),
    consulta(`select count(*) filter (where estado_actual='activo' and es_leadtion)::int n from public.clientes`),
    consulta(`select coalesce(sum(bono_reactivacion),0)::float t from public.clientes where bono_reactivacion is not null and to_char(fecha_activacion,'YYYY-MM')=$1`, [mes]),
    dashboardAfiliados(now),
    cargarResultados(finMes),
  ]);

  // Comisiones CS = lo PENDIENTE por pagar al equipo, al mismo corte (fin de mes)
  // que el panel de comisiones y los portales. Así el P&L cuadra con lo que se
  // paga realmente (no solo los hitos cuya fecha cae dentro del mes).
  const comisionesCS = round2(cs.reduce((s, r) => s + r.totalPendiente, 0));
  const bonos = round2(Number(bonoRows[0]?.t ?? 0));

  const cfg: Record<string, number> = {};
  for (const r of cfgRows) cfg[String(r.clave)] = Number(r.valor);
  const cop = fx.cop;

  // Nómina dedicada a Leadtion. Daniel pasó 100% a agencia (ya no suma a Leadtion):
  // solo Andrés (60%) y Alejandro (100%).
  const nominaDetalle = [
    { nombre: "Andrés", cop: cfg.nomina_andres_cop ?? 0, pct: cfg.nomina_andres_pct ?? 0 },
    { nombre: "Alejandro", cop: cfg.nomina_alejandro_cop ?? 0, pct: cfg.nomina_alejandro_pct ?? 0 },
  ].map((n) => ({ ...n, usd: round2((n.cop * (n.pct / 100)) / cop) }));
  const nomina = round2(nominaDetalle.reduce((s, n) => s + n.usd, 0));

  const apiVendidaIngreso = Number(apiRows[0]?.vendida_ingreso ?? 0);
  const apiVendidaCuentas = Number(apiRows[0]?.vendida_n ?? 0);
  const apiIncluidaCount = Number(apiRows[0]?.incluida ?? 0);
  const ghl = cfg.ghl_mensual_usd ?? 497;
  // Costo de API = TODAS las cuentas Leadtion con API × $10: incluidas + las revendidas
  // (también nos cuestan $10) + las cuentas propias de la agencia (TRD, config
  // `api_cuentas_extra`, default 1). La reventa se muestra como ingreso bruto aparte,
  // no neteada, para que el costo total quede visible y cuadre con GHL.
  const apiCuentasExtra = cfg.api_cuentas_extra ?? 1;
  const apiCuentasTotal = apiIncluidaCount + apiVendidaCuentas + apiCuentasExtra;
  const apisIncluidas = round2(apiCuentasTotal * 10);
  const comisionesAfiliados = round2((afil.dash.pendienteMes ?? 0) + (afil.dash.pagadoMes ?? 0));

  const porNombre = (a: LineaLeadtion, b: LineaLeadtion) => a.nombre.localeCompare(b.nombre, "es");

  // Servicios del mes = cargos "servicio" (Agente IA mes 1, Reactivación, Level Up mes 1),
  // por tipo. El Agente IA mes 3 NO va aquí: cuenta como soporte.
  const servicioLines = lineasLead.filter((l) => l.categoria === "servicio").sort((a, b) => b.valor - a.valor);
  const serv = { agente_ai: 0, reactivacion: 0, level_up: 0 };
  const serviciosDetalle: { nombre: string; tipo: string; monto: number }[] = [];
  for (const l of servicioLines) {
    const t = l.tipoServicio as keyof typeof serv | undefined;
    if (t && t in serv) serv[t] = round2(serv[t] + l.valor);
    serviciosDetalle.push({ nombre: l.nombre, tipo: l.tipoServicio ?? "servicio", monto: l.valor });
  }
  const serviciosTotal = round2(serv.agente_ai + serv.reactivacion + serv.level_up);

  // Licencias del mes: cada cargo cuenta en SU ítem (estándar / con soporte).
  // Un cliente en servicio no aparece aquí (su cobro está en Servicios); uno con
  // soporte de Agente IA mes 3 sí aparece en "con soporte".
  const estandarLead = lineasLead.filter((l) => l.categoria === "estandar").sort(porNombre);
  const soporteLead = lineasLead.filter((l) => l.categoria === "soporte").sort(porNombre);
  const agenciaLead = lineasLead.filter((l) => l.categoria === "agencia").sort(porNombre);
  const cliDe = (l: LineaLeadtion) => ({ nombre: l.nombre, monto: l.valor });
  const sumaValor = (arr: LineaLeadtion[]) => round2(arr.reduce((s, l) => s + l.valor, 0));
  const licenciasDetalle = {
    estandar: { n: estandarLead.length, total: sumaValor(estandarLead), clientes: estandarLead.map(cliDe) },
    conSoporte: { n: soporteLead.length, total: sumaValor(soporteLead), clientes: soporteLead.map(cliDe) },
    agencia: { n: agenciaLead.length, total: 0, clientes: agenciaLead.map((l) => ({ nombre: l.nombre })) },
  };
  const licencias = round2(licenciasDetalle.estandar.total + licenciasDetalle.conSoporte.total);
  // API vendida como INGRESO BRUTO ($12 c/u); su costo $10 ya está dentro de "apisIncluidas".
  const apiVendida = round2(apiVendidaIngreso);
  const apiVendidaGanancia = round2(apiVendidaIngreso - apiVendidaCuentas * 10); // +$2 c/u
  const reselling = round2(Number(reselRows[0]?.monto ?? 0));

  const ingresosTotal = round2(licencias + serviciosTotal + apiVendida + reselling);
  const costosTotal = round2(nomina + ghl + apisIncluidas + comisionesAfiliados + comisionesCS + bonos);

  return {
    mes,
    tasa: { cop, enVivo: fx.enVivo },
    ingresos: {
      licencias,
      licenciasDetalle,
      servicios: { ...serv, total: serviciosTotal, detalle: serviciosDetalle },
      apiVendida, apiVendidaCuentas, apiVendidaGanancia, reselling, total: ingresosTotal,
    },
    costos: { nomina, ghl, apisIncluidas, apisIncluidasCuentas: apiCuentasTotal, comisionesAfiliados, comisionesCS, bonos, total: costosTotal, nominaDetalle },
    neto: round2(ingresosTotal - costosTotal),
    cuentasActivas: Number(activasRows[0]?.n ?? 0),
  };
}
