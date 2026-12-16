"use client";

import { useState, useRef } from "react";
import Link from "next/link";
import { marcarRenovacion } from "./acciones";
import type { RenovacionEstado } from "@/lib/dominios";

const CHIP: Record<RenovacionEstado, { txt: string; cls: string }> = {
  pendiente: { txt: "Gestionar", cls: "warn" },
  renovo: { txt: "Renovó", cls: "ok" },
  no_renovo: { txt: "No renovó", cls: "" },
  pago_agencia: { txt: "Pagó agencia", cls: "ok" },
};

/**
 * Chip de estado de renovación con POPUP al pasar el cursor. "Renovó" y "Pagó agencia"
 * abren un mini-modal para registrar el VALOR (queda en el historial). "No renovó" y
 * "Volver a pendiente" son directos. "Renovó" marca el dominio como cobrable (resuelve
 * el "por revisar"); "Pagó agencia" lo deja como asumido por TRD.
 */
export function AccionesRenovacion({ id, estado }: { id: number; estado: RenovacionEstado }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [modal, setModal] = useState<null | "renovo" | "pago_agencia">(null);
  const cierre = useRef<ReturnType<typeof setTimeout> | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const chip = CHIP[estado] ?? CHIP.pendiente;

  const abrir = () => {
    if (cierre.current) clearTimeout(cierre.current);
    const r = btnRef.current?.getBoundingClientRect();
    if (r) setPos({ top: r.bottom + 4, left: Math.max(8, Math.min(r.right - 180, window.innerWidth - 190)) });
    setOpen(true);
  };
  const cerrarPronto = () => { cierre.current = setTimeout(() => setOpen(false), 180); };

  const itemStyle: React.CSSProperties = {
    display: "block", width: "100%", textAlign: "left", background: "transparent",
    border: "none", color: "var(--text, #e8e8ee)", font: "inherit", fontSize: 13,
    padding: "7px 10px", borderRadius: 6, cursor: "pointer", whiteSpace: "nowrap",
  };
  const hover = (on: boolean) => (e: React.MouseEvent<HTMLElement>) => {
    e.currentTarget.style.background = on ? "var(--hover, rgba(255,255,255,.07))" : "transparent";
  };
  // Acción directa (sin valor): no renovó / volver a pendiente.
  const BotonDirecto = ({ accion, label }: { accion: string; label: string }) => (
    <form action={marcarRenovacion} style={{ margin: 0 }}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="accion" value={accion} />
      <button type="submit" style={itemStyle} onMouseEnter={hover(true)} onMouseLeave={hover(false)}>{label}</button>
    </form>
  );
  // Abre el modal de valor (renovó / pago agencia).
  const BotonValor = ({ accion, label }: { accion: "renovo" | "pago_agencia"; label: string }) => (
    <button type="button" style={itemStyle} onMouseEnter={hover(true)} onMouseLeave={hover(false)}
      onClick={() => { setOpen(false); setModal(accion); }}>{label}</button>
  );

  return (
    <span onMouseEnter={abrir} onMouseLeave={cerrarPronto} style={{ display: "inline-block" }}>
      <button ref={btnRef} type="button" className={`conc-badge ${chip.cls}`} onClick={() => (open ? setOpen(false) : abrir())} style={{ cursor: "pointer" }}>
        {chip.txt} ▾
      </button>

      {open && (
        <div onMouseEnter={abrir} onMouseLeave={cerrarPronto}
          style={{ position: "fixed", top: pos.top, left: pos.left, zIndex: 60, minWidth: 180,
                   background: "var(--card, #1b1f2a)", border: "1px solid var(--border, #333)", borderRadius: 8,
                   boxShadow: "0 8px 24px rgba(0,0,0,.35)", padding: 6, display: "grid", gap: 2 }}>
          <BotonValor accion="renovo" label="✓ Renovó (+1 año)…" />
          <BotonValor accion="pago_agencia" label="Pagó agencia (TRD)…" />
          <BotonDirecto accion="no_renovo" label="✕ No renovó" />
          {estado !== "pendiente" && <BotonDirecto accion="pendiente" label="↺ Volver a pendiente" />}
          <Link href={`/trd/dominios/${id}`} style={{ ...itemStyle, textDecoration: "none" }} onMouseEnter={hover(true)} onMouseLeave={hover(false)}>✎ Editar…</Link>
        </div>
      )}

      {modal && (
        <div className="modal-overlay" onClick={() => setModal(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <h3>{modal === "renovo" ? "Renovó" : "Pagó agencia (lo asume TRD)"}</h3>
            <p className="modal-sub">
              {modal === "renovo"
                ? "Registra la renovación y su valor. Se marca como cobrable y la próxima renovación se agenda en un año."
                : "La renovación la asume TRD (no se cobra al cliente). Se guarda el valor y se agenda en un año."}
            </p>
            <form action={marcarRenovacion}>
              <input type="hidden" name="id" value={id} />
              <input type="hidden" name="accion" value={modal} />
              <label style={{ display: "block", fontSize: ".85rem", fontWeight: 600, marginBottom: 4 }}>Valor de la renovación</label>
              <div style={{ display: "flex", gap: 8 }}>
                <input name="valor" inputMode="decimal" placeholder="0.00" required className="modal-input" style={{ flex: 1 }} />
                <select name="moneda" defaultValue="USD" className="modal-input" style={{ width: 90 }}>
                  <option value="USD">USD</option>
                  <option value="COP">COP</option>
                </select>
              </div>
              <div className="modal-acciones">
                <button type="button" className="btn-secondary" onClick={() => setModal(null)}>Volver</button>
                <button type="submit" className="btn-primary">Guardar renovación</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </span>
  );
}
