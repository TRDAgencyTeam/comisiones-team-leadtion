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
  { key: "egresos", label: "Egresos por categoría", hint: "mes a mes, con indicadores", on: true },
  { key: "nomina", label: "Nómina por persona", hint: "cuánto costó cada uno y en qué meses", on: true },
  { key: "herr", label: "Herramientas, operativos y crédito", hint: "costo y meses activos de cada uno", on: true },
  { key: "oplead", label: "Operación Leadtion y comisiones", hint: "afiliados, comisiones por persona, API", on: true },
  { key: "variables", label: "Gastos variables e inversiones", on: true },
  { key: "rentab", label: "Cuánto deja Leadtion vs Agencia", on: false },
];

const MESES = ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"];

/** Suma/resta n meses a un 'YYYY-MM' y devuelve 'YYYY-MM'. */
function addMes(mes: string, n: number): string {
  const [y, m] = mes.split("-").map(Number);
  const d = new Date(Date.UTC(y!, (m! - 1) + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

const etiquetaMes = (mes: string) => {
  const [y, m] = mes.split("-").map(Number);
  return `${MESES[(m! - 1)]} ${y}`;
};

/** Selector de mes propio: campo con el mes elegido que abre una rejilla (año + 12 meses). */
function MonthPicker({ value, onChange, max }: { value: string; onChange: (v: string) => void; max?: string }) {
  const [open, setOpen] = useState(false);
  const [anioVista, setAnioVista] = useState(Number(value.slice(0, 4)));
  const mesSel = Number(value.slice(5, 7));
  const anioSel = Number(value.slice(0, 4));

  const campo: React.CSSProperties = {
    width: "100%", textAlign: "left", padding: "8px 12px", fontSize: 13.5, borderRadius: 8,
    border: "1px solid var(--border)", background: "var(--panel)", color: "var(--text)", cursor: "pointer",
    display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8,
  };

  return (
    <div style={{ position: "relative", flex: 1 }}>
      <button type="button" style={campo} onClick={() => { setAnioVista(anioSel); setOpen((o) => !o); }}>
        <span>{etiquetaMes(value)}</span>
        <span style={{ color: "var(--muted)", fontSize: 11 }}>▾</span>
      </button>

      {open && (
        <>
          <div onClick={(e) => { e.stopPropagation(); setOpen(false); }} style={{ position: "fixed", inset: 0, zIndex: 1 }} />
          <div style={{ position: "absolute", top: "calc(100% + 6px)", left: 0, zIndex: 2, width: 232, background: "var(--panel)", border: "1px solid var(--border)", borderRadius: 10, boxShadow: "0 8px 28px rgba(0,0,0,.18)", padding: 10 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
              <button type="button" onClick={() => setAnioVista((a) => a - 1)} style={{ border: "none", background: "transparent", color: "var(--text)", cursor: "pointer", fontSize: 16, padding: "2px 8px" }}>‹</button>
              <b style={{ fontSize: 14 }}>{anioVista}</b>
              <button type="button" onClick={() => setAnioVista((a) => a + 1)} style={{ border: "none", background: "transparent", color: "var(--text)", cursor: "pointer", fontSize: 16, padding: "2px 8px" }}>›</button>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 5 }}>
              {MESES.map((mm, i) => {
                const val = `${anioVista}-${String(i + 1).padStart(2, "0")}`;
                const sel = anioVista === anioSel && (i + 1) === mesSel;
                const deshab = max ? val > max : false;
                return (
                  <button
                    key={mm}
                    type="button"
                    disabled={deshab}
                    onClick={() => { onChange(val); setOpen(false); }}
                    style={{
                      padding: "7px 0", fontSize: 12.5, borderRadius: 7, cursor: deshab ? "not-allowed" : "pointer",
                      border: "1px solid " + (sel ? "var(--accent)" : "transparent"),
                      background: sel ? "var(--accent)" : "transparent",
                      color: sel ? "#fff" : deshab ? "var(--muted)" : "var(--text)",
                      opacity: deshab ? 0.4 : 1, fontWeight: sel ? 700 : 500,
                    }}
                  >
                    {mm}
                  </button>
                );
              })}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

export function ExportarInforme({ mesActual }: { mesActual: string }) {
  const [abierto, setAbierto] = useState(false);
  const anio = mesActual.slice(0, 4);
  const [desde, setDesde] = useState(mesActual);
  const [hasta, setHasta] = useState(mesActual);
  const [secs, setSecs] = useState<Sec[]>(SECCIONES_INI);

  const preset = (d: string, h: string) => { setDesde(d); setHasta(h); };
  const mesN = Number(mesActual.slice(5, 7));
  const trimIni = `${anio}-${String(Math.floor((mesN - 1) / 3) * 3 + 1).padStart(2, "0")}`;
  const semIni = `${anio}-${mesN <= 6 ? "01" : "07"}`;

  const toggle = (key: string) => setSecs((s) => s.map((x) => (x.key === key ? { ...x, on: !x.on } : x)));

  const generar = () => {
    const dd = desde <= hasta ? desde : hasta;
    const hh = desde <= hasta ? hasta : desde;
    const sel = secs.filter((s) => s.on).map((s) => s.key).join(",");
    const url = `/trd/clientes/informe?desde=${dd}&hasta=${hh}&sec=${encodeURIComponent(sel || "resumen")}`;
    window.open(url, "_blank");
    setAbierto(false);
  };

  const btn: React.CSSProperties = { padding: "7px 14px", fontSize: 13, borderRadius: 8, border: "1px solid var(--border)", background: "transparent", color: "var(--text)", cursor: "pointer", whiteSpace: "nowrap" };
  // Activo = relleno con el acento del tema (visible en claro y oscuro), no un borde negro fijo.
  const pill = (d: string, h: string): React.CSSProperties =>
    desde === d && hasta === h
      ? { ...btn, background: "var(--accent)", borderColor: "var(--accent)", color: "#fff", fontWeight: 700 }
      : btn;

  return (
    <>
      <button onClick={() => setAbierto(true)} style={{ ...btn, display: "inline-flex", alignItems: "center", gap: 6 }}>
        Exportar PDF
      </button>

      {abierto && (
        <div onClick={() => setAbierto(false)} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.45)", zIndex: 50, display: "flex", alignItems: "flex-start", justifyContent: "center", padding: "6vh 16px", overflowY: "auto" }}>
          <div onClick={(e) => e.stopPropagation()} style={{ background: "var(--panel)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 12, width: "100%", maxWidth: 480, padding: "20px 22px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
              <b style={{ fontSize: 17 }}>Exportar informe a PDF</b>
              <button onClick={() => setAbierto(false)} style={{ ...btn, padding: "4px 10px" }}>✕</button>
            </div>

            <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>¿Qué período?</div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 12 }}>
              <button style={pill(mesActual, mesActual)} onClick={() => preset(mesActual, mesActual)}>Este mes</button>
              <button style={pill(trimIni, addMes(trimIni, 2))} onClick={() => preset(trimIni, addMes(trimIni, 2))}>Trimestre</button>
              <button style={pill(semIni, addMes(semIni, 5))} onClick={() => preset(semIni, addMes(semIni, 5))}>Semestre</button>
              <button style={pill(`${anio}-01`, `${anio}-12`)} onClick={() => preset(`${anio}-01`, `${anio}-12`)}>{`Todo ${anio}`}</button>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 18 }}>
              <span style={{ fontSize: 13, color: "var(--muted)", width: 42 }}>Desde</span>
              <MonthPicker value={desde} onChange={setDesde} max={mesActual} />
              <span style={{ fontSize: 13, color: "var(--muted)" }}>Hasta</span>
              <MonthPicker value={hasta} onChange={setHasta} max={mesActual} />
            </div>

            <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>¿Qué incluir?</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 2, marginBottom: 18 }}>
              {secs.map((s) => (
                <label key={s.key} style={{ display: "flex", alignItems: "flex-start", gap: 10, padding: "6px 4px", fontSize: 14, cursor: "pointer" }}>
                  <input type="checkbox" checked={s.on} onChange={() => toggle(s.key)} style={{ marginTop: 3, accentColor: "var(--accent)" }} />
                  <span>{s.label}{s.hint && <span style={{ color: "var(--muted)", fontSize: 12 }}> — {s.hint}</span>}</span>
                </label>
              ))}
            </div>

            <div style={{ display: "flex", gap: 8 }}>
              <button style={{ ...btn, flex: 1, padding: "10px 14px" }} onClick={() => setAbierto(false)}>Cancelar</button>
              <button style={{ ...btn, flex: 2, padding: "10px 14px", background: "var(--accent)", color: "#fff", borderColor: "var(--accent)", fontWeight: 700 }} onClick={generar}>Generar PDF</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
