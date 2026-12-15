"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { consulta } from "@/lib/db";
import { getUsuario } from "@/lib/supabase/server";
import { calendarioServicio, parseCuotasValores, type TipoServicio } from "@/lib/servicios";
import { ultimoMesCobrado } from "@/lib/pnl";
import { mesHoyISO } from "@/lib/fecha";
import { flash } from "@/lib/flash";

/** Mapea la opción de API del formulario a (estado, valor). */
function parseApi(op: string): { estado: string; valor: number | null } {
  if (op === "incluida") return { estado: "incluida", valor: 10 };
  if (op === "vendida_12") return { estado: "vendida", valor: 12 };
  if (op === "vendida_10") return { estado: "vendida", valor: 10 };
  return { estado: "ninguna", valor: null };
}

/**
 * Edita SOLO "ingreso y asignación" (fecha de activación, afiliado referidor y
 * equipo CS) de un cliente, desde cualquier ficha (Membresías o la de Facturación).
 * No toca plan/soporte/API, así que es seguro llamarla desde la vista de factura.
 */
export async function actualizarAsignacionCliente(formData: FormData) {
  if (!(await getUsuario())) redirect("/login");
  const id = Number(formData.get("id"));
  if (!id) redirect("/membresias/clientes");
  const faRaw = String(formData.get("fechaActivacion") ?? "").trim();
  const fechaActivacion = /^\d{4}-\d{2}-\d{2}$/.test(faRaw) ? faRaw : null;
  const afiliadoRef = String(formData.get("afiliadoRef") ?? "").trim() || null;
  const asignados = formData.getAll("asignados").map((v) => Number(v)).filter(Boolean);
  const volver = String(formData.get("volver") ?? "").trim();

  if (fechaActivacion) {
    await consulta(
      `update public.clientes set fecha_activacion=$2::date, estado_actualizado_en=now() where id=$1`,
      [id, fechaActivacion],
    );
  }
  await consulta(`delete from public.cliente_colaboradores where cliente_id=$1`, [id]);
  for (const colId of asignados) {
    await consulta(
      `insert into public.cliente_colaboradores (cliente_id, colaborador_id) values ($1,$2) on conflict do nothing`,
      [id, colId],
    );
  }
  const row = await consulta(`select valor_licencia_general v, nombre from public.clientes where id=$1`, [id]);
  const valorLic = row[0]?.v != null ? Number(row[0]!.v) : null;
  const nombre = row[0]?.nombre ? String(row[0]!.nombre) : "";
  await sincronizarAfiliadoCliente(id, nombre, afiliadoRef, fechaActivacion, valorLic);
  await recomputarPagosDeCliente(id);

  await flash("Asignación actualizada");
  revalidatePath(`/membresias/${id}`);
  revalidatePath("/membresias/clientes");
  revalidatePath("/afiliados");
  revalidatePath("/cs");
  if (volver) { revalidatePath(volver); redirect(volver); }
  redirect(`/membresias/${id}`);
}

/** Edita un cliente del maestro (plan, soporte, API, estado, agencia, etc.). */
export async function actualizarMembresia(formData: FormData) {
  if (!(await getUsuario())) redirect("/login");
  const id = Number(formData.get("id"));
  const nombre = String(formData.get("nombre") ?? "").trim();
  const estado = String(formData.get("estado") ?? "activo");
  // Fecha de cancelación: solo aplica si el estado es 'cancelado'. Si viene vacía, hoy.
  const fcRaw = String(formData.get("fechaCancelacion") ?? "").trim();
  const fechaCancel = /^\d{4}-\d{2}-\d{2}$/.test(fcRaw) ? fcRaw : null;
  const tipoRaw = String(formData.get("tipoCliente") ?? "estandar").trim();
  const tipoCliente = ["estandar", "agencia", "servicio"].includes(tipoRaw) ? tipoRaw : "estandar";
  // "Agencia" ahora es un flag independiente (no borra el servicio Leadtion).
  const esAgencia = formData.get("esAgencia") === "1";
  const planTipo = String(formData.get("planTipo") ?? "").trim() || null;
  const soporteRaw = String(formData.get("soporteValor") ?? "").trim();
  const soporteValor = soporteRaw === "" ? null : Number(soporteRaw);
  const api = parseApi(String(formData.get("apiOpcion") ?? "ninguna"));
  const bonoRaw = String(formData.get("bono") ?? "").trim();
  const bono = bonoRaw === "" ? null : Number(bonoRaw);
  const valorRaw = String(formData.get("valorLicencia") ?? "").trim();
  const valorLicencia = valorRaw === "" ? null : Number(valorRaw);
  // Ingreso y asignación (editables también fuera de la factura).
  const faRaw = String(formData.get("fechaActivacion") ?? "").trim();
  const fechaActivacion = /^\d{4}-\d{2}-\d{2}$/.test(faRaw) ? faRaw : null;
  const afiliadoRef = String(formData.get("afiliadoRef") ?? "").trim() || null;
  const asignados = formData.getAll("asignados").map((v) => Number(v)).filter(Boolean);

  if (!nombre) redirect(`/membresias/${id}/editar?error=` + encodeURIComponent("El nombre es obligatorio."));

  await consulta(`alter table public.clientes add column if not exists agencia_hasta date`).catch(() => {});
  await consulta(
    `update public.clientes
        set nombre=$2, estado_actual=$3, incluye_crm_en_marketing=$4, plan_tipo=$5,
            soporte_valor=$6, valor_licencia_general=$7, api_estado=$8, api_valor=$9,
            bono_reactivacion=$10, tipo_cliente=$11, es_agencia=$4,
            agencia_desde = case when $4 then coalesce(agencia_desde, current_date) else agencia_desde end,
            -- Agencia corte-consciente: al encender se reabre (hasta=null); al apagar,
            -- si tuvo agencia, cierra en el mes en curso (meses previos quedan como
            -- agencia $0, no se reescriben hacia atrás).
            agencia_hasta = case when $4 then null
                                 when agencia_desde is not null then coalesce(agencia_hasta, date_trunc('month', current_date)::date)
                                 else agencia_hasta end,
            fecha_cancelacion = case when $3='cancelado' then coalesce($12::date, fecha_cancelacion, current_date) else null end,
            fecha_activacion = coalesce($13::date, fecha_activacion),
            estado_actualizado_en=now()
      where id=$1`,
    [id, nombre, estado, esAgencia, planTipo, soporteValor, valorLicencia, api.estado, api.valor, bono, tipoCliente, fechaCancel, fechaActivacion],
  );

  // Equipo interno (CS): reemplaza el conjunto asignado por lo marcado en el formulario.
  await consulta(`delete from public.cliente_colaboradores where cliente_id=$1`, [id]);
  for (const colId of asignados) {
    await consulta(
      `insert into public.cliente_colaboradores (cliente_id, colaborador_id) values ($1,$2) on conflict do nothing`,
      [id, colId],
    );
  }

  // Referido por afiliado: sincroniza el vínculo cl-mem-{id} (crea / actualiza / quita)
  // y su servicio para que el motor de comisiones calcule el mes 1 de agencia bien.
  await sincronizarAfiliadoCliente(id, nombre, afiliadoRef, fechaActivacion, valorLicencia);

  // El cambio de fecha/plan puede mover los cobros del mes: recalcula.
  await recomputarPagosDeCliente(id);

  await flash("Actualizado");
  revalidatePath("/afiliados");
  revalidatePath(`/membresias/${id}`);
  revalidatePath("/membresias/clientes");
  revalidatePath("/membresias/dashboard");
  revalidatePath("/cs");
  redirect(`/membresias/${id}`);
}

