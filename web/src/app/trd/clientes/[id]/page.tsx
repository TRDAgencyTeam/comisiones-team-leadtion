import Link from "next/link";
import { notFound } from "next/navigation";
import { soloAdmin } from "@/lib/sesion";
import { tasaUsdCop } from "@/lib/fx";
import { obtenerFactura, historialCliente, catalogoServicios, itemsDeFactura, netoUsdDeFactura } from "@/lib/facturacion";
import { MEDIOS, ESTADOS } from "@/lib/facturacion-calc";
import { ClientesHeader } from "@/components/ClientesHeader";
import { EstadoFactura } from "@/components/EstadoFactura";
import { ServiciosEditor } from "@/components/ServiciosEditor";
import { editarFactura } from "../acciones";
import { opcionesFormulario, obtenerMembresia } from "@/lib/membresias";
import { actualizarAsignacionCliente } from "@/app/membresias/acciones";
import { historialComisionesCliente } from "@/lib/afiliados";
import { InfoTip } from "@/components/InfoTip";

export const metadata = { title: "Ficha de cliente" };
export const dynamic = "force-dynamic";

const usd = (n: number) => new Intl.NumberFormat("es-CO", { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(n);
const usd0 = (n: number) => new Intl.NumberFormat("es-CO", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n);
const cop = (n: number) => new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 }).format(n);
const nombreMes = (iso: string) => { const [a, m] = iso.split("-").map(Number); const s = new Date(a!, m! - 1, 1).toLocaleDateString("es-CO", { month: "short", year: "2-digit" }); return s; };

