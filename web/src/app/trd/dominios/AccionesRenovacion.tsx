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
 * Chip de estado de renovación con POPUP al pasar el cursor: marca rápido Renovó /
 * No renovó / Pagó agencia (o Editar) sin entrar a la ficha. "No renovó" deja el
 * dominio en la lista pero sin aviso ni cobro futuro. El menú se posiciona fijo
 * (anclado al botón) para que no lo recorte el scroll de la tabla.
 */
export function AccionesRenovacion({ id, estado }: { id: number; estado: RenovacionEstado }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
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
  const Boton = ({ accion, label }: { accion: string; label: string }) => (
    <form action={marcarRenovacion} style={{ margin: 0 }}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="accion" value={accion} />
      <button type="submit" style={itemStyle} onMouseEnter={hover(true)} onMouseLeave={hover(false)}>{label}</button>
    </form>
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
          <Boton accion="renovo" label="✓ Renovó (+1 año)" />
          <Boton accion="pago_agencia" label="Pagó agencia (lo asume TRD)" />
          <Boton accion="no_renovo" label="✕ No renovó" />
          {estado !== "pendiente" && <Boton accion="pendiente" label="↺ Volver a pendiente" />}
          <Link href={`/trd/dominios/${id}`} style={{ ...itemStyle, textDecoration: "none" }} onMouseEnter={hover(true)} onMouseLeave={hover(false)}>✎ Editar…</Link>
        </div>
      )}
    </span>
  );
}
