"use client";

import { useState } from "react";
import { cambiarEstadoCuenta } from "./acciones";
import { hoyISO } from "@/lib/fecha";

/**
 * Botones rápidos de estado de la cuenta en la ficha (sin entrar a Editar):
 *  - Activa:   [Pausar] [Cancelar cuenta]
 *  - Pausada:  [Reactivar] [Cancelar cuenta]
 *  - Cancelada:[Reactivar]
 * TANTO Pausar como Cancelar abren un mini-formulario para la FECHA EXACTA: si la
 * baja (pausa o cancelación) fue ANTES del corte de ese mes, ese mes queda en $0
 * (el modelo de cargos y el historial son corte-conscientes). Reactivar es directo.
 */
export function AccionesCuenta({ id, estado }: { id: number; estado: string }) {
  const [modo, setModo] = useState<null | "pausado" | "cancelado">(null);

  const BtnEstado = ({ a, label, cls }: { a: string; label: string; cls: string }) => (
    <form action={cambiarEstadoCuenta}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="estado" value={a} />
      <button type="submit" className={cls}>{label}</button>
    </form>
  );

  const esPausa = modo === "pausado";

  return (
    <>
      {estado === "activo" && (
        <button type="button" className="btn-secondary" onClick={() => setModo("pausado")}>Pausar</button>
      )}
      {(estado === "pausado" || estado === "cancelado") && <BtnEstado a="activo" label="Reactivar" cls="btn-secondary" />}
      {estado !== "cancelado" && (
        <button type="button" className="btn-cancelar-cuenta" onClick={() => setModo("cancelado")}>Cancelar cuenta</button>
      )}

      {modo && (
        <div className="modal-overlay" onClick={() => setModo(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <h3>{esPausa ? "Pausar cuenta" : "Cancelar cuenta"}</h3>
            <p className="modal-sub">
              Indica la <b>fecha exacta</b> de {esPausa ? "pausa" : "cancelación"}. Si es <b>antes del corte</b> del mes,
              ese mes queda en $0 (no se cobra); si es después, el mes ya cuenta como cobrado.
            </p>
            <form action={cambiarEstadoCuenta}>
              <input type="hidden" name="id" value={id} />
              <input type="hidden" name="estado" value={modo} />
              <label style={{ display: "block", fontSize: ".85rem", fontWeight: 600, marginBottom: 4 }}>
                Fecha de {esPausa ? "pausa" : "cancelación"}
              </label>
              <input type="date" name="fechaCancelacion" defaultValue={hoyISO()} required className="modal-input" />
              <label style={{ display: "block", fontSize: ".85rem", fontWeight: 600, margin: "10px 0 4px" }}>Motivo (opcional)</label>
              <input type="text" name="motivo" placeholder="Ej: el cliente avisó el 10/12" className="modal-input" />
              <div className="modal-acciones">
                <button type="button" className="btn-secondary" onClick={() => setModo(null)}>Volver</button>
                <button type="submit" className={esPausa ? "btn-secondary" : "btn-danger"}>
                  {esPausa ? "Pausar cuenta" : "Cancelar cuenta"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
