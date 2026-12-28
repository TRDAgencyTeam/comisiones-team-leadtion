"use client";

import { useEffect, useState } from "react";
import { crearEgreso, crearIngreso, editarIngreso, editarEgreso, mediosPagoActivos } from "@/app/trd/clientes/acciones";
import { IconoEditar } from "@/components/Iconos";
import { InputMonto } from "@/components/InputMonto";
import { calcLLC, MEDIOS } from "@/lib/facturacion-calc";

export interface IngresoEdit { id: number; concepto: string; valorUsd: number; brutoUsd: number | null; medio: string | null; categoria: string | null }
export interface EgresoEdit { id: number; concepto: string; marca: string | null; valorUsd: number; valorCop: number | null; medioPago?: string | null }

// Grupos de egreso → (categoria, subcategoria, afectaUtilidad)
const GRUPOS_EGRESO: Record<string, { label: string; categoria: string; subcategoria: string | null; afecta: boolean }> = {
  nomina:     { label: "Nómina (persona)", categoria: "fijo", subcategoria: "nomina", afecta: true },
  operativo:  { label: "Operativo fijo (arriendo, luz, internet…)", categoria: "fijo", subcategoria: "servicio_publico", afecta: true },
  herramienta:{ label: "Herramienta / Hosting", categoria: "fijo", subcategoria: "herramienta", afecta: true },
  leadtion:   { label: "Operación Leadtion (comisión, API, bono…)", categoria: "api", subcategoria: null, afecta: true },
  variable:   { label: "Gasto variable del mes", categoria: "variable", subcategoria: null, afecta: true },
  caja:       { label: "Sale de caja (inversión, cuota…)", categoria: "otro", subcategoria: null, afecta: false },
};