/**
 * Cambia el estado de la cuenta desde la ficha (botón rápido): activo / pausado /
 * cancelado, sin tener que entrar a Editar. Al CANCELAR guarda la fecha exacta (no el
 * mes): si se canceló ANTES del corte de ese mes, el modelo de cargos deja ese mes en
 * $0 (recomputarPagos + historial son corte-conscientes). Reactivar limpia la fecha.
 */
export async function cambiarEstadoCuenta(formData: FormData) {
  if (!(await getUsuario())) redirect("/login");
  const id = Number(formData.get("id"));
  const estado = String(formData.get("estado"));
  if (!id || !["activo", "pausado", "cancelado"].includes(estado)) redirect(`/membresias/${id}`);
  const fcRaw = String(formData.get("fechaCancelacion") ?? "").trim();
  const fechaCancel = /^\d{4}-\d{2}-\d{2}$/.test(fcRaw) ? fcRaw : null;
  const motivo = String(formData.get("motivo") ?? "").trim() || null;

  await consulta(
    `update public.clientes
        set estado_actual = $2,
            fecha_cancelacion = case when $2='cancelado' then coalesce($3::date, fecha_cancelacion, current_date) else null end,
            fecha_pausa = case when $2='pausado' then coalesce($3::date, fecha_pausa, current_date) else null end,
            motivo_estado = coalesce($4, motivo_estado),
            estado_actualizado_en = now()
      where id = $1`,
    [id, estado, fechaCancel, motivo],
  );
  await consulta(
    `insert into public.cliente_estado_historial (cliente_id, estado, motivo) values ($1,$2,$3)`,
    [id, estado, motivo ?? (estado === "cancelado" ? "Cancelada desde la ficha" : estado === "pausado" ? "Pausada desde la ficha" : "Reactivada desde la ficha")],
  );
  // Refleja el corte en los cobros persistidos (pagos_mensuales) de este cliente.
  await recomputarPagosDeCliente(id);
  await flash(estado === "cancelado" ? "Cuenta cancelada" : estado === "pausado" ? "Cuenta pausada" : "Cuenta reactivada");
  revalidatePath(`/membresias/${id}`);
  revalidatePath("/membresias/clientes");
  revalidatePath("/membresias/dashboard");
  revalidatePath("/cs");
  redirect(`/membresias/${id}`);
}

/**
 * Marca/desmarca al cliente como "de agencia" — flag INDEPENDIENTE del servicio
 * Leadtion (no toca cliente_servicios ni el historial). La plataforma madre usará
 * este mismo flag en el futuro.
 */
export async function cambiarAgencia(formData: FormData) {
  if (!(await getUsuario())) redirect("/login");
  await consulta(`alter table public.clientes add column if not exists agencia_hasta date`).catch(() => {});
  const id = Number(formData.get("id"));
  const on = String(formData.get("on")) === "1";
  const mesRaw = String(formData.get("mes") ?? "").trim(); // 'YYYY-MM' (mes de corte)
  const mes = /^\d{4}-\d{2}$/.test(mesRaw) ? `${mesRaw}-01` : null; // primer día del mes
  const modo = String(formData.get("modo") ?? "licencia"); // al quitar: licencia | soporte
  const valor = Number(String(formData.get("valor") ?? "").replace(/[^0-9.]/g, "")) || 0;

  if (on) {
    // Marcar como agencia DESDE el mes elegido (los meses previos quedan como estaban:
    // no se les pone $0 hacia atrás). agencia_hasta = null → agencia abierta.
    await consulta(
      `update public.clientes
          set es_agencia = true, incluye_crm_en_marketing = true,
              valor_licencia_general = 0, soporte_valor = 0,
              agencia_desde = coalesce($2::date, agencia_desde, current_date),
              agencia_hasta = null,
              estado_actualizado_en = now()
        where id = $1`,
      [id, mes],
    );
  } else {
    // Quitar agencia DESDE el mes elegido: agencia_hasta = primer mes SIN agencia. Los
    // meses previos siguen como agencia ($0). Desde el corte sigue con licencia normal
    // ($69) o un plan de soporte (valor). Garantiza conocer el inicio (agencia_desde).
    await consulta(
      `update public.clientes
          set es_agencia = false, incluye_crm_en_marketing = false,
              agencia_desde = coalesce(agencia_desde, fecha_activacion, current_date),
              agencia_hasta = coalesce($2::date, date_trunc('month', current_date)::date),
              valor_licencia_general = case when $3 = 'licencia' then 69 else valor_licencia_general end,
              soporte_valor = 0,
              estado_actualizado_en = now()
        where id = $1`,
      [id, mes, modo],
    );
    if (modo === "soporte" && valor > 0) {
      const desde = mes ?? new Date().toISOString().slice(0, 7) + "-01";
      const desdeYM = desde.slice(0, 7);
      // Limpia períodos de soporte que arranquen en el mes de corte o después y abre uno
      // nuevo desde el corte (sin fin), para que el P&L lo cobre tras dejar la agencia.
      await consulta(`delete from public.cliente_soportes where cliente_id=$1 and to_char(desde,'YYYY-MM') >= $2`, [id, desdeYM]);
      await consulta(
        `insert into public.cliente_soportes (cliente_id, valor, desde, hasta, nota)
         values ($1, $2, $3::date, null, 'Plan de soporte tras agencia')`,
        [id, valor, desde],
      );
    }
  }
  await flash("Actualizado");
  revalidatePath(`/membresias/${id}`);
  revalidatePath("/membresias/clientes");
  revalidatePath("/membresias/dashboard");
  revalidatePath("/cs");
}

