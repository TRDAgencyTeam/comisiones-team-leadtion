import Link from "next/link";
import { soloAdmin } from "@/lib/sesion";
import { emitirProgramadasVencidas } from "@/lib/facturas-programadas";
import { vistaFacturacion, catalogoServicios, clientesParaFactura, netoUsdDeFactura, lineasDeFacturas, type FacturaRow } from "@/lib/facturacion";
import { calcLLC, calcCOL, MEDIOS, type LineaServicio } from "@/lib/facturacion-calc";
import { ServiciosHover } from "@/components/ServiciosHover";
import { otrosIngresosDelMes } from "@/lib/egresos";
import { opcionesFormulario } from "@/lib/membresias";
import { comercialesActivos } from "@/lib/comercial";
import { EstadoFactura } from "@/components/EstadoFactura";
import { ClientesHeader } from "@/components/ClientesHeader";
import { NuevoClienteModal } from "@/components/NuevoClienteModal";
import { MovimientoModal } from "@/components/MovimientoModal";
import { eliminarFactura, eliminarIngreso } from "../acciones";
import { MultaMoraModal } from "@/components/MultaMoraModal";
import { InfoTip } from "@/components/InfoTip";
import { mesHoyISO, hoyISO } from "@/lib/fecha";
import { IconoBorrar } from "@/components/Iconos";

export const metadata = { title: "Facturación" };
export const dynamic = "force-dynamic";