export default async function FichaClientePage({ params }: { params: Promise<{ id: string }> }) {
  await soloAdmin();
  const { id } = await params;
  const factura = await obtenerFactura(Number(id));
  if (!factura) notFound();
  const [fx, historial, catalogo, items] = await Promise.all([tasaUsdCop(), historialCliente(factura.clienteNombre), catalogoServicios(), itemsDeFactura(factura)]);
  const tasa = fx.cop;
  const mes = factura.mes;

  const activos = historial.filter((f) => f.estado !== "anulado");
  const ltvNeto = activos.reduce((s, f) => s + netoUsdDeFactura(f, tasa), 0);
  const meses = new Set(historial.map((f) => f.mes)).size;
  const servicios = Array.from(new Set(historial.map((f) => f.servicios).filter(Boolean))) as string[];
  const ultimoPago = historial.map((f) => f.fechaPago).filter(Boolean).sort().at(-1) ?? null;

  // Ingreso y asignación (afiliado / equipo CS): editable aquí mismo si la factura
  // está vinculada a un cliente. Las facturas viejas sin cliente_id no lo permiten.
  const clienteId = factura.clienteId;
  const [ficha, opciones] = clienteId != null
    ? await Promise.all([obtenerMembresia(clienteId), opcionesFormulario()])
    : [null, null];
  const asignadosIds = new Set(ficha?.asignados.map((a) => a.id) ?? []);
  const volver = `/trd/clientes/${factura.id}`;
  // Comisiones que este cliente le ha generado a su afiliado (si aplica).
  const comAfiliado = clienteId != null ? await historialComisionesCliente(`cl-mem-${clienteId}`) : null;

  return (
    <main className="cf">
      <ClientesHeader mes={mes} activo="facturacion" tasa={tasa} titulo={factura.clienteNombre} />
      <p style={{ margin: "0 0 8px" }}><Link href={`/trd/clientes/facturacion?mes=${mes}`} className="link-ver">← Volver a facturación</Link></p>

      <div className="cf-kpis">
        <div className="cf-kpi hero"><div className="lbl">Lifetime value (neto)</div><div className="big">{usd0(ltvNeto)}</div><div className="sub">{factura.entidad} · total invertido con nosotros</div></div>
        <div className="cf-kpi"><div className="lbl">Meses activo</div><div className="big">{meses}</div><div className="sub">{factura.mesContrato ? `contrato: mes ${factura.mesContrato}` : "—"}</div></div>
        <div className="cf-kpi"><div className="lbl">Facturas</div><div className="big">{historial.length}</div><div className="sub">{activos.length} activas</div></div>
        <div className="cf-kpi"><div className="lbl">Último pago</div><div className="big" style={{ fontSize: "1.2rem" }}>{ultimoPago ?? "—"}</div><div className="sub">fecha de pago más reciente</div></div>
      </div>

      <div className="cf-sec-head"><h2>Servicios de este mes ({nombreMes(mes)})</h2></div>
      <p className="cf-hint" style={{ margin: "0 0 8px" }}>Elige los servicios de la lista. Puedes sumar varios (ej. plan recurrente + una grabación). El total de la factura se recalcula solo.</p>
      <ServiciosEditor facturaId={factura.id} entidad={factura.entidad} tasa={factura.tasa ?? tasa} catalogo={catalogo} iniciales={items} ivaPct={factura.ivaPct} />

      {servicios.length > 0 && (
        <div className="cf-sec-head" style={{ marginBottom: 6 }}><h2 style={{ fontSize: "0.95rem" }}>Historial de servicios (todos los meses)</h2></div>
      )}
      {servicios.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          {servicios.map((s, i) => <span key={i} className="cf-chip col">{s}</span>)}
        </div>
      )}

      <div className="cf-sec-head"><h2>Historial de facturación <span className="count">{historial.length}</span></h2></div>
      <div className="cf-table-wrap">
        <table className="cf-table">
          <thead><tr><th>Mes</th><th>Servicio</th><th className="r">Facturado</th><th className="r">Neto USD</th><th>F. pago</th><th>Estado</th></tr></thead>
          <tbody>
            {historial.map((f) => (
              <tr key={f.id} className={`fila-${f.estado}`}>
                <td className="nom">{nombreMes(f.mes)}</td>
                <td className="srv">{f.servicios ?? "—"}</td>
                <td className="r">{f.entidad === "LLC" ? usd(f.facturado) : cop(f.facturado)}</td>
                <td className="r neto">{usd(netoUsdDeFactura(f, tasa))}</td>
                <td>{f.fechaPago ?? "—"}</td>
                <td>{f.id === factura.id ? <EstadoFactura id={f.id} estado={f.estado} fechaFactura={f.fechaFactura} /> : <span className={`estado-sel est-${f.estado}`}>{ESTADOS.find((e) => e.value === f.estado)?.label}</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="cf-sec-head"><h2>Datos de la factura ({nombreMes(mes)})</h2></div>
      <div className="cf-card">
        <form action={editarFactura} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <input type="hidden" name="id" value={factura.id} />
          <input type="hidden" name="mes" value={mes} />
          <input type="hidden" name="entidad" value={factura.entidad} />
          {factura.clienteId != null && <input type="hidden" name="clienteId" value={factura.clienteId} />}
          <input type="hidden" name="recurrente" value={factura.recurrente ? "1" : "0"} />
          {/* Servicios y total los maneja el editor de arriba: aquí solo se preservan */}
          <input type="hidden" name="servicios" value={factura.servicios ?? ""} />
          <input type="hidden" name="precioDesglose" value={factura.precioDesglose ?? ""} />
          <input type="hidden" name="facturado" value={factura.facturado} />
          {/* El total, el estado y la fecha de pago NO se editan aquí (el estado se cambia en la
              lista; el total lo maneja el editor de servicios de arriba). Se preservan ocultos. */}
          <input type="hidden" name="ivaPct" value={factura.ivaPct} />
          <input type="hidden" name="fechaPago" value={factura.fechaPago ?? ""} />
          <input type="hidden" name="estado" value={factura.estado} />
          <input type="hidden" name="reserva" value={factura.reserva ? "1" : "0"} />
          <div className="cf-f"><label>Nombre del cliente</label><input name="clienteNombre" defaultValue={factura.clienteNombre} /></div>
          <div className="cf-price-grid" style={{ gridTemplateColumns: "repeat(2, 1fr)" }}>
            <div className="cf-f"><label>Medio de pago</label><select name="medio" defaultValue={factura.medio ?? "stripe"}>{MEDIOS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}</select></div>
            <div className="cf-f"><label>Fecha de facturación</label><input type="date" name="fechaFactura" defaultValue={factura.fechaFactura ?? ""} /></div>
          </div>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
            <Link href={`/trd/clientes/facturacion?mes=${mes}`} className="cf-btn cf-btn-ghost">Cancelar</Link>
            <button type="submit" className="cf-btn cf-btn-primary">Guardar cambios</button>
          </div>
        </form>
      </div>

      <div className="cf-sec-head"><h2>Ingreso y asignación
        <InfoTip titulo="Ingreso y asignación">Aquí defines la fecha en que entró el cliente, quién lo refirió (afiliado) y qué miembros del equipo lo atienden — sin tener que crear la factura de nuevo. Al guardar, la comisión del afiliado se recalcula para el mes correcto.</InfoTip>
      </h2></div>
      {clienteId == null || !opciones || !ficha ? (
        <div className="cf-card"><p className="cf-hint" style={{ margin: 0 }}>Esta factura todavía no está vinculada a un cliente del maestro, así que no se puede asignar afiliado/equipo. Guarda primero el nombre del cliente arriba para enlazarla.</p></div>
      ) : (
        <div className="cf-card">
          <form action={actualizarAsignacionCliente} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <input type="hidden" name="id" value={clienteId} />
            <input type="hidden" name="volver" value={volver} />
            <div className="cf-price-grid" style={{ gridTemplateColumns: "repeat(2, 1fr)" }}>
              <div className="cf-f">
                <label>Fecha de ingreso / activación</label>
                <input type="date" name="fechaActivacion" defaultValue={ficha.fechaActivacion ?? ""} />
              </div>
              <div className="cf-f">
                <label>Referido por afiliado</label>
                <select name="afiliadoRef" defaultValue={ficha.afiliadoRef ?? ""}>
                  <option value="">— Directo (sin afiliado) —</option>
                  {opciones.afiliados.map((a) => (
                    <option key={a.ref} value={a.ref}>{a.nombre} ({a.tipo})</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="cf-f">
              <label>Equipo interno asignado (CS)</label>
              {opciones.colaboradores.length === 0 ? (
                <span className="cf-hint">No hay colaboradores CS configurados.</span>
              ) : (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 12, marginTop: 4 }}>
                  {opciones.colaboradores.map((col) => (
                    <label key={col.id} style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 500, color: "var(--text)" }}>
                      <input type="checkbox" name="asignados" value={col.id} defaultChecked={asignadosIds.has(col.id)} style={{ width: "auto" }} />
                      {col.nombre}
                    </label>
                  ))}
                </div>
              )}
              <span className="cf-hint">Si pones el afiliado en "Directo" se le quita la comisión al afiliado anterior. Deja el equipo sin marcar si no aplica a nadie.</span>
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
              <button type="submit" className="cf-btn cf-btn-primary">Guardar asignación</button>
            </div>
          </form>
        </div>
      )}

      {comAfiliado && (
        <>
          <div className="cf-sec-head"><h2>Comisiones generadas para el afiliado
            <InfoTip titulo="Comisiones del afiliado">Lo que este cliente le ha representado en comisión a su afiliado ({comAfiliado.afiliadoNombre}): 3 meses desde su ingreso. Verde = ya pagado.</InfoTip>
          </h2></div>
          <div className="cf-card">
            <p className="cf-hint" style={{ marginTop: 0 }}>
              Afiliado: <b>{comAfiliado.afiliadoNombre}</b> · Devengado {usd(comAfiliado.totalDevengado)} · Pagado {usd(comAfiliado.totalPagado)} ({comAfiliado.pagadas}/3)
              {" · "}<Link href={`/afiliados/clientes/${comAfiliado.clienteRef}`} className="link-ver">ver ficha en Afiliados →</Link>
            </p>
            <div className="cf-table-wrap">
              <table className="cf-table" style={{ minWidth: 0 }}>
                <thead><tr><th>Mes</th><th>Concepto</th><th className="r">Monto</th><th>Estado</th></tr></thead>
                <tbody>
                  {comAfiliado.filas.map((f) => (
                    <tr key={f.mesIdx}>
                      <td>{nombreMes(f.mes + "-01")}</td>
                      <td className="srv">{f.concepto}</td>
                      <td className="r">{usd(f.monto)}</td>
                      <td>{f.pagado
                        ? <span className="conc-badge ok">✓ Pagado{f.fechaPago ? ` · ${f.fechaPago}` : ""}</span>
                        : <span className="conc-badge warn">Pendiente</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </main>
  );
}