/** Suma `n` meses a un "YYYY-MM" y devuelve el primer día como "YYYY-MM-01". */
function mesConDesfase(mesInicio: string, n: number): string {
  const [y, m] = mesInicio.split("-").map(Number);
  const d = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

/**
 * Recalcula los pagos de TODOS los meses cubiertos por servicios del cliente,
 * SUMANDO los cobros cuando dos servicios caen en el mismo mes. Se ejecuta tras
 * insertar servicios: así, aunque un cliente tenga varios servicios (a la vez o
 * en momentos distintos), cada mes refleja la suma correcta.
 */
/** Itera los meses 'YYYY-MM-01' entre dos 'YYYY-MM' (inclusive). */
function mesesEntre(desdeYYYYMM: string, hastaYYYYMM: string): string[] {
  const out: string[] = [];
  let [y, m] = desdeYYYYMM.split("-").map(Number);
  const [hy, hm] = hastaYYYYMM.split("-").map(Number);
  let guard = 0;
  while ((y! < hy!) || (y === hy && m! <= hm!)) {
    out.push(`${y}-${String(m).padStart(2, "0")}-01`);
    m!++; if (m! > 12) { m = 1; y!++; }
    if (++guard > 240) break; // seguridad
  }
  return out;
}

/**
 * Recalcula los pagos generados por servicios Y períodos de soporte del cliente.
 * Borra los de origen 'servicio'/'soporte' y los regenera; los meses manuales
 * (licencia/importados) no se tocan. Si un mes tiene servicio y soporte, gana el
 * SERVICIO (su ventana ya define ese mes). Así todo se mantiene consistente.
 */
export async function recomputarPagosDeCliente(clienteId: number) {
  await consulta(`delete from public.pagos_mensuales where cliente_id=$1 and origen in ('servicio','soporte')`, [clienteId]);

  const hoyMes = mesHoyISO();

  // 1) Períodos de soporte explícitos (plan personalizado por rango; indefinido = hasta hoy).
  const sopPeriodoMes = new Map<string, number>();
  const soportes = await consulta(`select valor, desde, hasta from public.cliente_soportes where cliente_id=$1`, [clienteId]);
  for (const s of soportes) {
    const desde = (s.desde instanceof Date ? s.desde.toISOString() : String(s.desde)).slice(0, 7);
    const hasta = s.hasta ? (s.hasta instanceof Date ? s.hasta.toISOString() : String(s.hasta)).slice(0, 7) : hoyMes;
    for (const mes of mesesEntre(desde, hasta)) sopPeriodoMes.set(mes, Number(s.valor));
  }

  // 2) Servicios: separamos VENTA (mes 1/cuota/reactivación) del SOPORTE por defecto.
  const servicios = await consulta(
    `select tipo_servicio, mes_inicio, soporte_valor, precio_mes1, coalesce(cuotas_n,1) cuotas_n, cuotas_valores from public.cliente_servicios where cliente_id=$1`,
    [clienteId],
  );
  const ventaMes = new Map<string, number>();
  const servSoporteMes = new Map<string, number>();
  const garantiaMes = new Set<string>();
  for (const s of servicios) {
    const mesInicio = (s.mes_inicio instanceof Date ? s.mes_inicio.toISOString() : String(s.mes_inicio)).slice(0, 7);
    const cal = calendarioServicio(
      s.tipo_servicio as TipoServicio,
      s.soporte_valor == null ? null : Number(s.soporte_valor),
      s.precio_mes1 == null ? null : Number(s.precio_mes1),
      Number(s.cuotas_n) || 1,
      parseCuotasValores(s.cuotas_valores as string | null),
    );
    for (const m of cal) {
      const mes = mesConDesfase(mesInicio, m.offset);
      if (m.categoria === "garantia" || m.valor <= 0) { garantiaMes.add(mes); continue; }
      if (m.categoria === "soporte") servSoporteMes.set(mes, (servSoporteMes.get(mes) ?? 0) + m.valor);
      else ventaMes.set(mes, (ventaMes.get(mes) ?? 0) + m.valor);
    }
  }

  // 3) Precedencia: venta de servicio > período de soporte > soporte del servicio > garantía.
  const porMes = new Map<string, { valor: number; origen: string }>();
  for (const [mes, v] of sopPeriodoMes) porMes.set(mes, { valor: v, origen: "soporte" });
  for (const [mes, v] of servSoporteMes) if (!sopPeriodoMes.has(mes)) porMes.set(mes, { valor: v, origen: "servicio" });
  for (const mes of garantiaMes) if (!porMes.has(mes)) porMes.set(mes, { valor: 0, origen: "servicio" });
  for (const [mes, v] of ventaMes) porMes.set(mes, { valor: v, origen: "servicio" });

  // Si está cancelado o PAUSADO, no persistir cobros después del último mes cobrado
  // (corte-consciente): si la baja (cancelación o pausa) fue antes del corte de un mes,
  // ese mes no se cobra. Igual que el historial en pnl.ts (bajaIso = cancel ?? pausa).
  const cliRows = await consulta(
    `select to_char(fecha_activacion,'YYYY-MM-DD') act,
            to_char(fecha_cancelacion,'YYYY-MM-DD') cancel,
            to_char(fecha_pausa,'YYYY-MM-DD') pausa
       from public.clientes where id=$1`,
    [clienteId],
  );
  const bajaIso = (cliRows[0]?.cancel as string) ?? (cliRows[0]?.pausa as string) ?? null;
  const ultimoCobrado = ultimoMesCobrado(
    (cliRows[0]?.act as string) ?? null,
    bajaIso,
  );

  for (const [mes, { valor, origen }] of porMes) {
    if (ultimoCobrado && mes.slice(0, 7) > ultimoCobrado) continue; // tras la cancelación: $0
    const estado = valor > 0 ? "activo" : "garantia";
    await consulta(
      `insert into public.pagos_mensuales (cliente_id, mes, valor, estado_mes, origen)
       values ($1,$2,$3,$4,$5)
       on conflict (cliente_id, mes) do update set valor=excluded.valor, estado_mes=excluded.estado_mes, origen=excluded.origen`,
      [clienteId, mes, valor, estado, origen],
    );
  }
}

/**
 * Registra UNO O VARIOS servicios que el cliente adquirió (Agente IA / Reactivación
 * / Level Up), cada uno con su mes de compra y, opcionalmente, un precio de mes 1
 * negociado. Genera los cobros de sus ventanas SUMANDO cuando coinciden en el mes,
 * sin tocar el historial anterior.
 */
export async function registrarServicio(formData: FormData) {
  if (!(await getUsuario())) redirect("/login");
  const clienteId = Number(formData.get("clienteId"));
  const base = `/membresias/${clienteId}/servicio`;

  const tipos = formData.getAll("tipoServicio").map((v) => String(v).trim());
  const fechas = formData.getAll("fechaCompra").map((v) => String(v).trim());
  const precios = formData.getAll("precioMes1").map((v) => String(v).trim());
  const soportes = formData.getAll("soporteValor").map((v) => String(v).trim());
  const bonos = formData.getAll("bono").map((v) => String(v).trim());
  const notas = formData.getAll("nota").map((v) => String(v).trim());

  const validos: TipoServicio[] = ["agente_ai", "reactivacion", "level_up"];
  let insertados = 0;
  let ultimoTipo: string | null = null;
  let ultimoSoporte: number | null = null;
  let ultimoBono: number | null = null;

  for (let i = 0; i < tipos.length; i++) {
    const tipo = tipos[i];
    const fecha = fechas[i] ?? "";
    if (!validos.includes(tipo as TipoServicio) || !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) continue; // fila incompleta
    const mes = fecha.slice(0, 7); // el mes de la fecha define la ventana de cobros
    const precioMes1 = precios[i] && precios[i] !== "" ? Number(precios[i]) : null;
    const soporteValor = soportes[i] && soportes[i] !== "" ? Number(soportes[i]) : null;
    const bono = bonos[i] && bonos[i] !== "" ? Number(bonos[i]) : null;
    const nota = notas[i] && notas[i] !== "" ? notas[i]! : null;

    await consulta(
      `insert into public.cliente_servicios
         (cliente_id, tipo_servicio, mes_inicio, fecha_compra, soporte_valor, precio_mes1, bono_reactivacion, nota)
       values ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [clienteId, tipo, `${mes}-01`, fecha, soporteValor, precioMes1, bono, nota],
    );
    insertados++;
    ultimoTipo = tipo;
    if (soporteValor != null) ultimoSoporte = soporteValor;
    if (bono != null) ultimoBono = bono;
  }

  if (!clienteId || insertados === 0) {
    redirect(`${base}?error=` + encodeURIComponent("Agrega al menos un servicio con su mes de compra."));
  }

  // Recalcula los pagos (suma los servicios que coincidan en un mismo mes).
  await recomputarPagosDeCliente(clienteId);

  // Refleja en la ficha el último servicio registrado (la lista completa se ve
  // en "Servicios adquiridos"). No cambia el tipo de cliente.
  await consulta(
    `update public.clientes set plan_tipo=$2, soporte_valor=coalesce($3, soporte_valor),
        bono_reactivacion=coalesce($4, bono_reactivacion), estado_actualizado_en=now()
      where id=$1`,
    [clienteId, ultimoTipo, ultimoSoporte, ultimoBono],
  );

  revalidatePath(`/membresias/${clienteId}`);
  revalidatePath("/membresias/clientes");
  revalidatePath("/membresias/dashboard");
  revalidatePath("/cs");
  redirect(`/membresias/${clienteId}`);
}

function revalidarServicio(clienteId: number) {
  revalidatePath(`/membresias/${clienteId}`);
  revalidatePath("/membresias/clientes");
  revalidatePath("/membresias/dashboard");
  revalidatePath("/cs");
}

/** Edita un servicio adquirido (corrige mes, precio, soporte…) y recalcula el historial. */
export async function editarServicio(formData: FormData) {
  if (!(await getUsuario())) redirect("/login");
  const servicioId = Number(formData.get("servicioId"));
  const clienteId = Number(formData.get("clienteId"));
  const base = `/membresias/${clienteId}/servicio/${servicioId}/editar`;

  const tipoRaw = String(formData.get("tipoServicio") ?? "").trim();
  const validos: TipoServicio[] = ["agente_ai", "reactivacion", "level_up"];
  const tipo = validos.includes(tipoRaw as TipoServicio) ? (tipoRaw as TipoServicio) : null;
  const fecha = String(formData.get("fechaCompra") ?? "").trim();
  if (!servicioId || !clienteId || !tipo || !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
    redirect(`${base}?error=` + encodeURIComponent("Servicio y fecha de compra son obligatorios."));
  }
  const mes = fecha.slice(0, 7);
  const precioMes1 = (formData.get("precioMes1") ?? "") !== "" ? Number(formData.get("precioMes1")) : null;
  const soporteValor = (formData.get("soporteValor") ?? "") !== "" ? Number(formData.get("soporteValor")) : null;
  const bono = (formData.get("bono") ?? "") !== "" ? Number(formData.get("bono")) : null;
  const nota = String(formData.get("nota") ?? "").trim() || null;

  await consulta(
    `update public.cliente_servicios
        set tipo_servicio=$3, mes_inicio=$4, fecha_compra=$5, soporte_valor=$6, precio_mes1=$7, bono_reactivacion=$8, nota=$9
      where id=$1 and cliente_id=$2`,
    [servicioId, clienteId, tipo, `${mes}-01`, fecha, soporteValor, precioMes1, bono, nota],
  );

  // Mantener la ficha en sync con el servicio (soporte + plan), una sola fuente de verdad.
  await consulta(
    `update public.clientes set plan_tipo=$2, soporte_valor=$3, estado_actualizado_en=now() where id=$1`,
    [clienteId, tipo, soporteValor],
  );

  await recomputarPagosDeCliente(clienteId);
  revalidarServicio(clienteId);
  await flash("Actualizado");
  redirect(`/membresias/${clienteId}`);
}

/** Elimina un servicio adquirido y recalcula el historial (limpia sus meses). */
export async function eliminarServicio(formData: FormData) {
  if (!(await getUsuario())) redirect("/login");
  const servicioId = Number(formData.get("servicioId"));
  const clienteId = Number(formData.get("clienteId"));
  if (!servicioId || !clienteId) redirect(`/membresias/${clienteId}`);

  await consulta(`delete from public.cliente_servicios where id=$1 and cliente_id=$2`, [servicioId, clienteId]);
  await recomputarPagosDeCliente(clienteId);
  revalidarServicio(clienteId);
  redirect(`/membresias/${clienteId}`);
}

/** Lee los campos de un período de soporte del formulario. */
function parseSoporte(formData: FormData) {
  const valor = Number(formData.get("valor"));
  const desde = String(formData.get("desde") ?? "").trim();
  const indefinido = String(formData.get("indefinido") ?? "") === "1";
  const hastaRaw = String(formData.get("hasta") ?? "").trim();
  const hasta = indefinido ? null : (/^\d{4}-\d{2}-\d{2}$/.test(hastaRaw) ? hastaRaw : null);
  const nota = String(formData.get("nota") ?? "").trim() || null;
  const ok = valor > 0 && /^\d{4}-\d{2}-\d{2}$/.test(desde) && (indefinido || hasta !== null);
  return { valor, desde, hasta, nota, ok };
}

/** Registra un período de soporte (nivel activo por un rango; se revierte solo). */
export async function registrarSoporte(formData: FormData) {
  if (!(await getUsuario())) redirect("/login");
  const clienteId = Number(formData.get("clienteId"));
  const base = `/membresias/${clienteId}/servicio`;
  const { valor, desde, hasta, nota, ok } = parseSoporte(formData);
  if (!clienteId || !ok) {
    redirect(`${base}?error=` + encodeURIComponent("Indica el nivel de soporte, la fecha de inicio y hasta cuándo (o marca indefinido)."));
  }
  await consulta(
    `insert into public.cliente_soportes (cliente_id, valor, desde, hasta, nota) values ($1,$2,$3,$4,$5)`,
    [clienteId, valor, desde, hasta, nota],
  );
  await recomputarPagosDeCliente(clienteId);
  revalidarServicio(clienteId);
  redirect(`/membresias/${clienteId}`);
}

/** Edita un período de soporte y recalcula el historial. */
export async function editarSoporte(formData: FormData) {
  if (!(await getUsuario())) redirect("/login");
  const soporteId = Number(formData.get("soporteId"));
  const clienteId = Number(formData.get("clienteId"));
  const base = `/membresias/${clienteId}/soporte/${soporteId}/editar`;
  const { valor, desde, hasta, nota, ok } = parseSoporte(formData);
  if (!soporteId || !clienteId || !ok) {
    redirect(`${base}?error=` + encodeURIComponent("Revisa el nivel, la fecha de inicio y el fin (o indefinido)."));
  }
  await consulta(
    `update public.cliente_soportes set valor=$3, desde=$4, hasta=$5, nota=$6 where id=$1 and cliente_id=$2`,
    [soporteId, clienteId, valor, desde, hasta, nota],
  );
  await recomputarPagosDeCliente(clienteId);
  revalidarServicio(clienteId);
  await flash("Actualizado");
  redirect(`/membresias/${clienteId}`);
}

/** Cancela el soporte ACTIVO (indefinido): le pone fin al corte del mes en curso,
 *  así queda en el historial (no se borra) y deja de cobrarse desde el mes siguiente. */
export async function cancelarSoporte(formData: FormData) {
  if (!(await getUsuario())) redirect("/login");
  const soporteId = Number(formData.get("soporteId"));
  const clienteId = Number(formData.get("clienteId"));
  if (!soporteId || !clienteId) redirect(`/membresias/${clienteId}`);
  await consulta(
    `update public.cliente_soportes
        set hasta = (date_trunc('month', now() at time zone 'America/Bogota') + interval '1 month' - interval '1 day')::date
      where id=$1 and cliente_id=$2 and hasta is null`,
    [soporteId, clienteId],
  );
  await recomputarPagosDeCliente(clienteId);
  revalidarServicio(clienteId);
  await flash("Soporte cancelado");
  redirect(`/membresias/${clienteId}`);
}

/**
 * DETIENE el soporte/licencia recurrente del cliente a partir de una FECHA, consciente
 * del corte (igual que Pausar): si la fecha es ANTES del corte de un mes, ese mes queda
 * en $0; si es después, ese mes ya cuenta como cobrado. NO toca la venta de servicios
 * (mes 1 / cuotas), solo el cobro recurrente de soporte. Se implementa con un período
 * de soporte en $0 (gana sobre el soporte del servicio y sobre la base de $69).
 */
export async function detenerSoporte(formData: FormData) {
  if (!(await getUsuario())) redirect("/login");
  const clienteId = Number(formData.get("clienteId"));
  const fRaw = String(formData.get("fecha") ?? "").trim();
  const fecha = /^\d{4}-\d{2}-\d{2}$/.test(fRaw) ? fRaw : null;
  if (!clienteId || !fecha) redirect(`/membresias/${clienteId}`);

  const cli = await consulta(`select to_char(fecha_activacion,'YYYY-MM-DD') act from public.clientes where id=$1`, [clienteId]);
  const actDia = cli[0]?.act ? String(cli[0]!.act) : null;
  const ultimo = ultimoMesCobrado(actDia, fecha);                 // 'YYYY-MM' último mes que SÍ se cobra
  const firstUnpaid = mesConDesfase(ultimo ?? fecha.slice(0, 7), 1); // 'YYYY-MM-01' primer mes en $0

  // Quita un "detener" previo (para poder re-detener con otra fecha), cierra cualquier
  // período de soporte abierto en el mes anterior al corte, y crea el período en $0.
  await consulta(`delete from public.cliente_soportes where cliente_id=$1 and valor=0`, [clienteId]);
  await consulta(
    `update public.cliente_soportes
        set hasta = ($2::date - interval '1 day')::date
      where cliente_id=$1 and hasta is null and valor > 0 and desde < $2::date`,
    [clienteId, firstUnpaid],
  );
  await consulta(
    `insert into public.cliente_soportes (cliente_id, valor, desde, hasta, nota)
     values ($1, 0, $2, null, $3)`,
    [clienteId, firstUnpaid, `Soporte detenido (efectivo ${fecha})`],
  );
  await recomputarPagosDeCliente(clienteId);
  revalidarServicio(clienteId);
  await flash(`Soporte detenido desde ${firstUnpaid.slice(0, 7)}`);
  redirect(`/membresias/${clienteId}`);
}

/** Reactiva el soporte: quita el período en $0 (el "detener") y recalcula. */
export async function reactivarSoporte(formData: FormData) {
  if (!(await getUsuario())) redirect("/login");
  const clienteId = Number(formData.get("clienteId"));
  if (!clienteId) redirect(`/membresias/${clienteId}`);
  await consulta(`delete from public.cliente_soportes where cliente_id=$1 and valor=0`, [clienteId]);
  await recomputarPagosDeCliente(clienteId);
  revalidarServicio(clienteId);
  await flash("Soporte reactivado");
  redirect(`/membresias/${clienteId}`);
}

/** Elimina un período de soporte y recalcula el historial (revierte esos meses). */
export async function eliminarSoporte(formData: FormData) {
  if (!(await getUsuario())) redirect("/login");
  const soporteId = Number(formData.get("soporteId"));
  const clienteId = Number(formData.get("clienteId"));
  if (!soporteId || !clienteId) redirect(`/membresias/${clienteId}`);
  await consulta(`delete from public.cliente_soportes where id=$1 and cliente_id=$2`, [soporteId, clienteId]);
  await recomputarPagosDeCliente(clienteId);
  revalidarServicio(clienteId);
  redirect(`/membresias/${clienteId}`);
}

/**
 * Elimina por completo un cliente ingresado por error. Las tablas hijas
 * (pagos, hitos, evaluaciones, servicios, personas asignadas, historial) se
 * borran en cascada; el vínculo con Afiliados se borra manualmente.
 * Acción IRREVERSIBLE.
 */
export async function eliminarMembresia(formData: FormData) {
  if (!(await getUsuario())) redirect("/login");
  const id = Number(formData.get("id"));
  if (!id) redirect("/membresias/clientes");

  await consulta(`delete from public.clientes_afiliados where ref = $1`, [`cl-mem-${id}`]);
  await consulta(`delete from public.clientes where id = $1`, [id]);

  revalidatePath("/membresias/clientes");
  revalidatePath("/membresias/dashboard");
  revalidatePath("/cs");
  revalidatePath("/afiliados");
  redirect("/membresias/clientes");
}

/** Reporta la ganancia de reselling del mes actual. */
export async function guardarReselling(formData: FormData) {
  if (!(await getUsuario())) redirect("/login");
  const mes = String(formData.get("mes") ?? "").trim();
  const monto = Number(formData.get("monto") || 0);
  if (mes) {
    await consulta(
      `insert into public.reselling_mensual (mes, monto) values ($1,$2)
       on conflict (mes) do update set monto = excluded.monto`,
      [mes, monto],
    );
  }
  await flash("Actualizado");
  revalidatePath("/membresias/dashboard");
}

const MESES = ["enero","febrero","marzo","abril","mayo","junio","julio","agosto","septiembre","octubre","noviembre","diciembre"];
const mesTexto = (iso: string) => { const [y, m] = iso.split("-").map(Number); return `${MESES[(m ?? 1) - 1]} ${y}`; };

/**
 * Sincroniza el vínculo madre↔afiliado de un cliente (ref `cl-mem-{id}`):
 *  - afiliadoRef con valor → crea o actualiza el vínculo con fecha_inicio = mes de
 *    activación (así la comisión cae en el mes correcto) y, si falta, registra su
 *    servicio en servicios_afiliados para que el mes 1 de agencia use % × total.
 *  - afiliadoRef nulo → quita el vínculo madre (no toca afiliados nativos con otra ref).
 * No borra `pagos_afiliados` (comisiones ya registradas quedan como historial).
 */
export async function sincronizarAfiliadoCliente(
  id: number, nombre: string, afiliadoRef: string | null,
  fechaActivacion: string | null, valorLicencia: number | null,
) {
  const ref = `cl-mem-${id}`;
  if (!afiliadoRef) {
    await consulta(`delete from public.servicios_afiliados where cliente_ref=$1`, [ref]);
    await consulta(`delete from public.clientes_afiliados where ref=$1`, [ref]);
    return;
  }
  // fecha_inicio en texto ("noviembre 2026"): usa la fecha dada o la ya guardada.
  let faISO = fechaActivacion;
  if (!faISO) {
    const r = await consulta(`select to_char(fecha_activacion,'YYYY-MM-DD') d from public.clientes where id=$1`, [id]);
    faISO = r[0]?.d ? String(r[0]!.d) : null;
  }
  const fechaInicio = faISO ? mesTexto(faISO) : null;
  const precioLic = valorLicencia && valorLicencia > 0 ? valorLicencia : 69;

  const existe = await consulta(`select 1 from public.clientes_afiliados where ref=$1`, [ref]);
  if (existe.length) {
    await consulta(
      `update public.clientes_afiliados
          set afiliado_ref=$2, nombre=$3, precio_licencia=$4, fecha_inicio=coalesce($5, fecha_inicio)
        where ref=$1`,
      [ref, afiliadoRef, nombre, precioLic, fechaInicio],
    );
  } else {
    await consulta(
      `insert into public.clientes_afiliados (ref, nombre, afiliado_ref, fecha_inicio, precio_licencia)
       values ($1,$2,$3,$4,$5) on conflict (ref) do nothing`,
      [ref, nombre, afiliadoRef, fechaInicio ?? mesTexto(mesHoyISO() + "-01"), precioLic],
    );
  }

  // Registra el servicio en servicios_afiliados SOLO si falta (no pisa un total ya correcto).
  const PRECIO_MES1: Record<string, number> = { agente_ai: 847, reactivacion: 597, level_up: 497 };
  const srvs = await consulta(
    `select tipo_servicio, precio_mes1, cuotas_n, cuotas_valores from public.cliente_servicios where cliente_id=$1`,
    [id],
  );
  for (const s of srvs) {
    const tipo = String(s.tipo_servicio);
    const srvRef = `srv-mem-${id}-${tipo}`;
    const dup = await consulta(`select 1 from public.servicios_afiliados where ref=$1`, [srvRef]);
    if (dup.length) continue;
    const cuotasN = Math.max(1, Number(s.cuotas_n ?? 1));
    const cv = s.cuotas_valores
      ? String(s.cuotas_valores).split(",").map((x) => Number(x.trim())).filter((n) => !Number.isNaN(n))
      : [];
    const total = cv.length
      ? cv.reduce((a, b) => a + b, 0)
      : (s.precio_mes1 != null ? Number(s.precio_mes1) : (PRECIO_MES1[tipo] ?? 0)) * cuotasN;
    await consulta(
      `insert into public.servicios_afiliados (ref, cliente_ref, tipo, precio) values ($1,$2,$3,$4)`,
      [srvRef, ref, tipo, total],
    );
  }
}

/** Datos para crear un cliente completo (reutilizable desde Membresías y la madre). */
export interface NuevoClienteInput {
  nombre: string; fechaActivacion: string; tipoCliente: string; esAgencia: boolean;
  planTipo: string | null; soporteValor: number | null; apiEstado: string; apiValor: number | null;
  bono: number | null; precioMes1: number | null; reserva: boolean; fechaInicioReal: string | null;
  valorLicencia: number; asignados: number[]; afiliadoRef: string | null; origen?: string;
  /** ¿El cliente tiene cuenta Leadtion? (si no, no aparece en Membresías). Default true. */
  esLeadtion?: boolean;
  /** Nº de cuotas del servicio (1 = pago único). precioMes1 es el valor de cada cuota. */
  cuotasN?: number;
  /** Valores exactos de cada cuota ("500,400,400"), cuando son distintas. */
  cuotasValoresCsv?: string | null;
  /** Valor TOTAL del servicio (todas las cuotas), para la comisión de afiliados. */
  precioTotalServicio?: number | null;
}

/**
 * CREACIÓN COMPLETA de un cliente (fuente única, SIN redirect). Inserta en
 * `clientes` (→ CS al instante), personas asignadas, sincroniza Afiliados (con
 * guardia anti-duplicado) y registra el servicio Leadtion si aplica. La usan
 * Membresías y la pestaña Clientes de la madre (cascada). Devuelve el id creado.
 */
export async function crearClienteCompleto(d: NuevoClienteInput): Promise<number> {
  if (!(await getUsuario())) throw new Error("No autorizado");
  const rows = await consulta(
    `insert into public.clientes
       (nombre, fecha_activacion, estado_actual, incluye_crm_en_marketing, es_agencia, plan_tipo,
        soporte_valor, valor_licencia_general, api_estado, api_valor,
        bono_reactivacion, reserva, fecha_inicio_real, tipo_cliente, es_leadtion, creado_por_rol, estado_actualizado_en)
     values ($1,$2,'activo',$3,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'admin',now())
     returning id`,
    [d.nombre, d.fechaActivacion, d.esAgencia, d.planTipo, d.soporteValor, d.valorLicencia,
     d.apiEstado, d.apiValor, d.bono, d.reserva, d.fechaInicioReal, d.tipoCliente, d.esLeadtion !== false],
  );
  const id = Number(rows[0]!.id);
  await consulta(
    `insert into public.cliente_estado_historial (cliente_id, estado, motivo) values ($1, 'activo', $2)`,
    [id, `Alta desde ${d.origen ?? "Membresías"}`],
  );
  for (const colId of d.asignados) {
    await consulta(
      `insert into public.cliente_colaboradores (cliente_id, colaborador_id) values ($1,$2) on conflict do nothing`,
      [id, colId],
    );
  }
  if (d.afiliadoRef) {
    const yaExiste = await consulta(
      `select 1 from public.clientes_afiliados
        where afiliado_ref = $1 and lower(trim(nombre)) = lower(trim($2)) limit 1`,
      [d.afiliadoRef, d.nombre],
    );
    if (yaExiste.length === 0) {
      await consulta(
        `insert into public.clientes_afiliados (ref, nombre, afiliado_ref, fecha_inicio, precio_licencia)
         values ($1,$2,$3,$4,$5) on conflict (ref) do nothing`,
        [`cl-mem-${id}`, d.nombre, d.afiliadoRef, mesTexto(d.fechaActivacion), d.valorLicencia || 69],
      );
    }
  }
  const serviciosValidos = ["agente_ai", "reactivacion", "level_up"];
  const PRECIO_MES1: Record<string, number> = { agente_ai: 847, reactivacion: 597, level_up: 497 };
  if (d.planTipo && serviciosValidos.includes(d.planTipo)) {
    const mes = d.fechaActivacion.slice(0, 7);
    await consulta(
      `insert into public.cliente_servicios
         (cliente_id, tipo_servicio, mes_inicio, fecha_compra, soporte_valor, precio_mes1, bono_reactivacion, cuotas_n, cuotas_valores)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [id, d.planTipo, `${mes}-01`, d.fechaActivacion, d.soporteValor, d.precioMes1, d.bono, Math.max(1, Math.floor(d.cuotasN ?? 1)), d.cuotasValoresCsv ?? null],
    );
    await recomputarPagosDeCliente(id);
    // Si viene por un afiliado, registra el servicio en servicios_afiliados para que
    // el motor de comisiones calcule bien el mes 1 de AGENCIA (% × total de servicios,
    // no % × licencia). Sin esto la comisión sale como 30% × $69. Con cuotas usa el
    // TOTAL de la venta (no una cuota).
    if (d.afiliadoRef) {
      const precioSrv = d.precioTotalServicio && d.precioTotalServicio > 0
        ? d.precioTotalServicio
        : (d.precioMes1 && d.precioMes1 > 0 ? d.precioMes1 : (PRECIO_MES1[d.planTipo] ?? 0));
      const srvRef = `srv-mem-${id}-${d.planTipo}`;
      const dup = await consulta(`select 1 from public.servicios_afiliados where ref=$1 limit 1`, [srvRef]);
      if (!dup.length) {
        await consulta(
          `insert into public.servicios_afiliados (ref, cliente_ref, tipo, precio) values ($1,$2,$3,$4)`,
          [srvRef, `cl-mem-${id}`, d.planTipo, precioSrv],
        );
      }
    }
  }
  revalidatePath("/membresias/clientes");
  revalidatePath("/membresias/dashboard");
  revalidatePath("/cs");
  revalidatePath("/afiliados");
  return id;
}

/**
 * Crea un cliente en el maestro (tabla `clientes`). Al vivir en la misma tabla
 * que usa Customer Success, queda sincronizado con Comisiones CS de inmediato.
 * (La sincronización con Afiliados y las personas asignadas son sub-parte 2.)
 */
export async function crearMembresia(formData: FormData) {
  if (!(await getUsuario())) redirect("/login");

  const nombre = String(formData.get("nombre") ?? "").trim();
  const fechaActivacion = String(formData.get("fechaActivacion") ?? "").trim();
  const tipoRaw = String(formData.get("tipoCliente") ?? "estandar").trim();
  const tipoCliente = ["estandar", "agencia", "servicio"].includes(tipoRaw) ? tipoRaw : "estandar";
  const esAgencia = tipoCliente === "agencia";
  const planTipo = String(formData.get("planTipo") ?? "").trim() || null;
  const soporteRaw = String(formData.get("soporteValor") ?? "").trim();
  const soporteValor = soporteRaw === "" ? null : Number(soporteRaw);
  const apiEstado = String(formData.get("apiEstado") ?? "ninguna").trim();
  const apiValor = apiEstado === "vendida" ? 12 : apiEstado === "incluida" ? 10 : null;
  const bonoRaw = String(formData.get("bono") ?? "").trim();
  const bono = bonoRaw === "" ? null : Number(bonoRaw);
  const precioRaw = String(formData.get("precioMes1") ?? "").trim();
  const precioMes1 = precioRaw === "" ? null : Number(precioRaw);
  const reserva = String(formData.get("reserva") ?? "") === "1";
  const fechaInicioReal = String(formData.get("fechaInicioReal") ?? "").trim() || null;
  const valorRaw = String(formData.get("valorLicencia") ?? "").trim();
  const valorLicencia = valorRaw === "" ? (esAgencia ? 0 : 69) : Number(valorRaw);

  if (!nombre || !fechaActivacion) {
    redirect("/membresias/nuevo?error=" + encodeURIComponent("Nombre y fecha de activación son obligatorios."));
  }

  const rows = await consulta(
    `insert into public.clientes
       (nombre, fecha_activacion, estado_actual, incluye_crm_en_marketing, es_agencia, plan_tipo,
        soporte_valor, valor_licencia_general, api_estado, api_valor,
        bono_reactivacion, reserva, fecha_inicio_real, tipo_cliente, es_leadtion, creado_por_rol, estado_actualizado_en)
     values ($1,$2,'activo',$3,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,true,'admin',now())
     returning id`,
    [nombre, fechaActivacion, esAgencia, planTipo, soporteValor, valorLicencia,
     apiEstado, apiValor, bono, reserva, fechaInicioReal, tipoCliente],
  );
  const id = rows[0]!.id;
  await consulta(
    `insert into public.cliente_estado_historial (cliente_id, estado, motivo)
     values ($1, 'activo', 'Alta desde Membresías')`,
    [id],
  );

  // Personas asignadas (colaboradores CS) -> a quién se le paga comisión.
  const asignados = formData.getAll("asignados").map((v) => Number(v)).filter(Boolean);
  for (const colId of asignados) {
    await consulta(
      `insert into public.cliente_colaboradores (cliente_id, colaborador_id)
       values ($1,$2) on conflict do nothing`,
      [id, colId],
    );
  }

  // Si vino recomendado por un afiliado -> sincronizar con módulo Afiliados.
  // ANTI-DUPLICADO: si ese afiliado ya tiene un cliente con el mismo nombre
  // (registrado nativo en Afiliados), NO se crea otro (evita comisión doble).
  const afiliadoRef = String(formData.get("afiliadoRef") ?? "").trim();
  if (afiliadoRef) {
    const yaExiste = await consulta(
      `select 1 from public.clientes_afiliados
        where afiliado_ref = $1 and lower(trim(nombre)) = lower(trim($2)) limit 1`,
      [afiliadoRef, nombre],
    );
    if (yaExiste.length === 0) {
      await consulta(
        `insert into public.clientes_afiliados (ref, nombre, afiliado_ref, fecha_inicio, precio_licencia)
         values ($1,$2,$3,$4,$5) on conflict (ref) do nothing`,
        [`cl-mem-${id}`, nombre, afiliadoRef, mesTexto(fechaActivacion), valorLicencia || 69],
      );
    }
  }

  // Si el plan de entrada es un servicio Leadtion, registra el servicio y genera
  // sus cobros de una vez (mes 1/2/3). Una sola fuente de verdad: el servicio.
  const serviciosValidos = ["agente_ai", "reactivacion", "level_up"];
  if (planTipo && serviciosValidos.includes(planTipo)) {
    const mes = fechaActivacion.slice(0, 7);
    await consulta(
      `insert into public.cliente_servicios
         (cliente_id, tipo_servicio, mes_inicio, fecha_compra, soporte_valor, precio_mes1, bono_reactivacion)
       values ($1,$2,$3,$4,$5,$6,$7)`,
      [id, planTipo, `${mes}-01`, fechaActivacion, soporteValor, precioMes1, bono],
    );
    await recomputarPagosDeCliente(id);
  }

  revalidatePath("/membresias/clientes");
  revalidatePath("/membresias/dashboard");
  revalidatePath(`/membresias/${id}`);
  revalidatePath("/cs");
  revalidatePath("/afiliados");
  redirect(`/membresias/${id}`);
}
