"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { deptTools, cargoGroups, type Herramienta } from "../herramientas";
import { MODULOS_BETA_ACTIVOS, JERARQUIA_POR_DEPARTAMENTO } from "../constants";
import HerramientaPanel from "./HerramientaPanel";
import CandidatosPorPersonajePanel from "./CandidatosPorPersonajePanel";
import PlanFrecuenciasPanel from "./PlanFrecuenciasPanel";
import { FRECUENCIAS_DEPARTAMENTO } from "./frecuenciasFilas";
import PlanSonidoPanel from "./PlanSonidoPanel";
import { PLAN_SONIDO_DEPARTAMENTO, PLAN_SONIDO_HERRAMIENTA_ID } from "./planSonidoFilas";
import MoodboardPanel, { MOODBOARD_HERRAMIENTA_ID } from "./MoodboardPanel";
import MoodboardFotoPanel from "./MoodboardFotoPanel";
import { MOODBOARD_FOTO_HERRAMIENTA_ID } from "./moodboardFotoFilas";
import StoryboardPanel, { STORYBOARD_HERRAMIENTA_ID } from "./StoryboardPanel";
import NotasEnsayoPanel from "./NotasEnsayoPanel";
import { NOTAS_ENSAYO_HERRAMIENTA_ID } from "./notasEnsayoFilas";
import ControlHorarios1ADPanel from "./ControlHorarios1ADPanel";
import { CONTROL_HORARIOS_1AD_HERRAMIENTA_ID } from "./controlHorarios1adFilas";
import RepNotasPreparacionPanel from "./RepNotasPreparacionPanel";
import { REP_PREP_HERRAMIENTA_ID } from "./repNotasPreparacionFilas";
import EspacioTrabajoPanel from "./EspacioTrabajoPanel";
import { PLANTILLAS_DOCUMENTO, PLANTILLAS_TABLA } from "./plantillasEspacio";
import DocsBlancoPanel from "./DocsBlancoPanel";
import { createClient } from "@/lib/supabase/client";
import Icon from "../components/Icon";
import PlantillaCuadro from "./PlantillaCuadro";
import { asegurarTareasPersonales } from "./tareasPersonales";
import HerramientaPicker, { type PickerItem, type PickerCategoria } from "./HerramientaPicker";

// Plantillas de cuadro con vista propia (no la grilla genérica de HerramientaPanel).
const VISTAS_CUADRO = new Set(["kanban", "timeline", "mosaico", "checklist-tabla", "storyboard"]);

// Ícono genérico por tipo de dato — el catálogo tiene cientos de herramientas,
// no se puede elegir uno a mano por id; por tipo alcanza y queda consistente.
function iconoDe(h: Herramienta): PickerItem["icon"] {
  switch (h.tipo) {
    case "tabla": return "table";
    case "checklist": return "checklist";
    case "nota": return "file-text";
    case "galeria": return "image";
    case "ficha": return "id-card";
    case "accesos": return "key";
    default: return "folder";
  }
}

// Agrupa una lista de herramientas por cargo (reusa cargoGroups para saber a
// qué cargo pertenece cada una) — "Compartido" para lo que vive en deptTools
// sin ser de ningún cargo en particular. Mismo mecanismo para Departamento
// (todos los cargos a la vez) y Exclusivas (el propio + los supervisados).
function categorizarPorCargo(
  herramientas: Herramienta[],
  departamento: string
): { items: PickerItem[]; categorias: PickerCategoria[] } {
  const porCargo = new Map<string, string>(); // tool id -> cargo
  for (const g of cargoGroups(departamento)) {
    for (const h of g.tools) if (!porCargo.has(h.id)) porCargo.set(h.id, g.cargo);
  }
  const categoriaKeys: string[] = [];
  const vistoCategoria = new Set<string>();
  const items: PickerItem[] = herramientas.map((h) => {
    const cat = porCargo.get(h.id) ?? "compartido";
    if (!vistoCategoria.has(cat)) { vistoCategoria.add(cat); categoriaKeys.push(cat); }
    return { id: h.id, nombre: h.nombre, icon: iconoDe(h), categoria: cat };
  });
  const categorias: PickerCategoria[] = categoriaKeys
    .sort((a, b) => (a === "compartido" ? -1 : b === "compartido" ? 1 : a.localeCompare(b)))
    .map((key) => ({ key, label: key === "compartido" ? "Compartido" : key }));
  return { items, categorias };
}

