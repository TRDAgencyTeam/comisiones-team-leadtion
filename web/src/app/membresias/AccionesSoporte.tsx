"use client";

import { useState } from "react";
import { detenerSoporte, reactivarSoporte } from "./acciones";
import { hoyISO } from "@/lib/fecha";

/**
 * Botón "Detener soporte" en la ficha: corta el cobro recurrente de soporte/licencia
 * a partir de una FECHA (consciente del corte, igual que Pausar), SIN tocar la venta
 * del servicio. Si ya está detenido, muestra "Reactivar soporte".
 */
export function AccionesSoporte({
  clienteId, detenido, desde, diaCorte,
}: {
  clienteId: number;
  detenido: boolean;
  desde: string | null;   // 'YYYY-MM' desde donde quedó en $0 (si está detenido)
  diaCorte: number | null; // día de corte del cliente (día de su activación)
}) {
  const [abierto, setAbierto] = useState(false);

  if (detenido) {
    return (
      <form action={reactivarSoporte}>
        <input type="hidden" name="clienteId" value={clienteId} />
        <button type="submit" className="btn-secondary" title={desde ? `Soporte en $0 desde ${desde}` : "Reactiva el cobro de soporte"}>
          Reactivar soporte
        </button>
      </form>
    );
  }

  return (
    <>
      <button type="button" className="btn-secondary" onClick={() => setAbierto(true)}>Detener soporte</button>
      {abierto && (
        <div className="modal-overlay" onClick={() => setAbierto(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <h3>Detener soporte</h3>
            <p className="modal-sub">
              Corta el cobro recurrente de <b>soporte/licencia</b> desde la fecha que indiques (la venta de servicios no se toca).
              {diaCorte != null
                ? <> El corte de este cliente es el <b>día {diaCorte}</b>: si la fecha es <b>antes del día {diaCorte}</b> de un mes, ese mes queda en $0; si es después, ese mes ya cuenta como cobrado.</>
                : <> Si la fecha es <b>antes del corte</b> del mes, ese mes queda en $0.</>}
            </p>
            <form action={detenerSoporte}>
              <input type="hidden" name="clienteId" value={clienteId} />
              <label style={{ display: "block", fontSize: ".85rem", fontWeight: 600, marginBottom: 4 }}>Fecha en que se detiene</label>
              <input type="date" name="fecha" defaultValue={hoyISO()} required className="modal-input" />
              <div className="modal-acciones">
                <button type="button" className="btn-secondary" onClick={() => setAbierto(false)}>Volver</button>
                <button type="submit" className="btn-danger">Detener soporte</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
