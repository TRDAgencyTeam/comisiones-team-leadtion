"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import type { Notificacion } from "@/lib/notificaciones";

const CLAVE = "trd_notis_leidas";

/**
 * Campanita de notificaciones. El badge cuenta solo las NO leídas; al tocar una
 * notificación queda marcada como leída (atenuada) y el número baja. El estado de
 * "leída" se guarda por navegador (localStorage), no en el servidor: las alertas se
 * derivan en vivo, así que esto es solo una conveniencia de lectura.
 */
export function CampanaNotificaciones({ notificaciones }: { notificaciones: Notificacion[] }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [leidas, setLeidas] = useState<Set<string>>(new Set());
  const ref = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);

  // Carga las leídas y poda las que ya no existen (alertas ya resueltas).
  useEffect(() => {
    try {
      const raw = localStorage.getItem(CLAVE);
      const arr: string[] = raw ? JSON.parse(raw) : [];
      const ids = new Set(notificaciones.map((x) => x.id));
      const filtrada = arr.filter((id) => ids.has(id));
      if (filtrada.length !== arr.length) localStorage.setItem(CLAVE, JSON.stringify(filtrada));
      setLeidas(new Set(filtrada));
    } catch { /* localStorage no disponible: todas se ven como no leídas */ }
  }, [notificaciones]);

  const guardar = (next: Set<string>) => {
    try { localStorage.setItem(CLAVE, JSON.stringify([...next])); } catch { /* ignora */ }
  };
  const marcarLeida = (id: string) => setLeidas((prev) => {
    if (prev.has(id)) return prev;
    const next = new Set(prev); next.add(id); guardar(next); return next;
  });
  const marcarTodas = () => setLeidas(() => {
    const next = new Set(notificaciones.map((x) => x.id)); guardar(next); return next;
  });

  // No leídas primero; dentro de cada grupo, urgentes arriba.
  const ordenadas = useMemo(() => {
    const peso = (x: Notificacion) => (leidas.has(x.id) ? 2 : 0) + (x.nivel === "urgente" ? 0 : 1);
    return [...notificaciones].sort((a, b) => peso(a) - peso(b));
  }, [notificaciones, leidas]);

  const noLeidas = notificaciones.filter((x) => !leidas.has(x.id));
  const n = noLeidas.length;
  const urgentes = noLeidas.filter((x) => x.nivel === "urgente").length;

  const abrir = () => {
    const r = btnRef.current?.getBoundingClientRect();
    if (r) {
      const ancho = 300;
      const left = Math.min(r.left, window.innerWidth - ancho - 12);
      setPos({ top: r.bottom + 8, left: Math.max(12, left) });
    }
    setOpen((o) => !o);
  };

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const onEsc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    const cerrar = () => setOpen(false);
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onEsc);
    window.addEventListener("resize", cerrar);
    return () => { document.removeEventListener("mousedown", onDoc); document.removeEventListener("keydown", onEsc); window.removeEventListener("resize", cerrar); };
  }, [open]);

  const total = notificaciones.length;

  return (
    <div className="campana" ref={ref}>
      <button ref={btnRef} type="button" className="campana-btn" onClick={abrir} aria-label={`Notificaciones${n ? ` (${n} sin leer)` : ""}`} title="Notificaciones">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" /><path d="M13.73 21a2 2 0 0 1-3.46 0" />
        </svg>
        {n > 0 && <span className={`campana-badge${urgentes ? " urg" : ""}`}>{n}</span>}
      </button>
      {open && (
        <div className="campana-pop" style={{ top: pos.top, left: pos.left }}>
          <div className="campana-pop-h">
            <span>Notificaciones {n > 0 && <span className="cp-sinleer">({n} sin leer)</span>}</span>
            {n > 0 && <button type="button" className="cp-marcar" onClick={marcarTodas}>Marcar todas leídas</button>}
          </div>
          <div className="campana-pop-body">
            {total === 0 && <p className="campana-vacio">No tienes notificaciones.</p>}
            {ordenadas.map((x) => {
              const esLeida = leidas.has(x.id);
              return (
                <Link key={x.id} href={x.href} className={`campana-item ${x.nivel}${esLeida ? " leida" : ""}`}
                  onClick={() => { marcarLeida(x.id); setOpen(false); }}>
                  <span className="ci-dot" aria-hidden />
                  <span className="ci-txt">
                    <b>{x.titulo}</b>
                    <small>{x.detalle}</small>
                  </span>
                </Link>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