type PersonalTool = {
  id: string;
  titulo: string;
  tipo: "tabla" | "nota";
  plantilla_id: string | null;
  created_at: string;
};

function personalToHerramienta(pt: PersonalTool): Herramienta {
  if (pt.tipo === "tabla") {
    const plantilla = PLANTILLAS_TABLA.find((p) => p.id === pt.plantilla_id);
    return { id: pt.id, nombre: pt.titulo, tipo: pt.tipo, columnas: plantilla?.columnas ?? [] };
  }
  const plantilla = PLANTILLAS_DOCUMENTO.find((p) => p.id === pt.plantilla_id);
  return { id: pt.id, nombre: pt.titulo, tipo: pt.tipo, estiloDoc: plantilla?.estiloDoc };
}

const openKey = (dept: string, seccion: string) => `cinepack-open-tool-${dept}-${seccion}`;
const openPersonalKey = (dept: string) => `cinepack-open-personal-${dept}`;

// Nombre de herramienta ESTÁTICA (catálogo herramientas.ts) traducido por id,
// con fallback al español si todavía no tiene entrada (herramienta nueva).
// Las herramientas PERSONALES (Espacio de trabajo) no pasan por acá: su
// nombre lo escribe el usuario y se muestra literal.
export function useNombreHerramienta() {
  const tHerr = useTranslations("herr");
  return (h: Herramienta) => (tHerr.has(h.id) ? tHerr(h.id) : h.nombre);
}