const cop = (n: number) => new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 }).format(n);
const usd = (n: number) => new Intl.NumberFormat("es-CO", { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(n);
const mesISO = () => mesHoyISO();
const fFecha = (iso: string | null) => { if (!iso) return "—"; const [, m, d] = iso.split("-"); return `${d}/${m}`; };

function Tabla({ filas, tasa, entidad, lineas, hoy }: { filas: FacturaRow[]; tasa: number; entidad: "LLC" | "COL"; lineas: Map<number, LineaServicio[]>; hoy: string }) {
  const esLLC = entidad === "LLC";
  const esCOL = entidad === "COL";
  return (
    <div className="cf-table-wrap">
      <table className="cf-table">
        <thead>
          <tr>
            <th>Cliente</th><th>Servicio</th>{esLLC && <th>Mes</th>}
            {esCOL
              ? <><th className="r">Antes de IVA</th><th className="r">IVA</th><th className="r">Total con IVA</th></>
              : <th className="r">Facturado</th>}
            {esLLC && <th className="r">Pasarela</th>}<th className="r">Neto USD</th>
            <th>F. factura</th><th>F. pago</th><th>Estado</th><th></th>
          </tr>
        </thead>
        <tbody>
          {filas.map((f) => {
            const pasarela = esLLC ? calcLLC(f.facturado, f.medio).pasarela : 0;
            const filaCOL = f.entidad === "COL";
            const col = filaCOL ? calcCOL(f.facturado, f.ivaPct, f.tasa ?? tasa) : null;
            return (
              <tr key={f.id} className={`fila-${f.estado}`}>
                <td className="nom">{f.clienteNombre}<small>{f.reserva ? "reserva · " : ""}{f.medio ?? ""}</small></td>
                <td className="srv">
                  <ServiciosHover texto={f.servicios ?? "—"} lineas={lineas.get(f.id) ?? []} moneda={filaCOL ? "COP" : "USD"} total={f.facturado} ivaPct={filaCOL ? f.ivaPct : undefined} />
                  {f.enCuotas && f.precioDesglose && <small className="cf-cuota-sub">{f.precioDesglose}</small>}
                </td>
                {esLLC && <td>{f.enCuotas && f.mesContrato ? `Cuota ${f.mesContrato}` : f.mesContrato ? `mes ${f.mesContrato}` : "—"}</td>}
                {esCOL
                  ? <><td className="r">{cop(f.facturado)}</td><td className="r cf-muted-num">{cop(col!.iva)}</td><td className="r">{cop(col!.copConIva)}</td></>
                  : <td className="r">{filaCOL ? cop(f.facturado) : usd(f.facturado)}</td>}
                {esLLC && <td className="r">{pasarela ? usd(pasarela) : "—"}</td>}
                <td className="r neto">{usd(netoUsdDeFactura(f, tasa))}</td>
                <td>{fFecha(f.fechaFactura)}</td>
                <td>{fFecha(f.fechaPago)}</td>
                <td><EstadoFactura id={f.id} estado={f.estado} fechaFactura={f.fechaFactura} /></td>
                <td>
                  <span className="acc">
                    <Link href={`/trd/clientes/${f.id}`} className="link-ver">Ver</Link>
                    {f.estado !== "pagado" && f.estado !== "anulado" && f.fechaFactura && f.facturado > 0 && (
                      <MultaMoraModal facturaId={f.id} facturado={f.facturado} ivaPct={f.ivaPct}
                        entidad={f.entidad as "LLC" | "COL"} fechaFactura={f.fechaFactura} hoy={hoy} clienteNombre={f.clienteNombre} />
                    )}
                    <form action={eliminarFactura}><input type="hidden" name="id" value={f.id} /><button type="submit" className="btn-borrar icon-btn danger" title="Eliminar"><IconoBorrar /></button></form>
                  </span>
                </td>
              </tr>
            );
          })}
          {filas.length === 0 && <tr><td colSpan={esLLC ? 10 : 11} className="cf-empty" style={{ padding: 24 }}>Sin registros este mes.</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

/** Días entre hoy y una fecha ISO (negativo = ya pasó). */
function diasHasta(fechaISO: string | null, hoy: string): number | null {
  if (!fechaISO) return null;
  const a = new Date(`${fechaISO.slice(0, 10)}T00:00:00`), b = new Date(`${hoy}T00:00:00`);
  return Math.round((a.getTime() - b.getTime()) / 86_400_000);
}
const fVence = (iso: string | null) => iso ? new Date(`${iso}T00:00:00`).toLocaleDateString("es-CO", { day: "numeric", month: "short", year: "numeric" }) : "—";

/** Sección de PAGOS ÚNICOS: seguimiento de renovación (no es facturación recurrente). */
function PagoUnicoTabla({ filas, tasa, hoy }: { filas: FacturaRow[]; tasa: number; hoy: string }) {
  return (
    <div className="cf-table-wrap">
      <table className="cf-table">
        <thead>
          <tr><th>Cliente</th><th>Servicio</th><th className="r">Pagado</th><th>Vence</th><th>Renovación</th><th>Estado</th><th></th></tr>
        </thead>
        <tbody>
          {filas.map((f) => {
            const d = diasHasta(f.venceEl, hoy);
            const clase = d == null ? "" : d < 0 ? "pu-venc" : d <= 30 ? "pu-pronto" : "pu-ok";
            const txt = d == null ? "—" : d < 0 ? `Vencido hace ${Math.abs(d)} d` : d === 0 ? "Vence hoy" : `Faltan ${d} d`;
            return (
              <tr key={f.id}>
                <td className="nom">{f.clienteNombre}<small>{f.medio ?? ""}</small></td>
                <td className="srv">{f.servicios ?? "—"}</td>
                <td className="r">{f.entidad === "COL" ? cop(f.facturado) : usd(f.facturado)}</td>
                <td>{fVence(f.venceEl)}</td>
                <td><span className={`pu-chip ${clase}`}>{txt}</span></td>
                <td><EstadoFactura id={f.id} estado={f.estado} fechaFactura={f.fechaFactura} /></td>
                <td>
                  <span className="acc">
                    <Link href={`/trd/clientes/${f.id}`} className="link-ver">Ver</Link>
                    <form action={eliminarFactura}><input type="hidden" name="id" value={f.id} /><button type="submit" className="btn-borrar icon-btn danger" title="Eliminar"><IconoBorrar /></button></form>
                  </span>
                </td>
              </tr>
            );
          })}
          {filas.length === 0 && <tr><td colSpan={7} className="cf-empty" style={{ padding: 24 }}>Sin pagos únicos este mes.</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

const ORDENES = ["reciente", "vieja", "monto_alto", "monto_bajo", "nombre"] as const;
type Orden = typeof ORDENES[number];

export default async function FacturacionPage({ searchParams }: { searchParams: Promise<{ mes?: string; error?: string; orden?: string }> }) {
  await soloAdmin();
  // Emite al instante las programadas cuya fecha ya llegó (sin esperar al cron 8am).
  await emitirProgramadasVencidas();
  const sp = await searchParams;
  const mes = sp.mes && /^\d{4}-\d{2}$/.test(sp.mes) ? sp.mes : mesISO();
  const hoy = hoyISO();
  const orden: Orden = (ORDENES as readonly string[]).includes(sp.orden ?? "") ? (sp.orden as Orden) : "reciente";
  const [v, catalogo, opciones, otros, clientes, comerciales] = await Promise.all([vistaFacturacion(mes), catalogoServicios(), opcionesFormulario(), otrosIngresosDelMes(mes), clientesParaFactura(), comercialesActivos()]);

  // Ordena las facturas según la opción elegida (por fecha de factura, monto neto o nombre).
  const ordenar = (arr: FacturaRow[]): FacturaRow[] => {
    const a = [...arr];
    const net = (f: FacturaRow) => netoUsdDeFactura(f, v.tasa);
    if (orden === "reciente") a.sort((x, y) => (y.fechaFactura ?? "").localeCompare(x.fechaFactura ?? ""));
    else if (orden === "vieja") a.sort((x, y) => (x.fechaFactura ?? "9999-99-99").localeCompare(y.fechaFactura ?? "9999-99-99"));
    else if (orden === "monto_alto") a.sort((x, y) => net(y) - net(x));
    else if (orden === "monto_bajo") a.sort((x, y) => net(x) - net(y));
    else a.sort((x, y) => x.clienteNombre.localeCompare(y.clienteNombre));
    return a;
  };

  const recLLC = ordenar(v.recurrentes.filter((f) => f.entidad === "LLC"));
  const recCOL = ordenar(v.recurrentes.filter((f) => f.entidad === "COL"));
  const enCuotasOrd = ordenar(v.enCuotas);
  const delMomentoOrd = ordenar(v.delMomento);
  const pagoUnicoOrd = [...v.pagoUnico].sort((x, y) => (x.venceEl ?? "9999").localeCompare(y.venceEl ?? "9999"));
  const otrosTotal = otros.reduce((s, o) => s + o.valorUsd, 0);
  const lineas = await lineasDeFacturas([...v.recurrentes, ...v.enCuotas, ...v.delMomento]);
  // Colombia: lo que se cobra al cliente vs. lo que es ingreso (antes de IVA → USD).
  const totCOL = recCOL.filter((f) => f.estado !== "anulado").reduce((t, f) => {
    const c = calcCOL(f.facturado, f.ivaPct, f.tasa ?? v.tasa);
    return { antes: t.antes + f.facturado, iva: t.iva + c.iva, con: t.con + c.copConIva, usd: t.usd + c.netoUsd };
  }, { antes: 0, iva: 0, con: 0, usd: 0 });

  return (
    <main className="cf">
      <ClientesHeader mes={mes} activo="facturacion" tasa={v.tasa} navMes />
      {sp.error && <p className="alerta">{decodeURIComponent(sp.error)}</p>}

      <nav className="cf-anchors" aria-label="Ir a sección">
        <a href="#sec-llc">USA (LLC) <i>{recLLC.length}</i></a>
        {recCOL.length > 0 && <a href="#sec-col">Colombia <i>{recCOL.length}</i></a>}
        <a href="#sec-momento">Del momento <i>{delMomentoOrd.length}</i></a>
        {enCuotasOrd.length > 0 && <a href="#sec-cuotas">En cuotas <i>{enCuotasOrd.length}</i></a>}
        {pagoUnicoOrd.length > 0 && <a href="#sec-pagounico">Pagos únicos <i>{pagoUnicoOrd.length}</i></a>}
        <a href="#sec-otros">Otros ingresos</a>
      </nav>

      <div className="cf-sec-head" id="sec-llc">
        <h2>Clientes recurrentes · USA (LLC) <span className="count">{recLLC.length}</span></h2>
        <div style={{ display: "inline-flex", gap: 10, alignItems: "center" }}>
          <form method="get" className="cf-orden">
            <input type="hidden" name="mes" value={mes} />
            <label>Ordenar</label>
            <select name="orden" defaultValue={orden}>
              <option value="reciente">Fecha factura · más reciente</option>
              <option value="vieja">Fecha factura · más vieja</option>
              <option value="monto_alto">Monto · mayor a menor</option>
              <option value="monto_bajo">Monto · menor a mayor</option>
              <option value="nombre">Nombre (A–Z)</option>
            </select>
            <button type="submit" className="cf-btn cf-btn-ghost">Ver</button>
          </form>
          <NuevoClienteModal mes={mes} tasa={v.tasa} catalogo={catalogo} afiliados={opciones.afiliados} colaboradores={opciones.colaboradores} comerciales={comerciales} clientes={clientes} />
        </div>
      </div>
      <Tabla filas={recLLC} tasa={v.tasa} entidad="LLC" lineas={lineas} hoy={hoy} />

      <div className="cf-sec-head" id="sec-col"><h2>Clientes recurrentes · Colombia (COP) <span className="count">{recCOL.length}</span></h2></div>
      {recCOL.length > 0 && (
        <div className="cf-iva-strip">
          <div><span>Antes de IVA</span><b>{cop(totCOL.antes)}</b></div>
          <div><span>+ IVA (no es ganancia)</span><b>{cop(totCOL.iva)}</b></div>
          <div><span>= Total a cobrar</span><b>{cop(totCOL.con)}</b></div>
          <div className="hl"><span>Ingreso real (antes de IVA ÷ tasa)</span><b>{usd(totCOL.usd)}</b></div>
        </div>
      )}
      <Tabla filas={recCOL} tasa={v.tasa} entidad="COL" lineas={lineas} hoy={hoy} />

      <div className="cf-sec-head" id="sec-momento"><h2>Servicios del momento <span className="count">{delMomentoOrd.length}</span></h2></div>
      <Tabla filas={delMomentoOrd} tasa={v.tasa} entidad="LLC" lineas={lineas} hoy={hoy} />

      {enCuotasOrd.length > 0 && (
        <>
          <div className="cf-sec-head" id="sec-cuotas"><h2>En cuotas (planes en pagos) <span className="count">{enCuotasOrd.length}</span></h2></div>
          <Tabla filas={enCuotasOrd} tasa={v.tasa} entidad="LLC" lineas={lineas} hoy={hoy} />
        </>
      )}

      {pagoUnicoOrd.length > 0 && (
        <>
          <div className="cf-sec-head" id="sec-pagounico">
            <h2>Pagos únicos · renovación <span className="count">{pagoUnicoOrd.length}</span>
              <InfoTip titulo="Pagos únicos">Planes vendidos en un solo pago. No se facturan cada mes: aquí solo se lleva el seguimiento de cuándo deben renovar. El sistema te avisa un mes antes del vencimiento con la campanita.</InfoTip>
            </h2>
          </div>
          <PagoUnicoTabla filas={pagoUnicoOrd} tasa={v.tasa} hoy={hoy} />
        </>
      )}

      <div className="cf-sec-head" id="sec-otros">
        <h2>Otros ingresos del mes <span className="count">{usd(otrosTotal)}</span></h2>
        <MovimientoModal mes={mes} tipo="ingreso" />
      </div>
      <div className="cf-table-wrap">
        <table className="cf-table" style={{ minWidth: 0 }}>
          <thead><tr><th>Concepto</th><th>Categoría</th><th>Medio</th><th className="r">Pagado</th><th className="r">Pasarela</th><th className="r">Neto USD</th><th></th></tr></thead>
          <tbody>
            {otros.map((o) => (
              <tr key={o.id}>
                <td className="nom">{o.concepto}</td>
                <td><span className="cf-tag caja">{o.categoria ?? "otro"}</span></td>
                <td>{MEDIOS.find((m) => m.value === o.medio)?.label ?? "—"}</td>
                <td className="r">{usd(o.brutoUsd ?? o.valorUsd)}</td>
                <td className="r">{o.brutoUsd != null && o.brutoUsd > o.valorUsd ? usd(o.brutoUsd - o.valorUsd) : "—"}</td>
                <td className="r neto">{usd(o.valorUsd)}</td>
                <td><span className="acc"><MovimientoModal mes={mes} tipo="ingreso" editar={{ id: o.id, concepto: o.concepto, valorUsd: o.valorUsd, brutoUsd: o.brutoUsd, medio: o.medio, categoria: o.categoria }} /><form action={eliminarIngreso}><input type="hidden" name="id" value={o.id} /><button type="submit" className="btn-borrar icon-btn danger" title="Eliminar"><IconoBorrar /></button></form></span></td>
              </tr>
            ))}
            {otros.length === 0 && <tr><td colSpan={7} className="cf-empty" style={{ padding: 24 }}>Sin otros ingresos. Agrega reselling, mantenimientos, API vendida, afiliaciones…</td></tr>}
          </tbody>
        </table>
      </div>

      <p className="cf-nota">
        <b>Otros ingresos</b> = plata que entra y no es cliente de agencia: reselling Leadtion, licencias de afiliado, mantenimientos web, reservas P2P, API vendida, afiliación de herramientas. Se cargan aquí (ya no en Leadtion).<br />
        <b>Servicios del momento</b> = compras de una sola vez o servicios Leadtion puntuales (Agente IA, Reactivación, grabación, evento…). Los recurrentes se autogeneran cada mes;
        al terminar el contrato el cliente pasa a <b>“¿Continúa?”</b> (automático) para confirmar. Neto USD = facturado − pasarela (LLC) / antes de IVA ÷ tasa (COL): el IVA se cobra pero no es ganancia. Pasa el cursor por el servicio para ver el detalle.
      </p>
    </main>
  );
}
