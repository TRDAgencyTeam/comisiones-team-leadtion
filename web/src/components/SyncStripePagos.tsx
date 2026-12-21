"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { accionSyncStripePagos } from "@/app/trd/clientes/acciones";
import type { ResultadoSyncPagos } from "@/lib/stripe-sync";

/**
 * Botón "Sincronizar pagos de Stripe": lee Stripe y marca "pagado" las facturas LLC
 * cuyo cliente ya pagó este mes (monto ≈ facturado). Muestra el detalle de cada una
 * (marcada / por qué no). No cobra ni modifica Stripe: solo lee.
 */
export function SyncStripePagos({ mes }: { mes: string }) {
  const [res, setRes] = useState<ResultadoSyncPagos | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();

  const run = () =>
    start(async () => {
      try {
        const r = await accionSyncStripePagos(mes);
        setRes(r);
        router.refresh();
      } catch {
        setRes({ revisadas: 0, marcadas: 0, detalle: [] });
      }
    });

  return (
    <div className="sync-stripe">
      <button type="button" className="cf-btn" onClick={run} disabled={pending}>
        {pending ? "Consultando Stripe…" : "⟳ Sincronizar pagos de Stripe"}
      </button>
      {res && (
        <div className="sync-stripe-res">
          <p className="sync-stripe-h">
            Revisadas <b>{res.revisadas}</b> · marcadas pagadas <b>{res.marcadas}</b>
          </p>
          {res.detalle.length > 0 && (
            <ul>
              {res.detalle.map((d) => (
                <li key={d.facturaId} className={d.marcada ? "ok" : "no"}>
                  <span>{d.marcada ? "✅" : "•"} {d.nombre}</span>
                  <span className="nota">{d.nota}</span>
                </li>
              ))}
            </ul>
          )}
          {res.revisadas === 0 && <p className="nota">No hay facturas LLC pendientes con cliente enlazado a Stripe este mes.</p>}
        </div>
      )}
    </div>
  );
}
