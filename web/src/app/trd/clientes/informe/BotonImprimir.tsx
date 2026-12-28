"use client";

/** Botón "Descargar PDF": abre el diálogo de impresión del navegador (Guardar como PDF).
 *  La hoja ya está diseñada para impresión (@media print), así que el PDF sale idéntico. */
export function BotonImprimir() {
  return (
    <button className="inf-print" onClick={() => window.print()}>
      Descargar PDF
    </button>
  );
}
