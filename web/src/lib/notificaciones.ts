import "server-only";
import { consulta } from "@/lib/db";
import { hoyISO } from "@/lib/fecha";
import { renovacionesPendientes, PROVEEDOR_LABEL } from "@/lib/dominios";
import { avisosRecientes } from "@/lib/avisos";

/**
 * Notificaciones de la plataforma madre (campanita). Hoy: clientes de PAGO ÚNICO
 * cuya ventana de servicio está por vencer (≤ 30 días) o ya venció, para recordar
 * la renovación. Extensible a otras alertas en el futuro.
 */
export interface Notificacion {
  id: string;
  tipo: "renovacion" | "cobro" | "dominio" | "conciliacion";
  clienteId: number;
  titulo: string;
  detalle: string;
  dias: number; // días para vencer (negativo = ya venció); 0 para cobros
  nivel: "alerta" | "urgente";
  href: string;
}

export async function notificacionesPendientes(): Promise<Notificacion[]> {
  const hoy = hoyISO();
  const [renov, cobros] = await Promise.all([
    consulta(
      `select id, nombre, to_char(vence_el,'YYYY-MM-DD') vence, (vence_el - $1::date) dias
         from public.clientes
        where pago_unico and estado_actual = 'activo' and vence_el is not null
          and vence_el <= ($1::date + interval '30 days')
        order by vence_el asc`,
      [hoy],
    ),
    // Cobros fallidos de Stripe aún sin pagar: visibles en la campanita; urgentes al 3er aviso.
    consulta(
      `select pf.id, pf.intentos, pf.recordatorios, coalesce(pf.monto,0)::float monto, pf.moneda,
              coalesce(c.nombre, pf.cliente_nombre) nombre, pf.cliente_id
         from public.pago_fallido pf
         left join public.clientes c on c.id = pf.cliente_id
        where pf.estado = 'activo'
        order by pf.intentos desc, pf.ultimo_fallo desc`,
    ),
  ]);

  const nRenov: Notificacion[] = renov.map((r: Record<string, unknown>) => {
    const dias = Number(r.dias);
    const detalle = dias < 0
      ? `Venció hace ${Math.abs(dias)} ${Math.abs(dias) === 1 ? "día" : "días"}`
      : dias === 0 ? "Vence hoy" : `Vence en ${dias} ${dias === 1 ? "día" : "días"} (${String(r.vence)})`;
    return {
      id: `renov-${r.id}`,
      tipo: "renovacion" as const,
      clienteId: Number(r.id),
      titulo: `${String(r.nombre)} · renovación de pago único`,
      detalle, dias,
      nivel: dias <= 7 ? "urgente" : "alerta",
      href: `/membresias/${Number(r.id)}`,
    };
  });

  const nCobros: Notificacion[] = cobros.map((r: Record<string, unknown>) => {
    const intentos = Number(r.intentos ?? 1);
    const recordatorios = Number(r.recordatorios ?? 0);
    const detalle = intentos >= 3
      ? `Avisado ${recordatorios || 3} ${(recordatorios || 3) === 1 ? "vez" : "veces"} y aún no paga (${intentos} intentos de cobro fallidos)`
      : `Pago fallido en Stripe · ${intentos} ${intentos === 1 ? "intento" : "intentos"}`;
    const cid = r.cliente_id != null ? Number(r.cliente_id) : 0;
    return {
      id: `cobro-${r.id}`,
      tipo: "cobro" as const,
      clienteId: cid,
      titulo: `${String(r.nombre ?? "Cliente")} · cobro pendiente`,
      detalle, dias: 0,
      nivel: intentos >= 3 ? "urgente" : "alerta",
      href: `/trd/clientes/cobros`,
    };
  });

  // Dominios/hosting por renovar este mes (≤30 días) o ya vencidos. No factura solo:
  // avisa para que Mauro decida si lo cobra al cliente o lo asume TRD (agencia).
  const dom = await renovacionesPendientes(30);
  const nDom: Notificacion[] = dom.map((d) => {
    const quien = d.cobrable === false
      ? "lo paga TRD (agencia)"
      : d.cobrable === true
        ? `cobrar a ${d.clienteNombre ?? "cliente"}`
        : "¿cobrar o agencia? — revisar";
    const detalle = d.dias < 0
      ? `Venció hace ${Math.abs(d.dias)} ${Math.abs(d.dias) === 1 ? "día" : "días"} (${d.fecha}) · ${quien}`
      : d.dias === 0 ? `Renueva hoy · ${quien}` : `Renueva en ${d.dias} ${d.dias === 1 ? "día" : "días"} (${d.fecha}) · ${quien}`;
    return {
      id: `dom-${d.id}`,
      tipo: "dominio" as const,
      clienteId: 0,
      titulo: `${d.dominio} · renovación ${d.tipo === "hosting" ? "hosting" : "dominio"} (${PROVEEDOR_LABEL[d.proveedor]})`,
      detalle,
      dias: d.dias,
      nivel: d.dias <= 7 ? "urgente" : "alerta",
      href: `/trd/dominios`,
    };
  });

  // Avisos persistidos recientes (p. ej. conciliación automática de Stripe). Caducan solos.
  const avisos = await avisosRecientes(7);
  const nAvisos: Notificacion[] = avisos.map((a) => ({
    id: `aviso-${a.id}`,
    tipo: "conciliacion" as const,
    clienteId: 0,
    titulo: a.titulo,
    detalle: a.detalle,
    dias: 0,
    nivel: a.nivel,
    href: a.href,
  }));

  return [...nCobros, ...nAvisos, ...nRenov, ...nDom];
}
