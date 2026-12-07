"use client";

import { useEffect, useMemo, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { safeKey } from "../lib/storageKey";

export const STORYBOARD_HERRAMIENTA_ID = "foto-storyboard";
export const STORYBOARD_DEPARTAMENTO = "Fotografía";

type Toma = {
  id: string;
  acto: number;
  escena: string;
  plano: number;
  tipo: string | null;
  lente: string | null;
  mov_camara: string | null;
  duracion_seg: number | null;
  personajes: string[];
  accion: string | null;
  dialogo: string | null;
  tiene_musica: boolean;
  musica_nota: string | null;
  imagen_path: string | null;
  orden: number;
};

const TIPO_OPCIONES = ["PG", "PA", "PE", "PM", "PMC", "PP", "PPP", "DET", "PC", "INSERT"];
const MOV_OPCIONES = [
  "Fijo", "Panorámica H", "Panorámica V",
  "Travelling in", "Travelling out", "Travelling lateral",
  "Steadicam", "Handheld", "Grúa", "Drone", "Zoom in", "Zoom out",
];

type Filtro = { tipo: "all" | "acto" | "music" | "escena"; acto?: number; escena?: string };

const vacio = (): Omit<Toma, "id"> => ({
  acto: 1, escena: "", plano: 1, tipo: null, lente: null, mov_camara: null,
  duracion_seg: null, personajes: [], accion: null, dialogo: null,
  tiene_musica: false, musica_nota: null, imagen_path: null, orden: 0,
});

export default function StoryboardPanel({ fullName, editable = true }: { fullName?: string; editable?: boolean }) {
  const [tomas, setTomas] = useState<Toma[]>([]);
  const [loading, setLoading] = useState(true);
  const [imgUrls, setImgUrls] = useState<Record<string, string>>({});
  const [filtro, setFiltro] = useState<Filtro>({ tipo: "all" });
  const [actoAbierto, setActoAbierto] = useState<number | null>(null);
  const [modalId, setModalId] = useState<string | "new" | null>(null);
  const [form, setForm] = useState<Omit<Toma, "id">>(vacio());
  const [personajesTxt, setPersonajesTxt] = useState("");
  const [saving, setSaving] = useState(false);
  const [imgFile, setImgFile] = useState<File | null>(null);
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const projectId = typeof window !== "undefined" ? localStorage.getItem("cinepack-proyecto-id") : null;

  async function load() {
    if (!projectId) return;
    setLoading(true);
    const supabase = createClient();
    const { data } = await supabase
      .from("storyboard_tomas")
      .select("*")
      .eq("project_id", projectId)
      .order("acto", { ascending: true })
      .order("orden", { ascending: true });
    setTomas((data as Toma[]) ?? []);
    setLoading(false);
  }

  useEffect(() => { load(); }, [projectId]);

  useEffect(() => {
    const paths = tomas.filter((t) => t.imagen_path).map((t) => t.imagen_path as string);
    if (paths.length === 0) return;
    const supabase = createClient();
    let cancelled = false;
    (async () => {
      const entries = await Promise.all(
        paths.map(async (path) => {
          const { data } = await supabase.storage.from("documentos").createSignedUrl(path, 3600);
          return [path, data?.signedUrl ?? ""] as const;
        })
      );
      if (!cancelled) setImgUrls((prev) => ({ ...prev, ...Object.fromEntries(entries) }));
    })();
    return () => { cancelled = true; };
  }, [tomas]);

  const actos = useMemo(() => [...new Set(tomas.map((t) => t.acto))].sort((a, b) => a - b), [tomas]);
  const escenasPorActo = useMemo(() => {
    const m = new Map<number, string[]>();
    for (const t of tomas) {
      const list = m.get(t.acto) ?? [];
      if (!list.includes(t.escena)) list.push(t.escena);
      m.set(t.acto, list);
    }
    return m;
  }, [tomas]);
  const todasLasEscenas = useMemo(() => [...new Set(tomas.map((t) => t.escena))].filter(Boolean), [tomas]);

  const totalSeg = tomas.reduce((s, t) => s + (t.duracion_seg ?? 0), 0);
  const totalMin = Math.round((totalSeg / 60) * 10) / 10;

  const visibles = tomas.filter((t) => {
    if (filtro.tipo === "acto") return t.acto === filtro.acto;
    if (filtro.tipo === "music") return t.tiene_musica;
    if (filtro.tipo === "escena") return t.escena === filtro.escena;
    return true;
  });

  function abrirNuevo() {
    setForm(vacio());
    setPersonajesTxt("");
    setImgFile(null);
    setModalId("new");
  }
  function abrirEditar(t: Toma) {
    setForm({ ...t });
    setPersonajesTxt(t.personajes.join(", "));
    setImgFile(null);
    setModalId(t.id);
  }
  function cerrarModal() {
    setModalId(null);
    setMsg(null);
  }

  async function guardar() {
    if (!projectId) return;
    setSaving(true);
    const supabase = createClient();
    const { data: auth } = await supabase.auth.getUser();
    const personajes = personajesTxt.split(",").map((p) => p.trim()).filter(Boolean);
    let imagen_path = form.imagen_path;

    if (imgFile) {
      const id = modalId === "new" ? crypto.randomUUID() : modalId!;
      const safeName = imgFile.name.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\s+/g, "_").replace(/[^a-zA-Z0-9._-]/g, "");
      const path = `${projectId}/${safeKey(STORYBOARD_DEPARTAMENTO)}/Storyboard/${id}-${Date.now()}-${safeName}`;
      const { error: upErr } = await supabase.storage.from("documentos").upload(path, imgFile, { upsert: true });
      if (upErr) { setSaving(false); setMsg({ type: "err", text: upErr.message }); return; }
      imagen_path = path;
    }

    const payload = { ...form, personajes, imagen_path, project_id: projectId, autor_id: auth.user?.id ?? null, autor_nombre: fullName ?? null };

    if (modalId === "new") {
      const { error } = await supabase.from("storyboard_tomas").insert(payload);
      if (error) { setSaving(false); setMsg({ type: "err", text: error.message }); return; }
    } else {
      const { error } = await supabase.from("storyboard_tomas").update(payload).eq("id", modalId);
      if (error) { setSaving(false); setMsg({ type: "err", text: error.message }); return; }
    }
    setSaving(false);
    cerrarModal();
    await load();
  }

  async function eliminar(id: string) {
    if (!confirm("¿Eliminar este plano del storyboard?")) return;
    const supabase = createClient();
    await supabase.from("storyboard_tomas").delete().eq("id", id);
    cerrarModal();
    await load();
  }

  const musicIcon = (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
      <path d="M9 18V5l12-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" />
    </svg>
  );

  if (loading) return <div className="sb-loading">Cargando storyboard…</div>;

  return (
    <div className="sb-wrap">
      <div className="sb-header">
        <div>
          <h2 className="sb-title">Storyboard</h2>
          <p className="sb-subtitle">Tablero visual de planos, organizado por actos.</p>
        </div>
        <div className="sb-stats">
          <div className="sb-stat"><b>{tomas.length}</b><span>Planos</span></div>
          <div className="sb-stat"><b>{totalMin || 0}</b><span>Min. aprox.</span></div>
          <div className="sb-stat"><b>{actos.length}</b><span>Actos</span></div>
        </div>
      </div>

      {editable && (
        <button className="sb-btn-add" onClick={abrirNuevo}>+ Nuevo plano</button>
      )}

      <div className="sb-timeline">
        {actos.map((acto) => (
          <div key={acto} className={`sb-tl-block sb-tl-${acto % 2 === 1 ? "a" : "b"}`}>
            <div className="sb-tl-tag"><span className="sb-dot" />Acto {acto}</div>
            <div className="sb-tl-meta">{escenasPorActo.get(acto)?.length ?? 0} escena(s) · {tomas.filter((t) => t.acto === acto).length} plano(s)</div>
          </div>
        ))}
      </div>

      <div className="sb-filterbar">
        <button className={`sb-fbtn ${filtro.tipo === "all" ? "on" : ""}`} onClick={() => { setFiltro({ tipo: "all" }); setActoAbierto(null); }}>Todos</button>
        {actos.map((acto) => (
          <div key={acto} className="sb-fbtn-wrap">
            <button
              className={`sb-fbtn ${filtro.tipo === "acto" && filtro.acto === acto ? "on" : ""}`}
              onClick={() => {
                setFiltro({ tipo: "acto", acto });
                setActoAbierto(actoAbierto === acto ? null : acto);
              }}
            >
              Acto {acto} {actoAbierto === acto ? "▲" : "▼"}
            </button>
            {actoAbierto === acto && (
              <div className="sb-fdrop">
                {(escenasPorActo.get(acto) ?? []).map((esc) => (
                  <button
                    key={esc}
                    className={`sb-fdrop-item ${filtro.tipo === "escena" && filtro.escena === esc ? "on" : ""}`}
                    onClick={() => setFiltro({ tipo: "escena", escena: esc })}
                  >
                    Escena {esc}
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}
        <button className={`sb-fbtn ${filtro.tipo === "music" ? "on" : ""}`} onClick={() => setFiltro({ tipo: "music" })}>Con música</button>
        <div className="sb-fbtn-wrap">
          <button
            className={`sb-fbtn ${filtro.tipo === "escena" ? "on" : ""}`}
            onClick={() => setActoAbierto(actoAbierto === -1 ? null : -1)}
          >
            Escenas {actoAbierto === -1 ? "▲" : "▼"}
          </button>
          {actoAbierto === -1 && (
            <div className="sb-fdrop">
              {todasLasEscenas.map((esc) => (
                <button
                  key={esc}
                  className={`sb-fdrop-item ${filtro.tipo === "escena" && filtro.escena === esc ? "on" : ""}`}
                  onClick={() => setFiltro({ tipo: "escena", escena: esc })}
                >
                  Escena {esc}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="sb-grid">
        {visibles.map((t) => (
          <div key={t.id} className={`sb-card sb-blk${t.acto % 2 === 1 ? "A" : "B"}`} onClick={() => abrirEditar(t)}>
            <div className="sb-thumb">
              {t.imagen_path && imgUrls[t.imagen_path] ? (
                <img src={imgUrls[t.imagen_path]} alt={`Plano ${t.plano}`} />
              ) : (
                <div className="sb-thumb-empty">Sin imagen</div>
              )}
              <div className="sb-plano-badge">#{t.plano}</div>
              {t.tiene_musica && <div className="sb-music-badge">{musicIcon}</div>}
            </div>
            <div className="sb-card-body">
              <div className="sb-card-top">
                <span className="sb-escena-label">Escena {t.escena}</span>
                <span className="sb-dur">{t.duracion_seg ?? "—"}s</span>
              </div>
              <div className="sb-tech-row">
                {t.tipo && <span className="sb-tech">{t.tipo}</span>}
                {t.lente && <span className="sb-tech">{t.lente}</span>}
                {t.mov_camara && <span className="sb-tech">{t.mov_camara}</span>}
              </div>
              <div className="sb-accion">{t.accion}</div>
              <div className="sb-chars">
                {t.personajes.map((p) => <span key={p} className="sb-char-chip">{p}</span>)}
              </div>
            </div>
          </div>
        ))}
        {visibles.length === 0 && <div className="sb-empty">No hay planos con este filtro todavía.</div>}
      </div>

      {modalId && (
        <div className="sb-overlay" onClick={(e) => { if (e.target === e.currentTarget) cerrarModal(); }}>
          <div className="sb-modal">
            <button className="sb-modal-close" onClick={cerrarModal}>✕</button>
            <div className="sb-modal-body">
              <h3 className="sb-modal-title">{modalId === "new" ? "Nuevo plano" : `Plano ${form.plano}`}</h3>
              {msg && <div className={`sb-msg ${msg.type}`}>{msg.text}</div>}

              {editable ? (
                <>
                  <div className="sb-form-row">
                    <label>Acto<input type="number" min={1} value={form.acto} onChange={(e) => setForm((f) => ({ ...f, acto: Number(e.target.value) || 1 }))} /></label>
                    <label>Escena<input type="text" value={form.escena} onChange={(e) => setForm((f) => ({ ...f, escena: e.target.value }))} /></label>
                    <label>Plano #<input type="number" min={1} value={form.plano} onChange={(e) => setForm((f) => ({ ...f, plano: Number(e.target.value) || 1 }))} /></label>
                    <label>Duración (s)<input type="number" min={0} value={form.duracion_seg ?? ""} onChange={(e) => setForm((f) => ({ ...f, duracion_seg: e.target.value ? Number(e.target.value) : null }))} /></label>
                  </div>
                  <div className="sb-form-row">
                    <label>Tipo de plano
                      <select value={form.tipo ?? ""} onChange={(e) => setForm((f) => ({ ...f, tipo: e.target.value || null }))}>
                        <option value="">—</option>
                        {TIPO_OPCIONES.map((o) => <option key={o} value={o}>{o}</option>)}
                      </select>
                    </label>
                    <label>Lente<input type="text" placeholder="35mm" value={form.lente ?? ""} onChange={(e) => setForm((f) => ({ ...f, lente: e.target.value || null }))} /></label>
                    <label>Movimiento
                      <select value={form.mov_camara ?? ""} onChange={(e) => setForm((f) => ({ ...f, mov_camara: e.target.value || null }))}>
                        <option value="">—</option>
                        {MOV_OPCIONES.map((o) => <option key={o} value={o}>{o}</option>)}
                      </select>
                    </label>
                  </div>
                  <label className="sb-form-full">Personajes (separados por coma)
                    <input type="text" value={personajesTxt} onChange={(e) => setPersonajesTxt(e.target.value)} />
                  </label>
                  <label className="sb-form-full">Acción
                    <textarea rows={2} value={form.accion ?? ""} onChange={(e) => setForm((f) => ({ ...f, accion: e.target.value || null }))} />
                  </label>
                  <label className="sb-form-full">Diálogo
                    <textarea rows={4} value={form.dialogo ?? ""} onChange={(e) => setForm((f) => ({ ...f, dialogo: e.target.value || null }))} />
                  </label>
                  <label className="sb-form-check">
                    <input type="checkbox" checked={form.tiene_musica} onChange={(e) => setForm((f) => ({ ...f, tiene_musica: e.target.checked }))} /> Tiene música
                  </label>
                  {form.tiene_musica && (
                    <label className="sb-form-full">Nota de música
                      <textarea rows={2} value={form.musica_nota ?? ""} onChange={(e) => setForm((f) => ({ ...f, musica_nota: e.target.value || null }))} />
                    </label>
                  )}
                  <label className="sb-form-full">Imagen de referencia
                    <input type="file" accept="image/*" onChange={(e) => setImgFile(e.target.files?.[0] ?? null)} />
                  </label>

                  <div className="sb-modal-actions">
                    {modalId !== "new" && <button className="sb-btn-danger" onClick={() => eliminar(modalId)}>Eliminar</button>}
                    <button className="sb-btn-save" disabled={saving} onClick={guardar}>{saving ? "Guardando…" : "Guardar"}</button>
                  </div>
                </>
              ) : (
                <>
                  <div className="sb-tech-row">
                    {form.tipo && <span className="sb-tech">{form.tipo}</span>}
                    {form.lente && <span className="sb-tech">{form.lente}</span>}
                    {form.mov_camara && <span className="sb-tech">{form.mov_camara}</span>}
                    <span className="sb-tech">{form.duracion_seg ?? "—"}s</span>
                  </div>
                  <div className="sb-chars">{form.personajes.map((p) => <span key={p} className="sb-char-chip">{p}</span>)}</div>
                  {form.accion && <p className="sb-ro-text">{form.accion}</p>}
                  {form.dialogo && <div className="sb-dialogo-box">{form.dialogo}</div>}
                  {form.tiene_musica && <div className="sb-musica-box">{musicIcon}<span>{form.musica_nota || "Tiene música en este plano."}</span></div>}
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