const usd = (n: number) => new Intl.NumberFormat("es-CO", { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(n);

// Categorías de "otro ingreso" (van a Facturación)
const CAT_INGRESO = ["reselling", "afiliado", "mantenimiento", "reserva", "api", "afiliacion", "otro"];

export function MovimientoModal({
  mes, tipo, grupoInicial, editar, editarEgresoData, label, compact,
}: {
  mes: string; tipo: "egreso" | "ingreso"; grupoInicial?: string;
  editar?: IngresoEdit; editarEgresoData?: EgresoEdit; label?: string; compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [grupo, setGrupo] = useState(grupoInicial ?? "variable");
  const esEgreso = tipo === "egreso";
  const esEditIng = !!editar;
  const esEditEg = !!editarEgresoData;
  const esEdit = esEditIng || esEditEg;
  const grupoFijo = !!grupoInicial; // agregar directo a un grupo (sin selector)
  const g = GRUPOS_EGRESO[grupo] ?? GRUPOS_EGRESO.variable!;
  // Medios de pago (tarjetas/cuentas): se cargan al abrir un egreso.
  const [medios, setMedios] = useState<string[] | null>(null);
  const [medio, setMedio] = useState(editarEgresoData?.medioPago ?? "");
  useEffect(() => {
    if (!open || !esEgreso || medios) return;
    mediosPagoActivos().then(setMedios).catch(() => setMedios([]));
  }, [open, esEgreso, medios]);
  // Otro ingreso: medio con que pagó el cliente → la pasarela se descuenta sola (igual que en facturas).
  const brutoInicial = editar ? editar.brutoUsd ?? editar.valorUsd : 0;
  const [medioIng, setMedioIng] = useState(editar?.medio ?? "");
  const [bruto, setBruto] = useState(brutoInicial);
  const calcIng = calcLLC(bruto, medioIng);
  const abrir = () => { setMedioIng(editar?.medio ?? ""); setBruto(brutoInicial); setOpen(true); };
  // Si el medio guardado ya no está en la lista (renombrado/desactivado), igual se muestra.
  const opcionesMedio = medios ? (medio && medio !== "__otro" && !medios.includes(medio) ? [medio, ...medios] : medios) : [];

  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = prev; };
  }, [open]);

  const accion = esEditIng ? editarIngreso : esEditEg ? editarEgreso : esEgreso ? crearEgreso : crearIngreso;
  // Al guardar: espera al servidor y cierra el popup (el aviso "Actualizado" llega solo).
  const guardar = async (fd: FormData) => { try { await accion(fd); } finally { setOpen(false); } };
  const titulo = esEditEg ? "Editar egreso" : esEditIng ? "Editar ingreso" : esEgreso ? "Nuevo egreso" : "Nuevo ingreso";

  return (
    <>
      {esEdit
        ? <button type="button" className="icon-btn" onClick={abrir} title="Editar" aria-label="Editar"><IconoEditar /></button>
        : compact
          ? <button type="button" className="cf-add-mini" onClick={abrir}>{label ?? "+ agregar"}</button>
          : <button type="button" className={`cf-btn ${esEgreso ? "cf-btn-primary" : "cf-btn-ghost"}`} onClick={abrir}>{label ?? (esEgreso ? "+ Agregar egreso" : "+ Agregar otro ingreso")}</button>}
      {open && (
        <div className="cf-scrim" onClick={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="cf-modal" style={{ maxWidth: 460 }}>
            <div className="cf-modal-head"><h3>{titulo}</h3><button type="button" className="x" onClick={() => setOpen(false)}>✕</button></div>
            <form action={guardar}>
              <input type="hidden" name="mes" value={mes} />
              {esEditIng && <input type="hidden" name="id" value={editar!.id} />}
              {esEditEg && <input type="hidden" name="id" value={editarEgresoData!.id} />}
              {esEgreso && !esEdit && <><input type="hidden" name="afectaUtilidad" value={g.afecta ? "1" : "0"} /><input type="hidden" name="categoria" value={g.categoria} />{g.subcategoria && <input type="hidden" name="subcategoria" value={g.subcategoria} />}</>}
              <div className="cf-modal-body">
                {esEgreso && !esEdit && !grupoFijo && (
                  <div className="cf-f"><label>Grupo</label>
                    <select value={grupo} onChange={(e) => setGrupo(e.target.value)}>
                      {Object.entries(GRUPOS_EGRESO).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                    </select>
                    <span className="cf-hint">{g.afecta ? "Afecta la utilidad del mes." : "Sale de caja: no baja la utilidad."}</span>
                  </div>
                )}
                {esEgreso && !esEdit && grupoFijo && (
                  <p className="cf-hint" style={{ marginTop: 0 }}>Se agrega a <b>{g.label}</b> del mes.</p>
                )}
                <div className="cf-f"><label>Concepto</label><input name="concepto" required defaultValue={editar?.concepto ?? editarEgresoData?.concepto ?? ""} placeholder={esEgreso ? (grupo === "nomina" ? "Nombre de la persona" : "Ej. Zoom, arriendo…") : "Ej. Reselling Leadtion"} /></div>
                {esEgreso && esEditEg && <div className="cf-f"><label>Marca / Área</label><input name="marca" defaultValue={editarEgresoData?.marca ?? ""} placeholder="TRD / Ebenezer / SM…" /></div>}
                {esEgreso && !esEdit && grupo === "nomina" && <div className="cf-f"><label>Área</label><input name="marca" placeholder="SM / LT / AV…" /></div>}
                {esEgreso && !esEdit && grupo !== "nomina" && <div className="cf-f"><label>Marca</label><input name="marca" placeholder="TRD / Ebenezer / Leadtion" /></div>}
                {!esEgreso && (
                  <div className="cf-f"><label>Categoría</label>
                    <select name="categoria" defaultValue={editar?.categoria ?? "reselling"}>{CAT_INGRESO.map((c) => <option key={c} value={c}>{c}</option>)}</select>
                  </div>
                )}
                {!esEgreso && (
                  <div className="cf-f"><label>Medio de pago</label>
                    <select name="medio" value={medioIng} onChange={(e) => setMedioIng(e.target.value)} required={!esEdit}>
                      <option value="" disabled={!esEdit}>{esEdit ? "Sin definir" : "— ¿Por dónde entró? —"}</option>
                      {MEDIOS.map((m) => <option key={m.value} value={m.value}>{m.value === "otro" ? "Otro (sin comisión)" : m.label}</option>)}
                    </select>
                  </div>
                )}
                {esEgreso && (
                  <div className="cf-f"><label>Medio de pago</label>
                    <select name="medioPago" value={medio} onChange={(e) => setMedio(e.target.value)} required={!esEdit}>
                      <option value="" disabled={!esEdit}>{medios ? "— ¿Con qué se pagó? —" : "Cargando…"}</option>
                      {opcionesMedio.map((m) => <option key={m} value={m}>{m}</option>)}
                      <option value="__otro">Otro…</option>
                    </select>
                    {medio === "__otro" && <input name="medioPagoNuevo" required placeholder="Ej. TC Davivienda · Mauricio" style={{ marginTop: 8 }} />}
                  </div>
                )}
                {esEgreso && !esEdit && <div className="cf-f"><label>Fecha</label><input type="date" name="fecha" defaultValue={`${mes}-01`} /></div>}
                {esEgreso && <div className="cf-f"><label>Valor COP</label><InputMonto name="valorCop" decimales={false} defaultValue={editarEgresoData?.valorCop ?? ""} placeholder="Ej. 40.000" /></div>}
                <div className="cf-f"><label>{esEgreso ? "Valor USD" : "Valor pagado USD"}</label><InputMonto name="valorUsd" defaultValue={editar ? brutoInicial : editarEgresoData?.valorUsd ?? ""} onValor={setBruto} placeholder="Ej. 12,71" required={!esEgreso} />
                  {!esEgreso && calcIng.pasarela > 0 && <span className="cf-hint">Comisión Stripe −{usd(calcIng.pasarela)} · entra <b>{usd(calcIng.neto)}</b></span>}
                  {esEgreso && <span className="cf-hint">Pon <b>COP o USD</b> (el otro se calcula solo con la tasa del día).</span>}</div>
              </div>
              <div className="cf-modal-foot"><button type="button" className="cf-btn cf-btn-ghost" onClick={() => setOpen(false)}>Cancelar</button><button type="submit" className="cf-btn cf-btn-primary">Guardar</button></div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
