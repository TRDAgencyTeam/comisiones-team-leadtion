"use client";

import { useState } from "react";
import { cambiarAgencia } from "./acciones";
import { mesHoyISO } from "@/lib/fecha";

/**
 * Botón de agencia en la ficha, CORTE-CONSCIENTE. Marcar/Quitar agencia aplica DESDE
 * un mes elegido (por defecto el mes en curso): los meses previos quedan como estaban
 * (no se reescriben). Al quitar agencia se pregunta cómo sigue el cliente: licencia
 * normal ($69) o un plan de soporte (valor), nunca queda en $0 por error.
 */
export function AccionesAgencia({ clienteId, esAgencia }: { clienteId: number; esAgencia: boolean }) {
  const [abierto, setAbierto] = useState(false);
  const [modo, setModo] = useState<"licencia" | "soporte">("licencia");
  const mesActual = mesHoyISO(); // 'YYYY-MM'

  return (
    <>
      <button type="button" className="btn-secondary" onClick={() => setAbierto(true)}>
        {esAgencia ? "Quitar agencia" : "Marcar como agencia"}
      </button>
      {abierto && (
        <div className="modal-overlay" onClick={() => setAbierto(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <h3>{esAgencia ? "Quitar agencia" : "Marcar como agencia"}</h3>
            {esAgencia ? (
              <p className="modal-sub">
                Deja de ser agencia <b>desde el mes que elijas</b> (por defecto, el mes en curso). Los meses anteriores
                quedan como <b>agencia ($0, licencia incluida)</b> y no se tocan. Desde ese mes, elige cómo sigue.
              </p>
            ) : (
              <p className="modal-sub">
                Pasa a <b>agencia</b>: la licencia va incluida y el cobro mensual queda en <b>$0</b>.
              </p>
            )}
            <form action={cambiarAgencia}>
              <input type="hidden" name="id" value={clienteId} />
              <input type="hidden" name="on" value={esAgencia ? "0" : "1"} />

              {esAgencia && (
                <>
                  <label style={{ display: "block", fontSize: ".85rem", fontWeight: 600, marginBottom: 4 }}>Mes en que deja de ser agencia</label>
                  <input type="month" name="mes" defaultValue={mesActual} required className="modal-input" />
                  <div style={{ marginTop: 12 }}>
                    <label style={{ display: "block", fontSize: ".85rem", fontWeight: 600, marginBottom: 4 }}>¿Cómo sigue desde ese mes?</label>
                    <select name="modo" value={modo} onChange={(e) => setModo(e.target.value as "licencia" | "soporte")} className="modal-input">
                      <option value="licencia">Licencia normal ($69 / mes)</option>
                      <option value="soporte">Plan de soporte (valor propio)</option>
                    </select>
                    {modo === "soporte" && (
                      <input
                        name="valor"
                        inputMode="decimal"
                        placeholder="Valor del soporte / mes (USD)"
                        required
                        className="modal-input"
                        style={{ marginTop: 8 }}
                      />
                    )}
                  </div>
                </>
              )}

              <div className="modal-acciones">
                <button type="button" className="btn-secondary" onClick={() => setAbierto(false)}>Volver</button>
                <button type="submit" className="btn-primary">{esAgencia ? "Quitar agencia" : "Marcar como agencia"}</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
