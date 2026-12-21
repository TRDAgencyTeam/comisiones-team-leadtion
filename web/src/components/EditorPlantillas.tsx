"use client";

import { useMemo, useRef, useState } from "react";
import {
  CAMPOS, DEFAULTS, NOMBRE_MARCA, TIPOS, VARIABLES, clavePlantilla, datosEjemplo,
  renderCorreoCobro, variablesDesconocidas, type MarcaCobro, type TextosPlantilla, type TipoPlantilla,
} from "@/lib/plantillas-correo";
import { guardarPlantilla, restaurarPlantilla, enviarPruebaPlantilla } from "@/app/trd/clientes/cobros/plantillas/acciones";
import { conCarga } from "@/lib/carga";

type Guardadas = Record<string, { textos: TextosPlantilla; personalizada: boolean; actualizadoEn: string | null }>;

const MARCAS: MarcaCobro[] = ["trd", "leadtion"];

/**
 * Gestor de plantillas de correo de cobro: lista (por marca y tipo) · editor de TEXTO
 * con variables · vista previa en vivo con el diseño real del correo.
 */
export function EditorPlantillas({ guardadas, baseUrl, correoContacto }: { guardadas: Guardadas; baseUrl: string; correoContacto: string }) {
  const [marca, setMarca] = useState<MarcaCobro>("trd");
  const [tipo, setTipo] = useState<TipoPlantilla>("cobro1");
  const clave = clavePlantilla(tipo, marca);
  const actual = guardadas[clave]!;
  // Borradores por plantilla (se conservan al cambiar de pestaña sin guardar).
  const [borradores, setBorradores] = useState<Record<string, TextosPlantilla>>({});
  const textos = borradores[clave] ?? actual.textos;
  const sucio = !!borradores[clave] && JSON.stringify(borradores[clave]) !== JSON.stringify(actual.textos);
  const [campoFoco, setCampoFoco] = useState<keyof TextosPlantilla>("mensaje");
  const refs = useRef<Partial<Record<keyof TextosPlantilla, HTMLInputElement | HTMLTextAreaElement | null>>>({});

  const set = (campo: keyof TextosPlantilla, v: string) =>
    setBorradores((b) => ({ ...b, [clave]: { ...(b[clave] ?? actual.textos), [campo]: v } }));

  const insertar = (v: string) => {
    const el = refs.current[campoFoco];
    const valor = textos[campoFoco];
    const ini = el?.selectionStart ?? valor.length;
    const fin = el?.selectionEnd ?? valor.length;
    set(campoFoco, valor.slice(0, ini) + v + valor.slice(fin));
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(ini + v.length, ini + v.length); });
  };

  const previa = useMemo(() => renderCorreoCobro(textos, datosEjemplo(marca, baseUrl, correoContacto)), [textos, marca, baseUrl, correoContacto]);
  const desconocidas = variablesDesconocidas(CAMPOS.map((c) => textos[c.campo]).join(" "), tipo);
  const vars = VARIABLES.filter((x) => tipo === "revision" || !x.soloRevision);

  const enviar = async (accion: (fd: FormData) => Promise<void>, conTextos: boolean) => {
    const fd = new FormData();
    fd.set("clave", clave);
    if (conTextos) for (const { campo } of CAMPOS) fd.set(campo, textos[campo]);
    await conCarga(accion(fd));
  };

  return (
    <div className="pc-wrap">
      <aside className="pc-lista">
        <div className="pc-marcas">
          {MARCAS.map((m) => (
            <button key={m} type="button" className={`pc-marca ${m}${m === marca ? " on" : ""}`} onClick={() => setMarca(m)}>{NOMBRE_MARCA[m]}</button>
          ))}
        </div>
        {TIPOS.map((t) => {
          const k = clavePlantilla(t.tipo, marca);
          const g = guardadas[k]!;
          const pend = !!borradores[k] && JSON.stringify(borradores[k]) !== JSON.stringify(g.textos);
          return (
            <button key={t.tipo} type="button" className={`pc-item${t.tipo === tipo ? " on" : ""}`} onClick={() => setTipo(t.tipo)}>
              <b>{t.nombre}{pend && <i className="pc-dot" title="Cambios sin guardar" />}</b>
              <small>{t.cuando}</small>
              <span className={`pc-tag${g.personalizada ? " edit" : ""}`}>{g.personalizada ? "Editada" : "Original"}</span>
            </button>
          );
        })}
      </aside>

      <section className="pc-editor">
        <div className="pc-editor-head">
          <div>
            <h3>{TIPOS.find((t) => t.tipo === tipo)!.nombre} · {NOMBRE_MARCA[marca]}</h3>
            <small>{actual.personalizada && actual.actualizadoEn ? `Editada el ${new Date(actual.actualizadoEn).toLocaleDateString("es-CO", { day: "numeric", month: "short", year: "numeric" })}` : "Texto original de la plataforma"}</small>
          </div>
        </div>

        <div className="pc-vars">
          <span>Variables (clic para insertar en “{CAMPOS.find((c) => c.campo === campoFoco)!.label}”):</span>
          {vars.map((x) => (
            <button key={x.v} type="button" className="pc-var" title={x.desc} onClick={() => insertar(x.v)}>{x.v}</button>
          ))}
        </div>

        {CAMPOS.map(({ campo, label, multilinea }) => (
          <div className="cf-f" key={campo}>
            <label>{label}</label>
            {multilinea ? (
              <textarea
                ref={(el) => { refs.current[campo] = el; }}
                rows={campo === "mensaje" ? 7 : 3}
                value={textos[campo]}
                onFocus={() => setCampoFoco(campo)}
                onChange={(e) => set(campo, e.target.value)}
              />
            ) : (
              <input
                ref={(el) => { refs.current[campo] = el; }}
                value={textos[campo]}
                onFocus={() => setCampoFoco(campo)}
                onChange={(e) => set(campo, e.target.value)}
              />
            )}
          </div>
        ))}
        <p className="cf-hint">Deja una línea en blanco para separar párrafos. El logo, los colores y el botón de pago de Stripe son fijos según la marca.</p>
        {desconocidas.length > 0 && (
          <p className="pc-aviso">Estas variables no existen y saldrían tal cual en el correo: <b>{desconocidas.join(", ")}</b></p>
        )}

        <div className="pc-acciones">
          <button type="button" className="cf-btn cf-btn-primary" disabled={!sucio || desconocidas.length > 0}
            onClick={async () => { await enviar(guardarPlantilla, true); setBorradores((b) => { const n = { ...b }; delete n[clave]; return n; }); }}>
            Guardar cambios
          </button>
          {sucio && (
            <button type="button" className="cf-btn cf-btn-ghost" onClick={() => setBorradores((b) => { const n = { ...b }; delete n[clave]; return n; })}>Descartar</button>
          )}
          <span className="pc-sep" />
          <button type="button" className="cf-btn cf-btn-ghost" disabled={sucio} title={sucio ? "Guarda primero los cambios" : "Se envía la versión guardada, con datos de ejemplo"}
            onClick={() => enviar(enviarPruebaPlantilla, false)}>
            Enviarme una prueba
          </button>
          {actual.personalizada && (
            <button type="button" className="cf-btn cf-btn-ghost danger"
              onClick={async () => {
                if (!confirm("¿Volver al texto original de la plataforma? Se pierde la versión editada.")) return;
                await enviar(restaurarPlantilla, false);
                setBorradores((b) => { const n = { ...b }; delete n[clave]; return n; });
              }}>
              Restaurar original
            </button>
          )}
        </div>
        {JSON.stringify(textos) === JSON.stringify(DEFAULTS[clave]) && actual.personalizada && (
          <p className="cf-hint">El texto coincide con el original.</p>
        )}
      </section>

      <section className="pc-previa">
        <div className="pc-previa-head">
          <span>Vista previa · datos de ejemplo</span>
          <b>Asunto: {previa.subject}</b>
        </div>
        <iframe srcDoc={previa.html} title="Vista previa del correo" sandbox="" />
      </section>
    </div>
  );
}
