"use client";

// ===========================================================================
// Picker de herramientas — reemplaza la barra de sub-pestañas plana
// (Generales/Departamento/Exclusivas) por tarjetas Hcard reales, agrupadas
// en "rollos" por categoría, con una fila "A mano" que cada usuario arma a
// su gusto: fija con el isotipo, reordena arrastrando. Se persiste por
// usuario en `tool_pins` (ver migración 20261207020000), nunca a nivel
// proyecto — lo que fija un director de fotografía no le cambia la vista
// a nadie más.
// ===========================================================================

import { useEffect, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import Hcard from "./Hcard";
import Icon from "../components/Icon";

type IconName = React.ComponentProps<typeof Icon>["name"];

export type PickerItem = {
  id: string;
  nombre: string;
  desc?: string;
  icon: IconName;
  categoria: string;
  live?: number;
  // Color real del departamento dueño (ej. "var(--lime)"), le da vida a la
  // vista de Generales — pedido explícito de Nico, viendo el mockup que
  // había aprobado antes. Si no viene, la tarjeta hereda el --acc ambiente
  // (el color del departamento desde el que se está mirando).
  accent?: string;
};

export type PickerCategoria = { key: string; label: string };

export default function HerramientaPicker({
  contexto,
  categorias,
  items,
  activeId,
  onSelect,
  siempreFijas,
}: {
  contexto: string;
  categorias: PickerCategoria[];
  items: PickerItem[];
  activeId: string;
  onSelect: (id: string) => void;
  // Ids que viven en "A mano" siempre, para todo el equipo, sin que el
  // usuario las pueda soltar (ej. Comunicados/Consultas en Generales,
  // pedido explícito de Nico) — se muestran primero, antes de las que
  // cada usuario fija por su cuenta.
  siempreFijas?: string[];
}) {
  const [pinned, setPinned] = useState<string[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [abiertas, setAbiertas] = useState<Record<string, boolean>>({});
  const dragRef = useRef<{ id: string } | null>(null);
  // Encolada: dos toques rápidos de fijar/soltar/reordenar no deben pisarse
  // (mismo patrón de carrera ya arreglado en otras herramientas de esta app —
  // cada escritura espera a que la anterior termine antes de arrancar).
  const cola = useRef<Promise<unknown>>(Promise.resolve());

  useEffect(() => {
    (async () => {
      const projectId = localStorage.getItem("cinepack-proyecto-id");
      if (!projectId) { setLoaded(true); return; }
      const supabase = createClient();
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { setLoaded(true); return; }
      const { data } = await supabase
        .from("tool_pins")
        .select("tool_id, orden")
        .eq("project_id", projectId)
        .eq("user_id", user.id)
        .eq("contexto", contexto)
        .order("orden", { ascending: true });
      setPinned((data ?? []).map((r) => r.tool_id));
      setLoaded(true);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contexto]);

  function persistir(next: string[]) {
    cola.current = cola.current.then(async () => {
      const projectId = localStorage.getItem("cinepack-proyecto-id");
      if (!projectId) return;
      const supabase = createClient();
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;
      await supabase.from("tool_pins").delete().eq("project_id", projectId).eq("user_id", user.id).eq("contexto", contexto);
      if (next.length > 0) {
        await supabase.from("tool_pins").insert(
          next.map((tool_id, orden) => ({ project_id: projectId, user_id: user.id, contexto, tool_id, orden }))
        );
      }
    });
  }

  function fijar(id: string) {
    const next = [...pinned, id];
    setPinned(next);
    persistir(next);
  }
  function soltar(id: string) {
    const next = pinned.filter((p) => p !== id);
    setPinned(next);
    persistir(next);
  }
  function reordenarPinned(idArrastrado: string, idDestino: string) {
    if (idArrastrado === idDestino) return;
    const next = pinned.filter((p) => p !== idArrastrado);
    const destinoIdx = next.indexOf(idDestino);
    next.splice(destinoIdx, 0, idArrastrado);
    setPinned(next);
    persistir(next);
  }

  const byId = new Map(items.map((it) => [it.id, it]));

  const fijasSet = new Set(siempreFijas ?? []);
  const fijasItems = (siempreFijas ?? []).map((id) => byId.get(id)).filter((it): it is PickerItem => !!it);
  const pinnedItems = pinned
    .filter((id) => !fijasSet.has(id))
    .map((id) => byId.get(id))
    .filter((it): it is PickerItem => !!it);
  const resto = items.filter((it) => !fijasSet.has(it.id) && !pinned.includes(it.id));

  if (!loaded) return null;

  return (
    <div className="tp-wrap">
      <div className="tp-section-head"><span className="hex"></span><p>Acceso Directo</p></div>
      <div
        className={`tp-pinned-row${pinnedItems.length === 0 ? " empty" : ""}`}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          if (dragRef.current && !pinned.includes(dragRef.current.id)) fijar(dragRef.current.id);
          dragRef.current = null;
        }}
      >
        {fijasItems.length === 0 && pinnedItems.length === 0 && (
          <span className="tp-pinned-hint">Tocá el isotipo de una tarjeta para fijarla acá.</span>
        )}
        {fijasItems.map((it) => (
          <div
            className={`tp-card${it.id === activeId ? " active" : ""}`}
            key={it.id}
            style={it.accent ? ({ "--acc": it.accent } as React.CSSProperties) : undefined}
          >
            <Hcard icon={it.icon} title={it.nombre} badgeCount={it.live} onClick={() => onSelect(it.id)} />
            <span className="tp-pin on tp-pin-locked" title="Siempre fijada">
              <span className="tp-pin-mark" />
            </span>
          </div>
        ))}
        {pinnedItems.map((it) => (
          <div
            className={`tp-card${it.id === activeId ? " active" : ""}`}
            key={it.id}
            style={it.accent ? ({ "--acc": it.accent } as React.CSSProperties) : undefined}
            draggable
            onDragStart={() => { dragRef.current = { id: it.id }; }}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              if (dragRef.current) reordenarPinned(dragRef.current.id, it.id);
              dragRef.current = null;
            }}
          >
            <Hcard icon={it.icon} title={it.nombre} badgeCount={it.live} onClick={() => onSelect(it.id)} />
            <button className="tp-pin on" title="Soltar de A mano" onClick={(e) => { e.stopPropagation(); soltar(it.id); }}>
              <span className="tp-pin-mark" />
            </button>
          </div>
        ))}
      </div>

      {categorias.map((cat) => {
        const itemsCat = resto.filter((it) => it.categoria === cat.key);
        if (itemsCat.length === 0) return null;
        const abierto = abiertas[cat.key] ?? true;
        return (
          <div className="tp-roll" key={cat.key}>
            <button className="tp-roll-head" onClick={() => setAbiertas((p) => ({ ...p, [cat.key]: !abierto }))}>
              <Icon name={abierto ? "chevron-up" : "chevron-down"} size={11} />
              <p>{cat.label}</p>
              <span className="tp-roll-count">{itemsCat.length}</span>
            </button>
            {abierto && (
              <div
                className="tp-grid"
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  if (dragRef.current && pinned.includes(dragRef.current.id)) soltar(dragRef.current.id);
                  dragRef.current = null;
                }}
              >
                {itemsCat.map((it) => (
                  <div
                    className={`tp-card${it.id === activeId ? " active" : ""}`}
                    key={it.id}
                    style={it.accent ? ({ "--acc": it.accent } as React.CSSProperties) : undefined}
                    draggable
                    onDragStart={() => { dragRef.current = { id: it.id }; }}
                  >
                    <Hcard icon={it.icon} title={it.nombre} badgeCount={it.live} onClick={() => onSelect(it.id)} />
                    <button className="tp-pin" title="Fijar en A mano" onClick={(e) => { e.stopPropagation(); fijar(it.id); }}>
                      <span className="tp-pin-mark" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
