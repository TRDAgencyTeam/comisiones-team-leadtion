"use client";

import { useState } from "react";

interface Sec { key: string; label: string; hint?: string; on: boolean }

const SECCIONES_INI: Sec[] = [
  { key: "resumen", label: "Resumen general", hint: "facturado, cobrado, por cobrar, egresos, utilidad, margen", on: true },
  { key: "graf", label: "Gráfica ingresos vs egresos", on: true },
  { key: "ingresos", label: "Ingresos por unidad", hint: "Leadtion y Agencia", on: true },
  { key: "momento", label: "Servicios del momento (puntuales)", hint: "Leadtion y Agencia por separado", on: true },
  { key: "serv", label: "Servicios más vendidos", on: true },
  { key: "clientes", label: "Clientes", hint: "nuevos, cancelados, cuánto deja cada uno", on: true },
  { key: "egresos", label: "Egresos por categoría", on: true },
  { key: "rentab", label: "Cuánto deja Leadtion vs Agencia", on: false },
];

/** Suma/resta n meses a un 'YYYY-MM'. */
function addMes(mes: string, n: number): string {
  const [y, m] = mes.split("-").map(Number);
  const d = new Date(Date.UTC(y!, (m! - 1) + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function ExportarInforme({ mesActual }: { mesActual: string }) {
  const [abierto, setAbierto] = useState(false);
  const anio = mesActual.slice(0, 4);
  const [desde, setDesde] = useState(mesActual);
  const [hasta, setHasta] = useState(mesActual);
  const [secs, setSecs] = useState<Sec[]>(SECCIONES_INI);

  const preset = (d: string, h: string) => { setDesde(d); setHasta(h); };
  const trimIni = `${anio}-${String(Math.floor((Number(mesActual.slice(5, 7)) - 1) / 3) * 3 + 1).padStart(2, "0")}`;

  const toggle = (key: string) => setSecs((s) => s.map((x) => (x.key === key ? { ...x, on: !x.on } : x)));

  const generar = () => {
    const dd = desde <= hasta ? desde : hasta;
    const hh = desde <= hasta ? hasta : desde;
    const sel = secs.filter((s) => s.on).map((s) => s.key).join(",");
    const url = `/trd/clientes/informe?desde=${dd}&hasta=${hh}&sec=${encodeURIComponent(sel || "resumen")}`;
    window.open(url, "_blank");
    setAbierto(false);
  };

  const btn: React.CSSProperties = { padding: "7px 14px", fontSize: 13, borderRadius: 8, border: "1px solid var(--border, #d8d8d8)", background: "transparent", color: "inherit", cursor: "pointer", whiteSpace: "nowrap" };
  const activo = (d: string, h: string) => desde === d && hasta === h ? { ...btn, borderColor: "#1a1a1a", fontWeight: 600 } : btn;

  return (
    <>
      <button onClick={() => setAbierto(true)} style={{ ...btn, display: "inline-flex", alignItems: "center", gap: 6 }}>
        Exportar PDF
      </button>

      {abierto && (
        <div onClick={() => setAbierto(false)} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.45)", zIndex: 50, display: "flex", alignItems: "flex-start", justifyContent: "center", padding: "6vh 16px", overflowY: "auto" }}>
          <div onClick={(e) => e.stopPropagation()} style={{ background: "var(--panel, #fff)", color: "var(--text, #1a1a1a)", border: "1px solid var(--border, #e2e2e2)", borderRadius: 12, width: "100%", maxWidth: 480, padding: "20px 22px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
              <b style={{ fontSize: 17 }}>Exportar informe a PDF</b>
              <button onClick={() => setAbierto(false)} style={{ ...btn, padding: "4px 10px" }}>✕</button>
            </div>

            <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>¿Qué período?</div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
              <button style={activo(mesActual, mesActual)} onClick={() => preset(mesActual, mesActual)}>Este mes</button>
              <button style={activo(trimIni, addMes(trimIni, 2))} onClick={() => preset(trimIni, addMes(trimIni, 2))}>Trimestre</button>
              <button style={activo(`${anio}-01`, addMes(`${anio}-01`, 5))} onClick={() => preset(`${anio}-01`, addMes(`${anio}-01`, 5))}>Semestre</button>
              <button style={activo(`${anio}-01`, `${anio}-12`)} onClick={() => preset(`${anio}-01`, `${anio}-12`)}>{`Todo ${anio}`}</button>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 16 }}>
              <span style={{ fontSize: 13, color: "var(--muted,#666)" }}>Desde</span>
              <input type="month" value={desde} onChange={(e) => setDesde(e.target.value)} style={{ flex: 1 }} />
              <span style={{ fontSize: 13, color: "var(--muted,#666)" }}>Hasta</span>
              <input type="month" value={hasta} onChange={(e) => setHasta(e.target.value)} style={{ flex: 1 }} />
            </div>

            <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>¿Qué incluir?</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 2, marginBottom: 18 }}>
              {secs.map((s) => (
                <label key={s.key} style={{ display: "flex", alignItems: "flex-start", gap: 10, padding: "6px 4px", fontSize: 14, cursor: "pointer" }}>
                  <input type="checkbox" checked={s.on} onChange={() => toggle(s.key)} style={{ marginTop: 3 }} />
                  <span>{s.label}{s.hint && <span style={{ color: "var(--muted,#999)", fontSize: 12 }}> — {s.hint}</span>}</span>
                </label>
              ))}
            </div>

            <div style={{ display: "flex", gap: 8 }}>
              <button style={{ ...btn, flex: 1, padding: "10px 14px" }} onClick={() => setAbierto(false)}>Cancelar</button>
              <button style={{ ...btn, flex: 2, padding: "10px 14px", background: "#1a1a1a", color: "#fff", borderColor: "#1a1a1a", fontWeight: 600 }} onClick={generar}>Generar PDF</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