export default function HerramientasPanel({
  departamento,
  cargo,
  fullName,
  seccion,
  isAdmin,
}: {
  departamento: string;
  cargo?: string | null;
  fullName: string;
  seccion: "departamento" | "cargo";
  isAdmin?: boolean;
}) {
  const t = useTranslations("hp");
  const tEsp = useTranslations("espacio");
  const nombreDe = useNombreHerramienta();
  const esModuloBeta = MODULOS_BETA_ACTIVOS.includes(departamento);
  const cargoJefe = JERARQUIA_POR_DEPARTAMENTO[departamento]?.[0];
  const bloqueado = !esModuloBeta && !isAdmin;
  const [abierta, setAbierta] = useState<Herramienta | null>(null);
  const [vista, setVista] = useState<"tabla" | "personajes">("tabla");
  const [ocultas, setOcultas] = useState<Set<string>>(new Set());
  const [personalTools, setPersonalTools] = useState<PersonalTool[]>([]);
  const [abiertaPersonal, setAbiertaPersonal] = useState<PersonalTool | null>(null);
  const [creandoEspacio, setCreandoEspacio] = useState(false);
  const [docsBlancoAbierto, setDocsBlancoAbierto] = useState(false);
  const [userId, setUserId] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      const supabase = createClient();
      const { data: { user } } = await supabase.auth.getUser();
      setUserId(user?.id ?? null);
    })();
  }, []);

  async function recargarPersonalTools() {
    const projectId = localStorage.getItem("cinepack-proyecto-id");
    if (!projectId) return;
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return;
    // Solo LAS PROPIAS herramientas personales de ESTE departamento — antes
    // no filtraba por owner_id ni departamento y mostraba las de cualquier
    // usuario del proyecto (bug real de aislamiento, encontrado 14-jul-2026).
    const { data: pts } = await supabase
      .from("personal_tools")
      .select("id, titulo, tipo, plantilla_id, created_at")
      .eq("project_id", projectId)
      .eq("owner_id", user.id)
      .eq("departamento", departamento)
      .order("created_at", { ascending: false });
    setPersonalTools((pts ?? []) as PersonalTool[]);
  }

  useEffect(() => {
    (async () => {
      const projectId = localStorage.getItem("cinepack-proyecto-id");
      if (!projectId) return;
      const supabase = createClient();

      // Herramientas ocultadas por la cabeza del departamento (ver /control-depto)
      const { data: ocultasData } = await supabase
        .from("herramienta_visibilidad")
        .select("herramienta")
        .eq("project_id", projectId)
        .eq("departamento", departamento)
        .eq("oculta", true);
      setOcultas(new Set((ocultasData ?? []).map((r) => r.herramienta)));

      // En Exclusivas, "Tareas" (el tablero personal kanban) siempre debe
      // existir como primera tarjeta — se crea sola si todavía no la tiene
      // (mismo helper que usa el acceso directo del Pulso).
      if (seccion === "cargo") {
        await asegurarTareasPersonales(departamento);
      }

      // Herramientas personales del usuario (visibles en Departamento y Exclusivas)
      await recargarPersonalTools();
    })();
  }, [departamento, seccion]);

  function abrir(h: Herramienta) {
    if (bloqueado) return;
    setAbierta(h);
    setAbiertaPersonal(null);
    setCreandoEspacio(false);
    setDocsBlancoAbierto(false);
    localStorage.setItem(openKey(departamento, seccion), h.id);
  }

  function abrirPersonal(pt: PersonalTool) {
    setAbiertaPersonal(pt);
    setAbierta(null);
    setCreandoEspacio(false);
    setDocsBlancoAbierto(false);
    localStorage.setItem(openPersonalKey(departamento), pt.id);
  }

  function cerrarPersonal() {
    setAbiertaPersonal(null);
    localStorage.removeItem(openPersonalKey(departamento));
  }

  async function renombrarPersonal(id: string, nuevo: string) {
    const titulo = nuevo.trim();
    if (!titulo) return;
    const supabase = createClient();
    await supabase.from("personal_tools").update({ titulo }).eq("id", id);
    setPersonalTools((prev) => prev.map((p) => (p.id === id ? { ...p, titulo } : p)));
    setAbiertaPersonal((prev) => (prev && prev.id === id ? { ...prev, titulo } : prev));
  }

  // Departamento (solo lectura): igual que Generales, se listan TODAS las
  // herramientas (compartidas + de cada cargo) como sub-pestañas siempre
  // visibles, sin pantalla de índice — pedido explícito de Nicolás, mismo
  // patrón ya aplicado en GeneralesPanel.tsx.
  const deptSubTools =
    seccion === "departamento"
      ? Array.from(
          new Map(
            [
              ...deptTools(departamento).filter((h) => !ocultas.has(h.id) && h.tipo !== "accesos"),
              ...cargoGroups(departamento).flatMap((g) => g.tools.filter((h) => !ocultas.has(h.id) && h.tipo !== "accesos")),
            ].map((h) => [h.id, h]) // dedupe: una herramienta puede vivir en "compartidas" y en un cargo a la vez
          ).values()
        )
      : [];
  const { items: deptItems, categorias: deptCategorias } = categorizarPorCargo(deptSubTools, departamento);

  useEffect(() => {
    if (seccion !== "departamento" || abierta) return;
    if (deptSubTools.length > 0) setAbierta(deptSubTools[0]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seccion, departamento, ocultas]);

  // Exclusivas: herramientas COMPARTIDAS del depto (editables por cualquiera),
  // las de SU cargo, y — si es admin — las de los demás cargos (supervisión).
  const compartidasEditables = seccion === "cargo" ? deptTools(departamento).filter((h) => !ocultas.has(h.id) && h.tipo !== "accesos") : [];
  const miGrupo = seccion === "cargo" && cargo ? cargoGroups(departamento).find((g) => g.cargo === cargo) : undefined;
  const misCargoTools = seccion === "cargo" ? (miGrupo?.tools ?? []).filter((h) => !ocultas.has(h.id)) : [];
  const otrosCargoGrupos =
    seccion === "cargo" && isAdmin
      ? cargoGroups(departamento)
          .filter((g) => g.cargo !== cargo)
          .map((g) => ({ ...g, tools: g.tools.filter((h) => !ocultas.has(h.id)) }))
          .filter((g) => g.tools.length > 0)
      : [];
  // Igual que Departamento: se aplana todo en una sola barra de sub-pestañas,
  // deduplicada por id (una herramienta puede ser compartida Y de tu cargo).
  const cargoSubTools =
    seccion === "cargo"
      ? Array.from(
          new Map(
            [...compartidasEditables, ...misCargoTools, ...otrosCargoGrupos.flatMap((g) => g.tools)].map((h) => [h.id, h])
          ).values()
        )
      : [];

  function abrirCreador() {
    setCreandoEspacio(true);
    setAbierta(null);
    setAbiertaPersonal(null);
    setDocsBlancoAbierto(false);
  }

  function abrirDocsBlanco() {
    setDocsBlancoAbierto(true);
    setAbierta(null);
    setAbiertaPersonal(null);
    setCreandoEspacio(false);
  }

  useEffect(() => {
    if (seccion !== "cargo" || abierta || abiertaPersonal || creandoEspacio || docsBlancoAbierto) return;
    if (personalTools.length > 0) { abrirPersonal(personalTools[0]); return; }
    if (cargoSubTools.length > 0) abrir(cargoSubTools[0]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seccion, departamento, ocultas, personalTools]);

  // Restaura la herramienta que estaba abierta en esta pestaña (Departamento/Exclusivas)
  // al volver a ella, leyendo de localStorage por departamento + seccion.
  useEffect(() => {
    if (bloqueado) return;
    const id = localStorage.getItem(openKey(departamento, seccion));
    if (!id) return;
    const candidatos =
      seccion === "departamento" || isAdmin
        ? [...deptTools(departamento), ...cargoGroups(departamento).flatMap((g) => g.tools)]
        : [
            ...deptTools(departamento),
            ...(cargo ? cargoGroups(departamento).find((g) => g.cargo === cargo)?.tools ?? [] : []),
          ];
    const h = candidatos.find((t) => t.id === id);
    if (h) setAbierta(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [departamento, seccion]);

  // Restaura la herramienta personal abierta (solo aplica en Exclusivas).
  useEffect(() => {
    if (seccion !== "cargo" || personalTools.length === 0) return;
    const id = localStorage.getItem(openPersonalKey(departamento));
    if (!id) return;
    const pt = personalTools.find((p) => p.id === id);
    if (pt) setAbiertaPersonal(pt);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [departamento, seccion, personalTools]);

  // Barra de acciones de Exclusivas: herramientas personales (con "Tareas"
  // siempre de primera) + creadores de Espacio/Hoja — son dinámicas, no
  // viven en el catálogo estático, así que quedan en una fila propia arriba
  // del picker en vez de adentro (no tiene sentido fijarlas/agruparlas,
  // cada una ya es "de un solo usuario").
  const cargoAccionesBar = (
    <div className="gen-subtabs">
      {personalTools.map((pt) => (
        <button
          key={`p-${pt.id}`}
          className={`gen-subtab ${abiertaPersonal?.id === pt.id ? "on" : ""}`}
          onClick={() => abrirPersonal(pt)}
        >
          {pt.titulo}
        </button>
      ))}
      <button className={`gen-subtab ${creandoEspacio ? "on" : ""}`} onClick={abrirCreador}>
        + {t("workspaceCardTitle")}
      </button>
      <button className={`gen-subtab ${docsBlancoAbierto ? "on" : ""}`} onClick={abrirDocsBlanco}>
        + Hoja / Documento
      </button>
    </div>
  );
  const { items: cargoItems, categorias: cargoCategorias } = categorizarPorCargo(cargoSubTools, departamento);
  const cargoSubtabsBar = (
    <>
      {cargoAccionesBar}
      <HerramientaPicker
        contexto={`exclusivas:${departamento}:${cargo ?? ""}`}
        categorias={cargoCategorias}
        items={cargoItems}
        activeId={abierta?.id ?? ""}
        onSelect={(id) => { const h = cargoSubTools.find((x) => x.id === id); if (h) abrir(h); }}
      />
    </>
  );

  if (seccion === "cargo" && docsBlancoAbierto && userId) {
    return (
      <div className="hp-open">
        {cargoSubtabsBar}
        <DocsBlancoPanel departamento={departamento} fullName={fullName} ownerId={userId} />
      </div>
    );
  }

  if (seccion === "cargo" && creandoEspacio) {
    return (
      <div className="hp-open">
        {cargoSubtabsBar}
        <EspacioTrabajoCreator
          departamento={departamento}
          fullName={fullName}
          onCreated={async () => { setCreandoEspacio(false); await recargarPersonalTools(); }}
        />
      </div>
    );
  }

  // Personal tool abierta
  if (abiertaPersonal) {
    const h = personalToHerramienta(abiertaPersonal);
    return (
      <div className="hp-open">
        {cargoSubtabsBar}
        <div className="hp-open-head">
          <h3 className="hp-open-title-edit">
            <span className="hex"></span>
            <input
              key={abiertaPersonal.id}
              className="hp-open-title-input"
              defaultValue={abiertaPersonal.titulo}
              placeholder={h.tipo === "tabla" ? tEsp("untitledTable") : tEsp("untitledDoc")}
              onBlur={(e) => renombrarPersonal(abiertaPersonal.id, e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
            />
          </h3>
          <button
            className="btn hp-btn-danger"
            style={{ marginLeft: "auto" }}
            onClick={async () => {
              if (!confirm(t("confirmDeletePersonal"))) return;
              const supabase = createClient();
              await supabase.from("personal_tools").delete().eq("id", abiertaPersonal.id);
              setPersonalTools((prev) => prev.filter((p) => p.id !== abiertaPersonal.id));
              cerrarPersonal();
            }}
          >
            <Icon name="trash" size={13} /> {t("delete")}
          </button>
        </div>
        {abiertaPersonal.tipo === "tabla" && abiertaPersonal.plantilla_id && VISTAS_CUADRO.has(abiertaPersonal.plantilla_id) ? (
          <PlantillaCuadro
            herramientaId={abiertaPersonal.id}
            plantillaId={abiertaPersonal.plantilla_id}
            departamento={departamento}
            fullName={fullName}
            editable
          />
        ) : (
          <HerramientaPanel departamento={departamento} herramienta={h} fullName={fullName} editable />
        )}
      </div>
    );
  }

  if (abierta) {
    const esCasting = abierta.id === "cast-candidatos";
    const esFrecuencias = abierta.id === "son-plan-frecuencias";
    const esPlanSonido = abierta.id === PLAN_SONIDO_HERRAMIENTA_ID && departamento === PLAN_SONIDO_DEPARTAMENTO;
    const esMoodboard = abierta.id === MOODBOARD_HERRAMIENTA_ID;
    const esMoodboardFoto = abierta.id === MOODBOARD_FOTO_HERRAMIENTA_ID;
    const esStoryboard = abierta.id === STORYBOARD_HERRAMIENTA_ID;
    const esNotasEnsayo = abierta.id === NOTAS_ENSAYO_HERRAMIENTA_ID;
    const esControlHorarios1AD = abierta.id === CONTROL_HORARIOS_1AD_HERRAMIENTA_ID;
    const esRepNotasPreparacion = abierta.id === REP_PREP_HERRAMIENTA_ID;
    return (
      <div className="hp-open">
        {seccion === "departamento" ? (
          <HerramientaPicker
            contexto={`departamento:${departamento}`}
            categorias={deptCategorias}
            items={deptItems}
            activeId={abierta.id}
            onSelect={(id) => { const h = deptSubTools.find((x) => x.id === id); if (h) setAbierta(h); }}
          />
        ) : (
          cargoSubtabsBar
        )}
        <div className="hp-open-head-tabs" id="hp-open-head-tabs" />
        {esCasting && (
          <div className="dsubtabs">
            <button className={`dsubtab ${vista === "tabla" ? "active" : ""}`} onClick={() => setVista("tabla")}>
              {t("table")}
            </button>
            <button className={`dsubtab ${vista === "personajes" ? "active" : ""}`} onClick={() => setVista("personajes")}>
              {t("byCharacter")}
            </button>
          </div>
        )}
        {seccion === "departamento" && (
          <div className="hp-vista-note"><span className="hex"></span>{t("deptViewNote")}</div>
        )}
        {esCasting && vista === "personajes" ? (
          <CandidatosPorPersonajePanel departamento={departamento} />
        ) : esFrecuencias ? (
          <PlanFrecuenciasPanel
            fullName={fullName}
            editable={seccion === "cargo" && departamento === FRECUENCIAS_DEPARTAMENTO}
            puedeAprobar={
              seccion === "cargo" &&
              departamento === FRECUENCIAS_DEPARTAMENTO &&
              (!!isAdmin || (!!cargo && cargo === cargoJefe))
            }
          />
        ) : esPlanSonido ? (
          <PlanSonidoPanel
            fullName={fullName}
            editable={seccion === "cargo" && (!!isAdmin || (!!cargo && cargo === cargoJefe))}
          />
        ) : esMoodboard ? (
          <MoodboardPanel departamento={departamento} fullName={fullName} editable={seccion === "cargo"} />
        ) : esMoodboardFoto ? (
          <MoodboardFotoPanel
            fullName={fullName}
            editable={seccion === "cargo" && (!!isAdmin || (!!cargo && cargo === cargoJefe))}
          />
        ) : esStoryboard ? (
          <StoryboardPanel
            fullName={fullName}
            editable={seccion === "cargo" && (!!isAdmin || (!!cargo && cargo === cargoJefe))}
          />
        ) : esNotasEnsayo ? (
          <NotasEnsayoPanel
            fullName={fullName}
            editable={
              seccion === "cargo" &&
              (!!isAdmin || cargo === "Dirección de actores" || (!!cargo && cargo === cargoJefe))
            }
          />
        ) : esControlHorarios1AD ? (
          <ControlHorarios1ADPanel
            fullName={fullName}
            editable={
              seccion === "cargo" &&
              (!!isAdmin || cargo === "1er asistente de dirección" || (!!cargo && cargo === cargoJefe))
            }
          />
        ) : esRepNotasPreparacion ? (
          <RepNotasPreparacionPanel
            fullName={fullName}
            editable={
              seccion === "cargo" &&
              (!!isAdmin || cargo === "Reparto principal" || (!!cargo && cargo === cargoJefe))
            }
          />
        ) : (
          <HerramientaPanel departamento={departamento} herramienta={abierta} fullName={fullName} editable={seccion === "cargo"} />
        )}
      </div>
    );
  }

  if (seccion === "departamento") {
    // Sin herramientas visibles (o todavía cargando ocultas/deptSubTools):
    // única situación en la que Departamento no tiene una pestaña abierta.
    return (
      <div className="hp-index">
        <div className="hp-vista-note"><span className="hex"></span>{t("deptViewNote")}</div>
        <div className="soon-box">
          <span className="hex"></span>
          <h4>{t("noDeptTools")}</h4>
          <p>{t("noDeptToolsDesc")}</p>
        </div>
      </div>
    );
  }

  // seccion === "cargo" (Exclusivas), sin nada visible todavía (o cargando):
  // única situación en la que no hay una pestaña abierta.
  return (
    <div className="hp-index">
      <div className="soon-box">
        <span className="hex"></span>
        <h4>{t("noExclusiveTools")}</h4>
        <p>{t("noExclusiveToolsDesc")}</p>
      </div>
    </div>
  );
}

function EspacioTrabajoCreator({
  departamento,
  fullName,
  onCreated,
}: {
  departamento: string;
  fullName: string;
  onCreated: () => void;
}) {
  // flush: hp-index (el padre) ya aporta el gutter lateral, así que el panel
  // no agrega el suyo y no se duplica el padding (clave en mobile).
  return (
    <div style={{ marginBottom: 4 }}>
      <EspacioTrabajoPanel departamento={departamento} fullName={fullName} onCreated={onCreated} flush />
    </div>
  );
}