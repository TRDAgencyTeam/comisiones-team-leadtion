import Link from "next/link";
import { guardarDominio } from "./acciones";
import type { DominioRow } from "@/lib/dominios";

/** Formulario de alta/edición de un dominio/hosting (server form → guardarDominio). */
export function FormDominio({ d }: { d?: DominioRow | null }) {
  const cobrableVal = d == null ? "revisar" : d.cobrable === true ? "si" : d.cobrable === false ? "no" : "revisar";
  return (
    <form action={guardarDominio} className="cf-card" style={{ padding: 18, display: "grid", gap: 14, maxWidth: 640 }}>
      {d?.id ? <input type="hidden" name="id" value={d.id} /> : null}

      <label className="cf-field">
        <span>Dominio *</span>
        <input type="text" name="dominio" required defaultValue={d?.dominio ?? ""} placeholder="ejemplo.com" className="modal-input" />
      </label>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
        <label className="cf-field">
          <span>Proveedor *</span>
          <select name="proveedor" defaultValue={d?.proveedor ?? "hostinger"} className="modal-input">
            <option value="siteground">SiteGround (hosting)</option>
            <option value="hostinger">Hostinger (dominio)</option>
            <option value="lovable">Lovable (hosting)</option>
          </select>
        </label>
        <label className="cf-field">
          <span>Tipo</span>
          <select name="tipo" defaultValue={d?.tipo ?? "dominio"} className="modal-input">
            <option value="dominio">Dominio</option>
            <option value="hosting">Hosting</option>
          </select>
        </label>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
        <label className="cf-field">
          <span>Cuenta (correo)</span>
          <input type="text" name="cuenta" defaultValue={d?.cuenta ?? ""} placeholder="cuentas.trd@gmail.com" className="modal-input" />
        </label>
        <label className="cf-field">
          <span>Plan</span>
          <input type="text" name="plan" defaultValue={d?.plan ?? ""} placeholder="TRD Cloud v2" className="modal-input" />
        </label>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
        <label className="cf-field">
          <span>Fecha de renovación</span>
          <input type="date" name="fecha_renovacion" defaultValue={d?.fechaRenovacion ?? ""} className="modal-input" />
        </label>
        <label className="cf-field">
          <span>Estado</span>
          <select name="estado" defaultValue={d?.estado ?? "activo"} className="modal-input">
            <option value="activo">Activo</option>
            <option value="caducado">Caducado</option>
            <option value="pausado">Pausado</option>
          </select>
        </label>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
        <label className="cf-field">
          <span>¿Se cobra al cliente?</span>
          <select name="cobrable" defaultValue={cobrableVal} className="modal-input">
            <option value="revisar">Por revisar</option>
            <option value="si">Sí, se cobra</option>
            <option value="no">No, lo paga TRD (agencia)</option>
          </select>
        </label>
        <label className="cf-field">
          <span>Cliente</span>
          <input type="text" name="cliente_nombre" defaultValue={d?.clienteNombre ?? ""} placeholder="Nombre del cliente" className="modal-input" />
        </label>
      </div>

      <label className="cf-field" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <input type="checkbox" name="autorenovacion" defaultChecked={d?.autorenovacion ?? false} />
        <span style={{ margin: 0 }}>Autorrenovación activada</span>
      </label>

      <label className="cf-field">
        <span>Nota</span>
        <input type="text" name="nota" defaultValue={d?.nota ?? ""} placeholder="Ej: sitio creado 2024-01-24 · agencia" className="modal-input" />
      </label>

      <div style={{ display: "flex", gap: 10 }}>
        <button type="submit" className="cf-btn">Guardar</button>
        <Link href="/trd/dominios" className="cf-btn cf-btn-ghost">Cancelar</Link>
      </div>
    </form>
  );
}
