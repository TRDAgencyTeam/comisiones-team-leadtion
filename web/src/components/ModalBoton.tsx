"use client";

import { useEffect, useState, type ReactNode } from "react";

/**
 * Botón que abre un modal con contenido arbitrario (p. ej. formularios con server
 * actions renderizados en el servidor). Se cierra con ×, Esc, clic fuera o al enviar.
 */
export function ModalBoton({
  boton, titulo, className = "cf-btn cf-btn-ghost", ariaLabel, ancho = false, children,
}: {
  boton: ReactNode;
  titulo: string;
  className?: string;
  ariaLabel?: string;
  ancho?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <>
      <button type="button" className={className} aria-label={ariaLabel} title={ariaLabel} onClick={() => setOpen(true)}>{boton}</button>
      {open && (
        <div className="cf-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className={`cf-modal${ancho ? " ancho" : ""}`} role="dialog" aria-modal="true" aria-label={titulo}>
            <div className="cf-modal-head">
              <h3>{titulo}</h3>
              <button type="button" className="x" aria-label="Cerrar" onClick={() => setOpen(false)}>×</button>
            </div>
            <div style={{ display: "contents" }} onSubmitCapture={() => setTimeout(() => setOpen(false), 0)}>
              {children}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
