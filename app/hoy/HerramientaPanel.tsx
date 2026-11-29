"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslations } from "next-intl";
import { createClient } from "@/lib/supabase/client";
import { safeKey } from "../lib/storageKey";
import type { Herramienta, Columna, ColTipo } from "../herramientas";
import { REVISION_COLORES, VALORACION_NIVELES, VALORACION_CATEGORIAS, TRADUCCION_ESTADOS, CAPITULOS_PRESUPUESTO as CAPITULOS_PRESUPUESTO_EXPORT, ESTADO_DOC } from "../herramientas";
import { DEPARTAMENTOS } from "../constants";
import GestionAccesosPanel from "./GestionAccesosPanel";
import RegistroActividadPanel from "./RegistroActividadPanel";
import Icon, { type IconName } from "../components/Icon";
import ToolMenu from "../components/ToolMenu";
import CpSelect from "../components/CpSelect";
import CarpetaNavegable from "./CarpetaNavegable";

type Intervencion = { accion: string; usuario: string; fecha: string };
type Visionado = { usuario: string; fecha: string };

type HistEntry =
  | { id: string; tipo: "crea"; filaId: string; esMeta: boolean }
  | { id: string; tipo: "edita"; filaId: string; datosAntes: Record<string, string>; esMeta: boolean }
  | { id: string; tipo: "borra"; fila: Fila };

type Fila = {
  id: string;
  datos: Record<string, string>;
  orden: number;
  registro: Intervencion[];
  visionado_por: Visionado[];
  autor_nombre: string | null;
  editor_nombre: string | null;
  updated_at: string;
};

// Tono visual para valores de tipo "estado" (Pendiente, Firmado, Descartado, etc).
function estadoTono(valor: string): "ok" | "warn" | "bad" | "info" | "neutral" {
  const v = valor.trim().toLowerCase();
  if (!v) return "neutral";
  if (/(descartad|rechazad|cancelad|vencid|atrasad|urgente|sobrepasad|denegad|^no$|^ng$|falsa|empeora|roto|^baja$)/.test(v)) return "bad";
  if (/(hecho|firmad|aprobad|elegid|confirmad|pagad|entregad|complet|cerrad|finalizad|list[oa]|cobrad|conseguid|montada$|etalonad|publicad|integrad|recogid|rendid|seleccionad|en presupuesto|vigente|acordad|concedid|^s[ií]$|^ok$|picture lock|^alta$)/.test(v)) return "ok";
  if (/(pendiente|envi|revisi|borrador|propuest|esperando|en curso|en proceso|programad|en construcci|en negociaci|en gesti|en mezcla|en edici|en diseñ|en riesgo|por conseguir|por cubrir|por rodar|por etalonar|contactad|frí|^idea$|objetivo|prospecto|preparando|solicitad|inscrit|audici|callback|tramitando|reservado|sin montar|sin respuesta|^abiert)/.test(v)) return "warn";
  return "info";
}

function timeAgo(iso: string, t: ReturnType<typeof useTranslations>) {
  const diffMs = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return t("timeNow");
  if (mins < 60) return t("timeMinsAgo", { n: mins });
  const hours = Math.floor(mins / 60);
  if (hours < 24) return t("timeHoursAgo", { n: hours });
  const days = Math.floor(hours / 24);
  if (days === 1) return t("timeYesterday");
  return t("timeDaysAgo", { n: days });
}

// Las celdas de tipo "largo" guardan HTML (rich text). Para que búsqueda,
// filtros y orden sigan comparando texto y no los tags, se normaliza a texto
// plano. Fast-path: si no hay "<", se devuelve tal cual (celdas de texto plano).
function stripHtml(s: unknown): string {
  if (s == null) return "";
  if (typeof s !== "string") {
    // Columnas no-texto (chips/repetible) guardan arrays/objetos en `datos`;
    // búsqueda/orden/exportación necesitan texto plano, nunca deben recibir
    // el valor crudo acá.
    return Array.isArray(s) ? s.map((v) => (typeof v === "string" ? v : JSON.stringify(v))).join(" ") : String(s);
  }
  if (s.indexOf("<") === -1) return s;
  if (typeof document !== "undefined") {
    const tmp = document.createElement("div");
    tmp.innerHTML = s;
    return tmp.textContent || "";
  }
  return s.replace(/<[^>]*>/g, "");
}

// Compara dos celdas de tipo "fecha". Usa Date.parse (no localeCompare) porque
// datos reales a veces llegan sin cero-relleno ("2026-7-1"), donde comparar
// como texto da un orden cronológicamente incorrecto. Las filas sin fecha
// SIEMPRE van al final, sea cual sea la dirección (asc o desc) — nunca se
// deben mezclar entre las que sí tienen fecha.
function compararFecha(va: string, vb: string, dir: "asc" | "desc"): number {
  const ta = va ? Date.parse(va) : NaN;
  const tb = vb ? Date.parse(vb) : NaN;
  const aValida = !isNaN(ta), bValida = !isNaN(tb);
  if (!aValida && !bValida) return 0;
  if (!aValida) return 1;
  if (!bValida) return -1;
  return dir === "asc" ? ta - tb : tb - ta;
}

// Orden manual efectivo de una fila: si el usuario ya la arrastró alguna vez
// hay un valor fraccional en datos._orden (mismo patrón que el Stripboard);
// si no, se usa la columna real "orden" (orden de creación). Se guarda en
// datos (jsonb) y no en la columna "orden" para no reescribir esa columna
// entera en cada drag — solo la fila movida cambia.
function efOrden(f: Fila): number {
  const o = parseFloat(f.datos?._orden ?? "");
  return isNaN(o) ? (f.orden ?? 0) : o;
}

// Campos de una convocatoria de Plan de financiación que, al cambiar, deben
// re-sincronizar sus hitos en Pulso (vía /api/plan-financiacion/sincronizar-hito).
const CAMPOS_SYNC_PULSO = new Set(["presentacion", "resolucion", "fuente", "tipo", "organismo", "premio", "importe", "estado", "condiciones"]);

// Fuentes ofrecidas en el selector de fuente de las celdas de texto largo.
const CELL_FONTS: { label: string; value: string }[] = [
  { label: "Sans", value: "Arial, Helvetica, sans-serif" },
  { label: "Serif", value: "Georgia, 'Times New Roman', serif" },
  { label: "Mono", value: "'Courier New', monospace" },
  { label: "Poppins", value: "'Poppins', sans-serif" },
  { label: "Times", value: "'Times New Roman', serif" },
];
const CELL_TEXT_COLORS = ["#111111", "#F4F4F6", "#9EEE6A", "#19CBE6", "#E8A330", "#F07A7A", "#C084FC"];

// Moneda de las columnas tipo "money" de una tabla — configurable por
// herramienta (se guarda en la fila meta, orden:-1, misma convención que las
// columnas extra en datos._extra). "eur" es el default histórico (antes el
// símbolo € estaba hardcodeado).
const MONEDAS: { value: string; label: string; symbol: string }[] = [
  { value: "eur", label: "Euros", symbol: "€" },
  { value: "gbp", label: "Libras", symbol: "£" },
  { value: "usd", label: "Dólares", symbol: "US$" },
  { value: "ars", label: "Pesos", symbol: "$" },
  { value: "none", label: "Ninguno", symbol: "" },
];
function simboloMoneda(valor: string | undefined): string {
  return MONEDAS.find((m) => m.value === (valor ?? "eur"))?.symbol ?? "€";
}

// Encabezado de marca, sólo visible al exportar/imprimir en PDF.
export function PrintHeader({ herramientaNombre, departamento }: { herramientaNombre: string; departamento: string }) {
  const proyecto = typeof window !== "undefined" ? localStorage.getItem("cinepack-proyecto") : null;
  const fecha = new Date().toLocaleDateString("es-ES", { day: "2-digit", month: "2-digit", year: "numeric" });
  return (
    <div className="cp-print-header">
      <div className="cp-print-brand"><span className="hex"></span> CINE PACK</div>
      <div className="cp-print-meta">
        <h3>{herramientaNombre}</h3>
        <span>{proyecto ?? "Proyecto"} · {departamento} · {fecha}</span>
      </div>
    </div>
  );
}

export default function HerramientaPanel({
  departamento,
  herramienta,
  fullName,
  editable = true,
}: {
  departamento: string;
  herramienta: Herramienta;
  fullName: string;
  editable?: boolean;
}) {
  if (herramienta.tipo === "accesos") {
    return <GestionAccesosPanel departamento={departamento} scope="departamento" />;
  }
  if (herramienta.tipo === "registro") {
    return <RegistroActividadPanel />;
  }
  return (
    <HerramientaData
      departamento={departamento}
      herramienta={herramienta}
      fullName={fullName}
      editable={editable}
    />
  );
}

// Regla fija (05-ago-2026, pedido explícito de Nicolás): si una herramienta
// tiene tablero a medida, la vista "Tabla" genérica NO se ofrece como
// alternativa — cada herramienta vive como sí misma, no como una planilla
// con piel. Si el cliente necesita una tabla suelta, tiene "Espacio de
// trabajo" aparte para armar la que quiera. Antes esto se mantenía a mano
// en una lista (SIN_VISTA_TABLA_IDS); ahora se deriva directo de si existe
// tablero, así no hay que acordarse de sumar cada id nuevo a dos lugares.
//
// Excepción puntual (06-ago-2026, reporte real de un colaborador: "me perdí
// en Plan de financiación, ya no veo la manera de verlo en lista"). El
// kanban por estado (FinanciacionPipeline) es la vista principal correcta,
// pero esta herramienta tiene 10 columnas por fila (fuente, organismo,
// importe, 2 fechas, condiciones, documento) y varias filas activas a la
// vez — un productor gestionando varias ayudas/inversores necesita poder
// escanearlas todas de un vistazo, algo que el kanban con tarjetas
// condensadas no resuelve bien. Se le devuelve la Tabla como excepción
// explícita, no una vuelta atrás de la regla general.
// Presupuesto (06 a 23-ago-2026) pasó por acá con el mismo criterio, pero el
// 23-ago Nicolás pidió eliminar directamente el Tablero de esta herramienta
// (la Tabla con pestañas por capítulo, ver PresupuestoTablaTabs, ya cubre
// resumen + detalle) — no tiene "tablero" del que ser alternativa, así que
// salió del set entero, no solo de la excepción.
const TABLA_ALTERNATIVA_FORZADA_IDS = new Set(["ej-plan-financiacion"]);

// ¿Esta herramienta tipo "tabla" tiene una vista a medida? Si no, cae al
// TablaTool genérico. Centralizado acá para no arrastrar una cadena de
// negaciones en el render (cada patrón nuevo se suma a esta lista).
// Referencia sets/constantes definidos más abajo: es seguro porque solo se
// invoca en tiempo de render, cuando el módulo ya está inicializado.
function tablaTieneVistaBespoke(id: string): boolean {
  return (
    id === "foto-marcas-foco" ||
    id === "luz-generador" ||
    id === "arte-timeline-decorados" ||
    id === "maq-efectos-especiales-maq" ||
    id === "rrhh-memoria" ||
    PLANO_BOARD_IDS.has(id) ||
    PENDIENTES_BOARD_IDS.has(id) ||
    AVISOS_CITACION_BOARD_IDS.has(id) ||
    FICHA_EQUIPO_IDS.has(id) ||
    AGENDA_DIA_IDS.has(id) ||
    CONTINUIDAD_PERSONAJE_IDS.has(id) ||
    PRESUPUESTO_BOARD_IDS.has(id) ||
    CASHFLOW_IDS.has(id) ||
    FINANCIACION_PIPELINE_IDS.has(id) ||
    DOC_STATUS_IDS.has(id) ||
    id === "ej-pagos-nominas" ||
    id === "ej-gestion-documental" ||
    id === "dir-actas" ||
    ENTIDAD_TABS_IDS.has(id) ||
    id === "ej-modelo-financiero" ||
    id === "prod-stripboard" ||
    id === "prod-transporte" ||
    id === "prod-parte-diario" ||
    id === "prod-plan-semana" ||
    id === "prod-plan-locaciones-jornada" ||
    CATERING_IDS.has(id) ||
    DESGLOSE_DIR_IDS.has(id) ||
    PLAN_FIGURACION_IDS.has(id) ||
    id === "rep-instrucciones-figuracion" ||
    id === "dir-partes-script" ||
    id === "dir-script-log" ||
    id === "dir-cambios-guion" ||
    id === "guion-sinopsis-escaleta" ||
    id === "guion-historial" ||
    id === "guion-desglose-escenas" ||
    id === "guion-comentarios" ||
    id === "guion-notas-reescritura" ||
    id === "guion-informe-doctor" ||
    id === "guion-banco-investigacion" ||
    id === "guion-traduccion" ||
    id === "guion-tratamiento-traducido" ||
    id === "cast-candidatos" ||
    id === "cast-breakdown-actores" ||
    id === "cast-tabla-disponibilidad" ||
    CAST_EVAL_IDS.has(id) ||
    id === "rep-notas-escenas-detalle" ||
    id === "rep-notas-escenas" ||
    id === "rep-vest-maq" ||
    id === "rep-pronunciacion" ||
    SON_MIC_IDS.has(id) ||
    id === "post-checklist-mezcla" ||
    id === "son-plan-directo" ||
    id === "son-control-baterias" ||
    id === "son-playlist-musica-temp" ||
    id === "post-versiones-corte" ||
    id === "post-guia-color" ||
    id === "rrhh-descansos" ||
    id === "sost-indicadores" ||
    id === "mkt-plan" ||
    id === "dif-medios" ||
    id === "dist-festivales" ||
    id === "mo-cal-publicaciones" ||
    id === "mo-memoria" ||
    id === "prod-tareas-admin" ||
    id === "gen-checklist-wrap" ||
    id === "foto-dit-backup"
  );
}

// Control segmentado CINEPACK — el reemplazo universal del <select> nativo
// (que arrastra el desplegable del SO y rompe la estética). Celdas que se
// seleccionan, esquinas rectas; la activa se colorea por su tono semántico
// (verde/ámbar/rojo/cian) con texto casi-negro, o por el acento del depto.
export function EstadoSeg({
  valor,
  opciones,
  onPick,
  editable,
  chip = false,
  color = false,
  tono,
}: {
  valor: string;
  opciones: string[];
  onPick: (v: string) => void;
  editable: boolean;
  chip?: boolean;
  color?: boolean;
  // Mapeo explícito opción -> tono, para campos cuyo vocabulario no es el
  // genérico de estadoTono() (p. ej. mo-memoria: Apta/No apta/Requiere
  // consentimiento/Uso exclusivo de prensa). Si no se pasa, se mantiene el
  // comportamiento por defecto (estadoTono(op)) para no afectar otros paneles.
  tono?: (op: string) => string;
}) {
  return (
    <div className={`cp-seg ${chip ? "cp-seg-chip" : ""}`} role="group">
      {opciones.map((op) => {
        const on = valor === op;
        const t = tono ? tono(op) : estadoTono(op);
        return (
          <button
            key={op}
            type="button"
            disabled={!editable}
            className={`cp-seg-cell ${on ? "cp-seg-on" : ""} ${on && color ? `seg-${t}` : ""}`}
            onClick={() => onPick(on ? "" : op)}
          >
            {op || "—"}
          </button>
        );
      })}
    </div>
  );
}

function HerramientaData({
  departamento,
  herramienta,
  fullName,
  editable,
}: {
  departamento: string;
  herramienta: Herramienta;
  fullName: string;
  editable: boolean;
}) {
  const t = useTranslations("hp");
  const [filas, setFilas] = useState<Fila[]>([]);
  const [meta, setMeta] = useState<Fila | null>(null);
  const filasRef = useRef<Fila[]>(filas);
  const metaRef = useRef<Fila | null>(meta);
  filasRef.current = filas;
  metaRef.current = meta;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved">("idle");
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Serializa las escrituras de red por fila: si dos ediciones (o una creación
  // seguida de una edición inmediata) disparan guardarFila() sobre la MISMA
  // fila antes de que la anterior termine, la red puede resolver fuera de
  // orden y la escritura "vieja" pisa a la "nueva" con datos parciales
  // (bug real, QA 29/11: 1AD Wrap previsto/real en fila recién creada,
  // Stripboard 2 campos en sucesión rápida). Encolar por id + releer el
  // estado más fresco justo antes de enviar asegura que cada request a
  // Supabase lleve siempre el merge completo más reciente, en orden.
  const pendingWritesRef = useRef<Record<string, Promise<void>>>({});
  const [historial, setHistorial] = useState<HistEntry[]>([]);
  // Vista activa de una herramienta tipo tabla: el tablero a medida, la tabla
  // con todo el poder (buscar/filtrar/exportar) o la carpeta de archivos.
  // Nunca le sacamos poder al usuario: las tres conviven en un toggle.
  const [vista, setVista] = useState<"tablero" | "tabla" | "archivos">(
    herramienta.tipo === "tabla" && tablaTieneVistaBespoke(herramienta.id) ? "tablero" : "tabla"
  );
  useEffect(() => {
    setVista(herramienta.tipo === "tabla" && tablaTieneVistaBespoke(herramienta.id) ? "tablero" : "tabla");
  }, [herramienta.id, herramienta.tipo]);

  function pushHistorial(entry: HistEntry) {
    setHistorial((prev) => [entry, ...prev].slice(0, 8));
  }
  const esMulti = herramienta.tipo === "tabla" || herramienta.tipo === "galeria";
  const esSingle = herramienta.tipo === "nota" || herramienta.tipo === "checklist" || herramienta.tipo === "ficha";

  // HerramientaPanel se reutiliza (mismo fiber, sin remount) cuando el panel
  // padre cambia qué `herramienta` muestra — ej. el auto-select de la primera
  // herramienta al montar seguido, casi en el mismo tick, del restore de la
  // última abierta por localStorage/efecto de cargo. Si el fetch de la
  // PRIMERA herramienta todavía está en vuelo cuando el usuario (o esos
  // efectos) ya cambiaron a OTRA, su resolución tardía pisaba `filas` con los
  // datos (u otro vacío) de la herramienta vieja — bug real encontrado por QA
  // en `dir-control-horarios-1ad` (ver necesidad.md, 25/11). `loadReqRef`
  // guarda qué pedido es el más reciente; cualquier respuesta que llegue
  // después de que el componente ya pidió OTRA cosa se descarta sin tocar
  // el estado.
  const loadReqRef = useRef(0);

  const load = useCallback(async () => {
    const reqId = ++loadReqRef.current;
    const projectId = localStorage.getItem("cinepack-proyecto-id");
    if (!projectId) {
      setError("No hay proyecto activo (localStorage cinepack-proyecto-id). Volvé a iniciar sesión.");
      setLoading(false);
      return;
    }
    const supabase = createClient();
    const { data, error: err } = await supabase
      .from("herramienta_filas")
      .select("*")
      .eq("project_id", projectId)
      .eq("departamento", departamento)
      .eq("herramienta_id", herramienta.id)
      .order("orden", { ascending: true });
    if (loadReqRef.current !== reqId) return; // respuesta de un pedido ya obsoleto: se descarta
    if (err) {
      setError(err.message);
      setLoading(false);
      return;
    }
    const rows = (data ?? []) as Fila[];
    if (esMulti) {
      setMeta(rows.find((r) => r.orden === -1) ?? null);
      setFilas(rows.filter((r) => r.orden !== -1));
    } else {
      setFilas(rows);
    }
    setLoading(false);
  }, [departamento, herramienta.id, esMulti]);

  useEffect(() => {
    load();
  }, [load]);

  async function crearFila(datosIniciales: Record<string, string>, ordenForzado?: number) {
    const projectId = localStorage.getItem("cinepack-proyecto-id");
    if (!projectId) {
      setError("No hay proyecto activo (localStorage cinepack-proyecto-id). Volvé a iniciar sesión.");
      return;
    }
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    const orden = ordenForzado ?? (filas.length ? Math.max(...filas.map((f) => f.orden)) + 1 : 0);
    const registro: Intervencion[] = [{ accion: "crea", usuario: fullName, fecha: new Date().toISOString() }];
    const { data, error: err } = await supabase
      .from("herramienta_filas")
      .insert({
        project_id: projectId,
        departamento,
        herramienta_id: herramienta.id,
        datos: datosIniciales,
        orden,
        registro,
        visionado_por: [],
        created_by: user?.id ?? null,
        autor_nombre: fullName,
        editor_nombre: fullName,
      })
      .select("*")
      .single();
    if (err) {
      setError(err.message);
      return;
    }
    if (!data) return;
    if (orden === -1) {
      setMeta(data as Fila);
    } else {
      setFilas((prev) => [...prev, data as Fila]);
      pushHistorial({ id: crypto.randomUUID(), tipo: "crea", filaId: data.id, esMeta: false });
      // Fila duplicada con fechas ya cargadas (Vista Tabla → "Duplicar fila"):
      // genera su propio hito en Pulso en vez de esperar a la próxima edición.
      if (herramienta.id === "ej-plan-financiacion" && (datosIniciales.presentacion || datosIniciales.resolucion)) {
        sincronizarPulsoFinanciacion(data.id);
      }
    }
    return data as Fila;
  }

  async function guardarFila(id: string, cambios: Record<string, string>, filaActual?: Fila) {
    const fila = filasRef.current.find((f) => f.id === id) ?? (metaRef.current?.id === id ? metaRef.current : undefined) ?? filaActual;
    if (!fila) return;
    const datosAntes = fila.datos;
    const cambio = Object.entries(cambios).some(([k, v]) => (datosAntes[k] ?? "") !== v);
    const datos = { ...fila.datos, ...cambios };
    const registro = [...(fila.registro ?? []), { accion: "edita", usuario: fullName, fecha: new Date().toISOString() }].slice(-30);
    const updated_at = new Date().toISOString();
    const updatedFila = { ...fila, datos, registro, editor_nombre: fullName, updated_at };
    const esMeta = metaRef.current?.id === id;
    if (esMeta) {
      metaRef.current = updatedFila;
      setMeta(metaRef.current);
    } else if (filasRef.current.some((f) => f.id === id)) {
      filasRef.current = filasRef.current.map((f) => (f.id === id ? updatedFila : f));
      setFilas(filasRef.current);
    } else {
      filasRef.current = [...filasRef.current, updatedFila];
      setFilas(filasRef.current);
    }
    if (cambio && !esMeta) {
      pushHistorial({ id: crypto.randomUUID(), tipo: "edita", filaId: id, datosAntes, esMeta });
    }
    if (saveTimer.current) clearTimeout(saveTimer.current);
    setSaveState("saving");

    // Encadenar esta escritura detrás de la anterior sobre la misma fila
    // (si no hay ninguna pendiente, arranca de inmediato) y, al ejecutarse,
    // releer el estado más fresco de la fila en vez de usar el `datos`
    // capturado al llamar guardarFila — así una escritura que se queda
    // esperando en la cola nunca manda datos parciales/viejos.
    const previa = pendingWritesRef.current[id] ?? Promise.resolve();
    let errMsg: string | null = null;
    const tarea = previa.then(async () => {
      const freshFila =
        (metaRef.current?.id === id ? metaRef.current : undefined) ??
        filasRef.current.find((f) => f.id === id) ??
        updatedFila;
      const datosAEnviar = freshFila.datos;
      const registroAEnviar = freshFila.registro;
      const supabase = createClient();
      const { error: err } = await supabase
        .from("herramienta_filas")
        .update({ datos: datosAEnviar, registro: registroAEnviar, editor_nombre: fullName, updated_at: new Date().toISOString() })
        .eq("id", id);
      if (err) {
        errMsg = err.message;
      }
    });
    const tareaSilenciosa = tarea.catch(() => {});
    pendingWritesRef.current[id] = tareaSilenciosa;
    await tareaSilenciosa;
    if (pendingWritesRef.current[id] === tareaSilenciosa) {
      delete pendingWritesRef.current[id];
    }
    if (errMsg) {
      setError(errMsg);
      setSaveState("idle");
      return;
    }
    setSaveState("saved");
    saveTimer.current = setTimeout(() => setSaveState("idle"), 1800);
    if (herramienta.id === "ej-plan-financiacion" && Object.keys(cambios).some((k) => CAMPOS_SYNC_PULSO.has(k))) {
      sincronizarPulsoFinanciacion(id);
    }
  }

  // Crea/actualiza/borra los hitos en Pulso (eventos_proyecto) ligados a una
  // convocatoria de Plan de financiación. Ver /api/plan-financiacion/sincronizar-hito
  // para el porqué de pasar por un endpoint (RLS de eventos_proyecto es más
  // estricta que la de herramienta_filas). Best-effort: si Pulso falla, no
  // bloquea el guardado principal de la convocatoria, ya hecho antes de esto.
  async function sincronizarPulsoFinanciacion(filaId: string, eliminar = false) {
    try {
      const res = await fetch("/api/plan-financiacion/sincronizar-hito", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fila_id: filaId, eliminar }),
      });
      const json = await res.json().catch(() => null);
      if (json?.datos) {
        filasRef.current = filasRef.current.map((f) => (f.id === filaId ? { ...f, datos: { ...f.datos, ...json.datos } } : f));
        setFilas(filasRef.current);
      }
    } catch {
      // silencioso: ver comentario arriba
    }
  }

  async function borrarFila(id: string) {
    const fila = filasRef.current.find((f) => f.id === id);
    if (herramienta.id === "ej-plan-financiacion") {
      await sincronizarPulsoFinanciacion(id, true);
    }
    setFilas((prev) => prev.filter((f) => f.id !== id));
    const supabase = createClient();
    const { error: err } = await supabase.from("herramienta_filas").delete().eq("id", id);
    if (err) {
      setError(err.message);
      return;
    }
    if (fila) pushHistorial({ id: crypto.randomUUID(), tipo: "borra", fila });
    setHistorial((prev) => prev.filter((h) => !(h.tipo !== "borra" && h.filaId === id)));
  }

  async function deshacer(entry: HistEntry) {
    const supabase = createClient();
    if (entry.tipo === "crea") {
      setFilas((prev) => prev.filter((f) => f.id !== entry.filaId));
      const { error: err } = await supabase.from("herramienta_filas").delete().eq("id", entry.filaId);
      if (err) {
        setError(err.message);
        return;
      }
    } else if (entry.tipo === "edita") {
      const updated_at = new Date().toISOString();
      if (entry.esMeta && metaRef.current?.id === entry.filaId) {
        metaRef.current = { ...metaRef.current, datos: entry.datosAntes, updated_at };
        setMeta(metaRef.current);
      } else {
        filasRef.current = filasRef.current.map((f) => (f.id === entry.filaId ? { ...f, datos: entry.datosAntes, updated_at } : f));
        setFilas(filasRef.current);
      }
      const { error: err } = await supabase
        .from("herramienta_filas")
        .update({ datos: entry.datosAntes, editor_nombre: fullName, updated_at })
        .eq("id", entry.filaId);
      if (err) {
        setError(err.message);
        return;
      }
    } else if (entry.tipo === "borra") {
      const { id, project_id: _projectId, created_at: _createdAt, ...rest } = entry.fila as unknown as Record<string, unknown>;
      const { data, error: err } = await supabase
        .from("herramienta_filas")
        .insert({ id, project_id: localStorage.getItem("cinepack-proyecto-id"), ...rest })
        .select("*")
        .single();
      if (err) {
        setError(err.message);
        return;
      }
      if (data) setFilas((prev) => [...prev, data as Fila].sort((a, b) => a.orden - b.orden));
    }
    setHistorial((prev) => prev.filter((h) => h.id !== entry.id));
  }

  function describirHistorial(entry: HistEntry): string {
    if (entry.tipo === "crea") return t("rowCreated");
    if (entry.tipo === "borra") return t("rowDeleted");
    return t("editAction");
  }

  async function visionar(id: string) {
    const fila = filas.find((f) => f.id === id);
    if (!fila) return;
    const yaVisto = (fila.visionado_por ?? []).some((v) => v.usuario === fullName);
    const visionado_por = yaVisto
      ? (fila.visionado_por ?? []).filter((v) => v.usuario !== fullName)
      : [...(fila.visionado_por ?? []), { usuario: fullName, fecha: new Date().toISOString() }];
    setFilas((prev) => prev.map((f) => (f.id === id ? { ...f, visionado_por } : f)));
    const supabase = createClient();
    const { error: err } = await supabase.from("herramienta_filas").update({ visionado_por }).eq("id", id);
    if (err) setError(err.message);
  }

  // Single-instance tools: ensure one fila exists, lazily.
  async function asegurarSingle(): Promise<Fila> {
    if (filas.length > 0) return filas[0];
    const inicial: Record<string, string> =
      herramienta.tipo === "nota" ? { texto: "" } :
      herramienta.tipo === "checklist" ? { items: "[]" } :
      {};
    const f = await crearFila(inicial);
    return f as Fila;
  }

  function slugCampo(label: string) {
    const base = label
      .toLowerCase()
      .normalize("NFD").replace(/[̀-ͯ]/g, "")
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/(^_+|_+$)/g, "")
      .slice(0, 24) || "campo";
    return `x_${base}_${Date.now().toString(36).slice(-4)}`;
  }

  // Columnas/campos extra definidas por el usuario (libres, se guardan en datos._extra)
  async function agregarColumnaExtra(label: string, tipo: ColTipo = "texto") {
    const actuales: Columna[] = JSON.parse(meta?.datos?._extra ?? "[]");
    const next = [...actuales, { key: slugCampo(label), label, tipo } as Columna];
    if (meta) await guardarFila(meta.id, { ...meta.datos, _extra: JSON.stringify(next) });
    else await crearFila({ _extra: JSON.stringify(next) }, -1);
  }

  // Guarda campos sueltos en la fila meta (orden:-1) — mismo patrón que
  // _extra/_moneda arriba. Usado por Memoria de making of (Bloque A: el
  // documento de criterios editoriales) para no tener que inventar otra
  // tabla cuando el requisito real (QA) es que el Bloque B siga siendo
  // "una fila por escena".
  async function guardarMeta(parcial: Record<string, string>) {
    if (meta) await guardarFila(meta.id, { ...meta.datos, ...parcial });
    else await crearFila(parcial, -1);
  }

  // Moneda de las columnas "money" de esta tabla — compartida por todo el
  // equipo (vive en la fila meta, misma convención que _extra).
  async function cambiarMoneda(v: string) {
    if (meta) await guardarFila(meta.id, { ...meta.datos, _moneda: v });
    else await crearFila({ _moneda: v }, -1);
  }

  // Presupuestos alternativos (23-ago-2026): el ejecutivo puede necesitar un
  // escenario paralelo del mismo proyecto — ej. el real, más una versión
  // recortada para aplicar a un premio con tope de presupuesto — sin perder
  // el trabajo del real. "principal" es implícito: cualquier fila sin
  // _presupuesto pertenece ahí, así que proyectos existentes no necesitan
  // migración. _presupuesto_activo marca cuál es "el oficial" del proyecto,
  // para que futuras integraciones con otras herramientas sepan cuál leer.
  const variantesPresupuesto = useMemo(() => {
    const raw = meta?.datos?._presupuestos;
    if (!raw) return [{ id: "principal", nombre: "Presupuesto" }];
    try {
      const arr = JSON.parse(raw);
      return Array.isArray(arr) && arr.length ? (arr as { id: string; nombre: string }[]) : [{ id: "principal", nombre: "Presupuesto" }];
    } catch {
      return [{ id: "principal", nombre: "Presupuesto" }];
    }
  }, [meta]);
  const varianteActivaPresupuesto = meta?.datos?._presupuesto_activo || "principal";
  const [variantePresupuesto, setVariantePresupuesto] = useState("principal");
  const nombreVarianteActualPresupuesto = variantesPresupuesto.find((v) => v.id === variantePresupuesto)?.nombre ?? "Presupuesto";

  async function guardarVariantesPresupuesto(nuevas: { id: string; nombre: string }[]) {
    if (meta) await guardarFila(meta.id, { ...meta.datos, _presupuestos: JSON.stringify(nuevas) });
    else await crearFila({ _presupuestos: JSON.stringify(nuevas) }, -1);
  }

  function agregarVariantePresupuesto() {
    const n = variantesPresupuesto.length + 1;
    const id = `alt-${Date.now()}`;
    guardarVariantesPresupuesto([...variantesPresupuesto, { id, nombre: `Presupuesto alternativo ${n}` }]);
    setVariantePresupuesto(id);
  }

  async function marcarVarianteActivaPresupuesto(id: string) {
    if (meta) await guardarFila(meta.id, { ...meta.datos, _presupuesto_activo: id });
    else await crearFila({ _presupuesto_activo: id }, -1);
  }

  async function eliminarVariantePresupuesto(id: string) {
    if (id === "principal") return;
    const tieneFilas = filas.some((f) => (f.datos?._presupuesto ?? "principal") === id);
    if (tieneFilas) {
      setError("Este presupuesto alternativo todavía tiene filas cargadas — hay que vaciarlo antes de poder eliminarlo.");
      return;
    }
    if (!window.confirm("¿Eliminar este presupuesto alternativo? No se puede deshacer.")) return;
    await guardarVariantesPresupuesto(variantesPresupuesto.filter((v) => v.id !== id));
    if (varianteActivaPresupuesto === id) await marcarVarianteActivaPresupuesto("principal");
    if (variantePresupuesto === id) setVariantePresupuesto("principal");
  }

  // Lista de capítulos del Presupuesto: por defecto los 12 oficiales del
  // ICIB, pero el productor puede agregar/quitar/renombrar los propios —
  // se guarda en la fila meta (mismo patrón que _moneda/_extra) para que
  // sea por proyecto, no un array fijo compartido por toda la app.
  // Independiente POR presupuesto alternativo (una versión recortada no
  // necesariamente usa los mismos capítulos que la real): "principal" sigue
  // en la clave _capitulos de siempre (compatibilidad con proyectos
  // existentes), cada alternativo tiene la suya propia.
  function capKeyPresupuesto(variante: string) {
    return variante === "principal" ? "_capitulos" : `_capitulos__${variante}`;
  }
  const capitulosPresupuesto = useMemo(() => {
    const raw = meta?.datos?.[capKeyPresupuesto(variantePresupuesto)];
    if (!raw) return CAPITULOS_PRESUPUESTO_EXPORT;
    try {
      const arr = JSON.parse(raw);
      return Array.isArray(arr) && arr.length ? (arr as string[]) : CAPITULOS_PRESUPUESTO_EXPORT;
    } catch {
      return CAPITULOS_PRESUPUESTO_EXPORT;
    }
  }, [meta, variantePresupuesto]);

  async function cambiarCapitulosPresupuesto(nuevos: string[]) {
    const key = capKeyPresupuesto(variantePresupuesto);
    if (meta) await guardarFila(meta.id, { ...meta.datos, [key]: JSON.stringify(nuevos) });
    else await crearFila({ [key]: JSON.stringify(nuevos) }, -1);
  }

  function agregarCapituloPresupuesto() {
    const nombre = window.prompt("Nombre del nuevo capítulo (ej. Marketing digital):");
    if (!nombre || !nombre.trim()) return;
    const n = capitulosPresupuesto.length + 1;
    const nuevo = `Cap. ${String(n).padStart(2, "0")}. ${nombre.trim()}`;
    cambiarCapitulosPresupuesto([...capitulosPresupuesto, nuevo]);
  }

  async function quitarCapituloPresupuesto(cap: string) {
    const tieneFilas = filas.some((f) => f.datos?.capitulo === cap && (f.datos?._presupuesto ?? "principal") === variantePresupuesto);
    if (tieneFilas) {
      setError("Este capítulo todavía tiene filas cargadas — hay que vaciarlo antes de poder quitarlo.");
      return;
    }
    if (!window.confirm(`¿Quitar "${cap}"? No se puede deshacer.`)) return;
    await cambiarCapitulosPresupuesto(capitulosPresupuesto.filter((c) => c !== cap));
  }

  async function renombrarCapituloPresupuesto(cap: string) {
    const prefijo = cap.match(/^Cap\. \d+\.\s*/)?.[0] ?? "";
    const actual = cap.slice(prefijo.length);
    const nuevoNombre = window.prompt("Nuevo nombre del capítulo:", actual);
    if (!nuevoNombre || !nuevoNombre.trim() || nuevoNombre.trim() === actual) return;
    const nuevo = `${prefijo}${nuevoNombre.trim()}`;
    await cambiarCapitulosPresupuesto(capitulosPresupuesto.map((c) => (c === cap ? nuevo : c)));
    for (const f of filas) {
      if (f.datos?.capitulo === cap && (f.datos?._presupuesto ?? "principal") === variantePresupuesto) {
        await guardarFila(f.id, { ...f.datos, capitulo: nuevo }, f);
      }
    }
  }

  async function agregarCampoExtra(label: string) {
    const f = filas[0] ?? (await asegurarSingle());
    if (!f) return;
    const actuales: Columna[] = JSON.parse(f.datos?._extra ?? "[]");
    const next = [...actuales, { key: slugCampo(label), label } as Columna];
    await guardarFila(f.id, { ...f.datos, _extra: JSON.stringify(next) }, f);
  }

  if (loading) {
    return (
      <div className="soon-box">
        <span className="hex"></span>
        <h4>{t("loadingTool", { name: herramienta.nombre.toLowerCase() })}</h4>
      </div>
    );
  }

  const extraCols: Columna[] = meta?.datos?._extra ? JSON.parse(meta.datos._extra) : [];
  const extraCampos: Columna[] = filas[0]?.datos?._extra ? JSON.parse(filas[0].datos._extra) : [];
  const esTabla = herramienta.tipo === "tabla";
  const tieneTablero = esTabla && tablaTieneVistaBespoke(herramienta.id);
  const tieneVistaTabla = !tieneTablero || TABLA_ALTERNATIVA_FORZADA_IDS.has(herramienta.id);

  return (
    <div className="hp">
      {saveState !== "idle" && (
        <div className={`hp-savebadge ${saveState}`}>
          {saveState === "saving" ? t("saving") : t("saved")}
        </div>
      )}
      {error && (
        <div className="hp-error">
          <span>⚠ {error}</span>
          <button onClick={() => setError(null)}>✕</button>
        </div>
      )}
      {/* Regla endurecida de Nico (25/11/2026): cero texto explicativo al
          abrir una herramienta, sin excepciones. El hint nunca se renderiza
          en pantalla — queda solo como documentación interna en herramientas.ts. */}

      {esTabla && herramienta.id === "ej-presupuesto-costos" && (
        // Barra propia de Presupuesto: el selector de "Presupuesto
        // alternativo" (antes su propia fila suelta, a la izquierda, con otro
        // alto/estilo) se suma acá como un botón más, en la MISMA fila que
        // Tabla/Archivos y con el mismo ancho de banda completo — pedido
        // explícito tras la captura donde quedaban descuadrados. No se porta
        // a la cabecera como el resto de herramientas: necesita ser una fila
        // propia de ancho completo, no compartir espacio comprimido con el
        // título "← Volver".
        <div className="hp-pc-toolrow">
          <ToolMenu label={nombreVarianteActualPresupuesto} icon="layout" width={260}>
            {(close) => (
              <>
                <div className="tm-section">
                  {variantesPresupuesto.map((v) => (
                    <button
                      key={v.id}
                      className={`tm-item${v.id === variantePresupuesto ? " active" : ""}`}
                      onClick={() => { setVariantePresupuesto(v.id); close(); }}
                    >
                      {v.id === variantePresupuesto && <Icon name="check" size={13} />}
                      <span>{v.nombre}</span>
                      {v.id === varianteActivaPresupuesto && <span className="hp-pc-variante-activa">Activo</span>}
                    </button>
                  ))}
                </div>
                {editable && (
                  <div className="tm-section tm-section-bordered">
                    <button className="tm-item" onClick={() => { agregarVariantePresupuesto(); close(); }}>
                      <Icon name="plus" size={13} /><span>Nuevo presupuesto alternativo</span>
                    </button>
                    {variantePresupuesto !== varianteActivaPresupuesto && (
                      <button className="tm-item" onClick={() => { marcarVarianteActivaPresupuesto(variantePresupuesto); close(); }}>
                        <span>Marcar como activo</span>
                      </button>
                    )}
                    {variantePresupuesto !== "principal" && (
                      <button className="tm-item" onClick={() => { eliminarVariantePresupuesto(variantePresupuesto); close(); }}>
                        <Icon name="trash" size={13} /><span>Eliminar este presupuesto</span>
                      </button>
                    )}
                  </div>
                )}
              </>
            )}
          </ToolMenu>
          {variantePresupuesto !== "principal" && <span className="hp-pc-variante-badge">Alternativo</span>}
          {tieneVistaTabla && (
            <button className={`hp-pc-toolrow-btn ${vista === "tabla" ? "active" : ""}`} onClick={() => setVista("tabla")}>
              <Icon name="table" size={12} /> {t("viewTable")}
            </button>
          )}
          <button className={`hp-pc-toolrow-btn ${vista === "archivos" ? "active" : ""}`} onClick={() => setVista("archivos")}>
            <Icon name="folder" size={12} /> {t("viewFiles")}
          </button>
        </div>
      )}

      {esTabla && herramienta.id !== "ej-presupuesto-costos" && (() => {
        const tabs = (
          <div className="dsubtabs hp-view-tabs">
            {tieneTablero && (
              <button className={`dsubtab ${vista === "tablero" ? "active" : ""}`} onClick={() => setVista("tablero")}>
                <Icon name="film" size={12} /> {t("viewBoard")}
              </button>
            )}
            {tieneVistaTabla && (
              <button className={`dsubtab ${vista === "tabla" ? "active" : ""}`} onClick={() => setVista("tabla")}>
                <Icon name="table" size={12} /> {t("viewTable")}
              </button>
            )}
            <button className={`dsubtab ${vista === "archivos" ? "active" : ""}`} onClick={() => setVista("archivos")}>
              <Icon name="folder" size={12} /> {t("viewFiles")}
            </button>
          </div>
        );
        // Se porta a la cabecera "← Volver / Título" (HerramientasPanel.tsx),
        // que vive fuera de este árbol — antes quedaba en su propia fila
        // debajo, dejando todo el lado derecho de la cabecera vacío. Se
        // resuelve el nodo en cada render (sin estado/efecto extra): la
        // primera vez que no exista todavía cae al fallback inline, y con
        // cualquier re-render posterior (esta herramienta ya tiene varios
        // por la carga de datos) queda portado correctamente.
        const slot = typeof document !== "undefined" ? document.getElementById("hp-open-head-tabs") : null;
        return slot ? createPortal(tabs, slot) : tabs;
      })()}

      {esTabla && vista === "tablero" && (
        <>
      {herramienta.tipo === "tabla" && herramienta.id === "foto-marcas-foco" && (
        <VistaConEjemplos ejemplos={EJ_FOCO} filas={filas} editable={editable} onCrear={crearFila}>{(fs, ed) => (
        <FocoCueSheet
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={fs}
          editable={ed}
          onCrear={() => crearFila({})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
        )}</VistaConEjemplos>
      )}

      {herramienta.tipo === "tabla" && PLANO_BOARD_IDS.has(herramienta.id) && (
        <VistaConEjemplos ejemplos={EJ_PLANO} filas={filas} editable={editable} onCrear={crearFila}>{(fs, ed) => (
        <PlanoBoard
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={fs}
          editable={ed}
          departamento={departamento}
          herramientaId={herramienta.id}
          onCrear={() => crearFila({})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
        )}</VistaConEjemplos>
      )}

      {herramienta.tipo === "tabla" && PENDIENTES_BOARD_IDS.has(herramienta.id) && (
        <VistaConEjemplos ejemplos={EJ_PENDIENTES} filas={filas} editable={editable} onCrear={crearFila}>{(fs, ed) => (
        <PendientesBoard
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={fs}
          editable={ed}
          departamento={departamento}
          herramientaId={herramienta.id}
          onCrear={() => crearFila({})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
        )}</VistaConEjemplos>
      )}

      {herramienta.tipo === "tabla" && AVISOS_CITACION_BOARD_IDS.has(herramienta.id) && (
        <VistaConEjemplos ejemplos={EJ_AVISOS_CITACION} filas={filas} editable={editable} onCrear={crearFila}>{(fs, ed) => (
        <AvisoCitacionBoard
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={fs}
          editable={ed}
          onCrear={() => crearFila({})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
        )}</VistaConEjemplos>
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "luz-generador" && (
        <VistaConEjemplos ejemplos={EJ_GENERADOR} filas={filas} editable={editable} onCrear={crearFila}>{(fs, ed) => (
        <ControlGenerador
          filas={fs}
          editable={ed}
          onCrear={() => crearFila({})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
        )}</VistaConEjemplos>
      )}

      {herramienta.tipo === "tabla" && CONTINUIDAD_PERSONAJE_IDS.has(herramienta.id) && (
        <VistaConEjemplos ejemplos={EJ_CONTINUIDAD_G} filas={filas} editable={editable} onCrear={crearFila}>{(fs, ed) => (
        <ContinuidadPersonaje
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={fs}
          editable={ed}
          departamento={departamento}
          herramientaId={herramienta.id}
          onCrear={() => crearFila({})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
        )}</VistaConEjemplos>
      )}

      {herramienta.tipo === "tabla" && AGENDA_DIA_IDS.has(herramienta.id) && (
        <AgendaDia
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={filas}
          editable={herramienta.id === "gen-agenda-confirmaciones" ? false : editable}
          departamento={departamento}
          herramientaId={herramienta.id}
          ejemplos={EJEMPLOS_POR_ID[herramienta.id]}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
      )}

      {herramienta.tipo === "tabla" && FICHA_EQUIPO_IDS.has(herramienta.id) && (
        <FichaEquipo
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={filas}
          editable={editable}
          departamento={departamento}
          herramientaId={herramienta.id}
          ejemplos={EJEMPLOS_POR_ID[herramienta.id]}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "maq-efectos-especiales-maq" && (
        <VistaConEjemplos ejemplos={EJ_FX} filas={filas} editable={editable} onCrear={crearFila}>{(fs, ed) => (
        <FxAntesDespues
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={fs}
          editable={ed}
          departamento={departamento}
          herramientaId={herramienta.id}
          onCrear={() => crearFila({})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
        )}</VistaConEjemplos>
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "arte-timeline-decorados" && (
        <VistaConEjemplos ejemplos={EJ_TIMELINE_DEC} filas={filas} editable={editable} onCrear={crearFila}>{(fs, ed) => (
        <TimelineDecorados
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={fs}
          editable={ed}
          onCrear={() => crearFila({})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
        )}</VistaConEjemplos>
      )}

      {herramienta.tipo === "tabla" && PRESUPUESTO_BOARD_IDS.has(herramienta.id) && (
        <VistaConEjemplos ejemplos={EJ_PRESUP} filas={filas} editable={editable} onCrear={crearFila}>{(fs, ed) => (
        <PresupuestoBoard
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={fs}
          editable={ed}
          departamento={departamento}
          herramientaId={herramienta.id}
          onCrear={() => crearFila({})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
        )}</VistaConEjemplos>
      )}

      {herramienta.tipo === "tabla" && CASHFLOW_IDS.has(herramienta.id) && (
        <VistaConEjemplos ejemplos={EJ_CASHFLOW} filas={filas} editable={editable} onCrear={crearFila}>{(fs, ed) => (
        <CashflowChart
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={fs}
          editable={ed}
          herramientaId={herramienta.id}
          onCrear={() => crearFila({})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
        )}</VistaConEjemplos>
      )}

      {herramienta.tipo === "tabla" && FINANCIACION_PIPELINE_IDS.has(herramienta.id) && (
        <VistaConEjemplos ejemplos={EJ_PIPELINE} filas={filas} editable={editable} onCrear={crearFila}>{(fs, ed) => (
        <FinanciacionPipeline
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={fs}
          editable={ed}
          departamento={departamento}
          herramientaId={herramienta.id}
          onCrear={() => crearFila({})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
        )}</VistaConEjemplos>
      )}

      {herramienta.tipo === "tabla" && ENTIDAD_TABS_IDS.has(herramienta.id) && (
        <VistaConEjemplos ejemplos={EJEMPLOS_POR_ID[herramienta.id] ?? []} filas={filas} editable={editable} onCrear={crearFila}>{(fs, ed) => (
        <EntidadTabsBoard
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={fs}
          editable={ed}
          departamento={departamento}
          herramientaId={herramienta.id}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
        )}</VistaConEjemplos>
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "rrhh-plan-bienestar" && (
        <RrhhEmpleadosAgrupados filas={filas.length > 0 ? filas : ghostFilas(EJEMPLOS_POR_ID[herramienta.id] ?? [])} />
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "ej-pagos-nominas" && (
        <VistaConEjemplos ejemplos={EJEMPLOS_POR_ID[herramienta.id] ?? []} filas={filas} editable={editable} onCrear={crearFila}>{(fs, ed) => (
        <PagosNominasBoard
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={fs}
          editable={ed}
          departamento={departamento}
          herramientaId={herramienta.id}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
        )}</VistaConEjemplos>
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "ej-gestion-documental" && (
        <VistaConEjemplos ejemplos={EJEMPLOS_POR_ID[herramienta.id] ?? []} filas={filas} editable={editable} onCrear={crearFila}>{(fs, ed) => (
        <GestionDocumentalBoard
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={fs}
          editable={ed}
          departamento={departamento}
          herramientaId={herramienta.id}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
        )}</VistaConEjemplos>
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "dir-actas" && (
        <VistaConEjemplos ejemplos={EJEMPLOS_POR_ID[herramienta.id] ?? []} filas={filas} editable={editable} onCrear={crearFila}>{(fs, ed) => (
        <ActasReunionBoard
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={fs}
          editable={ed}
          departamento={departamento}
          herramientaId={herramienta.id}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
        )}</VistaConEjemplos>
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "mo-memoria" && (
        <MoMemoriaBoard
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={filas}
          editable={editable}
          ejemplos={EJEMPLOS_POR_ID[herramienta.id]}
          meta={meta?.datos ?? null}
          onGuardarMeta={guardarMeta}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
      )}

      {herramienta.tipo === "tabla" && DOC_STATUS_IDS.has(herramienta.id) && (
        <DocStatusBoard
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={filas}
          editable={editable}
          departamento={departamento}
          herramientaId={herramienta.id}
          ejemplos={EJEMPLOS_POR_ID[herramienta.id]}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "rrhh-memoria" && (
        <MemoriaRrhhTimeline
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={filas}
          editable={editable}
          ejemplos={EJEMPLOS_POR_ID[herramienta.id]}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "ej-modelo-financiero" && (
        <VistaConEjemplos ejemplos={EJ_MODELO} filas={filas} editable={editable} onCrear={crearFila}>{(fs, ed) => (
        <ModeloFinanciero
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={fs}
          editable={ed}
          departamento={departamento}
          onCrear={() => crearFila({})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
        )}</VistaConEjemplos>
      )}

      {herramienta.id === "prod-stripboard" && (
        <VistaConEjemplos ejemplos={EJ_STRIPBOARD} filas={filas} editable={editable} onCrear={crearFila}>{(fs, ed) => (
        <StripboardTool
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={fs}
          editable={ed}
          departamento={departamento}
          herramientaId={herramienta.id}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
        )}</VistaConEjemplos>
      )}

      {herramienta.id === "prod-transporte" && (
        <VistaConEjemplos ejemplos={EJ_TRANSPORTE} filas={filas} editable={editable} onCrear={crearFila}>{(fs, ed) => (
        <TransporteBoard
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={fs}
          editable={ed}
          departamento={departamento}
          herramientaId={herramienta.id}
          onCrear={() => crearFila({})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
        )}</VistaConEjemplos>
      )}

      {herramienta.id === "prod-parte-diario" && (
        <VistaConEjemplos ejemplos={EJ_PARTE_DIARIO} filas={filas} editable={editable} onCrear={crearFila}>{(fs, ed) => (
        <ParteDiarioBoard
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={fs}
          editable={ed}
          onCrear={() => crearFila({})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
        )}</VistaConEjemplos>
      )}

      {CATERING_IDS.has(herramienta.id) && (
        <VistaConEjemplos ejemplos={EJ_CATERING_GENERAL} filas={filas} editable={editable} onCrear={crearFila}>{(fs, ed) => (
        <CateringBoard
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={fs}
          editable={ed}
          onCrear={() => crearFila({})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
        )}</VistaConEjemplos>
      )}

      {herramienta.id === "prod-plan-semana" && (
        <VistaConEjemplos ejemplos={EJ_PLAN_SEMANA} filas={filas} editable={editable} onCrear={crearFila}>{(fs, ed) => (
        <PlanSemanaBoard
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={fs}
          editable={ed}
          onCrear={() => crearFila({})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
        )}</VistaConEjemplos>
      )}

      {herramienta.id === "prod-plan-locaciones-jornada" && (
        <VistaConEjemplos ejemplos={EJ_PLAN_LOCACIONES_JORNADA} filas={filas} editable={editable} onCrear={crearFila}>{(fs, ed) => (
        <PlanSemanaBoard
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={fs}
          editable={ed}
          onCrear={() => crearFila({})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
        )}</VistaConEjemplos>
      )}

      {herramienta.tipo === "tabla" && DESGLOSE_DIR_IDS.has(herramienta.id) && (
        <DesgloseDir
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={filas}
          editable={editable}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "dir-partes-script" && (
        <PartesScript
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={filas}
          editable={editable}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "dir-script-log" && (
        <ScriptLog
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={filas}
          editable={editable}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "dir-cambios-guion" && (
        <CambiosGuion
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={filas}
          editable={editable}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
      )}

      {herramienta.tipo === "tabla" && PLAN_FIGURACION_IDS.has(herramienta.id) && (
        <PlanFiguracion
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={filas}
          editable={editable}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "guion-sinopsis-escaleta" && (
        <EscaletaCorkboard
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={filas}
          editable={editable}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "guion-historial" && (
        <HistorialVersiones
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={filas}
          editable={editable}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "guion-desglose-escenas" && (
        <DesgloseEscenasBoard
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={filas}
          editable={editable}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "guion-notas-reescritura" && (
        <VistaConEjemplos ejemplos={EJ_PLAN_REESCRITURA} filas={filas} editable={editable} onCrear={crearFila}>{(fs, ed) => (
        <PlanReescrituraBoard
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={fs}
          editable={ed}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
        )}</VistaConEjemplos>
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "guion-informe-doctor" && (
        <VistaConEjemplos ejemplos={EJ_INFORMES} filas={filas} editable={editable} onCrear={crearFila}>{(fs, ed) => (
        <InformesAnalisisBoard
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={fs}
          editable={ed}
          departamento={departamento}
          herramientaId={herramienta.id}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
        )}</VistaConEjemplos>
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "guion-tratamiento-traducido" && (
        <VistaConEjemplos ejemplos={EJ_TRATAMIENTO} filas={filas} editable={editable} onCrear={crearFila}>{(fs, ed) => (
        <TratamientoTraducidoBoard
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={fs}
          editable={ed}
          herramientaNombre={herramienta.nombre}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
        )}</VistaConEjemplos>
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "guion-traduccion" && (
        <VistaConEjemplos ejemplos={EJ_TRADUCCION} filas={filas} editable={editable} onCrear={crearFila}>{(fs, ed) => (
        <TraduccionSubtituladoBoard
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={fs}
          editable={ed}
          herramientaNombre={herramienta.nombre}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
        )}</VistaConEjemplos>
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "guion-banco-investigacion" && (
        <VistaConEjemplos ejemplos={EJ_BANCO_INV} filas={filas} editable={editable} onCrear={crearFila}>{(fs, ed) => (
        <BancoInvestigacionBoard
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={fs}
          editable={ed}
          departamento={departamento}
          herramientaId={herramienta.id}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
        )}</VistaConEjemplos>
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "guion-comentarios" && (
        <ComentariosGuion
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={filas}
          editable={editable}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "cast-candidatos" && (
        <CastingWall
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={filas}
          editable={editable}
          departamento={departamento}
          herramientaId={herramienta.id}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "cast-breakdown-actores" && (
        <BreakdownActores
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={filas}
          editable={editable}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "cast-tabla-disponibilidad" && (
        <DisponibilidadMatriz
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={filas}
          editable={editable}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
      )}

      {herramienta.tipo === "tabla" && CAST_EVAL_IDS.has(herramienta.id) && (
        <EvaluacionCasting
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={filas}
          editable={editable}
          departamento={departamento}
          herramientaId={herramienta.id}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "rep-notas-escenas-detalle" && (
        <ActorScenes
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={filas}
          editable={editable}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "rep-notas-escenas" && (
        <MarcasContinuidad
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={filas}
          editable={editable}
          departamento={departamento}
          herramientaId={herramienta.id}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "rep-vest-maq" && (
        <VestMaqReparto
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={filas}
          editable={editable}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "rep-pronunciacion" && (
        <GuiaPronunciacion
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={filas}
          editable={editable}
          departamento={departamento}
          herramientaId={herramienta.id}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
      )}

      {herramienta.tipo === "tabla" && SON_MIC_IDS.has(herramienta.id) && (
        <MicMapa
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={filas}
          editable={editable}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "post-checklist-mezcla" && (
        <ChecklistMezclaBoard
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={filas}
          editable={editable}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "prod-tareas-admin" && (
        <VistaConEjemplos ejemplos={EJ_TAREAS_ADMIN} filas={filas} editable={editable} onCrear={crearFila}>{(fs, ed) => (
        <TareasAdminBoard
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={fs}
          editable={ed}
          departamento={departamento}
          herramientaId={herramienta.id}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
        )}</VistaConEjemplos>
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "rep-instrucciones-figuracion" && (
        <InstruccionesFiguracionBoard
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={filas}
          editable={editable}
          departamento={departamento}
          herramientaId={herramienta.id}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "gen-checklist-wrap" && (
        <WrapBoard
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={filas}
          editable={editable}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "foto-dit-backup" && (
        <DitBackupBoard
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={filas}
          editable={editable}
          departamento={departamento}
          herramientaId={herramienta.id}
          onCrear={() => crearFila({})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "son-plan-directo" && (
        <PlanDirecto
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={filas}
          editable={editable}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "son-control-baterias" && (
        <BateriasControl
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={filas}
          editable={editable}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "son-playlist-musica-temp" && (
        <PlaylistMusica
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={filas}
          editable={editable}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "post-versiones-corte" && (
        <VersionesCorte
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={filas}
          editable={editable}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "post-guia-color" && (
        <GuiaColorLook
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={filas}
          editable={editable}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "rrhh-descansos" && (
        <DescansoLegal
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={filas}
          editable={editable}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "sost-indicadores" && (
        <IndicadoresImpacto
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={filas}
          editable={editable}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "mkt-plan" && (
        <CampanasMarketing
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={filas}
          editable={editable}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "dif-medios" && (
        <PrensaMedios
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={filas}
          editable={editable}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "dist-festivales" && (
        <Festivales
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={filas}
          editable={editable}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
      )}

      {herramienta.tipo === "tabla" && herramienta.id === "mo-cal-publicaciones" && (
        <CalendarioPublicaciones
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={filas}
          editable={editable}
          departamento={departamento}
          herramientaId={herramienta.id}
          onCrear={(datos) => crearFila(datos ?? {})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
        />
      )}
        </>
      )}

      {esTabla && vista === "tabla" && herramienta.id === "ej-presupuesto-costos" && (
        <PresupuestoTablaTabs
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={filas.filter((f) => (f.datos?._presupuesto ?? "principal") === variantePresupuesto)}
          editable={editable}
          fullName={fullName}
          departamento={departamento}
          herramientaId={herramienta.id}
          herramientaNombre={herramienta.nombre}
          onCrearConDatos={async (datos) => !!(await crearFila({ ...datos, _presupuesto: variantePresupuesto }))}
          onDuplicar={(f) => {
            const datos = { ...f.datos };
            delete datos._pulso_evt_presentacion;
            delete datos._pulso_evt_resolucion;
            crearFila(datos);
          }}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
          onAgregarColumna={agregarColumnaExtra}
          onImportarCSV={async (rows) => {
            for (const datos of rows) await crearFila({ ...datos, _presupuesto: variantePresupuesto });
          }}
          moneda={meta?.datos?._moneda}
          onCambiarMoneda={cambiarMoneda}
          capitulos={capitulosPresupuesto}
          onAgregarCapitulo={agregarCapituloPresupuesto}
          onQuitarCapitulo={quitarCapituloPresupuesto}
          onRenombrarCapitulo={renombrarCapituloPresupuesto}
          variantes={variantesPresupuesto}
          varianteActual={variantePresupuesto}
        />
      )}

      {esTabla && vista === "tabla" && herramienta.id !== "ej-presupuesto-costos" && (
        <TablaTool
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={filas}
          editable={editable}
          fullName={fullName}
          departamento={departamento}
          herramientaId={herramienta.id}
          herramientaNombre={herramienta.nombre}
          onCrear={() => crearFila({})}
          onDuplicar={(f) => {
            // Nunca heredar el vínculo con un hito de Pulso: si no se limpia,
            // la fila duplicada y la original pelean por el mismo evento.
            const datos = { ...f.datos };
            delete datos._pulso_evt_presentacion;
            delete datos._pulso_evt_resolucion;
            crearFila(datos);
          }}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
          onAgregarColumna={agregarColumnaExtra}
          onImportarCSV={async (rows) => {
            for (const datos of rows) await crearFila(datos);
          }}
          moneda={meta?.datos?._moneda}
          onCambiarMoneda={cambiarMoneda}
          agruparPor={herramienta.agruparPor}
        />
      )}

      {esTabla && vista === "archivos" && (
        <CarpetaArchivos departamento={departamento} herramientaId={herramienta.id} editable={editable} />
      )}

      {herramienta.tipo === "galeria" && (
        <GaleriaTool
          columnas={[...(herramienta.columnas ?? []), ...extraCols]}
          filas={filas}
          editable={editable}
          fullName={fullName}
          departamento={departamento}
          herramientaId={herramienta.id}
          onCrear={() => crearFila({})}
          onGuardar={guardarFila}
          onBorrar={borrarFila}
          onVisionar={visionar}
          onAgregarColumna={agregarColumnaExtra}
        />
      )}

      {herramienta.tipo === "ficha" && herramienta.id === "ej-kpis" && (
        <KpiDashboard
          campos={[...(herramienta.campos ?? []), ...extraCampos]}
          fila={filas[0]}
          editable={editable}
          asegurar={asegurarSingle}
          onGuardar={guardarFila}
        />
      )}

      {herramienta.tipo === "ficha" && herramienta.id !== "ej-kpis" && (
        <FichaTool
          campos={[...(herramienta.campos ?? []), ...extraCampos]}
          fila={filas[0]}
          editable={editable}
          fullName={fullName}
          departamento={departamento}
          herramientaId={herramienta.id}
          herramientaNombre={herramienta.nombre}
          asegurar={asegurarSingle}
          onGuardar={guardarFila}
          onVisionar={visionar}
          onAgregarCampo={agregarCampoExtra}
        />
      )}

      {herramienta.tipo === "nota" && (
        <NotaTool
          fila={filas[0]}
          editable={editable}
          fullName={fullName}
          asegurar={asegurarSingle}
          onGuardar={guardarFila}
          onVisionar={visionar}
          estiloDoc={herramienta.estiloDoc}
        />
      )}

      {herramienta.tipo === "checklist" && (
        <ChecklistTool
          fila={filas[0]}
          editable={editable}
          fullName={fullName}
          asegurar={asegurarSingle}
          onGuardar={guardarFila}
          onVisionar={visionar}
          itemsPrecargados={herramienta.itemsPrecargados}
        />
      )}

      {esSingle && filas[0] && (
        <div className="hp-thread-section">
          <Firma fila={filas[0]} />
        </div>
      )}

      {editable && historial.length > 0 && (
        <div className="hp-historial">
          <span className="hp-historial-label">{t("recentChanges")}</span>
          <ul>
            {historial.map((h) => (
              <li key={h.id}>
                <span>{describirHistorial(h)}</span>
                <button className="btn" onClick={() => deshacer(h)}>{t("undo")}</button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

// ---- Archivo (subida a Supabase Storage, bucket "documentos") ----
function ImgPreview({ path }: { path: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let activo = true;
    createClient().storage.from("documentos").createSignedUrl(path, 3600).then(({ data, error }) => {
      if (!activo) return;
      if (error) console.error("createSignedUrl falló:", path, error);
      setUrl(data?.signedUrl ?? null);
    });
    return () => { activo = false; };
  }, [path]);
  if (!url) return null;
  return <img src={url} alt="" className="hp-archivo-img-thumb" />;
}

function ArchivoCell({
  path,
  editable,
  departamento,
  herramientaId,
  filaId,
  colKey,
  onSave,
}: {
  path: string;
  editable: boolean;
  departamento: string;
  herramientaId: string;
  filaId: string;
  colKey: string;
  onSave: (v: string) => void;
}) {
  const t = useTranslations("hp");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const esEnlace = /^https?:\/\//i.test(path);
  const [modo, setModo] = useState<"archivo" | "enlace">(esEnlace ? "enlace" : "archivo");
  const fileName = !esEnlace && path ? path.split("/").pop()?.replace(/^\d+-/, "") ?? path : "";
  // El seg "Subir archivo/Pegar enlace" + el botón de subida quedaban
  // SIEMPRE visibles en toda celda editable, aunque nadie la esté tocando —
  // eso solo (77px) empujaba el alto de la fila entera muy por encima del
  // resto de las celdas (36px), en cualquier tabla con columna de archivo,
  // no solo acá. Ahora arranca colapsado detrás de un botón chico y se
  // abre/cierra bajo demanda, igual que "agregar columna" en el toolbar.
  const [abierto, setAbierto] = useState(false);

  async function subir(file: File) {
    const projectId = localStorage.getItem("cinepack-proyecto-id");
    if (!projectId) return;
    setBusy(true);
    setErr(null);
    const supabase = createClient();
    const p = `${projectId}/${safeKey(departamento)}/herramientas/${safeKey(herramientaId)}/${filaId}/${safeKey(colKey)}/${Date.now()}-${safeKey(file.name)}`;
    const { error } = await supabase.storage.from("documentos").upload(p, file);
    setBusy(false);
    if (error) {
      setErr(t("uploadError", { msg: error.message }));
      return;
    }
    setAbierto(false);
    onSave(p);
  }

  async function ver() {
    if (esEnlace) {
      window.open(path, "_blank", "noopener,noreferrer");
      return;
    }
    const supabase = createClient();
    const { data } = await supabase.storage.from("documentos").createSignedUrl(path, 60);
    if (data) window.open(data.signedUrl, "_blank", "noopener,noreferrer");
  }

  const isImage = !esEnlace && /\.(jpg|jpeg|png|gif|webp|avif)$/i.test(fileName);

  return (
    <div className="hp-archivo">
      {path ? (
        <div className="hp-archivo-preview-wrap">
          {isImage && <ImgPreview path={path} />}
          <button className="hp-archivo-link" onClick={ver} title={esEnlace ? path : fileName}>
            {esEnlace ? <>🔗 {t("openLink")}</> : <>📎 {fileName}</>}
          </button>
        </div>
      ) : (
        <span className="hp-archivo-empty">—</span>
      )}
      {editable && !abierto && (
        <button type="button" className="hp-archivo-toggle" onClick={() => setAbierto(true)}>
          {path ? t("change") : t("upload")}
        </button>
      )}
      {editable && abierto && (
        <div className="hp-archivo-edit">
          <div className="cp-seg cp-seg-chip">
            <button type="button" className={`cp-seg-cell${modo === "archivo" ? " cp-seg-on" : ""}`} onClick={() => setModo("archivo")}>{t("uploadFile")}</button>
            <button type="button" className={`cp-seg-cell${modo === "enlace" ? " cp-seg-on" : ""}`} onClick={() => setModo("enlace")}>{t("pasteLink")}</button>
            <button type="button" className="hp-archivo-close" onClick={() => setAbierto(false)} title={t("cancel")}>✕</button>
          </div>
          {modo === "archivo" ? (
            <label className="hp-archivo-up">
              {busy ? "…" : !esEnlace && path ? t("change") : t("upload")}
              <input
                type="file"
                style={{ display: "none" }}
                disabled={busy}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) subir(f);
                  e.target.value = "";
                }}
              />
            </label>
          ) : (
            <input
              className="hp-cell-input hp-archivo-link-input"
              type="text"
              placeholder="https://…"
              defaultValue={esEnlace ? path : ""}
              onBlur={(e) => {
                const v = e.target.value.trim();
                if (v) { onSave(v); setAbierto(false); }
              }}
            />
          )}
        </div>
      )}
      {err && <span className="hp-archivo-err">{err}</span>}
    </div>
  );
}

// ---- Link externo ----
function LinkCell({
  valor,
  editable,
  onSave,
}: {
  valor: string;
  editable: boolean;
  onSave: (v: string) => void;
}) {
  if (!editable) {
    return valor ? (
      <a className="hp-link-ext" href={valor} target="_blank" rel="noopener noreferrer">Abrir ↗</a>
    ) : (
      <span className="hp-archivo-empty">—</span>
    );
  }
  return (
    <div className="hp-link-edit">
      <input
        className="hp-cell-input"
        type="text"
        placeholder="https://…"
        defaultValue={valor}
        onBlur={(e) => onSave(e.target.value)}
      />
      {valor && (
        <a className="hp-link-ext" href={valor} target="_blank" rel="noopener noreferrer">↗</a>
      )}
    </div>
  );
}

// ---- Celda editable ----
// Celda "money" con soporte de fórmulas ("=E2*3", "=SUM(E2:E5)") — Presupuesto,
// ver TablaTool.permitirFormulas. Mientras está enfocada muestra el texto crudo
// de la fórmula (para poder seguir editándola, como en Excel); al perder foco
// muestra el resultado calculado. Componente aparte (no una rama más de la
// celda money genérica) porque necesita su propio estado de foco.
function CeldaMoneyConFormula({
  valor,
  editable,
  onChange,
  onCommit,
  moneda,
  evaluar,
  onFocusCelda,
}: {
  valor: string;
  editable: boolean;
  onChange: (v: string) => void;
  onCommit: () => void;
  moneda?: string;
  evaluar: () => number | null;
  onFocusCelda?: () => void;
}) {
  const [enfocado, setEnfocado] = useState(false);
  const esFormula = valor.trim().startsWith("=");
  const mostrado = !enfocado && esFormula
    ? (() => { const v = evaluar(); return v === null ? "¡ERROR!" : String(Math.round(v * 100) / 100); })()
    : valor;
  return (
    <div className="hp-money-wrap">
      <input
        className={`hp-cell-input hp-cell-money${esFormula ? " hp-cell-formula" : ""}`}
        type="text"
        inputMode="text"
        value={mostrado}
        readOnly={!editable}
        onFocus={() => { setEnfocado(true); onFocusCelda?.(); }}
        onChange={(e) => {
          const v = e.target.value;
          // "=" habilita modo fórmula: se deja pasar cualquier carácter (letras
          // de columna, dos puntos de rango, paréntesis). Si no empieza con
          // "=", sigue siendo un monto — mismo filtro numérico de siempre.
          onChange(v.trim().startsWith("=") ? v : v.replace(/[^0-9.,]/g, ""));
        }}
        onBlur={() => { setEnfocado(false); onCommit(); }}
      />
      {simboloMoneda(moneda) && <span className="hp-money-suffix">{simboloMoneda(moneda)}</span>}
    </div>
  );
}

function Celda({
  col,
  valor,
  editable,
  onChange,
  onCommit,
  onSave,
  departamento,
  herramientaId,
  filaId,
  moneda,
  evaluarFormula,
  onFocusCelda,
}: {
  col: Columna;
  valor: string;
  editable: boolean;
  onChange: (v: string) => void;
  onCommit: () => void;
  onSave?: (v: string) => void;
  departamento?: string;
  herramientaId?: string;
  filaId?: string;
  moneda?: string;
  // Presente solo si esta celda puntual admite fórmulas ("=E2*3", "=SUM(E2:E5)")
  // — evalúa la fórmula guardada en `valor` contra el resto de la tabla. Ver
  // `pcEvalFormula`/`TablaTool.permitirFormulas`.
  evaluarFormula?: () => number | null;
  onFocusCelda?: () => void;
}) {
  if (col.soloLectura) {
    return <span className="hp-cell-readonly">{valor || "—"}</span>;
  }
  if (col.tipo === "archivo") {
    return (
      <ArchivoCell
        path={valor}
        editable={editable}
        departamento={departamento ?? ""}
        herramientaId={herramientaId ?? ""}
        filaId={filaId ?? ""}
        colKey={col.key}
        onSave={onSave ?? (() => {})}
      />
    );
  }
  if (col.tipo === "link") {
    return <LinkCell valor={valor} editable={editable} onSave={onSave ?? (() => {})} />;
  }
  if (col.tipo === "estado") {
    // `sinAcento`: columnas donde el color por valor ("tono") no comunica
    // nada real — ej. Departamento/Etapa/Tipo de gasto de Presupuesto, cuyos
    // valores no matchean ningún patrón de ok/warn/bad y quedaban con un
    // celeste "info" que Nicolás describió como "advierte algo que no se
    // entiende bien". Se fuerza "neutral" (sin fondo de color) en vez de
    // dejar que `estadoTono` decida.
    const tono = col.sinAcento ? "neutral" : estadoTono(valor);
    if (!editable) {
      return <span className={`hp-cell-select-ro tono-${tono}`}>{valor || "—"}</span>;
    }
    // Mismo problema que tenía la celda `fecha` (ver comentario más abajo):
    // `onChange(v)` hace `setDraft` async y `onCommit` leía `draft` del
    // closure del render actual, que todavía no lo había absorbido. Con una
    // sola columna `estado` por fila rara vez se notaba, pero con DOS+
    // columnas `estado` editadas rápido en la misma fila, el primer cambio
    // se perdía tras reload. Usamos `onSave` (mismo camino que
    // ArchivoCell/LinkCell/fecha) para grabar con el valor nuevo pasado
    // directo, sin depender de `draft`.
    return (
      <div className={`hp-cell-cpselect tono-${tono}`}>
        <CpSelect
          value={valor}
          options={col.opciones ?? []}
          placeholder="—"
          permitirLibre={col.libre}
          onChange={(v) => { if (onSave) onSave(v); else { onChange(v); onCommit(); } }}
        />
      </div>
    );
  }
  if (!col.tipo || col.tipo === "largo" || col.tipo === "texto") {
    return <RichCell valor={valor} editable={editable} onChange={onChange} onCommit={onCommit} />;
  }
  if (col.tipo === "money") {
    if (evaluarFormula) {
      return (
        <CeldaMoneyConFormula
          valor={valor}
          editable={editable}
          onChange={onChange}
          onCommit={onCommit}
          moneda={moneda}
          evaluar={evaluarFormula}
          onFocusCelda={onFocusCelda}
        />
      );
    }
    return (
      <div className="hp-money-wrap">
        <input
          className="hp-cell-input hp-cell-money"
          type="text"
          inputMode="decimal"
          value={valor}
          readOnly={!editable}
          onChange={(e) => {
            const limpio = e.target.value.replace(/[^0-9.,]/g, "");
            onChange(limpio);
          }}
          onBlur={onCommit}
        />
        {simboloMoneda(moneda) && <span className="hp-money-suffix">{simboloMoneda(moneda)}</span>}
      </div>
    );
  }
  if (col.tipo === "fecha") {
    // Input nativo `<input type="date">`: a diferencia de los demás tipos,
    // NO lo dejamos controlado por `value`/`onChange`+`onCommit` (ese combo
    // depende de que `draft` ya haya absorbido el `onChange` antes de que
    // corra `onCommit`, algo que no está garantizado cuando el navegador
    // dispara "change" y "blur" del picker nativo muy pegados entre sí — la
    // fila quedaba sin guardar aunque el input mostrara la fecha elegida).
    // En vez de eso: no-controlado (`defaultValue`, remonta con `key` si el
    // valor cambia por fuera, ej. deshacer/duplicar fila) y graba leyendo
    // `e.target.value` directo del DOM en el blur, vía `onSave` — el mismo
    // camino ya usado por ArchivoCell/LinkCell, que no depende de `draft`.
    return (
      <input
        key={valor}
        className="hp-cell-input"
        type="date"
        defaultValue={valor}
        readOnly={!editable}
        onBlur={(e) => {
          if (onSave) onSave(e.target.value);
          else { onChange(e.target.value); onCommit(); }
        }}
      />
    );
  }
  return (
    <input
      className="hp-cell-input"
      type={col.tipo === "num" ? "number" : "text"}
      value={valor}
      readOnly={!editable}
      onChange={(e) => onChange(e.target.value)}
      onBlur={onCommit}
    />
  );
}

// Celda/campo de texto con rich text (HTML). El formato se aplica desde la
// RichToolbar (execCommand sobre el elemento enfocado). No reescribe su
// innerHTML mientras está enfocado, para no romper el cursor al teclear.
function RichCell({
  valor,
  editable,
  onChange,
  onCommit,
  className = "hp-cell-area hp-cell-rich",
}: {
  valor: string;
  editable: boolean;
  onChange?: (v: string) => void;
  onCommit: (html: string) => void;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const focused = useRef(false);

  useEffect(() => {
    if (ref.current && !focused.current && ref.current.innerHTML !== (valor ?? "")) {
      ref.current.innerHTML = valor ?? "";
    }
  }, [valor]);

  return (
    <div
      ref={ref}
      className={`${className} ${!editable ? "readonly" : ""}`}
      contentEditable={editable}
      suppressContentEditableWarning
      data-rich-cell="1"
      onFocus={() => { focused.current = true; }}
      onInput={(e) => onChange?.(e.currentTarget.innerHTML)}
      onBlur={(e) => { focused.current = false; onCommit(e.currentTarget.innerHTML); }}
    />
  );
}

// Barra de formato reutilizable (mismo patrón compacto que la de Nota: B/I/U
// + color y formato en popovers). Actúa sobre el contentEditable con foco;
// todo con preventDefault para no perder la selección de la celda.
function RichToolbar({ className = "", inline = false }: { className?: string; inline?: boolean }) {
  const t = useTranslations("hp");
  const cmd = (c: string, v?: string) => document.execCommand(c, false, v);
  const barRef = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<null | "color" | "format">(null);
  // Solo hace falta en modo `inline`: ahí este toolbar vive dentro de
  // .hp-tabla-toolbar, que tiene overflow-x:auto (y por espec de CSS eso
  // fuerza overflow-y a un valor no-visible también) — un popover `absolute`
  // ahí quedaba recortado. Igual que en ToolMenu.tsx: se porta a fixed,
  // dentro del .cp-dash más cercano para seguir heredando el tema.
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const [portalEl, setPortalEl] = useState<Element | null>(null);

  function openMenu(e: React.MouseEvent<HTMLButtonElement>, name: "color" | "format") {
    e.preventDefault();
    if (menu === name) { setMenu(null); return; }
    if (inline) {
      const r = e.currentTarget.getBoundingClientRect();
      setPos({ top: r.bottom + 5, left: r.left });
      setPortalEl(e.currentTarget.closest(".cp-dash") ?? document.body);
    }
    setMenu(name);
  }

  useEffect(() => {
    if (!menu) return;
    function onDown(e: MouseEvent) {
      const t = e.target as Node;
      if (barRef.current?.contains(t)) return;
      if (inline && (e.target as HTMLElement).closest?.(".hp-tb-menu")) return;
      setMenu(null);
    }
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [menu, inline]);

  const colorMenu = (
    <div className="hp-tb-menu hp-tb-swatches" style={inline && pos ? { position: "fixed", top: pos.top, left: pos.left } : undefined}>
      {CELL_TEXT_COLORS.map((c) => (
        <button key={c} type="button" title={c} style={{ background: c }}
          onMouseDown={(e) => { e.preventDefault(); cmd("foreColor", c); setMenu(null); }} />
      ))}
    </div>
  );
  const formatMenu = (
    <div className="hp-tb-menu hp-tb-sizes" style={inline && pos ? { position: "fixed", top: pos.top, left: pos.left } : undefined}>
      <span className="tm-section-title">{t("textSize")}</span>
      {([["2", t("sizeSmall")], ["3", t("sizeNormal")], ["4", t("sizeLarge")], ["5", t("sizeXLarge")]] as const).map(([size, label]) => (
        <button key={size} type="button" onMouseDown={(e) => { e.preventDefault(); cmd("fontSize", size); setMenu(null); }}>{label}</button>
      ))}
      <span className="tm-section-title" style={{ marginTop: 4 }}>{t("fontLabel")}</span>
      {CELL_FONTS.map((f) => (
        <button key={f.label} type="button" style={{ fontFamily: f.value }}
          onMouseDown={(e) => { e.preventDefault(); cmd("fontName", f.value); setMenu(null); }}>{f.label}</button>
      ))}
    </div>
  );

  const content = (
    <>
      <div className="hp-tb-group">
        <button type="button" title={t("bold")} onMouseDown={(e) => { e.preventDefault(); cmd("bold"); }}><Icon name="bold" /></button>
        <button type="button" title={t("italic")} onMouseDown={(e) => { e.preventDefault(); cmd("italic"); }}><Icon name="italic" /></button>
        <button type="button" title={t("underline")} onMouseDown={(e) => { e.preventDefault(); cmd("underline"); }}><Icon name="underline" /></button>
      </div>
      <div className="hp-tb-group">
        <div className="hp-tb-pop">
          <button type="button" className={`hp-tb-trigger${menu === "color" ? " open" : ""}`} title={t("textColor")}
            onMouseDown={(e) => openMenu(e, "color")}>
            <Icon name="text-color" /><Icon name="chevron-down" size={9} />
          </button>
          {menu === "color" && (inline ? (portalEl && createPortal(colorMenu, portalEl)) : colorMenu)}
        </div>
        <div className="hp-tb-pop">
          <button type="button" className={`hp-tb-trigger${menu === "format" ? " open" : ""}`} title={t("textSize")}
            onMouseDown={(e) => openMenu(e, "format")}>
            <Icon name="type" /><Icon name="chevron-down" size={9} />
          </button>
          {menu === "format" && (inline ? (portalEl && createPortal(formatMenu, portalEl)) : formatMenu)}
        </div>
      </div>
    </>
  );
  if (inline) return <span className="hp-richbar-inline" ref={barRef}>{content}</span>;
  return <div className={`hp-nota-toolbar hp-richbar ${className}`} ref={barRef}>{content}</div>;
}

// Celda con soporte de autocomplete via datalist
function CeldaConAutocomp({
  col, valor, editable, onChange, onCommit, onSave, departamento, herramientaId, filaId, moneda, evaluarFormula, onFocusCelda,
}: {
  col: Columna; valor: string; editable: boolean; onChange: (v: string) => void;
  onCommit: () => void; onSave?: (v: string) => void; departamento?: string;
  herramientaId?: string; filaId?: string; listId?: string; moneda?: string;
  evaluarFormula?: () => number | null;
  onFocusCelda?: () => void;
}) {
  // texto y largo son rich text (RichCell); ya no hay autocomplete por datalist
  // (incompatible con contentEditable). El formato prima sobre la sugerencia.
  return (
    <Celda col={col} valor={valor} editable={editable} onChange={onChange}
      onCommit={onCommit} onSave={onSave} departamento={departamento}
      herramientaId={herramientaId} filaId={filaId} moneda={moneda} evaluarFormula={evaluarFormula}
      onFocusCelda={onFocusCelda} />
  );
}

// ---- Cue sheet de foco (Foquista) ----
// Puesto de trabajo a medida para "foto-marcas-foco": un foquista no lee una
// grilla de datos en pleno rodaje, lee marcas grandes y legibles por toma.
// Reemplaza la tabla genérica solo para esta herramienta puntual.
function FocoCueSheet({
  columnas,
  filas,
  editable,
  onCrear,
  onGuardar,
  onBorrar,
}: {
  columnas: Columna[];
  filas: Fila[];
  editable: boolean;
  onCrear: () => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const label = (key: string) => columnas.find((c) => c.key === key)?.label ?? key;

  function set(f: Fila, key: string, v: string) {
    onGuardar(f.id, { ...f.datos, [key]: v }, f);
  }

  const ordenadas = [...filas].sort((a, b) =>
    (a.datos?.escena ?? "").localeCompare(b.datos?.escena ?? "", "es", { numeric: true })
  );

  function Marca({ f, k, tono }: { f: Fila; k: "distA" | "distB" | "distC"; tono: "a" | "b" | "c" }) {
    return (
      <div className={`hp-foco-mark hp-foco-mark-${tono}`}>
        <span className="hp-foco-mark-label">{k === "distA" ? "A" : k === "distB" ? "B" : "C"}</span>
        <input
          className="hp-foco-mark-val"
          type="number"
          step="0.1"
          inputMode="decimal"
          defaultValue={f.datos?.[k] ?? ""}
          readOnly={!editable}
          onBlur={(e) => set(f, k, e.target.value)}
          placeholder="—"
        />
        <span className="hp-foco-mark-unit">m</span>
      </div>
    );
  }

  return (
    <>
      {filas.length === 0 ? (
        <div className="hp-tabla-empty">
          <span className="hex"></span>
          <p>{t("emptyTitle")}</p>
          {editable && (
            <button className="cp-btn cp-btn-acc" onClick={onCrear}>{t("addFirstRow")}</button>
          )}
        </div>
      ) : (
        <div className="hp-foco-grid">
          {ordenadas.map((f) => (
            <div className="hp-foco-card" key={f.id}>
              <div className="hp-foco-head">
                <input
                  className="hp-foco-escena"
                  defaultValue={f.datos?.escena ?? ""}
                  placeholder={label("escena")}
                  readOnly={!editable}
                  onBlur={(e) => set(f, "escena", e.target.value)}
                />
                <input
                  className="hp-foco-optica"
                  defaultValue={f.datos?.optica ?? ""}
                  placeholder={label("optica")}
                  readOnly={!editable}
                  onBlur={(e) => set(f, "optica", e.target.value)}
                />
                {editable && (
                  <button className="hp-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>
                )}
              </div>
              <div className="hp-foco-marks">
                <Marca f={f} k="distA" tono="a" />
                <span className="hp-foco-arrow">→</span>
                <Marca f={f} k="distB" tono="b" />
                <span className="hp-foco-arrow">→</span>
                <Marca f={f} k="distC" tono="c" />
              </div>
              <textarea
                className="hp-foco-notas"
                defaultValue={f.datos?.notas ?? ""}
                placeholder={label("notas")}
                readOnly={!editable}
                onBlur={(e) => set(f, "notas", e.target.value)}
                rows={2}
              />
            </div>
          ))}
        </div>
      )}
      {editable && filas.length > 0 && (
        <div className="hp-actions">
          <button className="cp-btn cp-btn-acc" onClick={onCrear}>{t("addRow")}</button>
        </div>
      )}
    </>
  );
}

// ---- Tablero de planos (shot board) ----
// Plan técnico de cámara, plan de cámara por escena, guión técnico y orden
// del día comparten una misma realidad: un equipo de cámara no consulta esto
// como una tabla de datos sueltos, lo recorre como un plan de rodaje —
// plano por plano, agrupado por escena (o en orden de ejecución para la
// orden del día). Tarjetas grandes con el número de plano destacado.
const PLANO_BOARD_IDS = new Set([
  "foto-shotlist",
  "foto-plan-camara",
  "foto-guion-tecnico",
  "foto-orden-dia-camara",
  "foto-movimientos",
  "foto-plan-iluminacion",
  "luz-plan-iluminacion",
]);
// La orden del día es una secuencia de ejecución del día, no un agrupado
// por escena (un mismo set puede mezclar varias escenas en el orden real).
const PLANO_BOARD_NO_GROUP = new Set(["foto-orden-dia-camara"]);

function PlanoBoard({
  columnas,
  filas,
  editable,
  departamento,
  herramientaId,
  onCrear,
  onGuardar,
  onBorrar,
}: {
  columnas: Columna[];
  filas: Fila[];
  editable: boolean;
  departamento: string;
  herramientaId: string;
  onCrear: () => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");

  function set(f: Fila, key: string, v: string) {
    onGuardar(f.id, { ...f.datos, [key]: v }, f);
  }

  const colGrupo = PLANO_BOARD_NO_GROUP.has(herramientaId)
    ? undefined
    : columnas.find((c) => c.key === "escena");
  const colNum = columnas.find((c) => ["plano", "num_plano", "orden"].includes(c.key));
  const colEstado = columnas.find((c) => c.tipo === "estado" && (c.key === "estado" || c.key === "ok"));
  const colDesc = columnas.find((c) => c.key !== colGrupo?.key && /desc/.test(c.key));
  const colLink = columnas.find((c) => c.tipo === "link");
  const colArchivo = columnas.find((c) => c.tipo === "archivo");
  const usados = new Set(
    [colGrupo?.key, colNum?.key, colEstado?.key, colDesc?.key, colLink?.key, colArchivo?.key].filter(Boolean) as string[]
  );
  const colsNotas = columnas.filter((c) => c.tipo === "largo" && !usados.has(c.key));
  const colsChip = columnas.filter(
    (c) => !usados.has(c.key) && !colsNotas.includes(c) && c.tipo !== "largo"
  );

  function ordenar(fs: Fila[]) {
    if (!colNum) return fs;
    return [...fs].sort((a, b) => {
      const va = a.datos?.[colNum.key] ?? "";
      const vb = b.datos?.[colNum.key] ?? "";
      const na = parseFloat(va);
      const nb = parseFloat(vb);
      if (!isNaN(na) && !isNaN(nb) && na !== nb) return na - nb;
      return va.localeCompare(vb, "es", { numeric: true });
    });
  }

  function ChipInput({ f, c }: { f: Fila; c: Columna }) {
    const v = f.datos?.[c.key] ?? "";
    if (c.tipo === "estado") {
      return <EstadoSeg valor={v} opciones={c.opciones ?? []} onPick={(nv) => set(f, c.key, nv)} editable={editable} chip color />;
    }
    return (
      <input
        className="hp-plano-chip-input"
        type={c.tipo === "num" ? "number" : c.tipo === "fecha" ? "date" : "text"}
        defaultValue={v}
        readOnly={!editable}
        placeholder="—"
        onBlur={(e) => set(f, c.key, e.target.value)}
      />
    );
  }

  function Tarjeta(f: Fila) {
    const estadoVal = colEstado ? f.datos?.[colEstado.key] ?? "" : "";
    return (
      <div className="hp-plano-card" key={f.id}>
        <div className="hp-plano-head">
          {colNum && (
            <input
              className="hp-plano-num"
              defaultValue={f.datos?.[colNum.key] ?? ""}
              placeholder="—"
              readOnly={!editable}
              onBlur={(e) => set(f, colNum.key, e.target.value)}
            />
          )}
          {colEstado && (
            <EstadoSeg valor={estadoVal} opciones={colEstado.opciones ?? []} onPick={(v) => set(f, colEstado.key, v)} editable={editable} color />
          )}
          <span className="hp-plano-head-spacer" />
          {editable && (
            <button className="hp-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>
          )}
        </div>
        {colDesc && (
          <textarea
            className="hp-plano-desc"
            defaultValue={stripHtml(f.datos?.[colDesc.key] ?? "")}
            placeholder={colDesc.label}
            readOnly={!editable}
            onBlur={(e) => set(f, colDesc.key, e.target.value)}
            rows={2}
          />
        )}
        {colsChip.length > 0 && (
          <div className="hp-plano-specs">
            {colsChip.map((c) => (
              <label className="hp-plano-chip" key={c.key}>
                <span className="hp-plano-chip-label">{c.label}</span>
                <ChipInput f={f} c={c} />
              </label>
            ))}
          </div>
        )}
        {colLink && <LinkCell valor={f.datos?.[colLink.key] ?? ""} editable={editable} onSave={(v) => set(f, colLink.key, v)} />}
        {colArchivo && (
          <ArchivoCell
            path={f.datos?.[colArchivo.key] ?? ""}
            editable={editable}
            departamento={departamento}
            herramientaId={herramientaId}
            filaId={f.id}
            colKey={colArchivo.key}
            onSave={(v) => set(f, colArchivo.key, v)}
          />
        )}
        {colsNotas.map((c) => (
          <label className="hp-plano-note" key={c.key}>
            <span>{c.label}</span>
            <textarea
              defaultValue={f.datos?.[c.key] ?? ""}
              readOnly={!editable}
              onBlur={(e) => set(f, c.key, e.target.value)}
              rows={2}
            />
          </label>
        ))}
      </div>
    );
  }

  const grupos = colGrupo
    ? Object.entries(
        filas.reduce<Record<string, Fila[]>>((acc, f) => {
          const nombre = (f.datos?.[colGrupo.key] ?? "").trim() || t("noScene");
          (acc[nombre] ??= []).push(f);
          return acc;
        }, {})
      ).sort(([a], [b]) => a.localeCompare(b, "es", { numeric: true }))
    : null;

  return (
    <>
      {filas.length === 0 ? (
        <div className="hp-tabla-empty">
          <span className="hex"></span>
          <p>{t("emptyTitle")}</p>
          {editable && <button className="cp-btn cp-btn-acc" onClick={onCrear}>{t("addFirstRow")}</button>}
        </div>
      ) : grupos ? (
        grupos.map(([nombre, fs]) => (
          <div className="hp-gal-group" key={nombre}>
            <div className="hp-gal-group-head">
              <span className="hex"></span>
              <span>{nombre}</span>
              <span className="hp-gal-group-count">{fs.length}</span>
            </div>
            <div className="hp-plano-grid">{ordenar(fs).map(Tarjeta)}</div>
          </div>
        ))
      ) : (
        <div className="hp-plano-grid">{ordenar(filas).map(Tarjeta)}</div>
      )}
      {editable && filas.length > 0 && (
        <div className="hp-actions">
          <button className="cp-btn cp-btn-acc" onClick={onCrear}>{t("addRow")}</button>
        </div>
      )}
    </>
  );
}

// ---- Tablero de pendientes (procurement kanban) ----
// Props pendientes de conseguir, petición de equipo de iluminación: el
// trabajo real acá es "¿qué nos falta todavía y qué tan urgente es?", no
// una fila de tabla. Columnas Kanban por estado (en el orden que ya definía
// la herramienta), tarjeta con prioridad/urgencia destacada.
const PENDIENTES_BOARD_IDS = new Set([
  "arte-props-pendientes",
  "luz-peticion-equipo",
  "arte-build-sheet",
  "arte-desglose-atrezzo",
]);
// arte-desglose-atrezzo empieza por "escena", pero lo que identifica la
// tarjeta es el objeto a conseguir, no la escena.
const PENDIENTES_BOARD_TITULO: Record<string, string> = { "arte-desglose-atrezzo": "objeto" };

function PendientesBoard({
  columnas,
  filas,
  editable,
  departamento,
  herramientaId,
  onCrear,
  onGuardar,
  onBorrar,
}: {
  columnas: Columna[];
  filas: Fila[];
  editable: boolean;
  departamento: string;
  herramientaId: string;
  onCrear: () => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");

  function set(f: Fila, key: string, v: string) {
    onGuardar(f.id, { ...f.datos, [key]: v }, f);
  }

  const colEstado = columnas.find((c) => c.tipo === "estado" && c.key === "estado");
  const tituloKey = PENDIENTES_BOARD_TITULO[herramientaId];
  const colTitulo = tituloKey ? columnas.find((c) => c.key === tituloKey) : columnas[0];
  const colPrioridad = columnas.find((c) => c.tipo === "estado" && (c.key === "prioridad" || c.key === "urgencia"));
  const colArchivo = columnas.find((c) => c.tipo === "archivo");
  const colLink = columnas.find((c) => c.tipo === "link");
  const usados = new Set(
    [colEstado?.key, colTitulo?.key, colPrioridad?.key, colArchivo?.key, colLink?.key].filter(Boolean) as string[]
  );
  const colsNotas = columnas.filter((c) => c.tipo === "largo" && !usados.has(c.key));
  const colsChip = columnas.filter((c) => !usados.has(c.key) && !colsNotas.includes(c) && c.tipo !== "largo");

  function Tarjeta(f: Fila) {
    const prioVal = colPrioridad ? f.datos?.[colPrioridad.key] ?? "" : "";
    return (
      <div className="hp-pend-card" key={f.id}>
        <div className="hp-pend-head">
          <input
            className="hp-pend-titulo"
            defaultValue={colTitulo ? f.datos?.[colTitulo.key] ?? "" : ""}
            placeholder={colTitulo?.label ?? ""}
            readOnly={!editable}
            onBlur={(e) => colTitulo && set(f, colTitulo.key, e.target.value)}
          />
          {editable && <button className="hp-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>}
        </div>
        {colPrioridad && (
          <EstadoSeg valor={prioVal} opciones={colPrioridad.opciones ?? []} onPick={(v) => set(f, colPrioridad.key, v)} editable={editable} color />
        )}
        {colsChip.length > 0 && (
          <div className="hp-pend-specs">
            {colsChip.map((c) => (
              <label className="hp-pend-chip" key={c.key}>
                <span className="hp-pend-chip-label">{c.label}</span>
                {c.tipo === "estado" ? (
                  <EstadoSeg valor={f.datos?.[c.key] ?? ""} opciones={c.opciones ?? []} onPick={(v) => set(f, c.key, v)} editable={editable} chip color />
                ) : (
                  <input
                    className="hp-pend-chip-input"
                    type={c.tipo === "num" ? "number" : c.tipo === "fecha" ? "date" : c.tipo === "money" ? "number" : "text"}
                    defaultValue={f.datos?.[c.key] ?? ""}
                    readOnly={!editable}
                    placeholder="—"
                    onBlur={(e) => set(f, c.key, e.target.value)}
                  />
                )}
              </label>
            ))}
          </div>
        )}
        {colsNotas.map((c) => (
          <textarea
            key={c.key}
            className="hp-pend-nota"
            defaultValue={c.key in (f.datos ?? {}) ? f.datos[c.key] : ""}
            placeholder={c.label}
            readOnly={!editable}
            onBlur={(e) => set(f, c.key, e.target.value)}
            rows={2}
          />
        ))}
        {colLink && <LinkCell valor={f.datos?.[colLink.key] ?? ""} editable={editable} onSave={(v) => set(f, colLink.key, v)} />}
        {colArchivo && (
          <ArchivoCell
            path={f.datos?.[colArchivo.key] ?? ""}
            editable={editable}
            departamento={departamento}
            herramientaId={herramientaId}
            filaId={f.id}
            colKey={colArchivo.key}
            onSave={(v) => set(f, colArchivo.key, v)}
          />
        )}
        {editable && colEstado && (
          <label className="hp-pend-mover-wrap">
            <span className="hp-pend-mover-label">{t("pendMoveTo")}</span>
            <EstadoSeg valor={f.datos?.[colEstado.key] ?? ""} opciones={colEstado.opciones ?? []} onPick={(v) => set(f, colEstado.key, v)} editable={editable} chip color />
          </label>
        )}
      </div>
    );
  }

  if (!colEstado) return null;
  const columnasKanban = [...(colEstado.opciones ?? []), t("noStatus")];
  const porEstado = columnasKanban.map((op) => ({
    nombre: op,
    filas: filas.filter((f) => (f.datos?.[colEstado.key] ?? "") === op || (!f.datos?.[colEstado.key] && op === t("noStatus"))),
  }));

  return (
    <>
      {filas.length === 0 ? (
        <div className="hp-tabla-empty">
          <span className="hex"></span>
          <p>{t("emptyTitle")}</p>
          {editable && <button className="cp-btn cp-btn-acc" onClick={onCrear}>{t("addFirstRow")}</button>}
        </div>
      ) : (
        <div className="hp-pend-board">
          {porEstado.map((col) => (
            <div className={`hp-pend-col tono-${estadoTono(col.nombre)}`} key={col.nombre}>
              <div className="hp-pend-col-head">
                <span>{col.nombre}</span>
                <span className="hp-pend-col-count">{col.filas.length}</span>
              </div>
              <div className="hp-pend-col-body">{col.filas.map(Tarjeta)}</div>
            </div>
          ))}
        </div>
      )}
      {editable && filas.length > 0 && (
        <div className="hp-actions">
          <button className="cp-btn cp-btn-acc" onClick={onCrear}>{t("addRow")}</button>
        </div>
      )}
    </>
  );
}

// ---- Tablero de avisos y confirmaciones de citación (Asistencia de dirección) ----
// Objeción del comité (ronda 1, 25/11): esto es un log de notificaciones
// operativas por destinatario con estado de lectura/confirmación, no una
// planilla de conceptos/montos — no corresponde la tabla genérica. La
// pregunta real que la 1AD necesita responder de un vistazo es "¿a quién le
// mandé qué, y quién me confirmó?". De los 3 patrones evaluados (tarjetas
// sueltas con badge, feed cronológico agrupado por destinatario, tablero de
// 3 columnas por estado) se elige el tablero: el estado de confirmación YA
// es la columna "estado" del dato real (Pendiente/No leído/Confirmado), así
// que un kanban de 3 columnas responde la pregunta sin un clic extra — ver
// cuántos avisos siguen sin confirmar es tan importante como ver cuáles ya
// están. Agrupar por destinatario (la otra opción) obliga a abrir cada
// grupo para saber si algo quedó pendiente; acá se ve en la columna misma.
const AVISOS_CITACION_BOARD_IDS = new Set(["dir-control-horarios"]);

// Orden fijo del flujo real de un aviso (no el orden en que se declaran las
// opciones en herramientas.ts): se manda → puede quedar sin leer → se
// confirma. "No leído" antes de "Confirmado" porque es un estado peor, no
// mejor, aunque alfabéticamente caiga después.
const AVISO_ESTADO_ORDEN = ["Pendiente", "No leído", "Confirmado"];

const AVISO_CANAL_ICONO: Record<string, IconName> = {
  WhatsApp: "message",
  Llamada: "phone",
  Presencial: "users",
  Callsheet: "file-text",
};
const AVISO_CANAL_TONO: Record<string, string> = {
  WhatsApp: "var(--lime)",
  Llamada: "var(--cyan)",
  Presencial: "var(--amber)",
  Callsheet: "var(--violet)",
};

// Hash determinístico simple (destinatario → color de avatar), mismo
// mecanismo que NotasEnsayoPanel: el mismo destinatario siempre cae en el
// mismo color, nunca uno al azar en cada render.
function hashAvatar(nombre: string): number {
  let h = 0;
  for (let i = 0; i < nombre.length; i++) h = (h * 31 + nombre.charCodeAt(i)) >>> 0;
  return h;
}
function inicialesDe(nombre: string): string {
  const partes = nombre.trim().split(/\s+/).filter(Boolean);
  if (partes.length === 0) return "?";
  if (partes.length === 1) return partes[0].slice(0, 2).toUpperCase();
  return (partes[0][0] + partes[partes.length - 1][0]).toUpperCase();
}

function AvisoCitacionBoard({
  columnas,
  filas,
  editable,
  onCrear,
  onGuardar,
  onBorrar,
}: {
  columnas: Columna[];
  filas: Fila[];
  editable: boolean;
  onCrear: () => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const [abiertaId, setAbiertaId] = useState<string | null>(null);

  const colEstado = columnas.find((c) => c.key === "estado_confirmacion")!;
  const colCanal = columnas.find((c) => c.key === "canal")!;

  function set(f: Fila, key: string, v: string) {
    const yaConfirmado = (f.datos?.estado_confirmacion ?? "Pendiente") === "Confirmado";
    onGuardar(f.id, { ...f.datos, [key]: v }, f);
    if (key === "estado_confirmacion" && v === "Confirmado" && !yaConfirmado) {
      registrarEnAgenda(f);
    }
  }

  // Pedido de Nico (26/11): al confirmarse un aviso de citación, el evento
  // queda registrado solo, con fecha/hora y explicación, en la agenda
  // general del destinatario — sin que nadie tenga que anotarlo a mano.
  // No bloquea ni revierte el guardado del aviso si falla (es un registro
  // derivado, nunca la fuente de verdad del aviso en sí).
  async function registrarEnAgenda(f: Fila) {
    const projectId = localStorage.getItem("cinepack-proyecto-id");
    if (!projectId) return;
    const d = f.datos ?? {};
    const ahora = new Date();
    try {
      const supabase = createClient();
      const { data: { user } } = await supabase.auth.getUser();
      await supabase.from("herramienta_filas").insert({
        project_id: projectId,
        departamento: "General",
        herramienta_id: "gen-agenda-confirmaciones",
        datos: {
          fecha: ahora.toISOString().slice(0, 10),
          hora: ahora.toTimeString().slice(0, 5),
          origen_herramienta: "Aviso de citación (Asistencia de dirección)",
          destinatario: d.destinatario || "Sin destinatario",
          explicacion: d.mensaje ? `Confirmó: "${d.mensaje}"` : "Confirmó el aviso de citación.",
        },
        orden: Math.floor(Date.now() / 1000),
        registro: [],
        visionado_por: [],
        created_by: user?.id ?? null,
        autor_nombre: "Sistema",
        editor_nombre: "Sistema",
      });
    } catch (e) {
      console.error("[agenda debug catch]", e);
    }
  }

  function fechaHora(iso: string): string {
    if (!iso) return "sin fecha";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString("es-ES", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
  }

  // Rebote de Nico (26/11, ronda 2): "mejorá el diseño de las tarjetas de
  // citación" — agrega una señal de urgencia real (horas sin confirmar),
  // no solo cosmética: es justo la información que la 1ª asistencia de
  // dirección necesita para decidir a quién reclamarle primero.
  function horasSinConfirmar(iso: string): number | null {
    if (!iso) return null;
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return null;
    return (Date.now() - d.getTime()) / 3_600_000;
  }

  function Tarjeta(f: Fila) {
    const d = f.datos ?? {};
    const destinatario = d.destinatario || "Sin destinatario";
    const estado = d.estado_confirmacion || "Pendiente";
    const canal = d.canal || "";
    const abierta = abiertaId === f.id;
    const h = hashAvatar(destinatario);
    return (
      <div className={`avc-card tono-${estadoTono(estado)}`} key={f.id}>
        <button className="avc-card-head" onClick={() => setAbiertaId(abierta ? null : f.id)}>
          <span className="avc-avatar-ring">
            <span className="avc-avatar" style={{ background: `hsl(${h % 360},46%,32%)`, color: `hsl(${h % 360},70%,86%)` }}>
              {inicialesDe(destinatario)}
            </span>
          </span>
          <span className="avc-card-id">
            <span className="avc-card-dest">{destinatario}</span>
            <span className="avc-card-fecha"><Icon name="clock" size={11} /> {fechaHora(d.fecha_envio)}</span>
          </span>
          {canal && (
            <span className="avc-canal-badge" style={{ color: AVISO_CANAL_TONO[canal] ?? "var(--muted)", borderColor: AVISO_CANAL_TONO[canal] ?? "var(--line)" }}>
              <Icon name={AVISO_CANAL_ICONO[canal] ?? "message"} size={12} /> {canal}
            </span>
          )}
          <Icon name={abierta ? "chevron-up" : "chevron-down"} size={13} className="avc-chev" />
        </button>

        <p className="avc-mensaje" title={d.mensaje ? undefined : "Sin mensaje"}>
          {d.mensaje ? d.mensaje.replace(/<[^>]*>/g, "") : "Sin mensaje"}
        </p>

        {estado === "Confirmado" && d.confirmado_por ? (
          <span key={`${f.id}-${estado}`} className="avc-confirmado-pill avc-pop">
            <Icon name="check" size={12} /> Confirmó {d.confirmado_por}
          </span>
        ) : (() => {
          const horas = horasSinConfirmar(d.fecha_envio);
          if (horas === null || horas < 2) return null;
          const dias = horas / 24;
          const texto = dias >= 1 ? `${Math.floor(dias)}d sin confirmar` : `${Math.floor(horas)}h sin confirmar`;
          return (
            <span className={`avc-urgencia-pill ${horas >= 24 ? "avc-urgencia-alta" : ""}`}>
              <Icon name="alert-triangle" size={12} /> {texto}
            </span>
          );
        })()}

        {abierta && (
          <div className="avc-body">
            {editable ? (
              <>
                <label className="avc-field">
                  <span>Aviso / mensaje</span>
                  <textarea rows={3} defaultValue={d.mensaje ?? ""} onBlur={(e) => set(f, "mensaje", e.target.value)} />
                </label>
                <label className="avc-field">
                  <span>Destinatario o departamento</span>
                  <input defaultValue={d.destinatario ?? ""} onBlur={(e) => set(f, "destinatario", e.target.value)} />
                </label>
                <label className="avc-field">
                  <span>Fecha y hora de envío</span>
                  <input type="datetime-local" defaultValue={(d.fecha_envio ?? "").slice(0, 16)} onBlur={(e) => set(f, "fecha_envio", e.target.value)} />
                </label>
                <label className="avc-field avc-field-seg">
                  <span>Canal</span>
                  <EstadoSeg valor={d.canal ?? ""} opciones={colCanal.opciones ?? []} onPick={(v) => set(f, "canal", v)} editable={editable} chip />
                </label>
                <label className="avc-field">
                  <span>Quién confirmó</span>
                  <input defaultValue={d.confirmado_por ?? ""} placeholder="Nombre de quién confirmó recepción" onBlur={(e) => set(f, "confirmado_por", e.target.value)} />
                </label>
                <button className="cp-btn hp-btn-danger avc-btn-del" onClick={() => onBorrar(f.id)}>
                  <Icon name="trash" size={13} /> Borrar aviso
                </button>
              </>
            ) : (
              <>
                {d.destinatario && <p className="avc-ro"><b>Destinatario:</b> {d.destinatario}</p>}
                {d.confirmado_por && <p className="avc-ro"><b>Confirmó:</b> {d.confirmado_por}</p>}
              </>
            )}
          </div>
        )}

        {editable && (
          <label className="avc-mover-wrap">
            <span className="avc-mover-label">Mover a</span>
            <EstadoSeg valor={estado} opciones={AVISO_ESTADO_ORDEN} onPick={(v) => set(f, "estado_confirmacion", v)} editable={editable} chip color />
          </label>
        )}
      </div>
    );
  }

  const porEstado = AVISO_ESTADO_ORDEN.map((op) => ({
    nombre: op,
    filas: filas
      .filter((f) => (f.datos?.estado_confirmacion ?? "Pendiente") === op)
      .sort((a, b) => (b.datos?.fecha_envio ?? "").localeCompare(a.datos?.fecha_envio ?? "")),
  }));

  if (filas.length === 0) {
    return (
      <div className="hp-tabla-empty">
        <span className="hex"></span>
        <p>Todavía no enviaste ningún aviso al equipo hoy</p>
        {editable && <button className="cp-btn cp-btn-acc" onClick={onCrear}>+ Enviar un aviso</button>}
      </div>
    );
  }

  return (
    <>
      <div className="avc-board">
        {porEstado.map((col) => (
          <div className={`avc-col tono-${estadoTono(col.nombre)}`} key={col.nombre}>
            <div className="avc-col-head">
              <span>{col.nombre}</span>
              <span className="avc-col-count">{col.filas.length}</span>
            </div>
            <div className="avc-col-body">
              {col.filas.length === 0 ? (
                <p className="avc-col-vacia">Sin avisos en este estado.</p>
              ) : (
                col.filas.map(Tarjeta)
              )}
            </div>
          </div>
        ))}
      </div>
      {editable && (
        <div className="hp-actions">
          <button className="cp-btn cp-btn-acc" onClick={onCrear}>{t("addRow")}</button>
        </div>
      )}
    </>
  );
}

// ---- Línea de tiempo de decorados (Gantt simplificado) ----
// Construcción de decorados se planifica en paralelo: mientras un set se
// construye, otro ya se está montando y un tercero se desmonta. Eso es
// invisible en una tabla y obvio en una línea de tiempo. Una franja de
// construcción por decorado, con marcas de montaje y desmontaje.
const DECORADO_ESTADO_TONO: Record<string, "ok" | "warn" | "bad" | "info" | "neutral"> = {
  "Planificado": "neutral",
  "En construcción": "warn",
  "Montado": "ok",
  "Rodando": "info",
  "Desmontado": "neutral",
};
function decoradoTono(v: string) {
  return DECORADO_ESTADO_TONO[v] ?? "neutral";
}
const DIA_MS = 86400000;

function TimelineDecorados({
  columnas,
  filas,
  editable,
  onCrear,
  onGuardar,
  onBorrar,
}: {
  columnas: Columna[];
  filas: Fila[];
  editable: boolean;
  onCrear: () => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const label = (key: string) => columnas.find((c) => c.key === key)?.label ?? key;
  const colEstado = columnas.find((c) => c.key === "estado");

  function set(f: Fila, key: string, v: string) {
    onGuardar(f.id, { ...f.datos, [key]: v }, f);
  }

  function aFecha(v?: string): number | null {
    if (!v) return null;
    const ms = new Date(v).getTime();
    return isNaN(ms) ? null : ms;
  }

  const todasFechas = filas
    .flatMap((f) => [f.datos?.inicio_construccion, f.datos?.fin_construccion, f.datos?.montaje, f.datos?.desmontaje])
    .map(aFecha)
    .filter((n): n is number => n !== null);

  const hoy = Date.now();
  const minRaw = todasFechas.length ? Math.min(...todasFechas) : hoy;
  const maxRaw = todasFechas.length ? Math.max(...todasFechas) : hoy + 30 * DIA_MS;
  const padding = Math.max(3 * DIA_MS, (maxRaw - minRaw) * 0.06);
  const min = minRaw - padding;
  const max = Math.max(maxRaw + padding, min + 7 * DIA_MS);
  const span = max - min;
  const pct = (ms: number) => ((ms - min) / span) * 100;

  const meses: { label: string; left: number }[] = [];
  {
    const d = new Date(min);
    d.setDate(1);
    d.setHours(0, 0, 0, 0);
    while (d.getTime() <= max) {
      meses.push({ label: d.toLocaleDateString("es", { month: "short", year: "2-digit" }), left: pct(d.getTime()) });
      d.setMonth(d.getMonth() + 1);
    }
  }

  function Renglon({ f }: { f: Fila }) {
    const ic = aFecha(f.datos?.inicio_construccion);
    const fc = aFecha(f.datos?.fin_construccion);
    const mo = aFecha(f.datos?.montaje);
    const de = aFecha(f.datos?.desmontaje);
    const estado = f.datos?.estado ?? "";
    const tono = decoradoTono(estado);
    return (
      <div className="hp-gantt-row">
        <div className="hp-gantt-side">
          <input
            className="hp-gantt-nombre"
            defaultValue={f.datos?.decorado ?? ""}
            placeholder={label("decorado")}
            readOnly={!editable}
            onBlur={(e) => set(f, "decorado", e.target.value)}
          />
          {colEstado && (
            <EstadoSeg valor={estado} opciones={colEstado.opciones ?? []} onPick={(v) => set(f, "estado", v)} editable={editable} chip color />
          )}
          <input
            className="hp-gantt-responsable"
            defaultValue={f.datos?.responsable ?? ""}
            placeholder={label("responsable")}
            readOnly={!editable}
            onBlur={(e) => set(f, "responsable", e.target.value)}
          />
          {editable && (
            <button className="hp-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>
          )}
        </div>
        <div className="hp-gantt-track">
          {meses.map((m) => (
            <div className="hp-gantt-gridline" style={{ left: `${m.left}%` }} key={m.label} />
          ))}
          {ic !== null && fc !== null && (
            <div
              className={`hp-gantt-bar tono-${tono}`}
              style={{ left: `${pct(ic)}%`, width: `${Math.max(pct(fc) - pct(ic), 1.2)}%` }}
              title={`${label("inicio_construccion")}: ${f.datos?.inicio_construccion} → ${label("fin_construccion")}: ${f.datos?.fin_construccion}`}
            />
          )}
          {mo !== null && (
            <div className="hp-gantt-marker hp-gantt-marker-montaje" style={{ left: `${pct(mo)}%` }} title={`${label("montaje")}: ${f.datos?.montaje}`} />
          )}
          {de !== null && (
            <div className="hp-gantt-marker hp-gantt-marker-desmontaje" style={{ left: `${pct(de)}%` }} title={`${label("desmontaje")}: ${f.datos?.desmontaje}`} />
          )}
        </div>
        <div className="hp-gantt-fields">
          {(["inicio_construccion", "fin_construccion", "montaje", "desmontaje"] as const).map((k) => (
            <label className="hp-gantt-field" key={k}>
              <span>{label(k)}</span>
              <input
                type="date"
                defaultValue={f.datos?.[k] ?? ""}
                readOnly={!editable}
                onBlur={(e) => set(f, k, e.target.value)}
              />
            </label>
          ))}
          <label className="hp-gantt-field">
            <span>{label("rodaje")}</span>
            <input
              type="text"
              defaultValue={f.datos?.rodaje ?? ""}
              readOnly={!editable}
              onBlur={(e) => set(f, "rodaje", e.target.value)}
            />
          </label>
        </div>
      </div>
    );
  }

  return (
    <>
      {filas.length === 0 ? (
        <div className="hp-tabla-empty">
          <span className="hex"></span>
          <p>{t("emptyTitle")}</p>
          {editable && <button className="cp-btn cp-btn-acc" onClick={onCrear}>{t("addFirstRow")}</button>}
        </div>
      ) : (
        <div className="hp-gantt">
          <div className="hp-gantt-months">
            <div className="hp-gantt-side" />
            <div className="hp-gantt-track">
              {meses.map((m) => (
                <span className="hp-gantt-month-label" style={{ left: `${m.left}%` }} key={m.label}>{m.label}</span>
              ))}
            </div>
          </div>
          {filas.map((f) => <Renglon f={f} key={f.id} />)}
        </div>
      )}
      {editable && filas.length > 0 && (
        <div className="hp-actions">
          <button className="cp-btn cp-btn-acc" onClick={onCrear}>{t("addRow")}</button>
        </div>
      )}
    </>
  );
}

// ---- Efectos especiales de maquillaje: antes / después ----
// Lo que un supervisor de FX necesita ver de un vistazo es la comparación
// visual proceso → resultado, no una fila de tabla con dos columnas de
// archivo perdidas entre texto. Dos fotos lado a lado, grandes.
function FxAntesDespues({
  columnas,
  filas,
  editable,
  departamento,
  herramientaId,
  onCrear,
  onGuardar,
  onBorrar,
}: {
  columnas: Columna[];
  filas: Fila[];
  editable: boolean;
  departamento: string;
  herramientaId: string;
  onCrear: () => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const label = (key: string) => columnas.find((c) => c.key === key)?.label ?? key;

  function set(f: Fila, key: string, v: string) {
    onGuardar(f.id, { ...f.datos, [key]: v }, f);
  }

  const colsChip = columnas.filter((c) =>
    !["escena", "tipo_efecto", "descripcion_tecnica", "materiales", "foto_proceso", "foto_resultado"].includes(c.key)
  );

  function Tarjeta(f: Fila) {
    return (
      <div className="hp-fx-card" key={f.id}>
        <div className="hp-fx-head">
          <input
            className="hp-fx-escena"
            defaultValue={f.datos?.escena ?? ""}
            placeholder={label("escena")}
            readOnly={!editable}
            onBlur={(e) => set(f, "escena", e.target.value)}
          />
          <input
            className="hp-fx-tipo"
            defaultValue={f.datos?.tipo_efecto ?? ""}
            placeholder={label("tipo_efecto")}
            readOnly={!editable}
            onBlur={(e) => set(f, "tipo_efecto", e.target.value)}
          />
          {editable && <button className="hp-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>}
        </div>
        <div className="hp-fx-photos">
          <div className="hp-fx-photo">
            <span className="hp-fx-photo-label">{label("foto_proceso")}</span>
            <ArchivoCell
              path={f.datos?.foto_proceso ?? ""}
              editable={editable}
              departamento={departamento}
              herramientaId={herramientaId}
              filaId={f.id}
              colKey="foto_proceso"
              onSave={(v) => set(f, "foto_proceso", v)}
            />
          </div>
          <span className="hp-fx-arrow">→</span>
          <div className="hp-fx-photo">
            <span className="hp-fx-photo-label">{label("foto_resultado")}</span>
            <ArchivoCell
              path={f.datos?.foto_resultado ?? ""}
              editable={editable}
              departamento={departamento}
              herramientaId={herramientaId}
              filaId={f.id}
              colKey="foto_resultado"
              onSave={(v) => set(f, "foto_resultado", v)}
            />
          </div>
        </div>
        <textarea
          className="hp-fx-desc"
          defaultValue={f.datos?.descripcion_tecnica ?? ""}
          placeholder={label("descripcion_tecnica")}
          readOnly={!editable}
          onBlur={(e) => set(f, "descripcion_tecnica", e.target.value)}
          rows={2}
        />
        {colsChip.length > 0 && (
          <div className="hp-fx-specs">
            {colsChip.map((c) => (
              <label className="hp-fx-chip" key={c.key}>
                <span className="hp-fx-chip-label">{c.label}</span>
                <input
                  className="hp-fx-chip-input"
                  type={c.tipo === "num" || c.tipo === "money" ? "number" : "text"}
                  defaultValue={f.datos?.[c.key] ?? ""}
                  readOnly={!editable}
                  placeholder="—"
                  onBlur={(e) => set(f, c.key, e.target.value)}
                />
              </label>
            ))}
          </div>
        )}
        <textarea
          className="hp-fx-materiales"
          defaultValue={f.datos?.materiales ?? ""}
          placeholder={label("materiales")}
          readOnly={!editable}
          onBlur={(e) => set(f, "materiales", e.target.value)}
          rows={2}
        />
      </div>
    );
  }

  return (
    <>
      {filas.length === 0 ? (
        <div className="hp-tabla-empty">
          <span className="hex"></span>
          <p>{t("emptyTitle")}</p>
          {editable && <button className="cp-btn cp-btn-acc" onClick={onCrear}>{t("addFirstRow")}</button>}
        </div>
      ) : (
        <div className="hp-fx-grid">{filas.map(Tarjeta)}</div>
      )}
      {editable && filas.length > 0 && (
        <div className="hp-actions">
          <button className="cp-btn cp-btn-acc" onClick={onCrear}>{t("addRow")}</button>
        </div>
      )}
    </>
  );
}

// ---- Ficha de equipo (catálogo de inventario) ----
// Inventarios de cámara, luces, atrezzo, vestuario y maquillaje comparten
// la misma realidad: son un catálogo de objetos físicos, no filas de
// datos. Se hojean como un catálogo — foto grande, nombre, estado y
// specs clave de un vistazo — no se leen como una tabla contable.
const FICHA_EQUIPO_IDS = new Set([
  "foto-inventario",
  "foto-inventario-camara",
  "luz-inventario-equipo",
  "arte-inventario-atrezzo",
  "arte-tabla-vestuario",
  "maq-inventario-productos",
  "arte-armamento-especial",
  "vest-mantenimiento",
  "arte-ambientacion-ext",
  "arte-localizaciones-arte",
  "foto-electrico",
  "foto-dit-color",
  "foto-dit-log-backup",
  "arte-ficha-maquillaje",
  "prod-ficha-localizacion",
  "prod-material-prestado",
  "prod-proveedores-detalle",
  "cast-ficha-reparto",
  "cast-ficha-agencia",
  "son-inventario",
  "rrhh-listado-equipo",
  "sost-proveedores",
  "bts-contactos-prensa",
]);
// arte-tabla-vestuario tiene "personaje" como primera columna, pero lo que
// identifica al objeto del catálogo es la prenda — el personaje pasa a
// subtítulo (qué buena pareja: "Prenda" / "de quién es").
const FICHA_EQUIPO_TITULO: Record<string, string> = { "arte-tabla-vestuario": "prenda" };

function FichaEquipo({
  columnas,
  filas,
  editable: editableProp,
  departamento,
  herramientaId,
  ejemplos,
  onCrear,
  onGuardar,
  onBorrar,
}: {
  columnas: Columna[];
  filas: Fila[];
  editable: boolean;
  departamento: string;
  herramientaId: string;
  ejemplos?: Ejemplo[];
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  // "Nunca en blanco": si no hay filas y hay ejemplos, se renderizan fantasmas
  // en solo-lectura (editable sombreado a false) + barra de adopción.
  const hayFilas = filas.length > 0;
  const filasEff = hayFilas ? filas : ghostFilas(ejemplos ?? []);
  const editable = editableProp && hayFilas;

  function set(f: Fila, key: string, v: string) {
    onGuardar(f.id, { ...f.datos, [key]: v }, f);
  }

  const colFoto = columnas.find((c) => c.tipo === "archivo");
  const tituloKey = FICHA_EQUIPO_TITULO[herramientaId];
  const colTitulo = tituloKey ? columnas.find((c) => c.key === tituloKey) : columnas[0];
  const colEstado = columnas.find((c) => c.tipo === "estado" && (c.key === "estado" || c.key === "checksum"));
  const colSubtitulo = columnas.find(
    (c) => c.key !== colTitulo?.key && c.key !== colFoto?.key && c.key !== colEstado?.key && (!c.tipo || c.tipo === "texto")
  );
  const usados = new Set(
    [colFoto?.key, colTitulo?.key, colEstado?.key, colSubtitulo?.key].filter(Boolean) as string[]
  );
  const colsNotas = columnas.filter((c) => c.tipo === "largo" && !usados.has(c.key));
  const colsChip = columnas.filter((c) => !usados.has(c.key) && !colsNotas.includes(c) && c.tipo !== "largo");

  function Tarjeta(f: Fila) {
    const estadoVal = colEstado ? f.datos?.[colEstado.key] ?? "" : "";
    return (
      <div className="hp-fe-card" key={f.id}>
        <div className="hp-fe-photo">
          {colFoto ? (
            <ArchivoCell
              path={f.datos?.[colFoto.key] ?? ""}
              editable={editable}
              departamento={departamento}
              herramientaId={herramientaId}
              filaId={f.id}
              colKey={colFoto.key}
              onSave={(v) => set(f, colFoto.key, v)}
            />
          ) : (
            <span className="hp-fe-photo-placeholder hex" />
          )}
        </div>
        <div className="hp-fe-body">
          <div className="hp-fe-head">
            <input
              className="hp-fe-titulo"
              type={colTitulo?.tipo === "fecha" ? "date" : "text"}
              defaultValue={colTitulo ? f.datos?.[colTitulo.key] ?? "" : ""}
              placeholder={colTitulo?.label ?? ""}
              readOnly={!editable}
              onBlur={(e) => colTitulo && set(f, colTitulo.key, e.target.value)}
            />
            {editable && <button className="hp-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>}
          </div>
          {colSubtitulo && (
            <input
              className="hp-fe-subtitulo"
              defaultValue={f.datos?.[colSubtitulo.key] ?? ""}
              placeholder={colSubtitulo.label}
              readOnly={!editable}
              onBlur={(e) => set(f, colSubtitulo.key, e.target.value)}
            />
          )}
          {colEstado && (
            <EstadoSeg valor={estadoVal} opciones={colEstado.opciones ?? []} onPick={(v) => set(f, colEstado.key, v)} editable={editable} color />
          )}
          {colsChip.length > 0 && (
            <div className="hp-fe-specs">
              {colsChip.map((c) =>
                c.tipo === "archivo" ? (
                  <div className="hp-fe-chip hp-fe-chip-archivo" key={c.key}>
                    <span className="hp-fe-chip-label">{c.label}</span>
                    <ArchivoCell
                      path={f.datos?.[c.key] ?? ""}
                      editable={editable}
                      departamento={departamento}
                      herramientaId={herramientaId}
                      filaId={f.id}
                      colKey={c.key}
                      onSave={(v) => set(f, c.key, v)}
                    />
                  </div>
                ) : c.tipo === "link" ? (
                  <div className="hp-fe-chip" key={c.key}>
                    <span className="hp-fe-chip-label">{c.label}</span>
                    <LinkCell valor={f.datos?.[c.key] ?? ""} editable={editable} onSave={(v) => set(f, c.key, v)} />
                  </div>
                ) : (
                  <label className="hp-fe-chip" key={c.key}>
                    <span className="hp-fe-chip-label">{c.label}</span>
                    {c.tipo === "estado" ? (
                      <EstadoSeg valor={f.datos?.[c.key] ?? ""} opciones={c.opciones ?? []} onPick={(v) => set(f, c.key, v)} editable={editable} chip color />
                    ) : (
                      <input
                        className="hp-fe-chip-input"
                        type={c.tipo === "num" ? "number" : c.tipo === "fecha" ? "date" : c.tipo === "money" ? "number" : "text"}
                        defaultValue={f.datos?.[c.key] ?? ""}
                        readOnly={!editable}
                        placeholder="—"
                        onBlur={(e) => set(f, c.key, e.target.value)}
                      />
                    )}
                  </label>
                )
              )}
            </div>
          )}
          {colsNotas.map((c) => (
            <textarea
              key={c.key}
              className="hp-fe-nota"
              defaultValue={c.key in (f.datos ?? {}) ? f.datos[c.key] : ""}
              placeholder={c.label}
              readOnly={!editable}
              onBlur={(e) => set(f, c.key, e.target.value)}
              rows={2}
            />
          ))}
        </div>
      </div>
    );
  }

  return (
    <>
      {!hayFilas && editableProp && (ejemplos?.length ?? 0) > 0 && <AdoptarEjemplos ejemplos={ejemplos!} onCrear={onCrear} />}
      {filasEff.length === 0 ? (
        <div className="hp-tabla-empty">
          <span className="hex"></span>
          <p>{t("emptyTitle")}</p>
          {editableProp && <button className="cp-btn cp-btn-acc" onClick={() => onCrear()}>{t("addFirstRow")}</button>}
        </div>
      ) : (
        <div className={`hp-fe-grid ${!hayFilas ? "cp-ghost-grid" : ""}`}>{filasEff.map(Tarjeta)}</div>
      )}
      {editableProp && hayFilas && (
        <div className="hp-actions">
          <button className="cp-btn cp-btn-acc" onClick={() => onCrear()}>{t("addRow")}</button>
        </div>
      )}
    </>
  );
}

// ---- Agenda del día (citaciones / pruebas) ----
// Calendario de preparación de maquillaje y calendario de pruebas de
// vestuario son lo mismo en el fondo: "quién viene, a qué hora, para qué".
// Se lee como una agenda por día, no como filas sueltas — quién es la
// próxima cita importa más que cualquier otro dato.
const AGENDA_DIA_IDS = new Set(["maq-calendario-preparacion", "vest-calendario-pruebas", "prod-agenda-coord", "dir-calendario-ensayos", "dir-control-llamadas", "cast-cal-audiciones", "cast-agentes", "rep-citaciones", "rep-agenda-personal", "rep-agenda-personal-principal", "rrhh-control-horas", "sost-energia", "mkt-cal-redes", "mkt-publicaciones-metricas", "mo-cal-editorial", "mo-cobertura-bts", "mo-hoja-rodaje-bts", "mo-redes-metricas", "mo-plan-rodaje-bts", "gen-agenda-confirmaciones"]);

export function AgendaDia({
  columnas,
  filas,
  editable: editableProp,
  departamento,
  herramientaId,
  ejemplos,
  onCrear,
  onGuardar,
  onBorrar,
}: {
  columnas: Columna[];
  filas: Fila[];
  editable: boolean;
  departamento: string;
  herramientaId: string;
  ejemplos?: Ejemplo[];
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const label = (key: string) => columnas.find((c) => c.key === key)?.label ?? key;
  const hayFilas = filas.length > 0;
  const filasEff = hayFilas ? filas : ghostFilas(ejemplos ?? []);
  const editable = editableProp && hayFilas;

  function set(f: Fila, key: string, v: string) {
    onGuardar(f.id, { ...f.datos, [key]: v }, f);
  }

  const colFecha = columnas.find((c) => c.tipo === "fecha");
  const colHora = columnas.find((c) => /^hora/.test(c.key));
  // El titular: actor/con quién si existe; si no, la primera columna de texto
  // (ej. "tema" en una agenda de coordinación) — nunca lo dejamos sin nombre.
  const colActor =
    columnas.find((c) => c.key === "actor" || c.key === "con_quien") ??
    columnas.find((c) => (!c.tipo || c.tipo === "texto") && c.key !== (columnas.find((x) => x.tipo === "fecha")?.key) && !/^hora/.test(c.key));
  const colPersonaje = columnas.find((c) => c.key === "personaje" && c.key !== colActor?.key);
  const colResultado = columnas.find((c) => c.tipo === "estado");
  const colFoto = columnas.find((c) => c.tipo === "archivo");
  const colTPrevisto = columnas.find((c) => c.key === "tiempo_previsto");
  const colTReal = columnas.find((c) => c.key === "tiempo_real");
  // Columnas de texto largo: la primera es el "qué" prominente (asunto, looks
  // a probar…), el resto van como notas. Así sirve igual para una prueba de
  // vestuario que para un log de reuniones ejecutivas (asunto + resultado).
  const largoCols = columnas.filter((c) => c.tipo === "largo");
  const colQue = largoCols[0];
  const colsNotas = largoCols.slice(1);
  const usados = new Set(
    [
      colFecha?.key, colHora?.key, colActor?.key, colPersonaje?.key,
      colResultado?.key, colFoto?.key, colTPrevisto?.key, colTReal?.key,
      ...largoCols.map((c) => c.key),
    ].filter(Boolean) as string[]
  );
  const colsChip = columnas.filter((c) => !usados.has(c.key) && c.tipo !== "largo");

  function ordenarPorHora(fs: Fila[]) {
    if (!colHora) return fs;
    return [...fs].sort((a, b) => (a.datos?.[colHora.key] ?? "").localeCompare(b.datos?.[colHora.key] ?? ""));
  }

  function Cita(f: Fila) {
    const resultadoVal = colResultado ? f.datos?.[colResultado.key] ?? "" : "";
    return (
      <div className="hp-agenda-card" key={f.id}>
        {colFoto && (
          <ArchivoCell
            path={f.datos?.[colFoto.key] ?? ""}
            editable={editable}
            departamento={departamento}
            herramientaId={herramientaId}
            filaId={f.id}
            colKey={colFoto.key}
            onSave={(v) => set(f, colFoto.key, v)}
          />
        )}
        <div className="hp-agenda-body">
          <div className="hp-agenda-head">
            {colHora && (
              <input
                className="hp-agenda-hora"
                defaultValue={f.datos?.[colHora.key] ?? ""}
                placeholder={label(colHora.key)}
                readOnly={!editable}
                onBlur={(e) => set(f, colHora.key, e.target.value)}
              />
            )}
            {colActor && (
              <input
                className="hp-agenda-actor"
                defaultValue={f.datos?.[colActor.key] ?? ""}
                placeholder={label(colActor.key)}
                readOnly={!editable}
                onBlur={(e) => set(f, colActor.key, e.target.value)}
              />
            )}
            {colPersonaje && (
              <input
                className="hp-agenda-personaje"
                defaultValue={f.datos?.[colPersonaje.key] ?? ""}
                placeholder={label(colPersonaje.key)}
                readOnly={!editable}
                onBlur={(e) => set(f, colPersonaje.key, e.target.value)}
              />
            )}
            <span className="hp-agenda-spacer" />
            {colResultado && (
              <EstadoSeg valor={resultadoVal} opciones={colResultado.opciones ?? []} onPick={(v) => set(f, colResultado.key, v)} editable={editable} chip color />
            )}
            {editable && <button className="hp-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>}
          </div>
          {colQue && (
            <textarea
              className="hp-agenda-que"
              defaultValue={f.datos?.[colQue.key] ?? ""}
              placeholder={colQue.label}
              readOnly={!editable}
              onBlur={(e) => set(f, colQue.key, e.target.value)}
              rows={2}
            />
          )}
          {(colTPrevisto || colTReal) && (
            <div className="hp-agenda-tiempos">
              {colTPrevisto && (
                <label className="hp-agenda-chip">
                  <span>{label("tiempo_previsto")}</span>
                  <input
                    type="number"
                    defaultValue={f.datos?.tiempo_previsto ?? ""}
                    readOnly={!editable}
                    onBlur={(e) => set(f, "tiempo_previsto", e.target.value)}
                  />
                </label>
              )}
              {colTPrevisto && colTReal && <span className="hp-agenda-arrow">→</span>}
              {colTReal && (
                <label className="hp-agenda-chip">
                  <span>{label("tiempo_real")}</span>
                  <input
                    type="number"
                    defaultValue={f.datos?.tiempo_real ?? ""}
                    readOnly={!editable}
                    onBlur={(e) => set(f, "tiempo_real", e.target.value)}
                  />
                </label>
              )}
            </div>
          )}
          {colsChip.length > 0 && (
            <div className="hp-agenda-specs">
              {colsChip.map((c) => (
                <label className="hp-agenda-chip" key={c.key}>
                  <span>{c.label}</span>
                  <input
                    defaultValue={f.datos?.[c.key] ?? ""}
                    readOnly={!editable}
                    onBlur={(e) => set(f, c.key, e.target.value)}
                  />
                </label>
              ))}
            </div>
          )}
          {colsNotas.map((c) => (
            <textarea
              key={c.key}
              className="hp-agenda-notas"
              defaultValue={f.datos?.[c.key] ?? ""}
              placeholder={c.label}
              readOnly={!editable}
              onBlur={(e) => set(f, c.key, e.target.value)}
              rows={2}
            />
          ))}
        </div>
      </div>
    );
  }

  const grupos = colFecha
    ? Object.entries(
        filasEff.reduce<Record<string, Fila[]>>((acc, f) => {
          const fecha = (f.datos?.[colFecha.key] ?? "").trim() || t("noDate");
          (acc[fecha] ??= []).push(f);
          return acc;
        }, {})
      ).sort(([a], [b]) => a.localeCompare(b))
    : null;

  return (
    <>
      {!hayFilas && editableProp && (ejemplos?.length ?? 0) > 0 && <AdoptarEjemplos ejemplos={ejemplos!} onCrear={onCrear} />}
      {filasEff.length === 0 ? (
        <div className="hp-tabla-empty">
          <span className="hex"></span>
          <p>{t("emptyTitle")}</p>
          {editableProp && <button className="cp-btn cp-btn-acc" onClick={() => onCrear()}>{t("addFirstRow")}</button>}
        </div>
      ) : grupos ? (
        <div className={!hayFilas ? "cp-ghost-grid" : ""}>
          {grupos.map(([fecha, fs]) => (
            <div className="hp-gal-group" key={fecha}>
              <div className="hp-gal-group-head">
                <span className="hex"></span>
                <span>{fecha}</span>
                <span className="hp-gal-group-count">{fs.length}</span>
              </div>
              <div className="hp-agenda-list">{ordenarPorHora(fs).map(Cita)}</div>
            </div>
          ))}
        </div>
      ) : (
        <div className={`hp-agenda-list ${!hayFilas ? "cp-ghost-grid" : ""}`}>{ordenarPorHora(filasEff).map(Cita)}</div>
      )}
      {editableProp && hayFilas && (
        <div className="hp-actions">
          <button className="cp-btn cp-btn-acc" onClick={() => onCrear()}>{t("addRow")}</button>
        </div>
      )}
    </>
  );
}

// ---- Continuidad por personaje (desglose de vestuario/maquillaje) ----
// Desglose de vestuario y de maquillaje por escena son, en el fondo, la
// misma herramienta de continuidad que ya existe como galería (que se
// agrupa sola por personaje) — solo que estas dos son tipo "tabla" con
// foto, así que no recibían ese agrupado. Mismo criterio, misma vista.
const CONTINUIDAD_PERSONAJE_IDS = new Set(["vest-desglose-escenas", "maq-desglose-escenas", "arte-desglose-vestuario"]);

function ContinuidadPersonaje({
  columnas,
  filas,
  editable,
  departamento,
  herramientaId,
  onCrear,
  onGuardar,
  onBorrar,
}: {
  columnas: Columna[];
  filas: Fila[];
  editable: boolean;
  departamento: string;
  herramientaId: string;
  onCrear: () => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");

  function set(f: Fila, key: string, v: string) {
    onGuardar(f.id, { ...f.datos, [key]: v }, f);
  }

  const colPersonaje = columnas.find((c) => c.key === "personaje");
  const colEscena = columnas.find((c) => c.key === "escena");
  const colFoto = columnas.find((c) => c.tipo === "archivo");
  const colEstado = columnas.find((c) => c.tipo === "estado" && c.key === "estado");
  const colDesc = columnas.find((c) => c.tipo === "largo" && /desc/.test(c.key));
  const usados = new Set(
    [colPersonaje?.key, colEscena?.key, colFoto?.key, colEstado?.key, colDesc?.key].filter(Boolean) as string[]
  );
  const colsNotas = columnas.filter((c) => c.tipo === "largo" && !usados.has(c.key));
  const colsChip = columnas.filter((c) => !usados.has(c.key) && !colsNotas.includes(c) && c.tipo !== "largo");

  function Tarjeta(f: Fila) {
    const estadoVal = colEstado ? f.datos?.[colEstado.key] ?? "" : "";
    return (
      <div className="hp-fe-card" key={f.id}>
        <div className="hp-fe-photo">
          {colFoto ? (
            <ArchivoCell
              path={f.datos?.[colFoto.key] ?? ""}
              editable={editable}
              departamento={departamento}
              herramientaId={herramientaId}
              filaId={f.id}
              colKey={colFoto.key}
              onSave={(v) => set(f, colFoto.key, v)}
            />
          ) : (
            <span className="hp-fe-photo-placeholder hex" />
          )}
        </div>
        <div className="hp-fe-body">
          <div className="hp-fe-head">
            {colEscena && (
              <input
                className="hp-fe-titulo"
                defaultValue={f.datos?.[colEscena.key] ?? ""}
                placeholder={colEscena.label}
                readOnly={!editable}
                onBlur={(e) => set(f, colEscena.key, e.target.value)}
              />
            )}
            {editable && <button className="hp-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>}
          </div>
          {colEstado && (
            <EstadoSeg valor={estadoVal} opciones={colEstado.opciones ?? []} onPick={(v) => set(f, colEstado.key, v)} editable={editable} color />
          )}
          {colDesc && (
            <textarea
              className="hp-agenda-que"
              defaultValue={f.datos?.[colDesc.key] ?? ""}
              placeholder={colDesc.label}
              readOnly={!editable}
              onBlur={(e) => set(f, colDesc.key, e.target.value)}
              rows={2}
            />
          )}
          {colsChip.length > 0 && (
            <div className="hp-fe-specs">
              {colsChip.map((c) => (
                <label className="hp-fe-chip" key={c.key}>
                  <span className="hp-fe-chip-label">{c.label}</span>
                  {c.tipo === "estado" ? (
                    <EstadoSeg valor={f.datos?.[c.key] ?? ""} opciones={c.opciones ?? []} onPick={(v) => set(f, c.key, v)} editable={editable} chip color />
                  ) : (
                    <input
                      className="hp-fe-chip-input"
                      type={c.tipo === "num" ? "number" : c.tipo === "fecha" ? "date" : "text"}
                      defaultValue={f.datos?.[c.key] ?? ""}
                      readOnly={!editable}
                      placeholder="—"
                      onBlur={(e) => set(f, c.key, e.target.value)}
                    />
                  )}
                </label>
              ))}
            </div>
          )}
          {colsNotas.map((c) => (
            <textarea
              key={c.key}
              className="hp-fe-nota"
              defaultValue={c.key in (f.datos ?? {}) ? f.datos[c.key] : ""}
              placeholder={c.label}
              readOnly={!editable}
              onBlur={(e) => set(f, c.key, e.target.value)}
              rows={2}
            />
          ))}
        </div>
      </div>
    );
  }

  const grupos = colPersonaje
    ? Object.entries(
        filas.reduce<Record<string, Fila[]>>((acc, f) => {
          const nombre = (f.datos?.[colPersonaje.key] ?? "").trim() || t("noCharacter");
          (acc[nombre] ??= []).push(f);
          return acc;
        }, {})
      ).sort(([a], [b]) => a.localeCompare(b, "es"))
    : null;

  return (
    <>
      {filas.length === 0 ? (
        <div className="hp-tabla-empty">
          <span className="hex"></span>
          <p>{t("emptyTitle")}</p>
          {editable && <button className="cp-btn cp-btn-acc" onClick={onCrear}>{t("addFirstRow")}</button>}
        </div>
      ) : grupos ? (
        grupos.map(([nombre, fs]) => (
          <div className="hp-gal-group" key={nombre}>
            <div className="hp-gal-group-head">
              <span className="hex"></span>
              <span>{nombre}</span>
              <span className="hp-gal-group-count">{fs.length}</span>
            </div>
            <div className="hp-fe-grid">{fs.map(Tarjeta)}</div>
          </div>
        ))
      ) : (
        <div className="hp-fe-grid">{filas.map(Tarjeta)}</div>
      )}
      {editable && filas.length > 0 && (
        <div className="hp-actions">
          <button className="cp-btn cp-btn-acc" onClick={onCrear}>{t("addRow")}</button>
        </div>
      )}
    </>
  );
}

// ---- Control de generador por jornada ----
// Lo que un gaffer necesita ver de un vistazo no son cuatro números de
// kW sueltos en una fila — es "¿cuánto margen me queda hoy?". Una barra
// de capacidad (consumido vs. disponible) y otra de combustible
// (inicio → fin) dicen eso en un segundo; una tabla no.
function ControlGenerador({
  filas,
  editable,
  onCrear,
  onGuardar,
  onBorrar,
}: {
  filas: Fila[];
  editable: boolean;
  onCrear: () => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");

  function set(f: Fila, key: string, v: string) {
    onGuardar(f.id, { ...f.datos, [key]: v }, f);
  }

  function num(f: Fila, key: string): number | null {
    const v = parseFloat(f.datos?.[key] ?? "");
    return isNaN(v) ? null : v;
  }

  const ordenadas = [...filas].sort((a, b) => (b.datos?.jornada ?? "").localeCompare(a.datos?.jornada ?? ""));

  function Tarjeta(f: Fila) {
    const disp = num(f, "kw_disponibles");
    const cons = num(f, "kw_consumidos");
    const pctKw = disp && disp > 0 ? Math.min(100, ((cons ?? 0) / disp) * 100) : null;
    const tonoKw = pctKw === null ? "neutral" : pctKw >= 90 ? "bad" : pctKw >= 70 ? "warn" : "ok";

    const ini = num(f, "combustible_inicio");
    const fin = num(f, "combustible_fin");
    const pctComb = ini && ini > 0 && fin !== null ? Math.min(100, (fin / ini) * 100) : null;
    const tonoComb = pctComb === null ? "neutral" : pctComb <= 15 ? "bad" : pctComb <= 35 ? "warn" : "ok";

    return (
      <div className="hp-gen-card" key={f.id}>
        <div className="hp-gen-head">
          <input
            type="date"
            className="hp-gen-fecha"
            defaultValue={f.datos?.jornada ?? ""}
            readOnly={!editable}
            onBlur={(e) => set(f, "jornada", e.target.value)}
          />
          <input
            className="hp-gen-loc"
            defaultValue={f.datos?.localizacion ?? ""}
            placeholder={t("noScene")}
            readOnly={!editable}
            onBlur={(e) => set(f, "localizacion", e.target.value)}
          />
          {editable && <button className="hp-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>}
        </div>

        <div className="hp-gen-gauge">
          <div className="hp-gen-gauge-label">
            <span>kW</span>
            <span className="hp-gen-gauge-nums">
              <input type="number" defaultValue={f.datos?.kw_consumidos ?? ""} readOnly={!editable} onBlur={(e) => set(f, "kw_consumidos", e.target.value)} />
              {" / "}
              <input type="number" defaultValue={f.datos?.kw_disponibles ?? ""} readOnly={!editable} onBlur={(e) => set(f, "kw_disponibles", e.target.value)} />
            </span>
          </div>
          <div className="hp-gen-bar">
            <div className={`hp-gen-bar-fill tono-${tonoKw}`} style={{ width: `${pctKw ?? 0}%` }} />
          </div>
        </div>

        <div className="hp-gen-gauge">
          <div className="hp-gen-gauge-label">
            <span>{t("genFuel")}</span>
            <span className="hp-gen-gauge-nums">
              <input type="number" defaultValue={f.datos?.combustible_inicio ?? ""} readOnly={!editable} onBlur={(e) => set(f, "combustible_inicio", e.target.value)} />
              {" → "}
              <input type="number" defaultValue={f.datos?.combustible_fin ?? ""} readOnly={!editable} onBlur={(e) => set(f, "combustible_fin", e.target.value)} />
            </span>
          </div>
          <div className="hp-gen-bar">
            <div className={`hp-gen-bar-fill tono-${tonoComb}`} style={{ width: `${pctComb ?? 100}%` }} />
          </div>
        </div>

        <textarea
          className="hp-gen-incidencias"
          defaultValue={f.datos?.incidencias ?? ""}
          placeholder={t("genIncidencias")}
          readOnly={!editable}
          onBlur={(e) => set(f, "incidencias", e.target.value)}
          rows={2}
        />
      </div>
    );
  }

  return (
    <>
      {filas.length === 0 ? (
        <div className="hp-tabla-empty">
          <span className="hex"></span>
          <p>{t("emptyTitle")}</p>
          {editable && <button className="cp-btn cp-btn-acc" onClick={onCrear}>{t("addFirstRow")}</button>}
        </div>
      ) : (
        <div className="hp-gen-grid">{ordenadas.map(Tarjeta)}</div>
      )}
      {editable && filas.length > 0 && (
        <div className="hp-actions">
          <button className="cp-btn cp-btn-acc" onClick={onCrear}>{t("addRow")}</button>
        </div>
      )}
    </>
  );
}

// ===========================================================================
// SONORIZACIÓN FINAL — checklist de mezcla por formato de entrega
// Nico rebotó 3 veces la tabla plana pidiendo explícitamente abandonar el
// patrón tabla/checklist genérico: una tarjeta por formato de entrega, con
// sus specs objetivo arriba y un checklist de QC real con progreso visible
// ("4/7 verificado"), no columnas sueltas.
// ===========================================================================
type QcItem = { item: string; verificado: string };

function qcProgreso(items: QcItem[]): { verificados: number; total: number } {
  const total = items.length;
  const verificados = items.filter((it) => it.verificado === "Sí").length;
  return { verificados, total };
}

const FORMATO_ACCENT: Record<string, string> = {
  "Stereo 2.0": "var(--cyan)",
  "5.1 Surround": "var(--violet)",
  "M&E (Music & Effects)": "var(--gold)",
  DCP: "var(--indigo)",
  "Streaming / Broadcast": "var(--orange)",
};

const FORMATO_ICON: Record<string, IconName> = {
  "Stereo 2.0": "sound",
  "5.1 Surround": "sound",
  "M&E (Music & Effects)": "sliders",
  DCP: "film",
  "Streaming / Broadcast": "cloud",
};

const QC_SUGERIDOS: Record<string, string[]> = {
  "Stereo 2.0": [
    "Loudness integrado dentro del target (LUFS)",
    "True peak dentro del límite (dBTP)",
    "Fase mono-compatible verificada",
    "Sync de audio/video verificado en todo el metraje",
    "Sin clipping ni distorsión en picos",
    "Fade in/out de cabeza y cola correctos",
    "Exportado en el formato/contenedor pedido",
  ],
  "5.1 Surround": [
    "Loudness integrado dentro del target (LUFS)",
    "True peak por canal dentro del límite (dBTP)",
    "Downmix a estéreo revisado (fase, sin cancelaciones)",
    "LFE dentro del rango (sin exceso de graves)",
    "Paneo e imagen surround consistentes",
    "Sync de audio/video verificado en todo el metraje",
    "Exportado en el formato/contenedor pedido",
  ],
  "M&E (Music & Effects)": [
    "Diálogo completamente removido (sin residuos)",
    "Música y efectos balanceados sin el diálogo",
    "Loudness integrado dentro del target (LUFS)",
    "Sync de audio/video verificado en todo el metraje",
    "Sin huecos donde había diálogo (efectos de ambiente cubren)",
    "Exportado en el formato/contenedor pedido",
  ],
  DCP: [
    "Loudness/nivel de referencia de sala verificado",
    "Canales mapeados correctamente (5.1/7.1 según spec del DCP)",
    "Sync de audio/video verificado en todo el metraje",
    "Sample rate y bit depth exactos al spec DCP (48kHz/24-bit)",
    "Sin clipping ni distorsión en picos",
    "Exportado y encapsulado según spec del laboratorio/festival",
  ],
  "Streaming / Broadcast": [
    "Loudness integrado dentro del target de la plataforma (LUFS)",
    "True peak dentro del límite de la plataforma (dBTP)",
    "Sync de audio/video verificado en todo el metraje",
    "Metadata de loudness embebida (si la plataforma la pide)",
    "Sin clipping ni distorsión en picos",
    "Exportado en el formato/contenedor pedido por la plataforma",
  ],
};

function ChecklistMezclaBoard({
  columnas,
  filas,
  editable,
  onCrear,
  onGuardar,
  onBorrar,
}: {
  columnas: Columna[];
  filas: Fila[];
  editable: boolean;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const colFormato = columnas.find((c) => c.key === "formato");
  const colSpec = columnas.find((c) => c.key === "spec_objetivo");
  const colFormatoTec = columnas.find((c) => c.key === "formato_tecnico");
  const colQc = columnas.find((c) => c.key === "qc_items");
  const colEstado = columnas.find((c) => c.key === "estado");
  const colNotas = columnas.find((c) => c.key === "notas");
  const formatosUsados = new Set(filas.map((f) => f.datos?.[colFormato?.key ?? "formato"] ?? ""));
  const formatosDisponibles = (colFormato?.opciones ?? []).filter((op) => !formatosUsados.has(op));

  function set(f: Fila, key: string, v: string) {
    onGuardar(f.id, { ...f.datos, [key]: v }, f);
  }

  function agregarFormato(formato: string) {
    const sugeridos = QC_SUGERIDOS[formato] ?? [];
    const qc: QcItem[] = sugeridos.map((item) => ({ item, verificado: "No" }));
    onCrear({ formato, qc_items: JSON.stringify(qc) });
  }

  const totalFormatos = filas.length;
  const formatosCompletos = filas.filter((f) => {
    const qc = parseArr<QcItem>(f.datos?.[colQc?.key ?? "qc_items"]);
    const { verificados, total } = qcProgreso(qc);
    return total > 0 && verificados === total;
  }).length;
  const qcGlobal = filas.reduce(
    (acc, f) => {
      const { verificados, total } = qcProgreso(parseArr<QcItem>(f.datos?.[colQc?.key ?? "qc_items"]));
      return { verificados: acc.verificados + verificados, total: acc.total + total };
    },
    { verificados: 0, total: 0 }
  );
  const pctGlobal = qcGlobal.total > 0 ? Math.round((qcGlobal.verificados / qcGlobal.total) * 100) : 0;

  return (
    <div className="hp-mezcla-wrap">
      {totalFormatos > 0 && (
        <div className="hp-mezcla-resumen">
          <div className="hp-mezcla-resumen-stat">
            <span className="hp-mezcla-resumen-n">{formatosCompletos}/{totalFormatos}</span>
            <span className="hp-mezcla-resumen-l">formatos completos</span>
          </div>
          <div className="hp-mezcla-resumen-bar"><div className="hp-mezcla-resumen-bar-fill" style={{ width: `${pctGlobal}%` }} /></div>
          <span className="hp-mezcla-resumen-pct">{pctGlobal}% QC verificado en total</span>
        </div>
      )}
      <div className="hp-mezcla-grid">
        {filas.map((f) => {
          const formato = f.datos?.[colFormato?.key ?? "formato"] ?? "";
          const accent = FORMATO_ACCENT[formato] ?? "var(--acc)";
          const icono: IconName = FORMATO_ICON[formato] ?? "sound";
          const qc = parseArr<QcItem>(f.datos?.[colQc?.key ?? "qc_items"]);
          const { verificados, total } = qcProgreso(qc);
          const pct = total > 0 ? Math.round((verificados / total) * 100) : 0;
          const completo = total > 0 && verificados === total;

          function setQc(next: QcItem[]) {
            set(f, colQc?.key ?? "qc_items", JSON.stringify(next));
          }
          function toggleItem(idx: number) {
            if (!editable) return;
            const next = qc.map((it, i) => (i === idx ? { ...it, verificado: it.verificado === "Sí" ? "No" : "Sí" } : it));
            setQc(next);
          }
          function agregarItem() {
            setQc([...qc, { item: "", verificado: "No" }]);
          }
          function borrarItem(idx: number) {
            setQc(qc.filter((_, i) => i !== idx));
          }

          return (
            <div className={`hp-mezcla-card${completo ? " on" : ""}`} key={f.id} style={{ "--formato-accent": accent } as React.CSSProperties}>
              <div className="hp-mezcla-head">
                <span className="hp-mezcla-icono" style={{ color: accent }}><Icon name={icono} /></span>
                <span className="hp-mezcla-formato">{formato || "—"}</span>
                {editable && <button className="hp-del" onClick={() => onBorrar(f.id)} title="Eliminar">✕</button>}
              </div>

              <div className="hp-mezcla-progreso">
                <div className="hp-mezcla-bar"><div className="hp-mezcla-bar-fill" style={{ width: `${pct}%` }} /></div>
                <span className="hp-mezcla-progreso-txt">{verificados}/{total} verificado{total === 1 ? "" : "s"}</span>
              </div>

              {colEstado && (
                <EstadoSeg
                  valor={f.datos?.[colEstado.key] ?? ""}
                  opciones={colEstado.opciones ?? []}
                  onPick={(v) => set(f, colEstado.key, v)}
                  editable={editable}
                  color
                />
              )}

              <div className="hp-mezcla-specs">
                {colSpec && (
                  <textarea
                    className="hp-mezcla-spec"
                    defaultValue={f.datos?.[colSpec.key] ?? ""}
                    placeholder={colSpec.label}
                    readOnly={!editable}
                    onBlur={(e) => set(f, colSpec.key, e.target.value)}
                    rows={2}
                  />
                )}
                {colFormatoTec && (
                  <input
                    className="hp-mezcla-tec"
                    defaultValue={f.datos?.[colFormatoTec.key] ?? ""}
                    placeholder={colFormatoTec.label}
                    readOnly={!editable}
                    onBlur={(e) => set(f, colFormatoTec.key, e.target.value)}
                  />
                )}
              </div>

              <div className="hp-mezcla-qc">
                <span className="hp-mezcla-qc-label">Checklist de QC</span>
                {qc.map((it, idx) => (
                  <div className={`hp-mezcla-qc-item${it.verificado === "Sí" ? " on" : ""}`} key={idx}>
                    <button
                      type="button"
                      className="hp-mezcla-qc-check"
                      onClick={() => toggleItem(idx)}
                      disabled={!editable}
                      aria-pressed={it.verificado === "Sí"}
                      title={it.verificado === "Sí" ? "Verificado" : "Marcar como verificado"}
                    >
                      {it.verificado === "Sí" ? "✓" : ""}
                    </button>
                    <input
                      className="hp-mezcla-qc-text"
                      defaultValue={it.item}
                      placeholder="Ítem de QC"
                      readOnly={!editable}
                      onBlur={(e) => {
                        const next = qc.map((q, i) => (i === idx ? { ...q, item: e.target.value } : q));
                        setQc(next);
                      }}
                    />
                    {editable && (
                      <button className="hp-mezcla-qc-del" onClick={() => borrarItem(idx)} title="Eliminar ítem">✕</button>
                    )}
                  </div>
                ))}
                {editable && (
                  <button className="hp-mezcla-qc-add" onClick={agregarItem}>+ Agregar ítem de QC</button>
                )}
              </div>

              {colNotas && (
                <textarea
                  className="hp-mezcla-notas"
                  defaultValue={f.datos?.[colNotas.key] ?? ""}
                  placeholder={colNotas.label}
                  readOnly={!editable}
                  onBlur={(e) => set(f, colNotas.key, e.target.value)}
                  rows={2}
                />
              )}
            </div>
          );
        })}
      </div>

      {editable && formatosDisponibles.length > 0 && (
        <div className="hp-mezcla-agregar">
          <span className="hp-mezcla-agregar-label">Agregar tarjeta de formato</span>
          <div className="hp-mezcla-agregar-row">
            {formatosDisponibles.map((formato) => {
              const accent = FORMATO_ACCENT[formato] ?? "var(--acc)";
              const icono: IconName = FORMATO_ICON[formato] ?? "sound";
              return (
                <button
                  key={formato}
                  className="hp-mezcla-agregar-btn"
                  style={{ "--formato-accent": accent } as React.CSSProperties}
                  onClick={() => agregarFormato(formato)}
                >
                  <Icon name={icono} /> {formato}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {filas.length === 0 && !editable && (
        <div className="hp-tabla-empty">
          <span className="hex"></span>
          <p>Sin tarjetas de formato todavía.</p>
        </div>
      )}
    </div>
  );
}

// ===========================================================================
// TAREAS ADMINISTRATIVAS DIARIAS — Asistencia de producción
// Patrón elegido (ver dossier §6/§9): tablero agrupado por URGENCIA real
// (Vencidas / Hoy / Esta semana / Más adelante / Sin fecha) en vez de por
// categoría fija o de lista plana — la Asistencia de producción no revisa
// "todos los pagos juntos", revisa "qué se vence ya" sin importar si es un
// trámite, un pago o un seguro; la categoría queda como acento visual de la
// tarjeta (badge+icono por color de sistema-diseno), no como agrupador.
// Cada tarjeta trae de un vistazo: categoría, prioridad, vencimiento,
// responsable y progreso de subtareas — se abre para ver/editar subtareas,
// notas y adjunto (mismo mecanismo de JSON embebido que QcItem en
// ChecklistMezclaBoard, reusado para subtareas con checkbox).
// ===========================================================================
type SubtareaItem = { item: string; hecha: string };

function subtareasProgreso(items: SubtareaItem[]): { hechas: number; total: number } {
  const total = items.length;
  const hechas = items.filter((it) => it.hecha === "Sí").length;
  return { hechas, total };
}

const TAREA_CATEGORIA_ACCENT: Record<string, string> = {
  "Trámites": "var(--blue)",
  "Pagos": "var(--gold)",
  "Seguros": "var(--teal)",
  "Permisos": "var(--violet)",
  "Documentación legal": "var(--rose)",
  "Logística administrativa": "var(--lime)",
};

const TAREA_CATEGORIA_ICON: Record<string, IconName> = {
  "Trámites": "id-card",
  "Pagos": "briefcase",
  "Seguros": "shield",
  "Permisos": "key",
  "Documentación legal": "file-text",
  "Logística administrativa": "folder",
};

const TAREA_PRIORIDAD_TONO: Record<string, string> = {
  Alta: "var(--rose)",
  Media: "var(--amber)",
  Baja: "var(--muted)",
};

function diasHasta(fechaIso: string): number | null {
  if (!fechaIso) return null;
  const hoy = new Date(); hoy.setHours(0, 0, 0, 0);
  const d = new Date(fechaIso + "T00:00:00");
  if (Number.isNaN(d.getTime())) return null;
  return Math.round((d.getTime() - hoy.getTime()) / 86400000);
}

type UrgenciaGrupo = { key: string; label: string; tono: string };
const URGENCIA_GRUPOS: UrgenciaGrupo[] = [
  { key: "vencida", label: "Vencidas", tono: "var(--rose)" },
  { key: "hoy", label: "Hoy", tono: "var(--amber)" },
  { key: "semana", label: "Esta semana", tono: "var(--sky)" },
  { key: "despues", label: "Más adelante", tono: "var(--muted)" },
  { key: "sinfecha", label: "Sin fecha", tono: "var(--muted)" },
];

function urgenciaDeFila(vencimiento: string, estado: string): string {
  if (estado === "Hecha") return "despues"; // hechas no urgen, se agrupan abajo igual
  const dias = diasHasta(vencimiento);
  if (dias === null) return "sinfecha";
  if (dias < 0) return "vencida";
  if (dias === 0) return "hoy";
  if (dias <= 7) return "semana";
  return "despues";
}

function TareasAdminBoard({
  columnas,
  filas,
  editable,
  departamento,
  herramientaId,
  onCrear,
  onGuardar,
  onBorrar,
}: {
  columnas: Columna[];
  filas: Fila[];
  editable: boolean;
  departamento: string;
  herramientaId: string;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const colTarea = columnas.find((c) => c.key === "tarea");
  const colCategoria = columnas.find((c) => c.key === "categoria");
  const colPrioridad = columnas.find((c) => c.key === "prioridad");
  const colVencimiento = columnas.find((c) => c.key === "vencimiento");
  const colResponsable = columnas.find((c) => c.key === "responsable");
  const colEstado = columnas.find((c) => c.key === "estado");
  const colSub = columnas.find((c) => c.key === "subtareas");
  const colNotas = columnas.find((c) => c.key === "notas");
  const [abierta, setAbierta] = useState<string | null>(null);

  function set(f: Fila, key: string, v: string) {
    // No mergear acá contra f.datos (instantánea cerrada en el render donde
    // se montó el handler): guardarFila ya hace `{ ...fresh, ...cambios }`
    // contra el dato más reciente conocido de la fila. Si mandamos acá todo
    // el objeto f.datos como "cambios", pisamos ediciones concurrentes de
    // otros campos hechas entre el render y este guardado (bug real QA 25/11:
    // responsable + subtarea casi simultáneos se pisaban entre sí).
    onGuardar(f.id, { [key]: v }, f);
  }

  const totalTareas = filas.length;
  const totalHechas = filas.filter((f) => f.datos?.[colEstado?.key ?? "estado"] === "Hecha").length;

  const grupos = URGENCIA_GRUPOS.map((g) => ({
    ...g,
    filas: filas.filter(
      (f) =>
        urgenciaDeFila(f.datos?.[colVencimiento?.key ?? "vencimiento"] ?? "", f.datos?.[colEstado?.key ?? "estado"] ?? "") === g.key
    ),
  })).filter((g) => g.filas.length > 0);

  return (
    <div className="hp-tad-wrap">
      {totalTareas > 0 && (
        <div className="hp-tad-resumen">
          <div className="hp-tad-resumen-stat">
            <span className="hp-tad-resumen-n">{totalHechas}/{totalTareas}</span>
            <span className="hp-tad-resumen-l">gestiones resueltas</span>
          </div>
          <div className="hp-tad-resumen-bar">
            <div className="hp-tad-resumen-bar-fill" style={{ width: `${totalTareas ? Math.round((totalHechas / totalTareas) * 100) : 0}%` }} />
          </div>
        </div>
      )}

      {grupos.map((g) => (
        <div className="hp-tad-grupo" key={g.key}>
          <div className="hp-tad-grupo-head" style={{ "--urg-tono": g.tono } as React.CSSProperties}>
            <span className="hp-tad-grupo-dot" />
            <span className="hp-tad-grupo-label">{g.label}</span>
            <span className="hp-tad-grupo-n">{g.filas.length}</span>
          </div>
          <div className="hp-tad-grid">
            {g.filas.map((f) => {
              const categoria = f.datos?.[colCategoria?.key ?? "categoria"] ?? "";
              const prioridad = f.datos?.[colPrioridad?.key ?? "prioridad"] ?? "";
              const estado = f.datos?.[colEstado?.key ?? "estado"] ?? "";
              const vencimiento = f.datos?.[colVencimiento?.key ?? "vencimiento"] ?? "";
              const accent = TAREA_CATEGORIA_ACCENT[categoria] ?? "var(--acc)";
              const icono: IconName = TAREA_CATEGORIA_ICON[categoria] ?? "folder";
              const sub = parseArr<SubtareaItem>(f.datos?.[colSub?.key ?? "subtareas"]);
              const { hechas, total } = subtareasProgreso(sub);
              const abiertaAqui = abierta === f.id;

              function setSub(next: SubtareaItem[]) {
                set(f, colSub?.key ?? "subtareas", JSON.stringify(next));
              }
              function toggleSub(idx: number) {
                if (!editable) return;
                setSub(sub.map((it, i) => (i === idx ? { ...it, hecha: it.hecha === "Sí" ? "No" : "Sí" } : it)));
              }
              function agregarSub() {
                setSub([...sub, { item: "", hecha: "No" }]);
              }
              function borrarSub(idx: number) {
                setSub(sub.filter((_, i) => i !== idx));
              }

              return (
                <div
                  className={`hp-tad-card${estado === "Hecha" ? " on" : ""}`}
                  key={f.id}
                  style={{ "--cat-accent": accent } as React.CSSProperties}
                >
                  <button
                    type="button"
                    className="hp-tad-card-head"
                    onClick={() => setAbierta(abiertaAqui ? null : f.id)}
                  >
                    <span className="hp-tad-card-icono" style={{ color: accent }}><Icon name={icono} /></span>
                    <span className="hp-tad-card-titulo">{f.datos?.[colTarea?.key ?? "tarea"] || "Sin título"}</span>
                    <span className="hp-tad-card-chev"><Icon name={abiertaAqui ? "chevron-up" : "chevron-down"} /></span>
                  </button>

                  <div className="hp-tad-card-meta">
                    <span className="hp-tad-chip" style={{ "--chip-accent": accent } as React.CSSProperties}>{categoria || "—"}</span>
                    {prioridad && (
                      <span className="hp-tad-prioridad" style={{ color: TAREA_PRIORIDAD_TONO[prioridad] ?? "var(--muted)" }}>
                        ● {prioridad}
                      </span>
                    )}
                    {vencimiento && <span className="hp-tad-fecha"><Icon name="clock" /> {vencimiento}</span>}
                  </div>

                  {total > 0 && (
                    <div className="hp-tad-progreso">
                      <div className="hp-tad-bar"><div className="hp-tad-bar-fill" style={{ width: `${Math.round((hechas / total) * 100)}%`, background: accent }} /></div>
                      <span className="hp-tad-progreso-txt">{hechas}/{total} subtareas</span>
                    </div>
                  )}

                  {colEstado && (
                    <EstadoSeg
                      valor={estado}
                      opciones={colEstado.opciones ?? []}
                      onPick={(v) => set(f, colEstado.key, v)}
                      editable={editable}
                      color
                    />
                  )}

                  {abiertaAqui && (
                    <div className="hp-tad-detalle" key={f.id}>
                      {colTarea && (
                        <input
                          className="hp-tad-input hp-tad-input-titulo"
                          defaultValue={f.datos?.[colTarea.key] ?? ""}
                          placeholder={colTarea.label}
                          readOnly={!editable}
                          onBlur={(e) => set(f, colTarea.key, e.target.value)}
                        />
                      )}
                      {colCategoria && (
                        <EstadoSeg
                          valor={categoria}
                          opciones={colCategoria.opciones ?? []}
                          onPick={(v) => set(f, colCategoria.key, v)}
                          editable={editable}
                          chip
                        />
                      )}
                      {colPrioridad && (
                        <EstadoSeg
                          valor={prioridad}
                          opciones={colPrioridad.opciones ?? []}
                          onPick={(v) => set(f, colPrioridad.key, v)}
                          editable={editable}
                          chip
                        />
                      )}
                      {colResponsable && (
                        <input
                          className="hp-tad-input"
                          defaultValue={f.datos?.[colResponsable.key] ?? ""}
                          placeholder={colResponsable.label}
                          readOnly={!editable}
                          onBlur={(e) => set(f, colResponsable.key, e.target.value)}
                        />
                      )}
                      {colVencimiento && (
                        <input
                          type="date"
                          className="hp-tad-input"
                          defaultValue={f.datos?.[colVencimiento.key] ?? ""}
                          readOnly={!editable}
                          onChange={(e) => editable && set(f, colVencimiento.key, e.target.value)}
                        />
                      )}

                      <div className="hp-tad-sub">
                        <span className="hp-tad-sub-label">Subtareas</span>
                        {sub.map((it, idx) => (
                          <div className={`hp-tad-sub-item${it.hecha === "Sí" ? " on" : ""}`} key={idx}>
                            <button
                              type="button"
                              className="hp-tad-sub-check"
                              onClick={() => toggleSub(idx)}
                              disabled={!editable}
                              aria-pressed={it.hecha === "Sí"}
                            >
                              {it.hecha === "Sí" ? "✓" : ""}
                            </button>
                            <input
                              className="hp-tad-sub-text"
                              defaultValue={it.item}
                              placeholder="Subtarea"
                              readOnly={!editable}
                              onBlur={(e) => {
                                const next = sub.map((s, i) => (i === idx ? { ...s, item: e.target.value } : s));
                                setSub(next);
                              }}
                            />
                            {editable && <button className="hp-tad-sub-del" onClick={() => borrarSub(idx)} title="Eliminar">✕</button>}
                          </div>
                        ))}
                        {editable && <button className="hp-tad-sub-add" onClick={agregarSub}>+ Agregar subtarea</button>}
                      </div>

                      {colNotas && (
                        <textarea
                          className="hp-tad-notas"
                          defaultValue={f.datos?.[colNotas.key] ?? ""}
                          placeholder={colNotas.label}
                          readOnly={!editable}
                          onBlur={(e) => set(f, colNotas.key, e.target.value)}
                          rows={2}
                        />
                      )}

                      <div className="hp-tad-adjunto">
                        <span className="hp-tad-adjunto-label">Adjunto</span>
                        <ArchivoCell
                          path={f.datos?.["adjunto"] ?? ""}
                          editable={editable}
                          departamento={departamento}
                          herramientaId={herramientaId}
                          filaId={f.id}
                          colKey="adjunto"
                          onSave={(v) => set(f, "adjunto", v)}
                        />
                      </div>

                      {editable && (
                        <button className="hp-tad-borrar" onClick={() => onBorrar(f.id)}>Eliminar tarea</button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      ))}

      {editable && (
        <button className="hp-tad-nueva" onClick={() => onCrear({ estado: "Pendiente", prioridad: "Media" })}>
          <Icon name="plus" /> Nueva tarea administrativa
        </button>
      )}

      {filas.length === 0 && !editable && (
        <div className="hp-tabla-empty">
          <span className="hex"></span>
          <p>Sin tareas administrativas todavía.</p>
        </div>
      )}
    </div>
  );
}
// CHECKLIST DE WRAP — transversal, General (cualquier integrante)
// Una tarjeta por departamento+jornada. Mismo mecanismo de precarga que
// QC_SUGERIDOS (post-checklist-mezcla), pero disparado por DEPARTAMENTO en
// vez de por formato, y agrupado visualmente por categoría (Equipo/Espacio/
// Documentación) en vez de una lista plana — el wrap de Fotografía (tarjetas,
// baterías, ópticas) no se lee igual que el de Arte (attrezzo, decorado,
// compromiso de restauración con el propietario de la locación).
// Patrón elegido (de 3 evaluados): (a) tabla plana con columnas fijas —
// descartado, cada depto tiene ítems distintos y no son columnas, son filas
// de una sub-lista; (b) línea de tiempo del día — descartado, el wrap no
// tiene orden temporal entre departamentos, cada uno cierra en paralelo;
// (c) tarjetas por departamento con checklist categorizado interno + badge
// de progreso y "Set liberado" — elegido, porque es exactamente cómo lo vive
// Producción: un vistazo a qué departamentos ya liberaron el set, y el
// detalle categorizado solo importa cuando entrás a corregir algo puntual.
type WrapItem = { categoria: string; item: string; hecho: string };

function wrapProgreso(items: WrapItem[]): { hechos: number; total: number } {
  const total = items.length;
  const hechos = items.filter((it) => it.hecho === "Sí").length;
  return { hechos, total };
}

const WRAP_CATEGORIAS = ["Equipo", "Espacio", "Documentación"] as const;

const WRAP_ACCENT: Record<string, string> = {
  "Dirección": "var(--blue)",
  "Producción": "var(--amber)",
  "Fotografía": "var(--sky)",
  "Arte": "var(--violet)",
  "Sonido": "var(--teal)",
  "Vestuario/Maquillaje": "var(--pink)",
  "Reparto": "var(--rose)",
  "Making of": "var(--orange)",
};

const WRAP_ICON: Record<string, IconName> = {
  "Dirección": "film",
  "Producción": "briefcase",
  "Fotografía": "camera",
  "Arte": "palette",
  "Sonido": "sound",
  "Vestuario/Maquillaje": "users",
  "Reparto": "users",
  "Making of": "megaphone",
};

// Ítems comunes a cualquier departamento (siempre se agregan a la precarga).
const WRAP_COMUN: WrapItem[] = [
  { categoria: "Espacio", item: "Set/localización verificado por el responsable antes de irse", hecho: "No" },
  { categoria: "Documentación", item: "Material entregado a Producción (tarjetas/archivos/partes) confirmado", hecho: "No" },
  { categoria: "Documentación", item: "Incidencias del día reportadas, si hubo", hecho: "No" },
];

// Ítems específicos por departamento — reales y distintos entre sí, no una
// plantilla genérica repetida con el nombre del depto cambiado.
const WRAP_SUGERIDOS: Record<string, WrapItem[]> = {
  "Fotografía": [
    { categoria: "Equipo", item: "Cámaras devueltas a casa de alquiler / almacén", hecho: "No" },
    { categoria: "Equipo", item: "Ópticas revisadas y guardadas en sus maletas", hecho: "No" },
    { categoria: "Equipo", item: "Baterías puestas a cargar o devueltas", hecho: "No" },
    { categoria: "Equipo", item: "Tarjetas de medios descargadas y verificadas por checksum", hecho: "No" },
    { categoria: "Equipo", item: "Monitores y video-assist desconectados y guardados", hecho: "No" },
    { categoria: "Espacio", item: "Set de cámara desmontado (trípodes, dolly, raíles)", hecho: "No" },
    { categoria: "Documentación", item: "Reporte de cámara del día entregado a Producción", hecho: "No" },
    { categoria: "Documentación", item: "Lista de material dañado o perdido, si hubo", hecho: "No" },
  ],
  "Arte": [
    { categoria: "Equipo", item: "Herramientas de attrezzo devueltas al taller", hecho: "No" },
    { categoria: "Equipo", item: "Inventario de piezas de alquiler revisado contra la lista de salida", hecho: "No" },
    { categoria: "Espacio", item: "Decorado restaurado a condición original (compromiso con el propietario de la locación)", hecho: "No" },
    { categoria: "Espacio", item: "Fotos de 'antes' comparadas con el estado de salida", hecho: "No" },
    { categoria: "Espacio", item: "Objetos sensibles/frágiles embalados y guardados bajo llave", hecho: "No" },
    { categoria: "Documentación", item: "Parte de daños o desgaste de attrezzo entregado a Producción", hecho: "No" },
    { categoria: "Documentación", item: "Inventario de arte actualizado para la próxima jornada", hecho: "No" },
  ],
  "Sonido": [
    { categoria: "Equipo", item: "Micrófonos y petacas devueltos y cargando", hecho: "No" },
    { categoria: "Equipo", item: "Grabadora descargada y backup 3-2-1 verificado", hecho: "No" },
    { categoria: "Equipo", item: "Cableado y pértigas revisados y guardados", hecho: "No" },
    { categoria: "Documentación", item: "Reporte de sonido del día (notas de toma) entregado a Producción", hecho: "No" },
  ],
  "Producción": [
    { categoria: "Documentación", item: "Parte de producción del día cerrado y firmado", hecho: "No" },
    { categoria: "Documentación", item: "Horas extra y descansos del equipo registrados", hecho: "No" },
    { categoria: "Espacio", item: "Cierre de locación confirmado con el propietario/ayuntamiento", hecho: "No" },
  ],
  "Vestuario/Maquillaje": [
    { categoria: "Equipo", item: "Vestuario revisado, lavado si corresponde y colgado por personaje", hecho: "No" },
    { categoria: "Equipo", item: "Productos de maquillaje/caracterización guardados y repuestos anotados", hecho: "No" },
    { categoria: "Documentación", item: "Fotos de continuidad de vestuario/maquillaje del día archivadas", hecho: "No" },
  ],
  "Reparto": [
    { categoria: "Documentación", item: "Marcas de continuidad física del día registradas", hecho: "No" },
  ],
  "Making of": [
    { categoria: "Equipo", item: "Tarjetas de BTS descargadas y respaldadas", hecho: "No" },
    { categoria: "Documentación", item: "Restricciones de uso del material del día confirmadas", hecho: "No" },
  ],
  "Dirección": [
    { categoria: "Documentación", item: "Decisiones de visionado/dailies del día cerradas", hecho: "No" },
  ],
};

function WrapBoard({
  columnas,
  filas,
  editable,
  onCrear,
  onGuardar,
  onBorrar,
}: {
  columnas: Columna[];
  filas: Fila[];
  editable: boolean;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const colDepto = columnas.find((c) => c.key === "departamento");
  const colFecha = columnas.find((c) => c.key === "fecha");
  const colItems = columnas.find((c) => c.key === "items");
  const colIncidencias = columnas.find((c) => c.key === "incidencias");
  const colMaterial = columnas.find((c) => c.key === "material_entregado");
  const colResponsable = columnas.find((c) => c.key === "responsable");
  const colEstado = columnas.find((c) => c.key === "estado");

  const deptosUsados = new Set(filas.map((f) => f.datos?.[colDepto?.key ?? "departamento"] ?? ""));
  const deptosDisponibles = (colDepto?.opciones ?? []).filter((op) => !deptosUsados.has(op));

  function set(f: Fila, key: string, v: string) {
    onGuardar(f.id, { ...f.datos, [key]: v }, f);
  }

  function agregarDepto(depto: string) {
    const items = [...WRAP_COMUN, ...(WRAP_SUGERIDOS[depto] ?? [])];
    onCrear({ departamento: depto, items: JSON.stringify(items), estado: "Pendiente" });
  }

  const totalDeptos = filas.length;
  const deptosLiberados = filas.filter((f) => f.datos?.[colEstado?.key ?? "estado"] === "Set liberado").length;
  const wrapGlobal = filas.reduce(
    (acc, f) => {
      const { hechos, total } = wrapProgreso(parseArr<WrapItem>(f.datos?.[colItems?.key ?? "items"]));
      return { hechos: acc.hechos + hechos, total: acc.total + total };
    },
    { hechos: 0, total: 0 }
  );
  const pctGlobal = wrapGlobal.total > 0 ? Math.round((wrapGlobal.hechos / wrapGlobal.total) * 100) : 0;

  return (
    <div className="hp-wrap-wrap">
      {totalDeptos > 0 && (
        <div className="hp-wrap-resumen">
          <div className="hp-wrap-resumen-stat">
            <span className="hp-wrap-resumen-n">{deptosLiberados}/{totalDeptos}</span>
            <span className="hp-wrap-resumen-l">deptos. con set liberado</span>
          </div>
          <div className="hp-wrap-resumen-bar"><div className="hp-wrap-resumen-bar-fill" style={{ width: `${pctGlobal}%` }} /></div>
          <span className="hp-wrap-resumen-pct">{pctGlobal}% de ítems de wrap confirmados en total</span>
        </div>
      )}

      <div className="hp-wrap-grid">
        {filas.map((f) => {
          const depto = f.datos?.[colDepto?.key ?? "departamento"] ?? "";
          const accent = WRAP_ACCENT[depto] ?? "var(--acc)";
          const icono: IconName = WRAP_ICON[depto] ?? "checklist";
          const items = parseArr<WrapItem>(f.datos?.[colItems?.key ?? "items"]);
          const { hechos, total } = wrapProgreso(items);
          const pct = total > 0 ? Math.round((hechos / total) * 100) : 0;
          const liberado = f.datos?.[colEstado?.key ?? "estado"] === "Set liberado";

          function setItems(next: WrapItem[]) {
            set(f, colItems?.key ?? "items", JSON.stringify(next));
          }
          function toggleItem(idx: number) {
            if (!editable) return;
            const next = items.map((it, i) => (i === idx ? { ...it, hecho: it.hecho === "Sí" ? "No" : "Sí" } : it));
            setItems(next);
          }
          function agregarItem(categoria: string) {
            setItems([...items, { categoria, item: "", hecho: "No" }]);
          }
          function borrarItem(idx: number) {
            setItems(items.filter((_, i) => i !== idx));
          }

          return (
            <div className={`hp-wrap-card${liberado ? " on" : ""}`} key={f.id} style={{ "--wrap-accent": accent } as React.CSSProperties}>
              <div className="hp-wrap-head">
                <span className="hp-wrap-icono" style={{ color: accent }}><Icon name={icono} /></span>
                <span className="hp-wrap-depto">{depto || "—"}</span>
                {liberado && <span className="hp-wrap-badge">Set liberado</span>}
                {editable && <button className="hp-del" onClick={() => onBorrar(f.id)} title="Eliminar">✕</button>}
              </div>

              {colFecha && (
                <input
                  className="hp-wrap-fecha"
                  type="date"
                  defaultValue={f.datos?.[colFecha.key] ?? ""}
                  readOnly={!editable}
                  onBlur={(e) => set(f, colFecha.key, e.target.value)}
                  onChange={(e) => editable && set(f, colFecha.key, e.target.value)}
                />
              )}

              <div className="hp-wrap-progreso">
                <div className="hp-wrap-bar"><div className="hp-wrap-bar-fill" style={{ width: `${pct}%` }} /></div>
                <span className="hp-wrap-progreso-txt">{hechos}/{total} confirmado{total === 1 ? "" : "s"}</span>
              </div>

              {WRAP_CATEGORIAS.map((cat) => {
                const itemsCat = items
                  .map((it, idx) => ({ ...it, idx }))
                  .filter((it) => it.categoria === cat);
                if (itemsCat.length === 0 && !editable) return null;
                return (
                  <div className="hp-wrap-cat" key={cat}>
                    <span className="hp-wrap-cat-label">{cat}</span>
                    {itemsCat.map(({ item, hecho, idx }) => (
                      <div className={`hp-wrap-item${hecho === "Sí" ? " on" : ""}`} key={idx}>
                        <button
                          type="button"
                          className="hp-wrap-check"
                          onClick={() => toggleItem(idx)}
                          disabled={!editable}
                          aria-pressed={hecho === "Sí"}
                          title={hecho === "Sí" ? "Confirmado" : "Marcar como confirmado"}
                        >
                          {hecho === "Sí" ? "✓" : ""}
                        </button>
                        <input
                          className="hp-wrap-item-text"
                          defaultValue={item}
                          placeholder="Ítem de wrap"
                          readOnly={!editable}
                          onBlur={(e) => {
                            const next = items.map((q, i) => (i === idx ? { ...q, item: e.target.value } : q));
                            setItems(next);
                          }}
                        />
                        {editable && (
                          <button className="hp-wrap-item-del" onClick={() => borrarItem(idx)} title="Eliminar ítem">✕</button>
                        )}
                      </div>
                    ))}
                    {editable && (
                      <button className="hp-wrap-item-add" onClick={() => agregarItem(cat)}>+ Agregar a {cat}</button>
                    )}
                  </div>
                );
              })}

              {colIncidencias && (
                <textarea
                  className="hp-wrap-field"
                  defaultValue={f.datos?.[colIncidencias.key] ?? ""}
                  placeholder={colIncidencias.label}
                  readOnly={!editable}
                  onBlur={(e) => set(f, colIncidencias.key, e.target.value)}
                  rows={2}
                />
              )}
              {colMaterial && (
                <textarea
                  className="hp-wrap-field"
                  defaultValue={f.datos?.[colMaterial.key] ?? ""}
                  placeholder={colMaterial.label}
                  readOnly={!editable}
                  onBlur={(e) => set(f, colMaterial.key, e.target.value)}
                  rows={2}
                />
              )}
              {colResponsable && (
                <input
                  className="hp-wrap-responsable"
                  defaultValue={f.datos?.[colResponsable.key] ?? ""}
                  placeholder={colResponsable.label}
                  readOnly={!editable}
                  onBlur={(e) => set(f, colResponsable.key, e.target.value)}
                />
              )}

              {colEstado && (
                <div className="hp-wrap-estado-row">
                  <EstadoSeg
                    valor={f.datos?.[colEstado.key] ?? ""}
                    opciones={colEstado.opciones ?? []}
                    onPick={(v) => set(f, colEstado.key, v)}
                    editable={editable}
                    color
                  />
                  {editable && !liberado && total > 0 && pct === 100 && (
                    <button className="hp-wrap-liberar" onClick={() => set(f, colEstado.key, "Set liberado")}>
                      Liberar set
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {editable && deptosDisponibles.length > 0 && (
        <div className="hp-wrap-agregar">
          <span className="hp-wrap-agregar-label">Agregar checklist de departamento</span>
          <div className="hp-wrap-agregar-row">
            {deptosDisponibles.map((depto) => {
              const accent = WRAP_ACCENT[depto] ?? "var(--acc)";
              const icono: IconName = WRAP_ICON[depto] ?? "checklist";
              return (
                <button
                  key={depto}
                  className="hp-wrap-agregar-btn"
                  style={{ "--wrap-accent": accent } as React.CSSProperties}
                  onClick={() => agregarDepto(depto)}
                >
                  <Icon name={icono} /> {depto}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {filas.length === 0 && !editable && (
        <div className="hp-tabla-empty">
          <span className="hex"></span>
          <p>Sin checklists de wrap todavía.</p>
        </div>
      )}
    </div>
  );
}

// ===========================================================================
// FIGURACIÓN — Instrucciones de figuración por jornada (rep-instrucciones-figuracion)
// El coordinador de figuración no administra figurantes uno por uno (eso ya
// lo hace "Listado de figuración/extras por escena" de 2ª Asistencia de
// Dirección, por cantidad/perfil para cubrir la escena) — administra GRUPOS
// ya convocados que necesitan instrucciones concretas de plató el día de
// rodaje: dónde se juntan, a qué hora, cómo van vestidos, dónde se paran y
// qué se mueven, y si ya recibieron y entendieron esas instrucciones.
// Patrón elegido (de 3 evaluados, ver necesidad.md): bandeja de tarjetas por
// grupo, agrupadas por jornada, colapsadas por defecto (lo que se necesita
// de un vistazo corriendo por el set) con detalle completo al tocarlas (lo
// que se necesita una vez, antes de dar la instrucción) — ni una tabla de
// celdas, ni un Gantt (no hay solapamiento temporal real entre grupos que
// amerite una línea de tiempo), ni una grilla de fotos (la info no es
// mayormente visual, es instructiva).
// ===========================================================================
const EJ_FIGURACION_INSTR: Ejemplo[] = [
  {
    jornada: "2026-12-02",
    grupo: "Asamblea del pueblo — fila central",
    escena: "Esc. 42 — Asamblea",
    hora_citacion: "06:30",
    punto_reunion: "Carpa de figuración, acceso norte",
    num_figurantes: "25",
    confirmados: "25",
    estado: "Listo",
    vestuario: "Ropa de calle de época, tonos tierra/gris oscuro. Sin estampados, sin logos visibles, sin relojes ni gafas modernas. Abrigo si hace frío (vestuario lo provee).",
    posicion: "Ocupan las 6 filas centrales de la plaza, de cara al estrado. Las primeras 2 filas son los figurantes destacados (ver grupo \"Primera fila — reacciones\"). Marca de pie con cinta gris en el suelo, no moverse de la marca hasta la claqueta de corte.",
    movimiento: "Al grito del orador (línea del guion \"¡Esto no puede seguir así!\") giran la cabeza hacia la izquierda y murmuran entre sí 3-4 segundos. No aplaudir, no levantar las manos salvo indicación directa de 2ª asistencia en el momento.",
    foto_referencia: "",
    notas: "Grupo numeroso: dividir la citación en 2 tandas de 15 min en el punto de reunión para no saturar maquillaje.",
  },
  {
    jornada: "2026-12-02",
    grupo: "Primera fila — reacciones",
    escena: "Esc. 42 — Asamblea",
    hora_citacion: "06:00",
    punto_reunion: "Carpa de figuración, acceso norte",
    num_figurantes: "6",
    confirmados: "4",
    estado: "Enviadas",
    vestuario: "Igual que el grupo general, pero sin sombrero (necesitamos ver la cara en primer plano). Vestuario ya fue a prueba el 28/11 — llevar la misma prenda asignada en el perchero con su nombre.",
    posicion: "Primeras 2 filas, posiciones marcadas A1 a A6 en el plano de planta (ver desglose de ADD). Cuerpo ligeramente girado hacia el estrado, nunca de espaldas a cámara 1.",
    movimiento: "Reacción individual dirigida por el director en el momento (no ensayar gesto propio). Mantenerse en silencio hasta la señal.",
    foto_referencia: "",
    notas: "Son los 6 figurantes destacados con línea de continuidad — avisar a Reparto secundario si alguno falta, necesitan doble para raccord.",
  },
  {
    jornada: "2026-12-02",
    grupo: "Guardias — fondo de plaza",
    escena: "Esc. 42 — Asamblea",
    hora_citacion: "07:00",
    punto_reunion: "Vestuario — tienda de atrezzo militar",
    num_figurantes: "8",
    confirmados: "8",
    estado: "Confirmado",
    vestuario: "Uniforme de guardia de atrezzo (ya numerado por talla en la tienda). Casco puesto siempre en cámara, correa cerrada. Lanza de atrezzo según el peso real — avisar si alguien no puede sostenerla 2h.",
    posicion: "Flancos este y oeste de la plaza, en fila de a dos, de espaldas al muro. No bloquear la salida de emergencia marcada en el suelo.",
    movimiento: "Postura estática de firmes durante todo el discurso. Solo se mueven si 1AD da la orden de \"dispersar a la multitud\" en la segunda mitad de la escena.",
    foto_referencia: "",
    notas: "Attrezzo entrega y retira el arma de atrezzo cada vez — nunca queda en manos del figurante fuera de toma.",
  },
  {
    jornada: "2026-12-03",
    grupo: "Mercado — tenderos y compradores",
    escena: "Esc. 51 — Mercado de la mañana",
    hora_citacion: "05:45",
    punto_reunion: "Plaza mayor, puesto de producción",
    num_figurantes: "18",
    confirmados: "9",
    estado: "Por preparar",
    vestuario: "Mitad tenderos (mandil de trabajo + manchas de atrezzo) / mitad compradores (ropa de calle de época, cesta o bolsa de tela que entrega Attrezzo).",
    posicion: "Tenderos fijos en los 6 puestos ya montados (ver plano de Arte). Compradores circulan en bucle por el pasillo central, sin cruzar el eje de cámara marcado con cinta roja.",
    movimiento: "Circulación continua en bucle de fondo, ritmo natural de mercado — nunca mirar a cámara, nunca detenerse frente al objetivo.",
    foto_referencia: "",
    notas: "Grupo nuevo, primera jornada — hacer ensayo de bloqueo 30 min antes de la hora de rodaje real.",
  },
];

// Backup y verificación de material (checksum) — DIT. Rebote real de Nico
// (28/11): "el aspecto de tabla de celdas me genera rechazo... diseño
// innovador y revolucionario". Reemplaza la tabla genérica por un panel
// centrado en lo que un DIT real mira primero: ¿coincide el checksum de
// cada copia con el origen (sí/no/pendiente), y cuántas copias reales
// confirmadas tengo contra las 2 mínimas del protocolo 3-2-1 antes de
// animarme a formatear la tarjeta?
type DitCopia = { destino?: string; checksum_copia?: string; coincide?: string };

function DitBackupBoard({
  columnas,
  filas,
  editable,
  departamento,
  herramientaId,
  onCrear,
  onGuardar,
  onBorrar,
}: {
  columnas: Columna[];
  filas: Fila[];
  editable: boolean;
  departamento: string;
  herramientaId: string;
  onCrear: () => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const colSoporte = columnas.find((c) => c.key === "soporte");
  const colFecha = columnas.find((c) => c.key === "fecha_descarga");
  const colEscenas = columnas.find((c) => c.key === "escenas");
  const colTamano = columnas.find((c) => c.key === "tamano_gb");
  const colChecksumOrigen = columnas.find((c) => c.key === "checksum_origen");
  const colCopias = columnas.find((c) => c.key === "copias");
  const colFormateada = columnas.find((c) => c.key === "tarjeta_formateada");
  const colMhl = columnas.find((c) => c.key === "mhl");

  function set(f: Fila, key: string, v: string) {
    onGuardar(f.id, { ...f.datos, [key]: v }, f);
  }

  return (
    <div className="hp-dit-wrap">
      <div className="hp-dit-grid">
        {filas.map((f) => {
          const copias = parseArr<DitCopia>(f.datos?.[colCopias?.key ?? "copias"]);
          const okCount = copias.filter((c) => c.coincide === "Sí").length;
          const badCount = copias.filter((c) => c.coincide === "No").length;
          const minimoReal = Math.max(2, copias.length);
          const pct = minimoReal > 0 ? Math.round((okCount / minimoReal) * 100) : 0;
          const puedeFormatear = okCount >= 2 && badCount === 0;
          const formateada = f.datos?.[colFormateada?.key ?? "tarjeta_formateada"]?.startsWith("Sí");
          return (
            <DitCard
              key={f.id}
              f={f}
              editable={editable}
              departamento={departamento}
              herramientaId={herramientaId}
              colSoporte={colSoporte}
              colFecha={colFecha}
              colEscenas={colEscenas}
              colTamano={colTamano}
              colChecksumOrigen={colChecksumOrigen}
              colCopias={colCopias}
              colMhl={colMhl}
              copias={copias}
              okCount={okCount}
              badCount={badCount}
              pct={pct}
              puedeFormatear={puedeFormatear}
              formateada={!!formateada}
              onSet={set}
              onBorrar={onBorrar}
            />
          );
        })}
      </div>

      {editable && (
        <button className="hp-dit-add" onClick={onCrear}>
          <Icon name="plus" /> Agregar tarjeta de backup
        </button>
      )}

      {filas.length === 0 && !editable && (
        <div className="hp-tabla-empty">
          <span className="hex"></span>
          <p>Sin backups registrados todavía.</p>
        </div>
      )}
    </div>
  );
}

function DitCard({
  f,
  editable,
  departamento,
  herramientaId,
  colSoporte,
  colFecha,
  colEscenas,
  colTamano,
  colChecksumOrigen,
  colCopias,
  colMhl,
  copias,
  okCount,
  badCount,
  pct,
  puedeFormatear,
  formateada,
  onSet,
  onBorrar,
}: {
  f: Fila;
  editable: boolean;
  departamento: string;
  herramientaId: string;
  colSoporte?: Columna;
  colFecha?: Columna;
  colEscenas?: Columna;
  colTamano?: Columna;
  colChecksumOrigen?: Columna;
  colCopias?: Columna;
  colMhl?: Columna;
  copias: DitCopia[];
  okCount: number;
  badCount: number;
  pct: number;
  puedeFormatear: boolean;
  formateada: boolean;
  onSet: (f: Fila, key: string, v: string) => void;
  onBorrar: (id: string) => void;
}) {
  const [abierta, setAbierta] = useState(false);
  const checksumOrigen = f.datos?.[colChecksumOrigen?.key ?? "checksum_origen"] ?? "";

  function setCopias(next: DitCopia[]) {
    onSet(f, colCopias?.key ?? "copias", JSON.stringify(next));
  }
  function addCopia() {
    setCopias([...copias, { coincide: "Pendiente" }]);
  }
  function setCopia(i: number, key: keyof DitCopia, v: string) {
    setCopias(copias.map((c, idx) => (idx === i ? { ...c, [key]: v } : c)));
  }
  function delCopia(i: number) {
    setCopias(copias.filter((_, idx) => idx !== i));
  }

  const tono = badCount > 0 ? "bad" : puedeFormatear ? "ok" : "warn";

  return (
    <div className={`hp-dit-card tono-${tono}${formateada ? " formateada" : ""}`}>
      <div className="hp-dit-head" onClick={() => setAbierta((v) => !v)}>
        <span className="hp-dit-icono"><Icon name="cube" /></span>
        <div className="hp-dit-head-txt">
          <input
            className="hp-dit-soporte"
            defaultValue={f.datos?.[colSoporte?.key ?? "soporte"] ?? ""}
            placeholder={colSoporte?.label ?? "Soporte"}
            readOnly={!editable}
            onClick={(e) => e.stopPropagation()}
            onBlur={(e) => onSet(f, colSoporte?.key ?? "soporte", e.target.value)}
          />
          <span className="hp-dit-meta">
            {f.datos?.[colFecha?.key ?? "fecha_descarga"] || "sin fecha"} · {f.datos?.[colTamano?.key ?? "tamano_gb"] || "?"} GB
          </span>
        </div>
        {formateada && <span className="hp-dit-badge-formateada"><Icon name="check" /> Formateada</span>}
        <button className="hp-dit-chevron" title={abierta ? "Colapsar" : "Expandir"}>
          <Icon name={abierta ? "chevron-up" : "chevron-down"} />
        </button>
        {editable && <button className="hp-del" onClick={(e) => { e.stopPropagation(); onBorrar(f.id); }} title="Eliminar">✕</button>}
      </div>

      <div className="hp-dit-checksum-row">
        <div className="hp-dit-checksum-origen">
          <span className="hp-dit-checksum-label"><Icon name="key" /> Origen</span>
          <code>{checksumOrigen || "— sin checksum —"}</code>
        </div>
        <div className="hp-dit-copias-chips">
          {copias.length === 0 && <span className="hp-dit-sin-copias">Sin copias todavía</span>}
          {copias.map((c, i) => (
            <span key={i} className={`hp-dit-chip estado-${c.coincide === "Sí" ? "ok" : c.coincide === "No" ? "bad" : "pend"}`} title={c.destino || "Copia sin destino"}>
              <Icon name={c.coincide === "Sí" ? "check" : c.coincide === "No" ? "x" : "upload"} />
              {c.destino || `Copia ${i + 1}`}
            </span>
          ))}
        </div>
      </div>

      <div className="hp-dit-321">
        <div className="hp-dit-321-bar"><div className="hp-dit-321-fill" style={{ width: `${Math.min(100, pct)}%` }} /></div>
        <span className="hp-dit-321-txt">
          {okCount}/2 copias mínimas verificadas{badCount > 0 ? ` · ${badCount} con mismatch` : ""}
        </span>
        {puedeFormatear ? (
          <span className="hp-dit-ok-formatear"><Icon name="shield" /> Listo para formatear</span>
        ) : (
          <span className="hp-dit-no-formatear">No formatear todavía</span>
        )}
      </div>

      {abierta && (
        <div className="hp-dit-detalle">
          {colEscenas && (
            <textarea
              className="hp-dit-escenas"
              defaultValue={f.datos?.[colEscenas.key] ?? ""}
              placeholder={colEscenas.label}
              readOnly={!editable}
              rows={2}
              onBlur={(e) => onSet(f, colEscenas.key, e.target.value)}
            />
          )}
          <label className="hp-dit-field">
            <span>{colChecksumOrigen?.label ?? "Checksum de origen"}</span>
            <input
              defaultValue={checksumOrigen}
              readOnly={!editable}
              onBlur={(e) => onSet(f, colChecksumOrigen?.key ?? "checksum_origen", e.target.value)}
            />
          </label>

          <div className="hp-dit-copias-detalle">
            <span className="hp-dit-copias-label">Copias verificadas</span>
            {copias.map((c, i) => (
              <div className="hp-dit-copia-row" key={i}>
                <input
                  placeholder="Destino (disco/LTO/nube)"
                  defaultValue={c.destino ?? ""}
                  readOnly={!editable}
                  onBlur={(e) => setCopia(i, "destino", e.target.value)}
                />
                <input
                  placeholder="Checksum de la copia"
                  defaultValue={c.checksum_copia ?? ""}
                  readOnly={!editable}
                  onBlur={(e) => setCopia(i, "checksum_copia", e.target.value)}
                />
                <EstadoSeg
                  valor={c.coincide ?? ""}
                  opciones={["Sí", "No", "Pendiente"]}
                  onPick={(v) => setCopia(i, "coincide", v)}
                  editable={editable}
                  chip
                  color
                />
                {editable && <button className="hp-del" onClick={() => delCopia(i)} title="Quitar copia">✕</button>}
              </div>
            ))}
            {editable && <div className="hp-etb-add-line" onClick={addCopia}>+ Agregar copia</div>}
          </div>

          {colMhl && (
            <div className="hp-dit-mhl">
              <span className="hp-dit-mhl-label"><Icon name="file-text" /> {colMhl.label}</span>
              <ArchivoCell
                path={f.datos?.[colMhl.key] ?? ""}
                editable={editable}
                departamento={departamento}
                herramientaId={herramientaId}
                filaId={f.id}
                colKey={colMhl.key}
                onSave={(v) => onSet(f, colMhl.key, v)}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function tonoEstadoFiguracion(estado: string): "ok" | "warn" | "bad" | "info" | "neutral" {
  const v = estado.toLowerCase();
  if (v.includes("listo")) return "ok";
  if (v.includes("confirmado")) return "ok";
  if (v.includes("ensayo") || v.includes("ajuste")) return "info";
  if (v.includes("enviadas")) return "warn";
  return "neutral";
}

function InstruccionesFiguracionBoard({
  columnas,
  filas,
  editable: editableProp,
  departamento,
  herramientaId,
  onCrear,
  onGuardar,
  onBorrar,
}: {
  columnas: Columna[];
  filas: Fila[];
  editable: boolean;
  departamento: string;
  herramientaId: string;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const hayFilas = filas.length > 0;
  const filasEff = hayFilas ? filas : ghostFilas(EJ_FIGURACION_INSTR);
  const editable = editableProp && hayFilas;
  const [abiertoId, setAbiertoId] = useState<string | null>(null);

  const colJornada = columnas.find((c) => c.key === "jornada");
  const colGrupo = columnas.find((c) => c.key === "grupo");
  const colEscena = columnas.find((c) => c.key === "escena");
  const colHora = columnas.find((c) => c.key === "hora_citacion");
  const colPunto = columnas.find((c) => c.key === "punto_reunion");
  const colNum = columnas.find((c) => c.key === "num_figurantes");
  const colConf = columnas.find((c) => c.key === "confirmados");
  const colEstado = columnas.find((c) => c.key === "estado");
  const colVestuario = columnas.find((c) => c.key === "vestuario");
  const colPosicion = columnas.find((c) => c.key === "posicion");
  const colMovimiento = columnas.find((c) => c.key === "movimiento");
  const colFoto = columnas.find((c) => c.key === "foto_referencia");
  const colNotas = columnas.find((c) => c.key === "notas");

  const val = (f: Fila, c?: Columna) => (c ? f.datos?.[c.key] ?? "" : "");
  function set(f: Fila, key: string, v: string) {
    onGuardar(f.id, { ...f.datos, [key]: v }, f);
  }

  const grupos = Object.entries(
    filasEff.reduce<Record<string, Fila[]>>((acc, f) => {
      const jornada = val(f, colJornada) || "Sin jornada asignada";
      (acc[jornada] ??= []).push(f);
      return acc;
    }, {})
  ).sort(([a], [b]) => a.localeCompare(b));

  return (
    <div className="hp-figu-wrap">
      {!hayFilas && editableProp && <AdoptarEjemplos ejemplos={EJ_FIGURACION_INSTR} onCrear={onCrear} />}

      {grupos.map(([jornada, fs]) => {
        const totalFigurantes = fs.reduce((acc, f) => acc + (parseInt(val(f, colNum), 10) || 0), 0);
        const totalConfirmados = fs.reduce((acc, f) => acc + (parseInt(val(f, colConf), 10) || 0), 0);
        return (
          <div className="hp-figu-jornada" key={jornada}>
            <div className="hp-figu-jhdr">
              <Icon name="calendar" />
              <span className="hp-figu-jfecha">{jornada}</span>
              <span className="hp-figu-jgrupos">{fs.length} grupo{fs.length === 1 ? "" : "s"}</span>
              <span className="hp-figu-jfigurantes">
                <Icon name="users" /> {totalConfirmados}/{totalFigurantes} confirmados
              </span>
            </div>

            <div className="hp-figu-lista">
              {fs.map((f) => {
                const abierto = abiertoId === f.id;
                const estado = val(f, colEstado);
                const tono = tonoEstadoFiguracion(estado);
                const num = parseInt(val(f, colNum), 10) || 0;
                const conf = parseInt(val(f, colConf), 10) || 0;
                const pct = num > 0 ? Math.min(100, Math.round((conf / num) * 100)) : 0;

                const ringR = 15.5;
                const ringC = 2 * Math.PI * ringR;
                return (
                  <div
                    className={`hp-figu-card tono-${tono}${abierto ? " on" : ""}`}
                    key={f.id}
                  >
                    <button
                      type="button"
                      className="hp-figu-cardhead"
                      onClick={() => setAbiertoId(abierto ? null : f.id)}
                      aria-expanded={abierto}
                    >
                      <div className="hp-figu-cardhead-top">
                        <div className="hp-figu-ring" role="img" aria-label={`${conf} de ${num} confirmaron recepción`}>
                          <svg viewBox="0 0 36 36">
                            <circle className="hp-figu-ring-bg" cx="18" cy="18" r={ringR} />
                            <circle
                              className="hp-figu-ring-fill"
                              cx="18" cy="18" r={ringR}
                              strokeDasharray={`${ringC}`}
                              strokeDashoffset={`${ringC * (1 - pct / 100)}`}
                            />
                          </svg>
                          <span className="hp-figu-ring-txt">{num > 0 ? `${conf}/${num}` : "—"}</span>
                        </div>
                        <div className="hp-figu-cardhead-info">
                          <span className="hp-figu-nombre">{val(f, colGrupo) || t("noTitle")}</span>
                          <div className="hp-figu-meta">
                            <span className="hp-figu-escena">{val(f, colEscena) || "—"}</span>
                            <span className="hp-figu-hora"><Icon name="clock" /> {val(f, colHora) || "—"}</span>
                          </div>
                        </div>
                        <span className="hp-figu-badge-estado">{estado || "—"}</span>
                        {editable && !esGhost(f) && (
                          <span
                            className="hp-del"
                            role="button"
                            tabIndex={0}
                            onClick={(e) => {
                              e.stopPropagation();
                              onBorrar(f.id);
                            }}
                            title={t("delete")}
                          >
                            ✕
                          </span>
                        )}
                        <Icon name={abierto ? "chevron-up" : "chevron-down"} />
                      </div>
                      {!abierto && colVestuario && val(f, colVestuario) && (
                        <p className="hp-figu-preview">{val(f, colVestuario)}</p>
                      )}
                    </button>

                    {abierto && (
                      <div className="hp-figu-detalle">
                        <div className="hp-figu-row2">
                          <input
                            className="hp-figu-input"
                            defaultValue={val(f, colGrupo)}
                            placeholder={colGrupo?.label ?? "Grupo"}
                            readOnly={!editable}
                            onBlur={(e) => colGrupo && set(f, colGrupo.key, e.target.value)}
                          />
                          <input
                            className="hp-figu-input"
                            defaultValue={val(f, colEscena)}
                            placeholder={colEscena?.label ?? "Escena"}
                            readOnly={!editable}
                            onBlur={(e) => colEscena && set(f, colEscena.key, e.target.value)}
                          />
                        </div>
                        <div className="hp-figu-row2">
                          <label className="hp-figu-field">
                            <span><Icon name="clock" /> {colHora?.label ?? "Hora de citación"}</span>
                            <input
                              className="hp-figu-input"
                              defaultValue={val(f, colHora)}
                              placeholder="06:30"
                              readOnly={!editable}
                              onBlur={(e) => colHora && set(f, colHora.key, e.target.value)}
                            />
                          </label>
                          <label className="hp-figu-field">
                            <span><Icon name="map-pin" /> {colPunto?.label ?? "Punto de reunión"}</span>
                            <input
                              className="hp-figu-input"
                              defaultValue={val(f, colPunto)}
                              placeholder="Carpa de figuración"
                              readOnly={!editable}
                              onBlur={(e) => colPunto && set(f, colPunto.key, e.target.value)}
                            />
                          </label>
                        </div>

                        {colEstado && (
                          <EstadoSeg
                            valor={estado}
                            opciones={colEstado.opciones ?? []}
                            onPick={(v) => set(f, colEstado.key, v)}
                            editable={editable}
                            color
                          />
                        )}

                        <div className="hp-figu-row2">
                          <label className="hp-figu-field">
                            <span><Icon name="users" /> {colNum?.label ?? "Nº de figurantes"}</span>
                            <input
                              className="hp-figu-input"
                              type="number"
                              min={0}
                              defaultValue={val(f, colNum)}
                              readOnly={!editable}
                              onBlur={(e) => colNum && set(f, colNum.key, e.target.value)}
                            />
                          </label>
                          <label className="hp-figu-field">
                            <span><Icon name="check" /> {colConf?.label ?? "Confirmados"}</span>
                            <input
                              className="hp-figu-input"
                              type="number"
                              min={0}
                              defaultValue={val(f, colConf)}
                              readOnly={!editable}
                              onBlur={(e) => colConf && set(f, colConf.key, e.target.value)}
                            />
                          </label>
                        </div>

                        {colVestuario && (
                          <label className="hp-figu-field hp-figu-field-block">
                            <span><Icon name="palette" /> {colVestuario.label}</span>
                            <textarea
                              className="hp-figu-textarea"
                              defaultValue={val(f, colVestuario)}
                              placeholder="Vestuario, colores, attrezzo que llevan…"
                              readOnly={!editable}
                              rows={3}
                              onBlur={(e) => set(f, colVestuario.key, e.target.value)}
                            />
                          </label>
                        )}

                        {colPosicion && (
                          <label className="hp-figu-field hp-figu-field-block">
                            <span><Icon name="map-pin" /> {colPosicion.label}</span>
                            <textarea
                              className="hp-figu-textarea"
                              defaultValue={val(f, colPosicion)}
                              placeholder="Dónde se colocan, marcas de plató, bloqueo…"
                              readOnly={!editable}
                              rows={3}
                              onBlur={(e) => set(f, colPosicion.key, e.target.value)}
                            />
                          </label>
                        )}

                        {colMovimiento && (
                          <label className="hp-figu-field hp-figu-field-block">
                            <span><Icon name="arrow-right" /> {colMovimiento.label}</span>
                            <textarea
                              className="hp-figu-textarea"
                              defaultValue={val(f, colMovimiento)}
                              placeholder="Qué hacen, cuándo se mueven, pie de acción…"
                              readOnly={!editable}
                              rows={3}
                              onBlur={(e) => set(f, colMovimiento.key, e.target.value)}
                            />
                          </label>
                        )}

                        {colFoto && (
                          <div className="hp-figu-field hp-figu-field-block">
                            <span><Icon name="camera" /> {colFoto.label}</span>
                            <ArchivoCell
                              path={val(f, colFoto)}
                              editable={editable}
                              departamento={departamento}
                              herramientaId={herramientaId}
                              filaId={f.id}
                              colKey={colFoto.key}
                              onSave={(v) => set(f, colFoto.key, v)}
                            />
                          </div>
                        )}

                        {colNotas && (
                          <label className="hp-figu-field hp-figu-field-block">
                            <span><Icon name="message" /> {colNotas.label}</span>
                            <textarea
                              className="hp-figu-textarea"
                              defaultValue={val(f, colNotas)}
                              placeholder="Notas adicionales…"
                              readOnly={!editable}
                              rows={2}
                              onBlur={(e) => set(f, colNotas.key, e.target.value)}
                            />
                          </label>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}

      {hayFilas && editable && (
        <div className="hp-actions">
          <button className="cp-btn cp-btn-acc" onClick={() => onCrear()}>+ Agregar grupo de figuración</button>
        </div>
      )}
    </div>
  );
}

// ===========================================================================
// DEPARTAMENTO EJECUTIVO — vistas financieras a medida
// El ejecutivo le muestra números a inversores y superiores: lo que importa
// no es la celda suelta, es el total, el desvío y la salud de un vistazo.
// ===========================================================================
function ejNum(v: string | undefined): number {
  if (!v) return 0;
  const n = parseFloat(v.replace(/[^0-9.,-]/g, "").replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", "."));
  return isNaN(n) ? 0 : n;
}
function ejMoney(n: number): string {
  return new Intl.NumberFormat("es-ES", { maximumFractionDigits: 0 }).format(Math.round(n)) + " €";
}

// ---- Tablero de presupuesto (top sheet / por depto / cost report) ----
// Header con totales y desvío + barra de ejecución por partida. Lo que un
// ejecutivo necesita ver primero: cuánto del presupuesto está consumido y
// si hay desvío, no una grilla de cifras sin sumar.
const PRESUPUESTO_BOARD_IDS = new Set([
  "prod-presup-operativo",
]);

function PresupuestoBoard({
  columnas,
  filas,
  editable,
  departamento,
  herramientaId,
  onCrear,
  onGuardar,
  onBorrar,
}: {
  columnas: Columna[];
  filas: Fila[];
  editable: boolean;
  departamento: string;
  herramientaId: string;
  onCrear: () => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  function set(f: Fila, key: string, v: string) {
    onGuardar(f.id, { ...f.datos, [key]: v }, f);
  }

  const moneyCols = columnas.filter((c) => c.tipo === "money");
  const budgetCol =
    moneyCols.find((c) => ["presup", "presupuestado", "asignado", "presupuesto"].includes(c.key)) ?? moneyCols[0];
  const spentCol =
    moneyCols.find((c) => ["real", "gastado"].includes(c.key)) ??
    moneyCols.find((c) => c.key !== budgetCol?.key);
  const otherMoney = moneyCols.filter((c) => c.key !== budgetCol?.key && c.key !== spentCol?.key);
  const colEstado = columnas.find((c) => c.tipo === "estado");
  const colArchivo = columnas.find((c) => c.tipo === "archivo");
  const colTitulo = columnas[0];
  const colSubtitulo = columnas.find(
    (c, i) => i > 0 && (!c.tipo || c.tipo === "texto") && c.key !== colTitulo?.key
  );
  const usados = new Set(
    [budgetCol?.key, spentCol?.key, ...otherMoney.map((c) => c.key), colEstado?.key, colArchivo?.key, colTitulo?.key, colSubtitulo?.key].filter(Boolean) as string[]
  );
  const colsNotas = columnas.filter((c) => c.tipo === "largo" && !usados.has(c.key));
  const colsChip = columnas.filter((c) => !usados.has(c.key) && !colsNotas.includes(c) && c.tipo !== "largo");

  const totalBudget = budgetCol ? filas.reduce((s, f) => s + ejNum(f.datos?.[budgetCol.key]), 0) : 0;
  const totalSpent = spentCol ? filas.reduce((s, f) => s + ejNum(f.datos?.[spentCol.key]), 0) : 0;
  const pctGlobal = totalBudget > 0 ? (totalSpent / totalBudget) * 100 : 0;
  const variance = totalBudget - totalSpent;
  const tonoGlobal = pctGlobal > 100 ? "bad" : pctGlobal >= 90 ? "warn" : "ok";

  function MoneyInput({ f, col }: { f: Fila; col: Columna }) {
    return (
      <span className="hp-pre-money-wrap">
        <input
          className="hp-pre-money"
          type="number"
          defaultValue={f.datos?.[col.key] ?? ""}
          readOnly={!editable}
          placeholder="0"
          onBlur={(e) => set(f, col.key, e.target.value)}
        />
        <span className="hp-pre-money-eur">€</span>
      </span>
    );
  }

  function Fila_({ f }: { f: Fila }) {
    const budget = budgetCol ? ejNum(f.datos?.[budgetCol.key]) : 0;
    const spent = spentCol ? ejNum(f.datos?.[spentCol.key]) : 0;
    const pct = budget > 0 ? (spent / budget) * 100 : 0;
    const tono = pct > 100 ? "bad" : pct >= 90 ? "warn" : "ok";
    const estadoVal = colEstado ? f.datos?.[colEstado.key] ?? "" : "";
    return (
      <div className="hp-pre-row">
        <div className="hp-pre-row-top">
          <div className="hp-pre-titulo-wrap">
            <input
              className="hp-pre-titulo"
              defaultValue={f.datos?.[colTitulo.key] ?? ""}
              placeholder={colTitulo.label}
              readOnly={!editable}
              onBlur={(e) => set(f, colTitulo.key, e.target.value)}
            />
            {colSubtitulo && (
              <input
                className="hp-pre-subtitulo"
                defaultValue={f.datos?.[colSubtitulo.key] ?? ""}
                placeholder={colSubtitulo.label}
                readOnly={!editable}
                onBlur={(e) => set(f, colSubtitulo.key, e.target.value)}
              />
            )}
          </div>
          {colEstado && (
            <EstadoSeg valor={estadoVal} opciones={colEstado.opciones ?? []} onPick={(v) => set(f, colEstado.key, v)} editable={editable} color />
          )}
          {editable && <button className="hp-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>}
        </div>
        {budgetCol && spentCol && (
          <div className="hp-pre-bar-row">
            <div className="hp-pre-bar">
              <div className={`hp-pre-bar-fill tono-${tono}`} style={{ width: `${Math.min(100, pct)}%` }} />
            </div>
            <span className={`hp-pre-pct tono-${tono}`}>{budget > 0 ? `${Math.round(pct)}%` : "—"}</span>
          </div>
        )}
        <div className="hp-pre-figs">
          {budgetCol && (
            <span className="hp-pre-fig">
              <span className="hp-pre-fig-label">{budgetCol.label}</span>
              <MoneyInput f={f} col={budgetCol} />
            </span>
          )}
          {spentCol && (
            <span className="hp-pre-fig">
              <span className="hp-pre-fig-label">{spentCol.label}</span>
              <MoneyInput f={f} col={spentCol} />
            </span>
          )}
          {otherMoney.map((col) => (
            <span className="hp-pre-fig" key={col.key}>
              <span className="hp-pre-fig-label">{col.label}</span>
              <MoneyInput f={f} col={col} />
            </span>
          ))}
          {colsChip.map((col) => (
            <span className="hp-pre-fig" key={col.key}>
              <span className="hp-pre-fig-label">{col.label}</span>
              <input
                className="hp-pre-chip-input"
                type={col.tipo === "num" ? "number" : col.tipo === "fecha" ? "date" : "text"}
                defaultValue={f.datos?.[col.key] ?? ""}
                readOnly={!editable}
                placeholder="—"
                onBlur={(e) => set(f, col.key, e.target.value)}
              />
            </span>
          ))}
        </div>
        {colsNotas.map((col) => (
          <textarea
            key={col.key}
            className="hp-pre-nota"
            defaultValue={col.key in (f.datos ?? {}) ? f.datos[col.key] : ""}
            placeholder={col.label}
            readOnly={!editable}
            onBlur={(e) => set(f, col.key, e.target.value)}
            rows={1}
          />
        ))}
        {colArchivo && (
          <ArchivoCell
            path={f.datos?.[colArchivo.key] ?? ""}
            editable={editable}
            departamento={departamento}
            herramientaId={herramientaId}
            filaId={f.id}
            colKey={colArchivo.key}
            onSave={(v) => set(f, colArchivo.key, v)}
          />
        )}
      </div>
    );
  }

  return (
    <>
      {filas.length > 0 && budgetCol && spentCol && (
        <div className={`hp-pre-header tono-${tonoGlobal}`}>
          <div className="hp-pre-h-item">
            <span className="hp-pre-h-label">{budgetCol.label}</span>
            <span className="hp-pre-h-val">{ejMoney(totalBudget)}</span>
          </div>
          <div className="hp-pre-h-item">
            <span className="hp-pre-h-label">{spentCol.label}</span>
            <span className="hp-pre-h-val">{ejMoney(totalSpent)}</span>
          </div>
          <div className="hp-pre-h-item">
            <span className="hp-pre-h-label">{t("preVariance")}</span>
            <span className={`hp-pre-h-val tono-${variance < 0 ? "bad" : "ok"}`}>{ejMoney(variance)}</span>
          </div>
          <div className="hp-pre-h-gauge">
            <div className="hp-pre-h-bar">
              <div className={`hp-pre-bar-fill tono-${tonoGlobal}`} style={{ width: `${Math.min(100, pctGlobal)}%` }} />
            </div>
            <span className={`hp-pre-pct tono-${tonoGlobal}`}>{Math.round(pctGlobal)}%</span>
          </div>
        </div>
      )}
      {filas.length === 0 ? (
        <div className="hp-tabla-empty">
          <span className="hex"></span>
          <p>{t("emptyTitle")}</p>
          {editable && <button className="cp-btn cp-btn-acc" onClick={onCrear}>{t("addFirstRow")}</button>}
        </div>
      ) : (
        <div className="hp-pre-list">{filas.map((f) => <Fila_ f={f} key={f.id} />)}</div>
      )}
      {editable && filas.length > 0 && (
        <div className="hp-actions">
          <button className="cp-btn cp-btn-acc" onClick={onCrear}>{t("addRow")}</button>
        </div>
      )}
    </>
  );
}

// ---- Presupuesto: estructura Modelo 3a (ICIB/ICAA), una sola tabla de ----
// ---- líneas de gasto, agrupable por capítulo/departamento/cargo/etapa. ----
// Antes eran 3 vistas fijas (top sheet, por depto, cost report) sobre un
// esquema plano. Ahora "capitulo" son los 12 capítulos oficiales de
// presupuesto de producción audiovisual (mismo chart of accounts que pide
// el ICIB para presentar a un fondo), y la misma fila se puede agrupar por
// cualquiera de los 4 ejes sin duplicar el dato — "agrupar por" en vez de
// 4 tablas.
const PC_AGRUPADORES = [
  { key: "capitulo" as const, label: "Capítulo" },
  { key: "departamento" as const, label: "Departamento" },
  { key: "cargo" as const, label: "Cargo" },
  { key: "etapa" as const, label: "Etapa" },
];
type PcAgrupador = (typeof PC_AGRUPADORES)[number]["key"];

// Número de capítulo a partir de "Cap. 03. Equipo técnico" → 3. Se reusa acá
// y en los exports (PDF/Excel) para que "Capítulo" ordene siempre del 1 al
// último número, en vez de por total descendente como el resto de agrupadores.
function pcCapNum(nombre: string): number {
  return parseInt(nombre.match(/Cap\. (\d+)/)?.[1] ?? "999999", 10);
}


function pcRollupPor(filas: Fila[], campo: PcAgrupador) {
  const map = new Map<string, { total: number; comprometido: number; real: number }>();
  for (const f of filas) {
    const key = f.datos?.[campo]?.trim() || "Sin asignar";
    const cur = map.get(key) ?? { total: 0, comprometido: 0, real: 0 };
    cur.total += ejNum(f.datos?.total);
    cur.comprometido += ejNum(f.datos?.comprometido);
    cur.real += ejNum(f.datos?.real);
    map.set(key, cur);
  }
  const entries = [...map.entries()];
  if (campo === "capitulo") {
    entries.sort((a, b) => pcCapNum(a[0]) - pcCapNum(b[0]) || a[0].localeCompare(b[0]));
  } else {
    entries.sort((a, b) => b[1].total - a[1].total);
  }
  return entries;
}

function PresupuestoRollup({ filas, campo }: { filas: Fila[]; campo: PcAgrupador }) {
  const grupos = pcRollupPor(filas, campo);
  // "Sin asignar" son filas huérfanas de versiones anteriores del modelo de
  // datos (sin el campo agrupado) — Nicolás pidió sacar la tarjeta del todo,
  // no solo ocultarla condicionalmente. Se saca solo de la GRILLA: el total
  // general sigue sumando esas filas para no perder plata de vista en el "Total".
  const gruposVisibles = grupos.filter(([nombre]) => nombre !== "Sin asignar");
  const totalGeneral = grupos.reduce((s, [, g]) => s + g.total, 0);
  const realGeneral = grupos.reduce((s, [, g]) => s + g.real, 0);

  return (
    <div className="hp-pc-rollup">
      <div className="hp-pc-rollup-grid">
        {gruposVisibles.map(([nombre, g]) => {
          const pct = g.total > 0 ? (g.real / g.total) * 100 : 0;
          const tono = pct > 100 ? "bad" : pct >= 90 ? "warn" : "ok";
          return (
            <div className="hp-pc-rollup-card" key={nombre}>
              <div className="hp-pc-rollup-card-top">
                <span className="hp-pc-rollup-card-nombre">{nombre}</span>
                <span className={`hp-stats-pill tono-${tono}`}>{g.total > 0 ? `${Math.round(pct)}%` : "—"}</span>
              </div>
              <div className="hp-pc-rollup-card-figs">
                <div className="hp-pc-rollup-fig"><span className="hp-pc-rollup-fig-label">Total</span><span className="hp-pc-rollup-fig-val">{ejMoney(g.total)}</span></div>
                <div className="hp-pc-rollup-fig"><span className="hp-pc-rollup-fig-label">Comprometido</span><span className="hp-pc-rollup-fig-val">{ejMoney(g.comprometido)}</span></div>
                <div className="hp-pc-rollup-fig"><span className="hp-pc-rollup-fig-label">Real</span><span className="hp-pc-rollup-fig-val">{ejMoney(g.real)}</span></div>
              </div>
              <div className="hp-pc-rollup-bar"><div className={`hp-pc-rollup-bar-fill tono-${tono}`} style={{ width: `${Math.min(100, pct)}%` }} /></div>
            </div>
          );
        })}
      </div>
      <div className="hp-pc-total">
        <span>Total</span>
        <span>{ejMoney(totalGeneral)} presupuestado · {ejMoney(realGeneral)} real</span>
      </div>
    </div>
  );
}

function pcDescargarBlob(nombreArchivo: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = nombreArchivo;
  a.click();
  URL.revokeObjectURL(url);
}

// ---- Datos fijos del proyecto + isotipo, para el encabezado de TODO
// ---- exportable (no solo Presupuesto) — pedido explícito: nunca mencionar
// "CINE PACK" por nombre en el documento en sí, solo el isotipo como sello
// de agua sutil. El isotipo (public/iso-cinepack.png) ya es blanco sobre
// transparente, pensado para fondos oscuros — funciona igual como marca de
// agua clara sobre un PDF blanco si se le baja la opacidad.
type DatosProyectoExport = {
  nombre: string;
  tipoGenero: string;
  productores: string;
  director: string;
  autores: string;
};
async function pcCargarDatosProyecto(): Promise<DatosProyectoExport> {
  const projectId = localStorage.getItem("cinepack-proyecto-id");
  const vacio: DatosProyectoExport = { nombre: "", tipoGenero: "", productores: "", director: "", autores: "" };
  if (!projectId) return vacio;
  const supabase = createClient();
  // "genero" es columna nueva (migración 20260813000000); si todavía no se
  // corrió acá, se reintenta sin ella para no romper el export entero.
  let { data } = await supabase
    .from("proyectos")
    .select("nombre, tipo, genero, escrito_por, dirigido_por, producido_por")
    .eq("id", projectId)
    .single();
  if (!data) {
    const fallback = await supabase
      .from("proyectos")
      .select("nombre, tipo, escrito_por, dirigido_por, producido_por")
      .eq("id", projectId)
      .single();
    data = fallback.data as typeof data;
  }
  if (!data) return vacio;
  const tipoGenero = [data.tipo, (data as { genero?: string | null }).genero].filter(Boolean).join(" - ");
  return {
    nombre: data.nombre ?? "",
    tipoGenero,
    productores: ((data.producido_por as string[]) ?? []).join(", "),
    director: ((data.dirigido_por as string[]) ?? []).join(", "),
    autores: ((data.escrito_por as string[]) ?? []).join(", "),
  };
}
let pcIsotipoCache: string | null = null;
async function pcCargarIsotipoBase64(): Promise<string | null> {
  if (pcIsotipoCache) return pcIsotipoCache;
  try {
    const res = await fetch("/iso-cinepack.png");
    const blob = await res.blob();
    const base64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
    pcIsotipoCache = base64;
    return base64;
  } catch {
    return null;
  }
}

// Resumen por capítulo en PDF — lo que se presenta a un fondo, no la tabla
// completa (esa va en el Excel). Mismo criterio que la hoja RESUMEN del
// Modelo 3a: un capítulo por línea, con su total. Encabezado con los datos
// fijos del proyecto + isotipo como sello de agua en la esquina.
async function exportarPresupuestoPDF(filasTodas: Fila[], nombreVariante?: string, modo: "subgrupo" | "concepto" = "subgrupo") {
  // Nicolás: "quites los conceptos que están en 0" — filas seed/sin
  // completar (total 0) no deberían aparecer en un documento que se manda a
  // un fondo o mercado. Si TODAS las filas de un capítulo quedan en 0, ese
  // capítulo directamente no aparece en el rollup (no queda un renglón "0 €"
  // vacío).
  const filas = filasTodas.filter((f) => ejNum(f.datos?.total) !== 0);
  const [{ default: jsPDF }, datos, isotipo] = await Promise.all([
    import("jspdf"), pcCargarDatosProyecto(), pcCargarIsotipoBase64(),
  ]);
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const marginLeft = 20, marginRight = 190, pageBottom = 280;

  function marcaDeAgua() {
    if (!isotipo) return;
    const withGState = doc as unknown as { setGState: (g: unknown) => void; GState: new (o: object) => unknown };
    if (typeof withGState.setGState === "function") {
      withGState.setGState(new withGState.GState({ opacity: 0.06 }));
    }
    doc.addImage(isotipo, "PNG", 130, 230, 60, 60);
    if (typeof withGState.setGState === "function") {
      withGState.setGState(new withGState.GState({ opacity: 1 }));
    }
  }
  function encabezadoProyecto(): number {
    let yy = 20;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(16);
    doc.text(datos.nombre || "Presupuesto", marginLeft, yy);
    yy += 7;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.setTextColor(110);
    const lineas = [
      datos.tipoGenero,
      datos.director && `Dirección: ${datos.director}`,
      datos.autores && `Guion: ${datos.autores}`,
      datos.productores && `Producción: ${datos.productores}`,
    ].filter(Boolean) as string[];
    for (const l of lineas) { doc.text(l, marginLeft, yy); yy += 4.5; }
    doc.setTextColor(0);
    doc.setDrawColor(210);
    doc.line(marginLeft, yy + 2, marginRight, yy + 2);
    return yy + 10;
  }

  marcaDeAgua();
  let y = encabezadoProyecto();
  doc.setFont("helvetica", "bold");
  doc.setFontSize(13);
  const tituloVariante = nombreVariante && nombreVariante !== "Presupuesto" ? ` (${nombreVariante})` : "";
  doc.text(`Presupuesto — resumen por capítulo${tituloVariante}`, marginLeft, y);
  y += 10;

  // "Sin asignar" (filas huérfanas sin capítulo, de versiones anteriores del
  // modelo de datos) no se imprime como bucket — mismo criterio que la tarjeta
  // del Resumen en la app — pero su total SÍ entra en "Coste total" más abajo.
  const porCapitulo = pcRollupPor(filas, "capitulo");
  const porCapituloVisible = porCapitulo.filter(([nombre]) => nombre !== "Sin asignar");
  for (const [nombre, g] of porCapituloVisible) {
    if (y > pageBottom) { doc.addPage(); marcaDeAgua(); y = 25; }
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10);
    doc.text(nombre, marginLeft, y);
    doc.text(ejMoney(g.total), marginRight, y, { align: "right" });
    y += 5.5;

    // Desglose debajo de cada capítulo — Nicolás: el resumen solo con el
    // total por capítulo no alcanzaba para justificar el gasto ante un
    // fondo, necesitaba verse de qué está compuesto. Dos modos a elección
    // del usuario (mismo botón, dos opciones): "subgrupo" agrupa por
    // Departamento y mantiene el PDF corto; "concepto" lista cada línea
    // (Director, Guionista...) para el máximo detalle, a costa de más
    // páginas. Ninguno de los dos reemplaza al Excel (ahí sigue la tabla
    // completa con IVA/comprometido/real desglosados).
    //
    // "Subgrupo" dejó de ser una categoría (era texto libre tipo "03.01
    // Dirección" compartido por varias filas) para pasar a ser un código de
    // orden único por fila ("03.01", "03.02"...) — ya no sirve para agrupar.
    // El agrupado de este modo usa ahora "Departamento", que es el campo que
    // cumple ese rol en el nuevo modelo (mismo criterio que la fila
    // divisoria de la tabla en pantalla).
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.setTextColor(120);
    if (modo === "subgrupo") {
      const porDepto = new Map<string, number>();
      for (const f of filas) {
        if ((f.datos?.capitulo ?? "") !== nombre) continue;
        const dep = (f.datos?.departamento ?? "").trim() || "Sin departamento";
        porDepto.set(dep, (porDepto.get(dep) ?? 0) + ejNum(f.datos?.total));
      }
      const deptosOrdenados = [...porDepto.entries()].sort((a, b) => b[1] - a[1]);
      for (const [dep, total] of deptosOrdenados) {
        if (y > pageBottom) {
          doc.addPage(); marcaDeAgua(); y = 25;
          doc.setFont("helvetica", "normal"); doc.setFontSize(8.5); doc.setTextColor(120);
        }
        doc.text(dep, marginLeft + 4, y);
        doc.text(ejMoney(total), marginRight, y, { align: "right" });
        y += 4.2;
      }
    } else {
      const filasCap = filas
        .filter((f) => (f.datos?.capitulo ?? "") === nombre)
        .sort((a, b) => efOrden(a) - efOrden(b));
      // Mismo código "CC.NN" que se ve en la columna Subgrupo de la tabla —
      // acá se recalcula igual (capítulo + posición 1-indexada dentro de él,
      // según el orden real de las filas) para que el PDF permita ubicar
      // cada línea en la tabla sin ambigüedad.
      filasCap.forEach((f, i) => {
        if (y > pageBottom) {
          doc.addPage(); marcaDeAgua(); y = 25;
          doc.setFont("helvetica", "normal"); doc.setFontSize(8.5); doc.setTextColor(120);
        }
        const codigo = `${String(pcCapNum(nombre)).padStart(2, "0")}.${String(i + 1).padStart(2, "0")}`;
        doc.text(`${codigo}   ${f.datos?.concepto || "—"}`, marginLeft + 4, y);
        doc.text(ejMoney(ejNum(f.datos?.total)), marginRight, y, { align: "right" });
        y += 4.2;
      });
    }
    doc.setTextColor(0);
    y += 3.5;
  }

  y += 3;
  doc.setDrawColor(180);
  doc.line(marginLeft, y, marginRight, y);
  y += 8;

  const costeTotal = porCapitulo.reduce((s, [, g]) => s + g.total, 0);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(11);
  doc.text("Coste total", marginLeft, y);
  doc.text(ejMoney(costeTotal), marginRight, y, { align: "right" });

  const slug = (datos.nombre || "presupuesto").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-");
  // El nombre del presupuesto alternativo ya arranca con "Presupuesto..." —
  // concatenar "-presupuesto" + su slug quedaba redundante
  // ("...-presupuesto-presupuesto-alternativo-2-..."), así que el sufijo del
  // archivo usa el slug del nombre de la variante directo, sin el prefijo.
  const parteTipo = nombreVariante && nombreVariante !== "Presupuesto"
    ? nombreVariante.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-")
    : "presupuesto";
  const parteModo = modo === "concepto" ? "-por-conceptos" : "-por-subgrupos";
  doc.save(`${slug}-${parteTipo}-resumen${parteModo}.pdf`);
}

// Tabla completa en Excel, fila por fila, con fórmulas SUMA reales
// integradas al resumen por capítulo — si se edita una línea en el Excel
// descargado, el total del capítulo y el gran total se recalculan solos.
// Encabezado con los datos fijos del proyecto + isotipo en la esquina.
async function exportarPresupuestoExcel(filasTodas: Fila[], columnas: Columna[], capitulos: string[], nombreVariante?: string) {
  // Nicolás: "quiero que quites en la exportación todas las filas que están
  // en blanco" — las filas sembradas que el productor nunca llegó a
  // completar (total 0) no deben aparecer en el Excel que se manda afuera.
  const filas = filasTodas.filter((f) => ejNum(f.datos?.total) !== 0);
  const [ExcelJSMod, datos, isotipo] = await Promise.all([
    import("exceljs"), pcCargarDatosProyecto(), pcCargarIsotipoBase64(),
  ]);
  const ExcelJS = ExcelJSMod.default;
  const wb = new ExcelJS.Workbook();
  let imageId: number | null = null;
  if (isotipo) {
    imageId = wb.addImage({ base64: isotipo, extension: "png" });
  }

  // Devuelve la próxima fila libre después del bloque de encabezado — así
  // el resto de la hoja no depende de un offset fijo (la cantidad de
  // líneas de encabezado varía según qué datos del proyecto están cargados).
  function ponerEncabezado(ws: InstanceType<typeof ExcelJS.Workbook>["worksheets"][number], colFinal: string): number {
    ws.mergeCells(`A1:${colFinal}1`);
    const tituloVariante = nombreVariante && nombreVariante !== "Presupuesto" ? ` — ${nombreVariante}` : "";
    ws.getCell("A1").value = (datos.nombre || "Presupuesto") + tituloVariante;
    ws.getCell("A1").font = { bold: true, size: 14 };
    const lineas = [
      datos.tipoGenero,
      datos.director && `Dirección: ${datos.director}`,
      datos.autores && `Guion: ${datos.autores}`,
      datos.productores && `Producción: ${datos.productores}`,
    ].filter(Boolean) as string[];
    lineas.forEach((l, i) => {
      const fila = 2 + i;
      ws.mergeCells(`A${fila}:${colFinal}${fila}`);
      ws.getCell(`A${fila}`).value = l;
      ws.getCell(`A${fila}`).font = { color: { argb: "FF6B6B6B" }, size: 9 };
    });
    if (imageId !== null) {
      ws.addImage(imageId, { tl: { col: 0, row: 0 }, ext: { width: 70, height: 70 }, editAs: "oneCell" });
    }
    return 2 + lineas.length + 1; // fila en blanco después del bloque
  }

  const detalle = wb.addWorksheet("Detalle");
  const filaDespuesEncabezadoDetalle = ponerEncabezado(detalle, "P");
  const cabeceras = ["Capítulo", "Subgrupo", "Concepto", "Departamento", "Cargo", "Período de contratación", "Etapa", "Tipo de gasto", "Base sin IVA", "IVA", "Total", "Cargas sociales", "Comprometido", "Real", "Responsable", "Comentario"];
  detalle.getRow(filaDespuesEncabezadoDetalle).values = cabeceras;
  detalle.getRow(filaDespuesEncabezadoDetalle).font = { bold: true };

  // "Subgrupo" ya no es texto libre — es el código de orden "CC.NN" (capítulo
  // + posición dentro de él), igual que en la tabla de la app. Se ordena por
  // capítulo y luego por el orden real de las filas (`efOrden`, el mismo que
  // gobierna el arrastre), y el código se recalcula acá mismo con un
  // contador que arranca de nuevo en cada capítulo.
  const filasOrdenadas = [...filas].sort((a, b) =>
    (a.datos?.capitulo ?? "").localeCompare(b.datos?.capitulo ?? "") || efOrden(a) - efOrden(b)
  );
  const filaDetalleIni = filaDespuesEncabezadoDetalle + 1;
  let capContadorActual = "";
  let contadorSubgrupo = 0;
  filasOrdenadas.forEach((f, i) => {
    const d = f.datos ?? {};
    const cap = d.capitulo ?? "";
    if (cap !== capContadorActual) { capContadorActual = cap; contadorSubgrupo = 0; }
    contadorSubgrupo++;
    const codigoSubgrupo = `${String(pcCapNum(cap)).padStart(2, "0")}.${String(contadorSubgrupo).padStart(2, "0")}`;
    detalle.getRow(filaDetalleIni + i).values = [
      cap, codigoSubgrupo, d.concepto ?? "", d.departamento ?? "", d.cargo ?? "", d.periodo_contratacion ?? "", d.etapa ?? "",
      d.tipo_gasto ?? "", ejNum(d.base_sin_iva) || null, ejNum(d.iva) || null, ejNum(d.total) || 0, ejNum(d.cargas_sociales) || null,
      ejNum(d.comprometido) || null, ejNum(d.real) || null, d.responsable ?? "", d.comentario ?? "",
    ];
  });
  detalle.columns.forEach((c) => { c.width = 18; });
  detalle.getColumn(3).width = 34;
  detalle.getColumn(16).width = 34;

  const resumen = wb.addWorksheet("Resumen por capítulo");
  const filaDespuesEncabezadoResumen = ponerEncabezado(resumen, "B");
  resumen.getRow(filaDespuesEncabezadoResumen).values = ["Capítulo", "Total"];
  resumen.getRow(filaDespuesEncabezadoResumen).font = { bold: true };
  const nFilas = filasOrdenadas.length;
  const filaCapInicio = filaDespuesEncabezadoResumen + 1;
  // Letra de columna de "Total" calculada, no hardcodeada — si se agrega o
  // reordena una columna en cabeceras, el SUMIF sigue apuntando bien.
  const totalColLetra = String.fromCharCode(65 + cabeceras.indexOf("Total"));
  capitulos.forEach((cap, i) => {
    // SUMIF sobre la hoja Detalle: se recalcula solo si se edita una fila.
    const formula = nFilas > 0
      ? `SUMIF(Detalle!A${filaDetalleIni}:A${filaDetalleIni + nFilas - 1},A${filaCapInicio + i},Detalle!${totalColLetra}${filaDetalleIni}:${totalColLetra}${filaDetalleIni + nFilas - 1})`
      : "0";
    resumen.getRow(filaCapInicio + i).values = [cap, { formula }];
  });
  const filaTotal = filaCapInicio + capitulos.length;
  resumen.getRow(filaTotal).values = ["Coste total", { formula: `SUM(B${filaCapInicio}:B${filaTotal - 1})` }];
  resumen.getRow(filaTotal).font = { bold: true };
  resumen.getColumn(1).width = 55;
  resumen.getColumn(2).width = 16;

  const buffer = await wb.xlsx.writeBuffer();
  const slug = (datos.nombre || "presupuesto").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-");
  const parteTipo = nombreVariante && nombreVariante !== "Presupuesto"
    ? nombreVariante.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-")
    : "presupuesto";
  pcDescargarBlob(`${slug}-${parteTipo}.xlsx`, new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
}

// ---- Presupuesto — vista "Tabla", como el libro de Excel del ICIB: una
// pestaña Resumen + una pestaña por capítulo, cada una con la TablaTool
// completa filtrada a ese capítulo (columnas propias, colores, exportar CSV,
// todo el poder de TablaTool) para no cargar todo en una sola grilla de 16
// columnas. Es la ÚNICA vista de esta herramienta (23-ago-2026: se sacó el
// Tablero — con Resumen adentro de acá no tenía sentido tener las dos).
// Sin pestaña "Sin capítulo" (23-ago-2026, pedido explícito): con "capitulo"
// ya no editable fila por fila (lo implica la pestaña), no debería poder
// aparecer una fila huérfana de acá en más — filas legacy sin ese campo
// quedan fuera de las pestañas pero SÍ se ven en el bucket "Sin asignar"
// del rollup de Resumen, para no perderlas de vista del todo.

function pcCapCorto(c: string): string {
  return c.match(/Cap\. \d+/)?.[0] ?? c;
}

function PresupuestoTablaTabs({
  columnas,
  filas,
  editable,
  fullName,
  departamento,
  herramientaId,
  herramientaNombre,
  onCrearConDatos,
  onDuplicar,
  onGuardar,
  onBorrar,
  onAgregarColumna,
  onImportarCSV,
  moneda,
  onCambiarMoneda,
  capitulos,
  onAgregarCapitulo,
  onQuitarCapitulo,
  onRenombrarCapitulo,
  variantes,
  varianteActual,
}: {
  columnas: Columna[];
  filas: Fila[];
  editable: boolean;
  fullName: string;
  departamento: string;
  herramientaId: string;
  herramientaNombre: string;
  onCrearConDatos: (datos: Record<string, string>) => Promise<boolean>;
  onDuplicar?: (fila: Fila) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
  onAgregarColumna: (label: string, tipo?: ColTipo) => void;
  onImportarCSV?: (rows: Record<string, string>[]) => Promise<void>;
  moneda?: string;
  onCambiarMoneda?: (v: string) => void;
  capitulos: string[];
  onAgregarCapitulo: () => void;
  onQuitarCapitulo: (cap: string) => void;
  onRenombrarCapitulo: (cap: string) => void;
  variantes: { id: string; nombre: string }[];
  varianteActual: string;
}) {
  const t = useTranslations("hp");
  const [tab, setTab] = useState<string>("resumen");
  const [exportando, setExportando] = useState<"pdf" | "excel" | null>(null);
  const [sembrando, setSembrando] = useState(false);
  const nombreVarianteActual = variantes.find((v) => v.id === varianteActual)?.nombre ?? "Presupuesto";

  // Cada presupuesto alternativo tiene sus propios capítulos — al cambiar de
  // presupuesto, la pestaña de capítulo que estaba abierta puede ya no
  // existir en el nuevo. Vuelve a Resumen para no quedar en un estado raro.
  useEffect(() => { setTab("resumen"); }, [varianteActual]);

  async function exportarPDF(modo: "subgrupo" | "concepto") {
    setExportando("pdf");
    try { await exportarPresupuestoPDF(filas, nombreVarianteActual, modo); } finally { setExportando(null); }
  }
  async function exportarExcel() {
    setExportando("excel");
    try { await exportarPresupuestoExcel(filas, columnas, capitulos, nombreVarianteActual); } finally { setExportando(null); }
  }

  const filasTab = filas.filter((f) => (f.datos?.capitulo ?? "") === tab);
  const columnasTab = columnas.filter((c) => c.key !== "capitulo");
  const SEED_ROWS = 20;

  // Al entrar a un capítulo con menos de SEED_ROWS filas, se completa hasta
  // llegar a SEED_ROWS con filas REALES en blanco (mismo crearFila de
  // siempre, con capitulo ya cargado) — Nicolás pidió explícitamente que el
  // cliente NUNCA vea el CTA de "agregar primera fila". "Top up" en vez de
  // "solo si está en 0": si un intento anterior se cortó a mitad (ej. error
  // de red) y quedó a medio sembrar, la próxima visita a la pestaña completa
  // lo que falta en vez de quedar pegado para siempre. seededRef.add(tab)
  // solo se marca cuando se llega de verdad a SEED_ROWS — así una visita
  // fallida no bloquea el reintento en la siguiente visita — pero si el
  // usuario borra todo a propósito después de llegar al tope, no se vuelve a
  // sembrar sola (ref ya marcado, no se re-evalúa hasta cambiar de pestaña
  // y volver).
  const seededRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (tab === "resumen") return;
    if (!editable || seededRef.current.has(tab)) return;
    const faltan = SEED_ROWS - filasTab.length;
    if (faltan <= 0) { seededRef.current.add(tab); return; }
    (async () => {
      setSembrando(true);
      let creadas = 0;
      for (let i = 0; i < faltan; i++) {
        const ok = await onCrearConDatos({ capitulo: tab });
        if (!ok) break;
        creadas++;
      }
      if (creadas >= faltan) seededRef.current.add(tab);
      setSembrando(false);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  const prefijoActual = tab.match(/^Cap\. \d+\.\s*/)?.[0] ?? "";
  const nombreActual = tab.slice(prefijoActual.length);

  return (
    <div className="hp-pc hp-pc-tabbed">
      {/* El selector de presupuesto alternativo (antes vivía acá, en su
          propia fila) se subió a HerramientaPanel — ahora comparte fila con
          Tabla/Archivos en .hp-pc-toolrow, ancho completo, mismo alto. Este
          componente sigue recibiendo variantes/varianteActual/etc. porque los
          usa igual para exportar (nombre en el título/archivo) y filtrar filas. */}
      <div className="hp-pc-captabs">
        <div className="hp-pc-captabs-scroll">
          <button className={`hp-pc-captab${tab === "resumen" ? " on" : ""}`} onClick={() => setTab("resumen")}>Resumen</button>
          {capitulos.map((c) => (
            <button key={c} className={`hp-pc-captab${tab === c ? " on" : ""}`} onClick={() => setTab(c)} title={c}>
              {pcCapCorto(c)}
            </button>
          ))}
          {editable && (
            <button className="hp-pc-captab hp-pc-captab-add" onClick={onAgregarCapitulo} title="Agregar capítulo">+</button>
          )}
        </div>
        <div className="hp-pc-exports">
          <ToolMenu label={exportando === "pdf" ? t("exporting") : t("exportPdfResumen")} icon="download" width={220} align="right">
            {(close) => (
              <div className="tm-section">
                <button className="tm-item" disabled={exportando !== null} onClick={() => { exportarPDF("subgrupo"); close(); }}>
                  <span>Por subgrupos</span>
                </button>
                <button className="tm-item" disabled={exportando !== null} onClick={() => { exportarPDF("concepto"); close(); }}>
                  <span>Por conceptos</span>
                </button>
              </div>
            )}
          </ToolMenu>
          <button className="btn" disabled={exportando !== null} onClick={exportarExcel}>{exportando === "excel" ? t("exporting") : t("exportExcelTabla")}</button>
        </div>
      </div>

      {tab === "resumen" ? (
        <div className="hp-pc-tab-resumen">
          <PresupuestoRollup filas={filas} campo="capitulo" />
        </div>
      ) : (
        <>
          <div className="hp-pc-captab-header">
            <span className="hp-pc-captab-header-nombre">{nombreActual || tab}</span>
            {editable && (
              <div className="hp-pc-captab-header-actions">
                <button className="hp-pc-captab-header-btn" onClick={() => onRenombrarCapitulo(tab)}>Renombrar</button>
                <button className="hp-pc-captab-header-btn" onClick={() => onQuitarCapitulo(tab)}>Quitar capítulo</button>
              </div>
            )}
          </div>
          {sembrando ? (
            <div className="hp-pc-sembrando">Preparando filas…</div>
          ) : (
            <TablaTool
              key={tab}
              columnas={columnasTab}
              filas={filasTab}
              editable={editable}
              fullName={fullName}
              departamento={departamento}
              herramientaId={herramientaId}
              herramientaNombre={herramientaNombre}
              onCrear={() => onCrearConDatos({ capitulo: tab })}
              onDuplicar={onDuplicar}
              onGuardar={onGuardar}
              onBorrar={onBorrar}
              onAgregarColumna={onAgregarColumna}
              onImportarCSV={onImportarCSV}
              moneda={moneda}
              onCambiarMoneda={onCambiarMoneda}
              columnasCongeladas={2}
              valoresComputados={{
                // "Subgrupo" pasó a ser el código de orden "CC.NN" — capítulo
                // (el de esta pestaña) + posición dentro de él, 1-indexado.
                // Se recalcula solo con el orden real (arrastre incluido) —
                // insertar/mover una fila renumera todas las siguientes sin
                // tocar la base de datos.
                subgrupo: (_f, idx) => `${String(pcCapNum(tab)).padStart(2, "0")}.${String(idx + 1).padStart(2, "0")}`,
              }}
              agruparPor="departamento"
              ocultarSeleccion
              referenciasEstiloExcel
              permitirFormulas
              filasGlobales={filas}
            />
          )}
        </>
      )}
    </div>
  );
}

// ---- Cashflow (flujo de caja semana a semana) ----
// "Detecta déficits antes de que ocurran" — eso pide barras de ingreso vs.
// egreso por período y el saldo coloreado, no una grilla de números.
const CASHFLOW_IDS = new Set(["ej-flujo-caja"]);

function CashflowChart({
  columnas,
  filas,
  editable,
  herramientaId,
  onCrear,
  onGuardar,
  onBorrar,
}: {
  columnas: Columna[];
  filas: Fila[];
  editable: boolean;
  herramientaId: string;
  onCrear: () => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  function set(f: Fila, key: string, v: string) {
    onGuardar(f.id, { ...f.datos, [key]: v }, f);
  }

  const colPeriodo = columnas.find((c) => ["periodo", "semana"].includes(c.key)) ?? columnas[0];
  const colIn = columnas.find((c) => ["ingresos", "ingresos_reales"].includes(c.key));
  const colInPrev = columnas.find((c) => c.key === "ingresos_previstos");
  const colOut = columnas.find((c) => ["egresos", "gastos_reales"].includes(c.key));
  const colOutPrev = columnas.find((c) => c.key === "gastos_previstos");
  const colSaldo = columnas.find((c) => c.key === "saldo");
  const colEstado = columnas.find((c) => c.tipo === "estado");
  const colConcepto = columnas.find((c) => (!c.tipo || c.tipo === "texto") && c.key !== colPeriodo?.key);
  const colNotas = columnas.find((c) => c.tipo === "largo");

  const maxFlujo = Math.max(
    1,
    ...filas.map((f) => Math.max(colIn ? ejNum(f.datos?.[colIn.key]) : 0, colOut ? ejNum(f.datos?.[colOut.key]) : 0))
  );
  const totalIn = colIn ? filas.reduce((s, f) => s + ejNum(f.datos?.[colIn.key]), 0) : 0;
  const totalOut = colOut ? filas.reduce((s, f) => s + ejNum(f.datos?.[colOut.key]), 0) : 0;
  const neto = totalIn - totalOut;

  function MoneyField({ f, col }: { f: Fila; col: Columna }) {
    return (
      <label className="hp-cf-fig">
        <span>{col.label}</span>
        <span className="hp-pre-money-wrap">
          <input
            className="hp-pre-money"
            type="number"
            defaultValue={f.datos?.[col.key] ?? ""}
            readOnly={!editable}
            placeholder="0"
            onBlur={(e) => set(f, col.key, e.target.value)}
          />
          <span className="hp-pre-money-eur">€</span>
        </span>
      </label>
    );
  }

  function Periodo({ f }: { f: Fila }) {
    const inV = colIn ? ejNum(f.datos?.[colIn.key]) : 0;
    const outV = colOut ? ejNum(f.datos?.[colOut.key]) : 0;
    const saldoV = colSaldo ? ejNum(f.datos?.[colSaldo.key]) : inV - outV;
    const estadoVal = colEstado ? f.datos?.[colEstado.key] ?? "" : "";
    return (
      <div className="hp-cf-row">
        <div className="hp-cf-side">
          <input
            className="hp-cf-periodo"
            type={colPeriodo?.tipo === "fecha" ? "date" : "text"}
            defaultValue={f.datos?.[colPeriodo.key] ?? ""}
            placeholder={colPeriodo.label}
            readOnly={!editable}
            onBlur={(e) => set(f, colPeriodo.key, e.target.value)}
          />
          {colConcepto && (
            <input
              className="hp-cf-concepto"
              defaultValue={f.datos?.[colConcepto.key] ?? ""}
              placeholder={colConcepto.label}
              readOnly={!editable}
              onBlur={(e) => set(f, colConcepto.key, e.target.value)}
            />
          )}
        </div>
        <div className="hp-cf-bars">
          <div className="hp-cf-bar-track">
            <div className="hp-cf-bar-in" style={{ width: `${(inV / maxFlujo) * 100}%` }} title={`${colIn?.label}: ${ejMoney(inV)}`} />
          </div>
          <div className="hp-cf-bar-track">
            <div className="hp-cf-bar-out" style={{ width: `${(outV / maxFlujo) * 100}%` }} title={`${colOut?.label}: ${ejMoney(outV)}`} />
          </div>
        </div>
        <div className="hp-cf-saldo-wrap">
          <span className="hp-cf-saldo-label">{colSaldo?.label ?? "Saldo"}</span>
          <span className={`hp-cf-saldo tono-${saldoV < 0 ? "bad" : "ok"}`}>{ejMoney(saldoV)}</span>
          {colEstado && (
            <EstadoSeg valor={estadoVal} opciones={colEstado.opciones ?? []} onPick={(v) => set(f, colEstado.key, v)} editable={editable} chip color />
          )}
          {editable && <button className="hp-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>}
        </div>
        <div className="hp-cf-edit">
          {colInPrev && <MoneyField f={f} col={colInPrev} />}
          {colIn && <MoneyField f={f} col={colIn} />}
          {colOutPrev && <MoneyField f={f} col={colOutPrev} />}
          {colOut && <MoneyField f={f} col={colOut} />}
          {colSaldo && <MoneyField f={f} col={colSaldo} />}
          {colNotas && (
            <label className="hp-cf-fig hp-cf-fig-nota">
              <span>{colNotas.label}</span>
              <input defaultValue={f.datos?.[colNotas.key] ?? ""} readOnly={!editable} onBlur={(e) => set(f, colNotas.key, e.target.value)} />
            </label>
          )}
        </div>
      </div>
    );
  }

  return (
    <>
      {filas.length > 0 && colIn && colOut && (
        <div className="hp-cf-header">
          <div className="hp-pre-h-item"><span className="hp-pre-h-label">{colIn.label}</span><span className="hp-pre-h-val tono-ok">{ejMoney(totalIn)}</span></div>
          <div className="hp-pre-h-item"><span className="hp-pre-h-label">{colOut.label}</span><span className="hp-pre-h-val tono-bad">{ejMoney(totalOut)}</span></div>
          <div className="hp-pre-h-item"><span className="hp-pre-h-label">{t("cfNet")}</span><span className={`hp-pre-h-val tono-${neto < 0 ? "bad" : "ok"}`}>{ejMoney(neto)}</span></div>
        </div>
      )}
      {filas.length === 0 ? (
        <div className="hp-tabla-empty">
          <span className="hex"></span>
          <p>{t("emptyTitle")}</p>
          {editable && <button className="cp-btn cp-btn-acc" onClick={onCrear}>{t("addFirstRow")}</button>}
        </div>
      ) : (
        <div className="hp-cf-list">{filas.map((f) => <Periodo f={f} key={f.id} />)}</div>
      )}
      {editable && filas.length > 0 && (
        <div className="hp-actions">
          <button className="cp-btn cp-btn-acc" onClick={onCrear}>{t("addRow")}</button>
        </div>
      )}
    </>
  );
}

// ---- Pipeline de financiación (fuentes por etapa, con € por columna) ----
// Plan de financiación, ayudas, coproducciones: la pregunta es "¿cuánto
// dinero tengo en cada etapa de estar asegurado?". Kanban por estado con
// el total € de cada columna en la cabecera.
const FINANCIACION_PIPELINE_IDS = new Set([
  "ej-plan-financiacion",
]);

export function FinanciacionPipeline({
  columnas,
  filas,
  editable,
  departamento,
  herramientaId,
  onCrear,
  onGuardar,
  onBorrar,
}: {
  columnas: Columna[];
  filas: Fila[];
  editable: boolean;
  departamento: string;
  herramientaId: string;
  onCrear: () => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const [ordenFecha, setOrdenFecha] = useState<"none" | "asc" | "desc">("asc");
  function set(f: Fila, key: string, v: string) {
    onGuardar(f.id, { ...f.datos, [key]: v }, f);
  }

  const colEstado =
    columnas.find((c) => c.tipo === "estado" && (c.key === "estado" || c.key === "estado_firma")) ??
    columnas.find((c) => c.tipo === "estado");
  const colTitulo = columnas[0];
  const moneyCols = columnas.filter((c) => c.tipo === "money");
  const colImporte =
    moneyCols.find((c) => ["importe", "aportacion", "importe_concedido", "importe_solicitado"].includes(c.key)) ?? moneyCols[0];
  const colArchivo = columnas.find((c) => c.tipo === "archivo");
  // Fecha de presentación: la que importa priorizar en el Tablero (plazos
  // próximos primero). Se busca por key exacta o por nombre, para que
  // funcione en cualquiera de las 3 herramientas de este pipeline.
  const colPresentacion = columnas.find((c) => c.tipo === "fecha" && /presentac/i.test(c.key));
  const usados = new Set([colEstado?.key, colTitulo?.key, colImporte?.key, colArchivo?.key].filter(Boolean) as string[]);
  const colsNotas = columnas.filter((c) => c.tipo === "largo" && !usados.has(c.key));
  const colsChip = columnas.filter((c) => !usados.has(c.key) && !colsNotas.includes(c) && c.tipo !== "largo");

  if (!colEstado) return null;
  const etapas = [...(colEstado.opciones ?? []), t("noStatus")];
  const porEtapa = etapas.map((op) => {
    let fs = filas.filter((f) => (f.datos?.[colEstado.key] ?? "") === op || (!f.datos?.[colEstado.key] && op === t("noStatus")));
    if (colPresentacion && ordenFecha !== "none") {
      fs = [...fs].sort((a, b) => compararFecha(a.datos?.[colPresentacion.key] ?? "", b.datos?.[colPresentacion.key] ?? "", ordenFecha));
    }
    const total = colImporte ? fs.reduce((s, f) => s + ejNum(f.datos?.[colImporte.key]), 0) : 0;
    return { nombre: op, fs, total };
  });

  function Tarjeta(f: Fila) {
    return (
      <div className="hp-fin-card" key={f.id}>
        <div className="hp-fin-head">
          <input
            className="hp-fin-titulo"
            defaultValue={f.datos?.[colTitulo.key] ?? ""}
            placeholder={colTitulo.label}
            readOnly={!editable}
            onBlur={(e) => set(f, colTitulo.key, e.target.value)}
          />
          {editable && <button className="hp-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>}
        </div>
        {colImporte && (
          <span className="hp-pre-money-wrap hp-fin-money">
            <input
              className="hp-pre-money"
              type="number"
              defaultValue={f.datos?.[colImporte.key] ?? ""}
              readOnly={!editable}
              placeholder="0"
              onBlur={(e) => set(f, colImporte.key, e.target.value)}
            />
            <span className="hp-pre-money-eur">€</span>
          </span>
        )}
        {colsChip.length > 0 && (
          <div className="hp-fin-specs">
            {colsChip.map((c) => (
              <label className="hp-fin-chip" key={c.key}>
                <span>{c.label}</span>
                {c.tipo === "estado" ? (
                  <EstadoSeg valor={f.datos?.[c.key] ?? ""} opciones={c.opciones ?? []} onPick={(v) => set(f, c.key, v)} editable={editable} chip color />
                ) : (
                  <input
                    type={c.tipo === "num" ? "number" : c.tipo === "fecha" ? "date" : "text"}
                    defaultValue={f.datos?.[c.key] ?? ""}
                    readOnly={!editable}
                    placeholder="—"
                    onBlur={(e) => set(f, c.key, e.target.value)}
                  />
                )}
              </label>
            ))}
          </div>
        )}
        {colsNotas.map((c) => (
          <textarea
            key={c.key}
            className="hp-fin-nota"
            defaultValue={c.key in (f.datos ?? {}) ? f.datos[c.key] : ""}
            placeholder={c.label}
            readOnly={!editable}
            onBlur={(e) => set(f, c.key, e.target.value)}
            rows={2}
          />
        ))}
        {colArchivo && (
          <ArchivoCell
            path={f.datos?.[colArchivo.key] ?? ""}
            editable={editable}
            departamento={departamento}
            herramientaId={herramientaId}
            filaId={f.id}
            colKey={colArchivo.key}
            onSave={(v) => set(f, colArchivo.key, v)}
          />
        )}
        {editable && colEstado && (
          <label className="hp-pend-mover-wrap">
            <span className="hp-pend-mover-label">{t("pendMoveTo")}</span>
            <EstadoSeg valor={f.datos?.[colEstado.key] ?? ""} opciones={colEstado.opciones ?? []} onPick={(v) => set(f, colEstado.key, v)} editable={editable} chip color />
          </label>
        )}
      </div>
    );
  }

  return (
    <>
      {colPresentacion && filas.length > 0 && (
        <div className="hp-fin-sortbar">
          <span className="hp-fin-sortbar-label">{t("finSortLabel")}</span>
          <div className="cp-seg cp-seg-chip">
            <button type="button" className={`cp-seg-cell${ordenFecha === "none" ? " cp-seg-on" : ""}`} onClick={() => setOrdenFecha("none")}>{t("finSortNone")}</button>
            <button type="button" className={`cp-seg-cell${ordenFecha === "asc" ? " cp-seg-on" : ""}`} onClick={() => setOrdenFecha("asc")}>{t("finSortPresAsc")}</button>
            <button type="button" className={`cp-seg-cell${ordenFecha === "desc" ? " cp-seg-on" : ""}`} onClick={() => setOrdenFecha("desc")}>{t("finSortPresDesc")}</button>
          </div>
        </div>
      )}
      {filas.length === 0 ? (
        <div className="hp-tabla-empty">
          <span className="hex"></span>
          <p>{t("emptyTitle")}</p>
          {editable && <button className="cp-btn cp-btn-acc" onClick={onCrear}>{t("addFirstRow")}</button>}
        </div>
      ) : (
        <div className="hp-pend-board">
          {porEtapa.map((col) => (
            <div className={`hp-pend-col tono-${estadoTono(col.nombre)}`} key={col.nombre}>
              <div className="hp-pend-col-head">
                <span>{col.nombre}</span>
                <span className="hp-pend-col-count">{col.fs.length}</span>
              </div>
              {colImporte && <div className="hp-fin-col-total">{ejMoney(col.total)}</div>}
              <div className="hp-pend-col-body">{col.fs.map(Tarjeta)}</div>
            </div>
          ))}
        </div>
      )}
      {editable && filas.length > 0 && (
        <div className="hp-actions">
          <button className="cp-btn cp-btn-acc" onClick={onCrear}>{t("addRow")}</button>
        </div>
      )}
    </>
  );
}

// ---- Memoria de making of: documento de criterios + tablero de escenas ----
// Panel a medida (no la Tabla genérica ni DocStatusBoard): esta herramienta
// es, por diseño del arquitecto, DOS bloques que viven en la misma pantalla
// — un documento de línea editorial (Bloque A, guardado en la fila meta) y
// un tablero de escenas con flag de restricción (Bloque B, una fila por
// escena). Ninguna vista del motor genérico muestra documento + tabla
// juntos sin esconder uno detrás de una pestaña, y acá la regla es "sin
// tabs ocultos, ambos visibles" — de ahí el panel propio.
const MO_MEMORIA_FLAG_TONO: Record<string, "ok" | "warn" | "bad" | "info"> = {
  Apta: "ok",
  "No apta": "bad",
  "Requiere consentimiento": "warn",
  "Uso exclusivo de prensa": "info",
};
const MO_MEMORIA_FLAGS = ["Apta", "No apta", "Requiere consentimiento", "Uso exclusivo de prensa"];

type EscenaDesglose = { escena: string; loc: string };

function MoMemoriaBoard({
  columnas,
  filas,
  editable,
  ejemplos,
  meta,
  onGuardarMeta,
  onCrear,
  onGuardar,
  onBorrar,
}: {
  columnas: Columna[];
  filas: Fila[];
  editable: boolean;
  ejemplos?: Ejemplo[];
  meta: Record<string, string> | null;
  onGuardarMeta: (parcial: Record<string, string>) => void;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const hayFilas = filas.length > 0;
  const filasEff = hayFilas ? filas : ghostFilas(ejemplos ?? []);
  const editableFilas = editable && hayFilas;
  const colByKey = useMemo(() => Object.fromEntries(columnas.map((c) => [c.key, c])), [columnas]);

  const [filtro, setFiltro] = useState<string | null>(null);
  const [busqueda, setBusqueda] = useState("");
  const [escenasDesglose, setEscenasDesglose] = useState<EscenaDesglose[]>([]);
  const [nuevaEscena, setNuevaEscena] = useState("");
  const [agregando, setAgregando] = useState(false);

  // Lee (nunca escribe) el desglose real de escenas, para que "Agregar
  // escena" sea un selector contra el guion, no un campo de texto libre
  // tecleado a mano — requisito explícito del arquitecto (§2 de la
  // arquitectura: "si se pierde esa referencia, el flag queda huérfano").
  useEffect(() => {
    let activo = true;
    (async () => {
      const projectId = typeof window !== "undefined" ? localStorage.getItem("cinepack-proyecto-id") : null;
      if (!projectId) return;
      const supabase = createClient();
      const { data } = await supabase
        .from("herramienta_filas")
        .select("datos")
        .eq("project_id", projectId)
        .eq("herramienta_id", "guion-desglose-escenas")
        .order("orden", { ascending: true });
      if (!activo || !data) return;
      setEscenasDesglose(
        (data as { datos: Record<string, string> }[])
          .map((r) => ({ escena: r.datos?.escena ?? "", loc: r.datos?.loc ?? "" }))
          .filter((e) => e.escena)
      );
    })();
    return () => { activo = false; };
  }, []);

  function set(f: Fila, key: string, v: string) {
    onGuardar(f.id, { ...f.datos, [key]: v }, f);
  }

  function crearDesdeSeleccion() {
    if (!nuevaEscena) return;
    onCrear({ escena: nuevaEscena, flag_redes: "Apta", origen_restriccion: "Dirección de making of" });
    setNuevaEscena("");
    setAgregando(false);
  }

  const visibles = filasEff.filter((f) => {
    if (filtro && (f.datos?.flag_redes ?? "") !== filtro) return false;
    if (busqueda) {
      const q = busqueda.toLowerCase();
      const hay = `${f.datos?.escena ?? ""} ${f.datos?.motivo ?? ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const conteos = MO_MEMORIA_FLAGS.map((flag) => ({
    flag,
    n: filasEff.filter((f) => (f.datos?.flag_redes ?? "") === flag).length,
  }));

  const colMotivo = colByKey["motivo"];
  const colOrigen = colByKey["origen_restriccion"];
  const colConsent = colByKey["consentimiento_vinculado"];
  const colRevisadoPor = colByKey["revisado_por"];
  const colFechaRev = colByKey["fecha_revision"];

  const docEstado = meta?.estado || "Borrador";

  return (
    <div className="hp-momem">
      {/* Bloque A — documento de criterios y línea editorial.
          key={meta ? "doc-ready" : "doc-pending"}: fuerza a React a
          remontar los <textarea>/<input> (defaultValue, no controlados) la
          única vez que `meta` pasa de null (todavía cargando) a objeto real
          — sin esto, si este panel monta antes de que el fetch de la fila
          meta resuelva, los campos quedan pintados con "" para siempre
          aunque el dato real ya haya llegado (hallazgo reproducido 21/11/2026,
          mismo mecanismo que el bug de "Esta jornada" en rep-notas-escenas). */}
      <section className="hp-momem-doc" key={meta ? "doc-ready" : "doc-pending"}>
        <div className="hp-momem-doc-head">
          <h4><Icon name="file-text" /> Línea editorial del making of</h4>
          <EstadoSeg
            valor={docEstado}
            opciones={ESTADO_DOC}
            onPick={(v) => onGuardarMeta({ estado: v })}
            editable={editable}
            chip
            color
          />
        </div>
        <div className="hp-momem-doc-grid">
          <label className="hp-momem-doc-field">
            <span>Tono y objetivo del BTS</span>
            <textarea
              rows={2}
              defaultValue={meta?.tono_objetivo ?? ""}
              placeholder="Ej: making of documental de proceso, uso promocional y de archivo institucional."
              readOnly={!editable}
              onBlur={(e) => onGuardarMeta({ tono_objetivo: e.target.value })}
            />
          </label>
          <label className="hp-momem-doc-field">
            <span>Criterios de cobertura (priorizar / evitar)</span>
            <textarea
              rows={3}
              defaultValue={meta?.criterios_cobertura ?? ""}
              placeholder="Ej: priorizar ensayos, cambios de luz, bastidores de maquillaje. Evitar momentos de concentración del reparto."
              readOnly={!editable}
              onBlur={(e) => onGuardarMeta({ criterios_cobertura: e.target.value })}
            />
          </label>
          <label className="hp-momem-doc-field">
            <span>Zonas / momentos restringidos (en general, no por escena)</span>
            <textarea
              rows={2}
              defaultValue={meta?.zonas_restringidas ?? ""}
              placeholder="Ej: camerinos, pausas de concentración antes de escenas emocionales."
              readOnly={!editable}
              onBlur={(e) => onGuardarMeta({ zonas_restringidas: e.target.value })}
            />
          </label>
          <div className="hp-momem-doc-meta">
            <label>
              <span>Versión</span>
              <input
                type="text"
                defaultValue={meta?.version ?? ""}
                placeholder="v1"
                readOnly={!editable}
                onBlur={(e) => onGuardarMeta({ version: e.target.value })}
              />
            </label>
            <label>
              <span>Aprobado por</span>
              <input
                type="text"
                defaultValue={meta?.aprobado_por ?? ""}
                placeholder="Dirección / Producción"
                readOnly={!editable}
                onBlur={(e) => onGuardarMeta({ aprobado_por: e.target.value })}
              />
            </label>
            <label>
              <span>Fecha de aprobación</span>
              <input
                type="date"
                defaultValue={meta?.fecha_aprobacion ?? ""}
                readOnly={!editable}
                onBlur={(e) => onGuardarMeta({ fecha_aprobacion: e.target.value })}
              />
            </label>
          </div>
        </div>
      </section>

      {/* Bloque B — tablero de escenas con flag de restricción */}
      <section className="hp-momem-tablero">
        <div className="hp-momem-tablero-head">
          <h4><Icon name="shield" /> Restricciones por escena</h4>
          {editable && (
            <button className="cp-btn cp-btn-acc" onClick={() => setAgregando((v) => !v)}>
              <Icon name="plus" /> Agregar escena
            </button>
          )}
        </div>

        {agregando && (
          <div className="hp-momem-add">
            {escenasDesglose.length > 0 ? (
              <CpSelect
                value={nuevaEscena}
                onChange={setNuevaEscena}
                placeholder="Elegí una escena del desglose…"
                options={escenasDesglose.map((e) => ({
                  value: `${e.escena}${e.loc ? ` — ${e.loc}` : ""}`,
                  label: `${e.escena}${e.loc ? ` — ${e.loc}` : ""}`,
                }))}
              />
            ) : (
              <input
                type="text"
                className="hp-momem-add-fallback"
                placeholder="Nº de escena / locación (no se encontró el desglose de Guion)"
                value={nuevaEscena}
                onChange={(e) => setNuevaEscena(e.target.value)}
              />
            )}
            <button className="cp-btn cp-btn-acc" disabled={!nuevaEscena} onClick={crearDesdeSeleccion}>Agregar</button>
          </div>
        )}

        {hayFilas && (
          <div className="hp-momem-filtros">
            <button className={`hp-gd-fchip${!filtro ? " on" : ""}`} onClick={() => setFiltro(null)}>Todas ({filasEff.length})</button>
            {conteos.map(({ flag, n }) => (
              <button
                key={flag}
                className={`hp-gd-fchip hp-momem-fchip tono-${MO_MEMORIA_FLAG_TONO[flag]}${filtro === flag ? " on" : ""}`}
                onClick={() => setFiltro(filtro === flag ? null : flag)}
              >
                {flag} ({n})
              </button>
            ))}
            <span className="hp-momem-buscar">
              <Icon name="search" />
              <input
                type="search"
                placeholder="Buscar escena o motivo…"
                value={busqueda}
                onChange={(e) => setBusqueda(e.target.value)}
              />
            </span>
          </div>
        )}

        {filasEff.length === 0 ? (
          <div className="hp-tabla-empty hp-momem-empty">
            <span className="hp-momem-empty-icon"><Icon name="shield" /></span>
            <p>Todavía no marcaste ninguna escena. Acá vas a registrar, escena por escena, cuáles NO se pueden publicar en redes (menores, escenas de riesgo, consentimientos pendientes) — para que cámara de making of y community management nunca tengan que adivinarlo.</p>
            {editable && <button className="cp-btn cp-btn-acc" onClick={() => setAgregando(true)}>+ Marcar la primera escena</button>}
          </div>
        ) : visibles.length === 0 ? (
          <p className="hp-actas-sin-resultados">Ninguna escena coincide con el filtro o la búsqueda.</p>
        ) : (
          <div className={`hp-momem-grid ${!hayFilas ? "cp-ghost-grid" : ""}`}>
            {visibles.map((f) => {
              const flag = f.datos?.flag_redes || "";
              const tono = MO_MEMORIA_FLAG_TONO[flag] ?? "neutral";
              return (
                <div className={`hp-momem-card tono-border-${tono}`} key={f.id}>
                  <div className="hp-momem-card-head">
                    <span className="hp-momem-card-escena">{f.datos?.escena || "Escena sin nombre"}</span>
                    {editableFilas && <button className="hp-del" onClick={() => onBorrar(f.id)} title="Borrar">✕</button>}
                  </div>
                  <div className="hp-momem-card-flag">
                    <EstadoSeg
                      valor={flag}
                      opciones={MO_MEMORIA_FLAGS}
                      onPick={(v) => set(f, "flag_redes", v)}
                      editable={editableFilas}
                      chip
                      color
                      tono={(op) => MO_MEMORIA_FLAG_TONO[op] ?? "neutral"}
                    />
                  </div>
                  {colMotivo && (
                    <textarea
                      className="hp-momem-card-motivo"
                      rows={2}
                      defaultValue={f.datos?.motivo ?? ""}
                      placeholder="Motivo (ej. menor de edad en escena, escena de riesgo con doble de acción)"
                      readOnly={!editableFilas}
                      onBlur={(e) => set(f, "motivo", e.target.value)}
                    />
                  )}
                  <div className="hp-momem-card-specs">
                    {colOrigen && (
                      <label>
                        <span>{colOrigen.label}</span>
                        <EstadoSeg
                          valor={f.datos?.origen_restriccion ?? ""}
                          opciones={colOrigen.opciones ?? []}
                          onPick={(v) => set(f, "origen_restriccion", v)}
                          editable={editableFilas}
                          chip
                        />
                      </label>
                    )}
                    {colConsent && (
                      <label>
                        <span>{colConsent.label}</span>
                        <input
                          type="text"
                          defaultValue={f.datos?.consentimiento_vinculado ?? ""}
                          placeholder="Link a Derechos de uso de material BTS"
                          readOnly={!editableFilas}
                          onBlur={(e) => set(f, "consentimiento_vinculado", e.target.value)}
                        />
                      </label>
                    )}
                    {colRevisadoPor && (
                      <label>
                        <span>{colRevisadoPor.label}</span>
                        <input
                          type="text"
                          defaultValue={f.datos?.revisado_por ?? ""}
                          readOnly={!editableFilas}
                          onBlur={(e) => set(f, "revisado_por", e.target.value)}
                        />
                      </label>
                    )}
                    {colFechaRev && (
                      <label>
                        <span>{colFechaRev.label}</span>
                        <input
                          type="date"
                          defaultValue={f.datos?.fecha_revision ?? ""}
                          readOnly={!editableFilas}
                          onBlur={(e) => set(f, "fecha_revision", e.target.value)}
                        />
                      </label>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

// ---- Tablero de estado de documentos (contratos, NDA, pólizas, facturas…) ----
// Documentos/acuerdos con un estado y, casi siempre, una fecha de
// vencimiento. Agrupado por estado, con alerta si está vencido o por
// vencer. Lo que importa: qué falta firmar y qué caduca pronto.
const DOC_STATUS_IDS = new Set([
  "ej-contratos",
  "ej-cesion-nda",
  "ej-facturas",
  "prod-permisos",
  "prod-equipo-tecnico",
  "prod-reporte-incidencias-loc",
  "cast-contratos-reparto",
  "son-adr",
  "son-plan-adr",
  "son-plan-mezcla",
  "son-sinc-audio",
  "son-entrega-post",
  "son-problemas-set",
  "son-reportes",
  "son-reporte-boom",
  "post-plan-montaje",
  "post-notas-visionado",
  "post-lista-vfx",
  "post-plan-entregas",
  "post-notas-corte-escena",
  "post-vfx-tracking",
  "post-dcp-deliverables",
  "post-licencias-musica",
  "post-timeline-montaje",
  "post-sesiones-etalonaje",
  "post-tracking-vfx",
  "post-cal-maestro",
  "rrhh-altas-bajas",
  "rrhh-incidencias",
  "sost-huella",
  "sost-residuos",
  "sost-registro-residuos",
  "mkt-solicitudes-piezas",
  "dif-notas-prensa",
  "dif-tracking-envios",
  "dist-plan",
  "dist-acuerdos",
  "dist-inscripciones",
  "mo-material",
  "mo-banco-cortes",
  "bts-inventario-material",
  "bts-plan-contenido",
  "mo-entrevistas",
]);

// Memoria de RRHH (Dirección de RRHH): línea de tiempo institucional de
// decisiones/políticas con trazabilidad normativa real — deliberadamente
// distinta del patrón de tablero agrupado (DocStatusBoard) que ya usan
// otras herramientas de "documento con estado". Cada decisión queda en un
// riel cronológico con su normativa de respaldo siempre visible (no un
// campo de texto más), a quién afecta como chip, y el contexto plegado
// hasta que se abre — el objetivo es que se lea como el libro de actas
// real de RRHH, no como una tabla con otro nombre.
const MEMORIA_ESTADO_TONO: Record<string, "ok" | "warn" | "bad"> = {
  "Vigente": "ok",
  "En revisión": "warn",
  "Derogada": "bad",
};
const MEMORIA_ESTADO_ICONO: Record<string, IconName> = {
  "Vigente": "shield",
  "En revisión": "clock",
  "Derogada": "x",
};

function MemoriaRrhhTimeline({
  columnas,
  filas,
  editable: editableProp,
  ejemplos,
  onCrear,
  onGuardar,
  onBorrar,
}: {
  columnas: Columna[];
  filas: Fila[];
  editable: boolean;
  ejemplos?: Ejemplo[];
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const hayFilas = filas.length > 0;
  const filasEff = hayFilas ? filas : ghostFilas(ejemplos ?? []);
  const editable = editableProp && hayFilas;

  const colDecision = columnas.find((c) => c.key === "decision") ?? columnas[0];
  const colFecha = columnas.find((c) => c.key === "fecha_decision");
  const colNormativa = columnas.find((c) => c.key === "normativa");
  const colAfectado = columnas.find((c) => c.key === "cargo_departamento");
  const colContexto = columnas.find((c) => c.key === "contexto");
  const colEstado = columnas.find((c) => c.key === "estado");

  const [query, setQuery] = useState("");
  const [filtroEstado, setFiltroEstado] = useState<string | null>(null);
  const [abiertas, setAbiertas] = useState<Record<string, boolean>>({});

  function set(f: Fila, key: string, v: string) {
    onGuardar(f.id, { ...f.datos, [key]: v }, f);
  }
  function toggleAbierta(id: string) {
    setAbiertas((prev) => ({ ...prev, [id]: !prev[id] }));
  }

  const opcionesEstado = colEstado?.opciones ?? ["Vigente", "En revisión", "Derogada"];
  // Los conteos de los chips reflejan la búsqueda de texto (para que se vean
  // "vivos" al escribir), pero no el propio filtro de estado — cada chip debe
  // poder mostrar cuántas filas tiene ESE estado dentro de la búsqueda actual,
  // sin que el estado ya seleccionado los reduzca a sí mismo (bug real, QA
  // 29/11: "Todas · N" quedaba fijo en el total sin filtrar).
  const filasEnBusqueda = filasEff.filter((f) => {
    if (!query.trim()) return true;
    const q = query.trim().toLowerCase();
    const texto = [
      f.datos?.[colDecision.key],
      f.datos?.[colNormativa?.key ?? "normativa"],
      f.datos?.[colAfectado?.key ?? "cargo_departamento"],
      f.datos?.[colContexto?.key ?? "contexto"],
    ].join(" ").toLowerCase();
    return texto.includes(q);
  });
  const conteos = opcionesEstado.reduce<Record<string, number>>((acc, op) => {
    acc[op] = filasEnBusqueda.filter((f) => (f.datos?.[colEstado?.key ?? "estado"] ?? "") === op).length;
    return acc;
  }, {});

  const ordenadas = [...filasEff].sort((a, b) => {
    const fa = a.datos?.[colFecha?.key ?? "fecha_decision"] ?? "";
    const fb = b.datos?.[colFecha?.key ?? "fecha_decision"] ?? "";
    return fb.localeCompare(fa);
  });

  const visibles = ordenadas.filter((f) => {
    if (filtroEstado && (f.datos?.[colEstado?.key ?? "estado"] ?? "") !== filtroEstado) return false;
    if (!query.trim()) return true;
    const q = query.trim().toLowerCase();
    const texto = [
      f.datos?.[colDecision.key],
      f.datos?.[colNormativa?.key ?? "normativa"],
      f.datos?.[colAfectado?.key ?? "cargo_departamento"],
      f.datos?.[colContexto?.key ?? "contexto"],
    ].join(" ").toLowerCase();
    return texto.includes(q);
  });

  function agregarDecision() {
    const hoy = new Date().toISOString().slice(0, 10);
    onCrear({
      [colDecision.key]: "",
      [colFecha?.key ?? "fecha_decision"]: hoy,
      [colEstado?.key ?? "estado"]: "Vigente",
    });
  }

  // Agrupa por año para los separadores del riel — la "memoria" se lee como
  // un libro de actas, no como filas sueltas sin orden temporal visible.
  const grupos: { anio: string; items: Fila[] }[] = [];
  for (const f of visibles) {
    const fecha = f.datos?.[colFecha?.key ?? "fecha_decision"] ?? "";
    const anio = fecha ? fecha.slice(0, 4) : "Sin fecha";
    const ultimo = grupos[grupos.length - 1];
    if (ultimo && ultimo.anio === anio) ultimo.items.push(f);
    else grupos.push({ anio, items: [f] });
  }

  return (
    <div className="hp-mem-wrap">
      {!hayFilas && editableProp && (ejemplos?.length ?? 0) > 0 && <AdoptarEjemplos ejemplos={ejemplos!} onCrear={onCrear} />}
      <div className="hp-mem-toolbar">
        <label className="hp-mem-search">
          <Icon name="search" size={14} />
          <input
            placeholder="Buscar decisión, normativa, afectado…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <div className="hp-mem-filtros">
          <button
            className={`hp-mem-filtro-chip${filtroEstado === null ? " on" : ""}`}
            onClick={() => setFiltroEstado(null)}
          >
            Todas · {filasEnBusqueda.length}
          </button>
          {opcionesEstado.map((op) => (
            <button
              key={op}
              className={`hp-mem-filtro-chip tono-${MEMORIA_ESTADO_TONO[op] ?? "neutral"}${filtroEstado === op ? " on" : ""}`}
              onClick={() => setFiltroEstado((prev) => (prev === op ? null : op))}
            >
              <Icon name={MEMORIA_ESTADO_ICONO[op] ?? "checklist"} size={12} /> {op} · {conteos[op] ?? 0}
            </button>
          ))}
        </div>
        {editable && (
          <button className="hp-mem-nueva" onClick={agregarDecision}>
            <Icon name="plus" size={14} /> Nueva decisión
          </button>
        )}
      </div>

      {visibles.length === 0 && (
        <div className="hp-tabla-empty">
          <span className="hex"></span>
          <p>{query || filtroEstado ? "Ninguna decisión coincide con el filtro." : "Sin decisiones registradas todavía."}</p>
        </div>
      )}

      <div className="hp-mem-rail">
        {grupos.map((grupo) => (
          <div className="hp-mem-grupo" key={grupo.anio}>
            <div className="hp-mem-anio">
              <span className="hp-mem-anio-linea" />
              <span className="hp-mem-anio-txt">{grupo.anio}</span>
              <span className="hp-mem-anio-linea" />
            </div>
            {grupo.items.map((f) => {
              const estado = f.datos?.[colEstado?.key ?? "estado"] ?? "";
              const tono = MEMORIA_ESTADO_TONO[estado] ?? "neutral";
              const abierta = abiertas[f.id] ?? false;
              const afectados = (f.datos?.[colAfectado?.key ?? "cargo_departamento"] ?? "")
                .split(/[\/,]/)
                .map((s) => s.trim())
                .filter(Boolean);
              return (
                <div className={`hp-mem-item tono-${tono}`} key={f.id}>
                  <div className="hp-mem-dot" title={estado}>
                    <Icon name={MEMORIA_ESTADO_ICONO[estado] ?? "checklist"} size={12} />
                  </div>
                  <div className="hp-mem-card">
                    <div className="hp-mem-card-head">
                      {colFecha && (
                        <input
                          className="hp-mem-fecha"
                          type="date"
                          defaultValue={f.datos?.[colFecha.key] ?? ""}
                          readOnly={!editable}
                          onBlur={(e) => set(f, colFecha.key, e.target.value)}
                        />
                      )}
                      {colEstado && (
                        <EstadoSeg
                          valor={estado}
                          opciones={opcionesEstado}
                          onPick={(v) => set(f, colEstado.key, v)}
                          editable={editable}
                          color
                        />
                      )}
                      {editable && <button className="hp-del" onClick={() => onBorrar(f.id)} title="Eliminar">✕</button>}
                    </div>
                    <input
                      className="hp-mem-titulo"
                      defaultValue={f.datos?.[colDecision.key] ?? ""}
                      placeholder={colDecision.label}
                      readOnly={!editable}
                      onBlur={(e) => set(f, colDecision.key, e.target.value)}
                    />
                    <div className="hp-mem-meta-row">
                      {colNormativa && (
                        <span className="hp-mem-normativa" title="Normativa referenciada">
                          <Icon name="book" size={13} />
                          <input
                            defaultValue={f.datos?.[colNormativa.key] ?? ""}
                            placeholder={colNormativa.label}
                            readOnly={!editable}
                            onBlur={(e) => set(f, colNormativa.key, e.target.value)}
                          />
                        </span>
                      )}
                    </div>
                    {colAfectado && (
                      <div className="hp-mem-afectados-block">
                        <div className="hp-mem-afectados">
                          {afectados.length > 0 ? (
                            afectados.map((a, i) => (
                              <span className="hp-mem-chip" key={i}><Icon name="users" size={11} /> {a}</span>
                            ))
                          ) : (
                            <span className="hp-mem-chip hp-mem-chip-empty">Sin afectados especificados</span>
                          )}
                        </div>
                        {editable && (
                          <input
                            className="hp-mem-afectados-edit"
                            defaultValue={f.datos?.[colAfectado.key] ?? ""}
                            placeholder="Editar cargo/departamento afectado (separar con / o ,)"
                            readOnly={!editable}
                            onBlur={(e) => set(f, colAfectado.key, e.target.value)}
                          />
                        )}
                      </div>
                    )}
                    {colContexto && (
                      <>
                        <button className="hp-mem-expandir" onClick={() => toggleAbierta(f.id)}>
                          <Icon name={abierta ? "chevron-up" : "chevron-down"} size={13} />
                          {abierta ? "Ocultar contexto" : "Ver contexto y justificación"}
                        </button>
                        {abierta && (
                          <textarea
                            className="hp-mem-contexto"
                            defaultValue={f.datos?.[colContexto.key] ?? ""}
                            placeholder={colContexto.label}
                            readOnly={!editable}
                            onBlur={(e) => set(f, colContexto.key, e.target.value)}
                            rows={3}
                          />
                        )}
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

export function DocStatusBoard({
  columnas,
  filas,
  editable: editableProp,
  departamento,
  herramientaId,
  ejemplos,
  onCrear,
  onGuardar,
  onBorrar,
}: {
  columnas: Columna[];
  filas: Fila[];
  editable: boolean;
  departamento: string;
  herramientaId: string;
  ejemplos?: Ejemplo[];
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const hayFilas = filas.length > 0;
  const filasEff = hayFilas ? filas : ghostFilas(ejemplos ?? []);
  const editable = editableProp && hayFilas;
  function set(f: Fila, key: string, v: string) {
    onGuardar(f.id, { ...f.datos, [key]: v }, f);
  }

  const colGrupo =
    columnas.find((c) => c.tipo === "estado" && (c.key === "estado" || c.key === "firma")) ??
    columnas.find((c) => c.tipo === "estado");
  const colTitulo = columnas[0];
  const colMoney = columnas.find((c) => c.tipo === "money");
  // Fecha a vigilar (vencimiento/caducidad) — para alertar de lo que expira.
  const colFecha = columnas.find((c) =>
    ["vence", "hasta", "caducidad", "vigencia", "fecha_entrega", "fecha_real", "fecha_prevista", "fecha"].includes(c.key) && c.tipo === "fecha"
  );
  const colsArchivo = columnas.filter((c) => c.tipo === "archivo");
  const usados = new Set(
    [colGrupo?.key, colTitulo?.key, colMoney?.key, colFecha?.key, ...colsArchivo.map((c) => c.key)].filter(Boolean) as string[]
  );
  const colsNotas = columnas.filter((c) => c.tipo === "largo" && !usados.has(c.key));
  const colsChip = columnas.filter((c) => !usados.has(c.key) && !colsNotas.includes(c) && c.tipo !== "largo");

  function diasPara(fechaStr?: string): number | null {
    if (!fechaStr) return null;
    const ms = new Date(fechaStr).getTime();
    if (isNaN(ms)) return null;
    return Math.ceil((ms - Date.now()) / DIA_MS);
  }

  function Tarjeta(f: Fila) {
    const dias = colFecha ? diasPara(f.datos?.[colFecha.key]) : null;
    const fechaTono = dias === null ? "" : dias < 0 ? "bad" : dias <= 14 ? "warn" : "ok";
    return (
      <div className="hp-doc-card" key={f.id}>
        <div className="hp-doc-head">
          <input
            className="hp-doc-titulo"
            defaultValue={f.datos?.[colTitulo.key] ?? ""}
            placeholder={colTitulo.label}
            readOnly={!editable}
            onBlur={(e) => set(f, colTitulo.key, e.target.value)}
          />
          {editable && <button className="hp-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>}
        </div>
        {colMoney && (
          <span className="hp-pre-money-wrap hp-doc-money">
            <input
              className="hp-pre-money"
              type="number"
              defaultValue={f.datos?.[colMoney.key] ?? ""}
              readOnly={!editable}
              placeholder="0"
              onBlur={(e) => set(f, colMoney.key, e.target.value)}
            />
            <span className="hp-pre-money-eur">€</span>
          </span>
        )}
        {colFecha && (
          <label className={`hp-doc-fecha tono-${fechaTono || "neutral"}`}>
            <span className="hp-doc-fecha-label">{colFecha.label}</span>
            <input
              type="date"
              defaultValue={f.datos?.[colFecha.key] ?? ""}
              readOnly={!editable}
              onBlur={(e) => set(f, colFecha.key, e.target.value)}
            />
            {dias !== null && (
              <span className="hp-doc-fecha-badge">
                {dias < 0 ? t("docExpired") : dias === 0 ? t("docToday") : t("docInDays", { n: dias })}
              </span>
            )}
          </label>
        )}
        {colsChip.length > 0 && (
          <div className="hp-doc-specs">
            {colsChip.map((c) => (
              <label className="hp-doc-chip" key={c.key}>
                <span>{c.label}</span>
                {c.tipo === "estado" ? (
                  <EstadoSeg valor={f.datos?.[c.key] ?? ""} opciones={c.opciones ?? []} onPick={(v) => set(f, c.key, v)} editable={editable} chip color />
                ) : (
                  <input
                    type={c.tipo === "num" ? "number" : c.tipo === "fecha" ? "date" : "text"}
                    defaultValue={f.datos?.[c.key] ?? ""}
                    readOnly={!editable}
                    placeholder="—"
                    onBlur={(e) => set(f, c.key, e.target.value)}
                  />
                )}
              </label>
            ))}
          </div>
        )}
        {colsNotas.map((c) => (
          <textarea
            key={c.key}
            className="hp-doc-nota"
            defaultValue={c.key in (f.datos ?? {}) ? f.datos[c.key] : ""}
            placeholder={c.label}
            readOnly={!editable}
            onBlur={(e) => set(f, c.key, e.target.value)}
            rows={2}
          />
        ))}
        {colsArchivo.map((c) => (
          <ArchivoCell
            key={c.key}
            path={f.datos?.[c.key] ?? ""}
            editable={editable}
            departamento={departamento}
            herramientaId={herramientaId}
            filaId={f.id}
            colKey={c.key}
            onSave={(v) => set(f, c.key, v)}
          />
        ))}
        {editable && colGrupo && (
          <label className="hp-pend-mover-wrap">
            <span className="hp-pend-mover-label">{t("pendMoveTo")}</span>
            <EstadoSeg valor={f.datos?.[colGrupo.key] ?? ""} opciones={colGrupo.opciones ?? []} onPick={(v) => set(f, colGrupo.key, v)} editable={editable} chip color />
          </label>
        )}
      </div>
    );
  }

  if (!colGrupo) return null;
  const etapas = [...(colGrupo.opciones ?? []), t("noStatus")];
  const porEtapa = etapas.map((op) => ({
    nombre: op,
    fs: filasEff.filter((f) => (f.datos?.[colGrupo.key] ?? "") === op || (!f.datos?.[colGrupo.key] && op === t("noStatus"))),
  }));

  return (
    <>
      {!hayFilas && editableProp && (ejemplos?.length ?? 0) > 0 && <AdoptarEjemplos ejemplos={ejemplos!} onCrear={onCrear} />}
      {filasEff.length === 0 ? (
        <div className="hp-tabla-empty">
          <span className="hex"></span>
          <p>{t("emptyTitle")}</p>
          {editableProp && <button className="cp-btn cp-btn-acc" onClick={() => onCrear()}>{t("addFirstRow")}</button>}
        </div>
      ) : (
        <div className={`hp-pend-board ${!hayFilas ? "cp-ghost-grid" : ""}`}>
          {porEtapa.map((col) => (
            <div className={`hp-pend-col tono-${estadoTono(col.nombre)}`} key={col.nombre}>
              <div className="hp-pend-col-head">
                <span>{col.nombre}</span>
                <span className="hp-pend-col-count">{col.fs.length}</span>
              </div>
              <div className="hp-pend-col-body">{col.fs.map(Tarjeta)}</div>
            </div>
          ))}
        </div>
      )}
      {editableProp && hayFilas && (
        <div className="hp-actions">
          <button className="cp-btn cp-btn-acc" onClick={() => onCrear()}>{t("addRow")}</button>
        </div>
      )}
    </>
  );
}

// ---- Pagos, nóminas, caja chica y rendiciones ----
// Tesorería no es un tablero de estado: son 5 obligaciones con flujos y
// plazos distintos. La más crítica es legal, no contable — el alta en la
// Seguridad Social debe estar hecha ANTES de que la persona empiece a
// trabajar, y la baja tiene un plazo de 3 días naturales desde el cese —
// por eso "Altas y Bajas" calcula solo el estado de cumplimiento en vez de
// pedir un campo de estado manual. Los pagos a proveedores NO se
// duplican acá: ya viven en Facturas.
const PN_TABS = [
  { key: "nomina", label: "Nómina" },
  { key: "caja", label: "Caja chica" },
  { key: "rend", label: "Rendiciones" },
  { key: "ant", label: "Anticipos" },
  { key: "altas", label: "Altas y Bajas" },
  { key: "arch", label: "Archivos" },
] as const;
type PnTabKey = (typeof PN_TABS)[number]["key"];

const PN_SUBCARPETAS = ["Contratos", "Nóminas sin firmar", "Nóminas firmadas", "Finiquitos", "Altas", "Bajas"];

function pnDias(desde: Date, hasta: Date): number {
  return Math.round((hasta.getTime() - desde.getTime()) / 86400000);
}

function pnEstadoAlta(f: Fila): { label: string; tono: "ok" | "warn" | "bad" | "neutral" } {
  const inicio = f.datos?.fecha_inicio ? new Date(f.datos.fecha_inicio) : null;
  const alta = f.datos?.fecha_alta_ss ? new Date(f.datos.fecha_alta_ss) : null;
  if (!inicio) return { label: "—", tono: "neutral" };
  if (alta) return { label: `Hecha ${alta.toLocaleDateString("es-ES")}`, tono: alta <= inicio ? "ok" : "bad" };
  const dias = pnDias(new Date(), inicio);
  if (dias < 0) return { label: "Vencida", tono: "bad" };
  if (dias <= 7) return { label: `Vence en ${dias} día${dias === 1 ? "" : "s"}`, tono: "warn" };
  return { label: "Pendiente", tono: "neutral" };
}

function pnEstadoBaja(f: Fila): { label: string; tono: "ok" | "warn" | "bad" | "neutral" } {
  const fin = f.datos?.fecha_fin ? new Date(f.datos.fecha_fin) : null;
  if (!fin) return { label: "—", tono: "neutral" };
  const baja = f.datos?.fecha_baja_ss ? new Date(f.datos.fecha_baja_ss) : null;
  const limite = new Date(fin.getTime() + 3 * 86400000);
  if (baja) return { label: `Tramitada ${baja.toLocaleDateString("es-ES")}`, tono: baja <= limite ? "ok" : "bad" };
  const dias = pnDias(new Date(), limite);
  if (dias < 0) return { label: "Vencida", tono: "bad" };
  if (dias <= 3) return { label: `Vence en ${dias} día${dias === 1 ? "" : "s"}`, tono: "warn" };
  return { label: "Pendiente", tono: "neutral" };
}

export function PagosNominasBoard({
  columnas,
  filas,
  editable,
  departamento,
  herramientaId,
  onCrear,
  onGuardar,
  onBorrar,
}: {
  columnas: Columna[];
  filas: Fila[];
  editable: boolean;
  departamento: string;
  herramientaId: string;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const [tab, setTab] = useState<PnTabKey>("nomina");
  const [archivosListos, setArchivosListos] = useState(false);
  const colByKey = new Map(columnas.map((c) => [c.key, c]));

  function set(f: Fila, key: string, v: string) {
    onGuardar(f.id, { ...f.datos, [key]: v }, f);
  }
  const porTipo = (tipo: string) => filas.filter((f) => (f.datos?.tipo_registro ?? "") === tipo);
  const nominas = porTipo("Nómina");
  const cajas = porTipo("Caja chica");
  const rendiciones = porTipo("Rendición");
  const anticipos = porTipo("Anticipo");
  const altasBajas = porTipo("Alta y Baja");

  const alertaLegal = altasBajas.find((f) => pnEstadoAlta(f).tono === "bad" || pnEstadoBaja(f).tono === "bad");

  const projectId = typeof window !== "undefined" ? localStorage.getItem("cinepack-proyecto-id") : null;
  const archivosBase = projectId ? `${projectId}/${safeKey(departamento)}/herramientas/${safeKey(herramientaId)}` : null;

  useEffect(() => {
    if (tab !== "arch" || archivosListos || !archivosBase) return;
    (async () => {
      const supabase = createClient();
      const { data } = await supabase.storage.from("documentos").list(archivosBase, { limit: 1 });
      if (!data || data.length === 0) {
        const blob = new Blob([""]);
        for (const nombre of PN_SUBCARPETAS) {
          await supabase.storage.from("documentos").upload(`${archivosBase}/${safeKey(nombre)}/.keep`, blob);
        }
      }
      setArchivosListos(true);
    })();
  }, [tab, archivosListos, archivosBase]);

  function Money({ v }: { v: string | undefined }) {
    return <span className="hp-pn-money">{ejMoney(ejNum(v))}</span>;
  }

  function AddBtn({ tipo, label }: { tipo: string; label: string }) {
    if (!editable) return null;
    return <button className="cp-btn cp-btn-acc" onClick={() => onCrear({ tipo_registro: tipo })}>{label}</button>;
  }

  return (
    <div className="hp-pn">
      {alertaLegal && (
        <div className="hp-pn-alert">
          <b>{alertaLegal.datos?.nombre || "Alguien"}</b>{" "}
          {pnEstadoAlta(alertaLegal).tono === "bad"
            ? "tiene el alta en Seguridad Social vencida — la ley exige tramitarla antes del primer día trabajado."
            : "tiene la baja en Seguridad Social vencida — el plazo es de 3 días naturales desde el cese."}
        </div>
      )}

      <div className="hp-pn-tabs">
        {PN_TABS.map((tb) => (
          <span key={tb.key} className={`hp-pn-tab${tab === tb.key ? " on" : ""}`} onClick={() => setTab(tb.key)}>{tb.label}</span>
        ))}
      </div>

      {tab === "nomina" && (
        <div className="hp-pn-pane">
          {nominas.length === 0 ? (
            <div className="hp-tabla-empty"><span className="hex"></span><p>{t("emptyTitle")}</p></div>
          ) : (
            <table className="hp-pn-tbl">
              <thead><tr><th>Período</th><th>Personas</th><th>Total bruto</th><th>Sin firmar</th><th>Firmada</th><th>Estado</th>{editable && <th></th>}</tr></thead>
              <tbody>
                {nominas.map((f) => (
                  <tr key={f.id}>
                    <td><input defaultValue={f.datos?.nombre ?? ""} placeholder="Período · equipo" readOnly={!editable} onBlur={(e) => set(f, "nombre", e.target.value)} /></td>
                    <td><input type="number" defaultValue={f.datos?.personas ?? ""} readOnly={!editable} onBlur={(e) => set(f, "personas", e.target.value)} /></td>
                    <td><Money v={f.datos?.total_bruto} /></td>
                    <td><ArchivoCell path={f.datos?.nomina_sin_firmar ?? ""} editable={editable} departamento={departamento} herramientaId={herramientaId} filaId={f.id} colKey="nomina_sin_firmar" onSave={(v) => set(f, "nomina_sin_firmar", v)} /></td>
                    <td><ArchivoCell path={f.datos?.nomina_firmada ?? ""} editable={editable} departamento={departamento} herramientaId={herramientaId} filaId={f.id} colKey="nomina_firmada" onSave={(v) => set(f, "nomina_firmada", v)} /></td>
                    <td><EstadoSeg valor={f.datos?.estado_nomina ?? ""} opciones={colByKey.get("estado_nomina")?.opciones ?? []} onPick={(v) => set(f, "estado_nomina", v)} editable={editable} chip color /></td>
                    {editable && <td><button className="hp-del" onClick={() => onBorrar(f.id)}>✕</button></td>}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <div className="hp-actions"><AddBtn tipo="Nómina" label="+ Agregar nómina" /></div>
        </div>
      )}

      {tab === "caja" && (
        <div className="hp-pn-pane">
          {cajas.length === 0 ? (
            <div className="hp-tabla-empty"><span className="hex"></span><p>{t("emptyTitle")}</p></div>
          ) : cajas.map((f) => {
            const fondo = ejNum(f.datos?.fondo_asignado);
            const rendido = ejNum(f.datos?.rendido);
            const saldo = fondo - rendido;
            const pct = fondo > 0 ? Math.max(0, Math.min(100, (saldo / fondo) * 100)) : 0;
            const tono = pct > 40 ? "ok" : pct > 10 ? "warn" : "bad";
            const recibos = parseArr<Record<string, string>>(f.datos?.recibos);
            return (
              <div className="hp-pn-caja" key={f.id}>
                <div className="hp-pn-caja-head">
                  <input className="hp-pn-caja-nombre" defaultValue={f.datos?.nombre ?? ""} placeholder="Custodio" readOnly={!editable} onBlur={(e) => set(f, "nombre", e.target.value)} />
                  <input className="hp-pn-caja-cargo" defaultValue={f.datos?.cargo ?? ""} placeholder="Cargo / depto" readOnly={!editable} onBlur={(e) => set(f, "cargo", e.target.value)} />
                  <div className={`hp-pn-caja-bal tono-${tono}`}>
                    <b>{ejMoney(saldo)}</b><span>de {ejMoney(fondo)} restantes</span>
                  </div>
                  {editable && <button className="hp-del" onClick={() => onBorrar(f.id)}>✕</button>}
                </div>
                <div className="hp-pn-caja-bar"><span className={`tono-${tono}`} style={{ width: `${pct}%` }}></span></div>
                <div className="hp-pn-caja-figs">
                  <label>Fondo asignado<input type="number" defaultValue={f.datos?.fondo_asignado ?? ""} readOnly={!editable} onBlur={(e) => set(f, "fondo_asignado", e.target.value)} /></label>
                  <label>Rendido<input type="number" defaultValue={f.datos?.rendido ?? ""} readOnly={!editable} onBlur={(e) => set(f, "rendido", e.target.value)} /></label>
                </div>
                <EntidadRepetible col={colByKey.get("recibos")!} valor={f.datos?.recibos ?? ""} editable={editable} departamento={departamento} herramientaId={herramientaId} filaId={f.id} onChange={(v) => set(f, "recibos", v)} />
              </div>
            );
          })}
          <div className="hp-actions"><AddBtn tipo="Caja chica" label="+ Agregar custodio" /></div>
        </div>
      )}

      {tab === "rend" && (
        <div className="hp-pn-pane">
          {rendiciones.length === 0 ? (
            <div className="hp-tabla-empty"><span className="hex"></span><p>{t("emptyTitle")}</p></div>
          ) : rendiciones.map((f) => (
            <div className="hp-pn-row" key={f.id}>
              <input className="hp-pn-row-name" defaultValue={f.datos?.nombre ?? ""} placeholder="Rendición · persona" readOnly={!editable} onBlur={(e) => set(f, "nombre", e.target.value)} />
              <Money v={f.datos?.rendido} />
              <EstadoSeg valor={f.datos?.estado_rendicion ?? ""} opciones={colByKey.get("estado_rendicion")?.opciones ?? []} onPick={(v) => set(f, "estado_rendicion", v)} editable={editable} chip color />
              {editable && <button className="hp-del" onClick={() => onBorrar(f.id)}>✕</button>}
            </div>
          ))}
          <div className="hp-actions"><AddBtn tipo="Rendición" label="+ Agregar rendición" /></div>
        </div>
      )}

      {tab === "ant" && (
        <div className="hp-pn-pane">
          {anticipos.length === 0 ? (
            <div className="hp-tabla-empty"><span className="hex"></span><p>{t("emptyTitle")}</p></div>
          ) : anticipos.map((f) => (
            <div className="hp-pn-row" key={f.id}>
              <input className="hp-pn-row-name" defaultValue={f.datos?.nombre ?? ""} placeholder="Beneficiario" readOnly={!editable} onBlur={(e) => set(f, "nombre", e.target.value)} />
              <input className="hp-pn-row-sub" defaultValue={f.datos?.a_descontar_de ?? ""} placeholder="A descontar de..." readOnly={!editable} onBlur={(e) => set(f, "a_descontar_de", e.target.value)} />
              <Money v={f.datos?.monto_anticipo} />
              <EstadoSeg valor={f.datos?.estado_anticipo ?? ""} opciones={colByKey.get("estado_anticipo")?.opciones ?? []} onPick={(v) => set(f, "estado_anticipo", v)} editable={editable} chip color />
              {editable && <button className="hp-del" onClick={() => onBorrar(f.id)}>✕</button>}
            </div>
          ))}
          <div className="hp-actions"><AddBtn tipo="Anticipo" label="+ Agregar anticipo" /></div>
        </div>
      )}

      {tab === "altas" && (
        <div className="hp-pn-pane">
          {altasBajas.length === 0 ? (
            <div className="hp-tabla-empty"><span className="hex"></span><p>{t("emptyTitle")}</p></div>
          ) : (
            <table className="hp-pn-tbl">
              <thead><tr><th>Persona</th><th>Inicio</th><th>Alta SS</th><th>Fin</th><th>Baja SS</th><th>Finiquito</th>{editable && <th></th>}</tr></thead>
              <tbody>
                {altasBajas.map((f) => {
                  const alta = pnEstadoAlta(f);
                  const baja = pnEstadoBaja(f);
                  return (
                    <tr key={f.id}>
                      <td>
                        <input defaultValue={f.datos?.nombre ?? ""} placeholder="Nombre" readOnly={!editable} onBlur={(e) => set(f, "nombre", e.target.value)} />
                        <input className="hp-pn-cargo-sub" defaultValue={f.datos?.cargo ?? ""} placeholder="Cargo" readOnly={!editable} onBlur={(e) => set(f, "cargo", e.target.value)} />
                      </td>
                      <td><input type="date" defaultValue={f.datos?.fecha_inicio ?? ""} readOnly={!editable} onBlur={(e) => set(f, "fecha_inicio", e.target.value)} /></td>
                      <td>
                        <span className={`hp-pn-chip tono-${alta.tono}`}>{alta.label}</span>
                        {editable && <input type="date" defaultValue={f.datos?.fecha_alta_ss ?? ""} onBlur={(e) => set(f, "fecha_alta_ss", e.target.value)} />}
                      </td>
                      <td><input type="date" defaultValue={f.datos?.fecha_fin ?? ""} readOnly={!editable} onBlur={(e) => set(f, "fecha_fin", e.target.value)} /></td>
                      <td>
                        <span className={`hp-pn-chip tono-${baja.tono}`}>{baja.label}</span>
                        {editable && <input type="date" defaultValue={f.datos?.fecha_baja_ss ?? ""} onBlur={(e) => set(f, "fecha_baja_ss", e.target.value)} />}
                      </td>
                      <td>
                        <EstadoSeg valor={f.datos?.estado_finiquito ?? ""} opciones={colByKey.get("estado_finiquito")?.opciones ?? []} onPick={(v) => set(f, "estado_finiquito", v)} editable={editable} chip color />
                      </td>
                      {editable && <td><button className="hp-del" onClick={() => onBorrar(f.id)}>✕</button></td>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          <div className="hp-actions"><AddBtn tipo="Alta y Baja" label="+ Agregar persona" /></div>
        </div>
      )}

      {tab === "arch" && (
        <div className="hp-pn-pane">
          {archivosBase && <CarpetaNavegable base={archivosBase} editable={editable} />}
        </div>
      )}
    </div>
  );
}

// ---- Gestión documental administrativa ----
// El eje real no es "archivar y digitalizar" (el checklist genérico que
// había antes): es el plazo LEGAL de conservación de cada documento — 6
// años para libros contables (art. 30 Código de Comercio), variable según
// categoría, o permanente para societarios — y si la digitalización tiene
// validez legal certificada (hash/firma/sellado de tiempo, RD 1619/2012)
// o es solo una copia de referencia. Sin <table>: cada documento es una
// fila-tarjeta, y la categoría es editable (datalist) para poder sumar un
// criterio nuevo sin tocar código.
const GD_DEFAULT_ANIOS: Record<string, number> = {
  Contable: 6,
  Fiscal: 4,
  Laboral: 4,
  Seguros: 5,
  Licencias: 2,
};

function gdEstado(f: Fila): { label: string; tono: "ok" | "warn" | "bad" | "neutral" } {
  if ((f.datos?.permanencia ?? "") === "Permanente") return { label: "Conservación permanente", tono: "neutral" };
  const fecha = f.datos?.fecha_documento ? new Date(f.datos.fecha_documento) : null;
  const anios = ejNum(f.datos?.anios_conservacion);
  if (!fecha || !anios) return { label: "—", tono: "neutral" };
  const limite = new Date(fecha);
  limite.setFullYear(limite.getFullYear() + anios);
  const dias = Math.round((limite.getTime() - Date.now()) / 86400000);
  const fechaTxt = limite.toLocaleDateString("es-ES");
  // requiere_renovacion no cambia el cálculo de plazo ni los tonos, solo el
  // lenguaje: "vencido su plazo de conservación" (archivo pasivo) vs.
  // "pendiente de renovar" (vigencia activa, ej. licencia municipal) — ver
  // necesidad.md 2026-11-25_ejecutivo_gestion-documental.
  const renovacion = (f.datos?.requiere_renovacion ?? "No") === "Sí";
  if (dias < 0) return { label: renovacion ? `Vencida, pendiente de renovar (${fechaTxt})` : `Vencido (${fechaTxt})`, tono: "bad" };
  if (dias <= 90) return { label: renovacion ? `Por renovar antes del ${fechaTxt}` : `Vence ${fechaTxt}`, tono: "warn" };
  return { label: renovacion ? `Renovación vigente hasta ${fechaTxt}` : `Vigente hasta ${fechaTxt}`, tono: "ok" };
}

export function GestionDocumentalBoard({
  columnas,
  filas,
  editable,
  departamento,
  herramientaId,
  onCrear,
  onGuardar,
  onBorrar,
}: {
  columnas: Columna[];
  filas: Fila[];
  editable: boolean;
  departamento: string;
  herramientaId: string;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const [filtro, setFiltro] = useState<string | null>(null);
  const [filtroEntidad, setFiltroEntidad] = useState<string | null>(null);
  // Integración real nivel 2 (ronda 2, 25/11/2026): ventana de rodaje
  // (min/max de GENERAL_PLAN_RODAJE.fecha), un solo fetch de solo lectura al
  // montar, para marcar qué documentos vencen durante el rodaje. null =
  // todavía sin resolver o sin plan de rodaje cargado — en ambos casos no se
  // muestra el badge, no se rompe el resto de la tarjeta.
  const [ventanaRodaje, setVentanaRodaje] = useState<{ inicio: Date; fin: Date } | null>(null);
  useEffect(() => {
    let activo = true;
    (async () => {
      try {
        const projectId = typeof window !== "undefined" ? localStorage.getItem("cinepack-proyecto-id") : null;
        if (!projectId) return;
        const supabase = createClient();
        const { data } = await supabase
          .from("herramienta_filas")
          .select("datos")
          .eq("project_id", projectId)
          .eq("herramienta_id", "gen-plan-rodaje");
        const fechas = (data ?? [])
          .map((r) => (r.datos as Record<string, string>)?.fecha)
          .filter(Boolean)
          .map((f) => new Date(f as string))
          .filter((d) => !isNaN(d.getTime()));
        if (!activo || fechas.length === 0) return;
        setVentanaRodaje({
          inicio: new Date(Math.min(...fechas.map((d) => d.getTime()))),
          fin: new Date(Math.max(...fechas.map((d) => d.getTime()))),
        });
      } catch {
        // sin plan de rodaje aún / error de red: se queda en null, sin badge
      }
    })();
    return () => { activo = false; };
  }, []);
  function venceEnRodaje(f: Fila): boolean {
    if (!ventanaRodaje) return false;
    if ((f.datos?.requiere_renovacion ?? "No") !== "Sí") return false;
    if ((f.datos?.permanencia ?? "") === "Permanente") return false;
    const fecha = f.datos?.fecha_documento ? new Date(f.datos.fecha_documento) : null;
    const anios = ejNum(f.datos?.anios_conservacion);
    if (!fecha || !anios) return false;
    const limite = new Date(fecha);
    limite.setFullYear(limite.getFullYear() + anios);
    return limite >= ventanaRodaje.inicio && limite <= ventanaRodaje.fin;
  }
  const colByKey = new Map(columnas.map((c) => [c.key, c]));
  const colCategoria = colByKey.get("categoria");
  const colEntidad = colByKey.get("entidad_referencia");
  const colTipoEntidad = colByKey.get("tipo_entidad");

  function set(f: Fila, key: string, v: string) {
    onGuardar(f.id, { ...f.datos, [key]: v }, f);
  }
  function setCategoria(f: Fila, v: string) {
    const cambios: Record<string, string> = { ...f.datos, categoria: v };
    if (!f.datos?.anios_conservacion && GD_DEFAULT_ANIOS[v]) {
      cambios.anios_conservacion = String(GD_DEFAULT_ANIOS[v]);
    }
    onGuardar(f.id, cambios, f);
  }

  const categoriasVistas = Array.from(new Set([...(colCategoria?.opciones ?? []), ...filas.map((f) => f.datos?.categoria).filter(Boolean) as string[]]));
  const entidadesVistas = Array.from(new Set([...(colEntidad?.opciones ?? []), ...filas.map((f) => f.datos?.entidad_referencia).filter(Boolean) as string[]]));
  const visibles = filas
    .filter((f) => !filtro || (f.datos?.categoria ?? "") === filtro)
    .filter((f) => !filtroEntidad || (f.datos?.entidad_referencia ?? "") === filtroEntidad);
  // Mensaje agregado con lenguaje neutro ("requieren atención") en vez de
  // distinguir "vencido"/"pendiente de renovar" acá: con documentos mixtos
  // (algunos con requiere_renovacion="Sí" y otros no) un único texto agregado
  // sonaría incoherente — la distinción real vive en el chip de cada tarjeta.
  const vencidosOVenciendo = filas.filter((f) => { const e = gdEstado(f); return e.tono === "bad" || e.tono === "warn"; });

  if (filas.length === 0) {
    return (
      <div className="hp-tabla-empty"><span className="hex"></span><p>{t("emptyTitle")}</p>{editable && <button className="cp-btn cp-btn-acc" onClick={() => onCrear()}>{t("addFirstRow")}</button>}</div>
    );
  }

  return (
    <div className="hp-gd">
      {vencidosOVenciendo.length > 0 && (
        <div className="hp-gd-alert">
          <b>{vencidosOVenciendo.length}</b> documento{vencidosOVenciendo.length === 1 ? "" : "s"} requiere{vencidosOVenciendo.length === 1 ? "" : "n"} atención (vencido, por vencer o pendiente de renovar).
        </div>
      )}

      {categoriasVistas.length > 0 && (
        <div className="hp-gd-filtros">
          <button className={`hp-gd-fchip${!filtro ? " on" : ""}`} onClick={() => setFiltro(null)}>Todas</button>
          {categoriasVistas.map((c) => (
            <button key={c} className={`hp-gd-fchip${filtro === c ? " on" : ""}`} onClick={() => setFiltro(c)}>{c}</button>
          ))}
        </div>
      )}

      {entidadesVistas.length > 0 && (
        <div className="hp-gd-filtros">
          <button className={`hp-gd-fchip${!filtroEntidad ? " on" : ""}`} onClick={() => setFiltroEntidad(null)}>Todas las entidades</button>
          {entidadesVistas.map((e) => (
            <button key={e} className={`hp-gd-fchip${filtroEntidad === e ? " on" : ""}`} onClick={() => setFiltroEntidad(e)}>{e}</button>
          ))}
        </div>
      )}

      <div className="hp-gd-list">
        {visibles.map((f) => {
          const estado = gdEstado(f);
          const esPermanente = (f.datos?.permanencia ?? "") === "Permanente";
          return (
            <div className="hp-gd-card" key={f.id}>
              <div className="hp-gd-row1">
                <input className="hp-gd-nombre" defaultValue={f.datos?.nombre ?? ""} placeholder="Nombre del documento" readOnly={!editable} onBlur={(e) => set(f, "nombre", e.target.value)} />
                <input
                  className="hp-gd-categoria"
                  defaultValue={f.datos?.categoria ?? ""}
                  placeholder="Categoría (o escribí una nueva)"
                  list="hp-gd-categorias-list"
                  readOnly={!editable}
                  onBlur={(e) => setCategoria(f, e.target.value)}
                />
                <input
                  className="hp-gd-categoria"
                  defaultValue={f.datos?.entidad_referencia ?? ""}
                  placeholder="Entidad (proveedor, organismo...)"
                  list="hp-gd-entidades-list"
                  readOnly={!editable}
                  onBlur={(e) => set(f, "entidad_referencia", e.target.value)}
                />
                {editable && <button className="hp-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>}
              </div>
              <div className="hp-gd-row2">
                <label>Fecha del documento<input type="date" defaultValue={f.datos?.fecha_documento ?? ""} readOnly={!editable} onBlur={(e) => set(f, "fecha_documento", e.target.value)} /></label>
                <label className="hp-gd-permanencia">
                  Permanencia
                  <EstadoSeg valor={f.datos?.permanencia || "Conservación temporal"} opciones={colByKey.get("permanencia")?.opciones ?? []} onPick={(v) => set(f, "permanencia", v)} editable={editable} chip color />
                </label>
                {!esPermanente && (
                  <label>Años de conservación<input type="number" defaultValue={f.datos?.anios_conservacion ?? ""} readOnly={!editable} onBlur={(e) => set(f, "anios_conservacion", e.target.value)} /></label>
                )}
              </div>
              <div className="hp-gd-row2">
                <label className="hp-gd-permanencia">
                  Tipo de entidad
                  <EstadoSeg valor={f.datos?.tipo_entidad ?? ""} opciones={colTipoEntidad?.opciones ?? []} onPick={(v) => set(f, "tipo_entidad", v)} editable={editable} chip />
                </label>
                <label className="hp-gd-permanencia">
                  Requiere renovación
                  <EstadoSeg valor={f.datos?.requiere_renovacion || "No"} opciones={colByKey.get("requiere_renovacion")?.opciones ?? []} onPick={(v) => set(f, "requiere_renovacion", v)} editable={editable} chip color />
                </label>
              </div>
              <div className="hp-gd-row3">
                <span className={`hp-gd-chip tono-${estado.tono}`}>{estado.label}</span>
                {venceEnRodaje(f) && <span className="hp-gd-chip tono-warn">Vence durante el rodaje</span>}
                <EstadoSeg valor={f.datos?.estado_digitalizacion ?? ""} opciones={colByKey.get("estado_digitalizacion")?.opciones ?? []} onPick={(v) => set(f, "estado_digitalizacion", v)} editable={editable} chip color />
                <ArchivoCell path={f.datos?.archivo ?? ""} editable={editable} departamento={departamento} herramientaId={herramientaId} filaId={f.id} colKey="archivo" onSave={(v) => set(f, "archivo", v)} />
              </div>
            </div>
          );
        })}
      </div>
      <datalist id="hp-gd-categorias-list">
        {categoriasVistas.map((c) => <option key={c} value={c} />)}
      </datalist>
      <datalist id="hp-gd-entidades-list">
        {entidadesVistas.map((e) => <option key={e} value={e} />)}
      </datalist>

      {editable && <div className="hp-actions"><button className="cp-btn cp-btn-acc" onClick={() => onCrear()}>+ Agregar documento</button></div>}
    </div>
  );
}

// ---- Actas de reuniones y archivo administrativo (Secretaría de rodaje) ----
// El cargo no lleva "una nota": lleva un archivo de reuniones (producción,
// seguridad, cambios de guion, administrativas) que tiene que quedar
// BUSCABLE — la ronda de QA del 18/11 pidió explícitamente un buscador real
// sobre el archivo, no una lista cronológica. Por eso: tarjetas agrupables
// por tipo de reunión (como GestionDocumentalBoard) + una caja de búsqueda
// de texto libre que filtra título/decisiones/pendientes/participantes a la
// vez, no solo el título.
const ACTAS_TIPO_TONO: Record<string, "ok" | "warn" | "bad" | "info" | "neutral"> = {
  "Producción": "info",
  "Seguridad": "bad",
  "Cambios de guion": "warn",
  "Dirección": "ok",
  "Administrativa": "neutral",
  "Otra": "neutral",
};

function actasChips(raw: unknown): string[] {
  if (!raw) return [];
  // Columnas tipo "chips" del motor genérico guardan un array real en
  // `datos` (no un string serializado) — ver parseArr más abajo en este
  // mismo archivo para el mismo patrón en otras vistas.
  if (Array.isArray(raw)) return raw.map(String).filter(Boolean);
  if (typeof raw !== "string") return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.map(String).filter(Boolean);
  } catch { /* texto plano separado por comas, formato legado */ }
  return raw.split(",").map((s) => s.trim()).filter(Boolean);
}

export function ActasReunionBoard({
  columnas,
  filas,
  editable,
  departamento,
  herramientaId,
  onCrear,
  onGuardar,
  onBorrar,
}: {
  columnas: Columna[];
  filas: Fila[];
  editable: boolean;
  departamento: string;
  herramientaId: string;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const colByKey = new Map(columnas.map((c) => [c.key, c]));
  const colTipo = colByKey.get("tipo_reunion");
  const [filtroTipo, setFiltroTipo] = useState<string | null>(null);
  const [busqueda, setBusqueda] = useState("");
  const [seleccionId, setSeleccionId] = useState<string | null>(null);
  const idsPrevios = useRef(new Set(filas.map((f) => f.id)));

  // Si aparece una fila nueva (recién creada), la seleccionamos automáticamente:
  // si no, "Agregar acta" la crea pero el panel sigue mostrando la anterior,
  // y cualquier edición inmediata termina guardándose en el acta equivocada.
  useEffect(() => {
    const idsActuales = new Set(filas.map((f) => f.id));
    const nueva = filas.find((f) => !idsPrevios.current.has(f.id));
    if (nueva) setSeleccionId(nueva.id);
    idsPrevios.current = idsActuales;
  }, [filas]);

  function set(f: Fila, key: string, v: string) {
    onGuardar(f.id, { ...f.datos, [key]: v }, f);
  }

  const tiposVistos = Array.from(new Set([...(colTipo?.opciones ?? []), ...filas.map((f) => f.datos?.tipo_reunion).filter(Boolean) as string[]]));

  const q = busqueda.trim().toLowerCase();
  function coincide(f: Fila): boolean {
    if (!q) return true;
    const campos = [
      f.datos?.titulo, f.datos?.decisiones, f.datos?.pendientes, f.datos?.responsable_pendientes, f.datos?.departamento_reunion,
      ...actasChips(f.datos?.participantes),
    ];
    return campos.some((c) => (c ?? "").toLowerCase().includes(q));
  }

  const porTipo = filtroTipo ? filas.filter((f) => (f.datos?.tipo_reunion ?? "") === filtroTipo) : filas;
  const visibles = porTipo.filter(coincide)
    .slice()
    .sort((a, b) => (b.datos?.fecha ?? "").localeCompare(a.datos?.fecha ?? ""));

  const seleccionada = visibles.find((f) => f.id === seleccionId) ?? visibles[0] ?? null;

  if (filas.length === 0) {
    return (
      <div className="hp-tabla-empty"><span className="hex"></span><p>Ningún acta registrada todavía.</p>{editable && <button className="cp-btn cp-btn-acc" onClick={() => onCrear()}>+ Registrar la primera acta</button>}</div>
    );
  }

  return (
    <div className="hp-actas2">
      <div className="hp-actas2-sidebar">
        <div className="hp-actas2-buscador">
          <Icon name="search" />
          <input
            type="search"
            placeholder="Buscar…"
            value={busqueda}
            onChange={(e) => setBusqueda(e.target.value)}
          />
          {busqueda && <button className="hp-actas-clear" onClick={() => setBusqueda("")} title="Borrar">✕</button>}
        </div>

        {tiposVistos.length > 0 && (
          <div className="hp-actas2-filtros">
            <button className={`hp-gd-fchip${!filtroTipo ? " on" : ""}`} onClick={() => setFiltroTipo(null)}>Todas ({filas.length})</button>
            {tiposVistos.map((tipoNombre) => (
              <button key={tipoNombre} className={`hp-gd-fchip${filtroTipo === tipoNombre ? " on" : ""}`} onClick={() => setFiltroTipo(tipoNombre)}>
                {tipoNombre} ({filas.filter((f) => (f.datos?.tipo_reunion ?? "") === tipoNombre).length})
              </button>
            ))}
          </div>
        )}

        <div className="hp-actas2-list">
          {visibles.map((f) => {
            const tono = ACTAS_TIPO_TONO[f.datos?.tipo_reunion ?? ""] ?? "neutral";
            const tienePendientes = (f.datos?.pendientes ?? "").trim().length > 0;
            const activo = seleccionada?.id === f.id;
            return (
              <button key={f.id} className={`hp-actas2-item${activo ? " on" : ""}`} onClick={() => setSeleccionId(f.id)}>
                <span className={`hp-actas-tag tono-${tono}`}>{f.datos?.tipo_reunion || "Sin tipo"}</span>
                <span className="hp-actas2-item-titulo">{f.datos?.titulo || "Reunión sin título"}</span>
                <span className="hp-actas2-item-meta">
                  <span>{f.datos?.fecha || "—"}</span>
                  {f.datos?.departamento_reunion && <span className="hp-actas2-item-depto">{f.datos.departamento_reunion}</span>}
                  {tienePendientes && <span className="hp-actas2-item-dot" title="Tiene pendientes abiertos" />}
                </span>
              </button>
            );
          })}
          {visibles.length === 0 && (
            <p className="hp-actas-sin-resultados">Ningún acta coincide con la búsqueda o el filtro.</p>
          )}
        </div>

        {editable && <button className="cp-btn cp-btn-acc hp-actas2-nueva" onClick={() => onCrear({ fecha: new Date().toISOString().slice(0, 10), tipo_reunion: "Producción", estado: "Borrador" })}>+ Registrar acta</button>}
      </div>

      <div className="hp-actas2-detalle">
        {!seleccionada ? (
          <div className="hp-actas2-vacio"><span className="hex"></span><p>Elegí un acta de la lista.</p></div>
        ) : (
          <ActasDetalle
            key={seleccionada.id}
            f={seleccionada}
            colByKey={colByKey}
            colTipo={colTipo}
            editable={editable}
            departamento={departamento}
            herramientaId={herramientaId}
            set={set}
            onBorrar={onBorrar}
          />
        )}
      </div>
    </div>
  );
}

function ActasDetalle({
  f, colByKey, colTipo, editable, departamento, herramientaId, set, onBorrar,
}: {
  f: Fila;
  colByKey: Map<string, Columna>;
  colTipo: Columna | undefined;
  editable: boolean;
  departamento: string;
  herramientaId: string;
  set: (f: Fila, key: string, v: string) => void;
  onBorrar: (id: string) => void;
}) {
  const participantes = actasChips(f.datos?.participantes);
  const deptosUsados = Array.from(new Set(DEPARTAMENTOS.concat(f.datos?.departamento_reunion ? [f.datos.departamento_reunion] : [])));
  return (
    <div className="hp-actas2-panel">
      <div className="hp-actas2-head">
        <input className="hp-actas2-titulo-input" defaultValue={f.datos?.titulo ?? ""} placeholder="Asunto de la reunión" readOnly={!editable} onBlur={(e) => set(f, "titulo", e.target.value)} />
        {editable && <button className="hp-del" onClick={() => onBorrar(f.id)} title="Eliminar">✕</button>}
      </div>

      <div className="hp-actas2-chipsrow">
        <EstadoSeg valor={f.datos?.tipo_reunion || "Producción"} opciones={colTipo?.opciones ?? []} onPick={(v) => set(f, "tipo_reunion", v)} editable={editable} chip color />
        <EstadoSeg valor={f.datos?.estado || "Borrador"} opciones={colByKey.get("estado")?.opciones ?? []} onPick={(v) => set(f, "estado", v)} editable={editable} chip color />
        <input type="date" className="hp-actas2-fecha" defaultValue={f.datos?.fecha ?? ""} readOnly={!editable} onBlur={(e) => set(f, "fecha", e.target.value)} />
      </div>

      <div className="hp-actas2-depto">
        <label>
          Departamento
          <input
            list="hp-actas2-deptos"
            defaultValue={f.datos?.departamento_reunion ?? ""}
            placeholder="Elegir o escribir un departamento nuevo…"
            readOnly={!editable}
            onBlur={(e) => set(f, "departamento_reunion", e.target.value)}
          />
          <datalist id="hp-actas2-deptos">
            {deptosUsados.map((d) => <option key={d} value={d} />)}
          </datalist>
        </label>
        <span className="hp-actas2-depto-hint">¿No está en la lista? Escribilo igual: queda guardado como departamento del acta.</span>
      </div>

      <label className="hp-actas-participantes">
        Participantes
        <ActasParticipantesEditor valores={participantes} editable={editable} onChange={(vs) => set(f, "participantes", JSON.stringify(vs))} />
      </label>

      <label>Decisiones tomadas<textarea rows={3} defaultValue={f.datos?.decisiones ?? ""} placeholder="Qué se decidió en la reunión." readOnly={!editable} onBlur={(e) => set(f, "decisiones", e.target.value)} /></label>

      <div className="hp-actas-row">
        <label className="hp-actas-pendientes">Pendientes / tareas asignadas<textarea rows={2} defaultValue={f.datos?.pendientes ?? ""} placeholder="Qué queda abierto y quién lo sigue." readOnly={!editable} onBlur={(e) => set(f, "pendientes", e.target.value)} /></label>
        <label>Responsable del seguimiento<input defaultValue={f.datos?.responsable_pendientes ?? ""} placeholder="Nombre / cargo" readOnly={!editable} onBlur={(e) => set(f, "responsable_pendientes", e.target.value)} /></label>
      </div>

      <div className="hp-actas-row">
        <span className="hp-actas-archivo-label">Acta firmada / documento adjunto</span>
        <ArchivoCell path={f.datos?.archivo ?? ""} editable={editable} departamento={departamento} herramientaId={herramientaId} filaId={f.id} colKey="archivo" onSave={(v) => set(f, "archivo", v)} />
      </div>
    </div>
  );
}

function ActasParticipantesEditor({ valores, editable, onChange }: { valores: string[]; editable: boolean; onChange: (vs: string[]) => void }) {
  const [nuevo, setNuevo] = useState("");
  function agregar() {
    const v = nuevo.trim();
    if (!v) return;
    onChange([...valores, v]);
    setNuevo("");
  }
  return (
    <div className="hp-actas-chips">
      {valores.map((p, i) => (
        <span className="hp-actas-chip" key={`${p}-${i}`}>
          {p}
          {editable && <button type="button" onClick={() => onChange(valores.filter((_, j) => j !== i))}>✕</button>}
        </span>
      ))}
      {editable && (
        <input
          className="hp-actas-chip-input"
          value={nuevo}
          placeholder="Nombre / cargo + Enter"
          onChange={(e) => setNuevo(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); agregar(); } }}
          onBlur={agregar}
        />
      )}
    </div>
  );
}

// ---- Modelo financiero (proyección por ventana × 3 escenarios) ----
// La pregunta real de un modelo financiero de cine no es "cuánto gano", es
// "bajo qué escenario recupera cada socio su dinero". Por eso la tabla de
// ingresos por ventana de explotación se corre contra el MISMO waterfall de
// recoupment que vive en Gestión de coproductores (tiers y aportaciones se
// leen de ahí, no se recargan a mano) y se muestra qué % recupera cada tier
// en cada escenario, más el punto de equilibrio.
const MF_ESCENARIOS = [
  { key: "conservador", label: "Conservador", tono: "bad" as const },
  { key: "base", label: "Base", tono: "warn" as const },
  { key: "optimista", label: "Optimista", tono: "ok" as const },
];

type MfTier = { tier: string; total: number; socios: string[] };

export function ModeloFinanciero({
  columnas,
  filas,
  editable,
  departamento,
  onCrear,
  onGuardar,
  onBorrar,
}: {
  columnas: Columna[];
  filas: Fila[];
  editable: boolean;
  departamento: string;
  onCrear: () => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const [tiers, setTiers] = useState<MfTier[]>([]);

  // Waterfall real: se lee de Gestión de coproductores para no duplicar el
  // dato. Si esa herramienta está vacía, el bloque de recoupment no se dibuja.
  useEffect(() => {
    (async () => {
      const projectId = localStorage.getItem("cinepack-proyecto-id");
      if (!projectId) return;
      const supabase = createClient();
      const { data } = await supabase
        .from("herramienta_filas")
        .select("datos")
        .eq("project_id", projectId)
        .eq("departamento", departamento)
        .eq("herramienta_id", "ej-coproducciones");
      const porTier = new Map<string, MfTier>();
      for (const row of (data ?? []) as { datos: Record<string, string> }[]) {
        const tier = row.datos?.tier || "Sin tier";
        const cur = porTier.get(tier) ?? { tier, total: 0, socios: [] };
        cur.total += ejNum(row.datos?.aportacion);
        if (row.datos?.empresa) cur.socios.push(row.datos.empresa);
        porTier.set(tier, cur);
      }
      setTiers([...porTier.values()].sort((a, b) => a.tier.localeCompare(b.tier)));
    })();
  }, [departamento]);

  function set(f: Fila, key: string, v: string) {
    onGuardar(f.id, { ...f.datos, [key]: v }, f);
  }

  const colConcepto = columnas.find((c) => c.key === "concepto") ?? columnas[0];
  const colTipo = columnas.find((c) => c.key === "tipo");
  const colHipotesis = columnas.find((c) => c.tipo === "largo");

  const esCoste = (f: Fila) => (f.datos?.[colTipo?.key ?? "tipo"] ?? "Ingreso") === "Coste";
  function totalDe(escKey: string, coste: boolean) {
    return filas.filter((f) => esCoste(f) === coste).reduce((s, f) => s + ejNum(f.datos?.[escKey]), 0);
  }

  // El punto de equilibrio es el coste total: por debajo de eso nadie
  // termina de recuperar. Se calcula del escenario Base (los costes no
  // suelen variar entre escenarios, pero se toma el mayor por prudencia).
  const costeEquilibrio = Math.max(...MF_ESCENARIOS.map((e) => totalDe(e.key, true)), 0);

  function recuperadoPorTier(escKey: string) {
    // Cascada: el ingreso disponible se reparte por orden de tier, cada uno
    // cobra hasta completar su aportación antes de que empiece el siguiente.
    let disponible = totalDe(escKey, false);
    return tiers.map((tr) => {
      const cobra = Math.min(disponible, tr.total);
      disponible -= cobra;
      const pct = tr.total > 0 ? Math.round((cobra / tr.total) * 100) : 0;
      return { ...tr, cobra, pct };
    });
  }

  if (filas.length === 0) {
    return (
      <div className="hp-tabla-empty">
        <span className="hex"></span>
        <p>{t("emptyTitle")}</p>
        {editable && <button className="cp-btn cp-btn-acc" onClick={onCrear}>{t("addFirstRow")}</button>}
      </div>
    );
  }

  const ingresos = MF_ESCENARIOS.map((e) => totalDe(e.key, false));
  const costes = MF_ESCENARIOS.map((e) => totalDe(e.key, true));
  // Modo ejemplo: las filas son fantasma (aún no adoptadas) y por eso están
  // en solo lectura. Sin una marca clara se lee como "la herramienta está
  // rota" — hay que decir por qué no se puede escribir todavía.
  const modoEjemplo = filas.some(esGhost);

  return (
    <div className={`hp-mf2${modoEjemplo ? " hp-mf2-ejemplo" : ""}`}>
      <span className="hp-mf2-panal" aria-hidden="true"></span>

      <div className="hp-mf2-tablewrap">
        <table className="hp-mf2-tbl">
          <thead>
            <tr>
              <th>
                {colConcepto.label}
                {modoEjemplo && <span className="hp-mf2-ej-chip">{t("ejChip")}</span>}
              </th>
              {MF_ESCENARIOS.map((e) => (
                <th key={e.key} className={`hp-mf2-th tono-${e.tono}`}>{e.label}</th>
              ))}
              {editable && <th></th>}
            </tr>
          </thead>
          <tbody>
            {filas.map((f) => (
              <tr key={f.id} className={esCoste(f) ? "hp-mf2-coste" : ""}>
                <td className="hp-mf2-concepto">
                  <input
                    defaultValue={f.datos?.[colConcepto.key] ?? ""}
                    placeholder={colConcepto.label}
                    readOnly={!editable}
                    onBlur={(e) => set(f, colConcepto.key, e.target.value)}
                  />
                  {colTipo && (
                    <EstadoSeg
                      valor={f.datos?.[colTipo.key] ?? "Ingreso"}
                      opciones={colTipo.opciones ?? []}
                      onPick={(v) => set(f, colTipo.key, v)}
                      editable={editable}
                      chip
                      color
                    />
                  )}
                  {colHipotesis && (
                    <textarea
                      className="hp-mf2-hipotesis"
                      defaultValue={f.datos?.[colHipotesis.key] ?? ""}
                      placeholder={colHipotesis.label}
                      readOnly={!editable}
                      rows={1}
                      onBlur={(e) => set(f, colHipotesis.key, e.target.value)}
                    />
                  )}
                </td>
                {MF_ESCENARIOS.map((e) => (
                  <td key={e.key}>
                    <input
                      className="hp-mf2-money"
                      type="number"
                      defaultValue={f.datos?.[e.key] ?? ""}
                      placeholder="0"
                      readOnly={!editable}
                      onBlur={(ev) => set(f, e.key, ev.target.value)}
                    />
                  </td>
                ))}
                {editable && (
                  <td>
                    <button className="hp-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>
                  </td>
                )}
              </tr>
            ))}
            <tr className="hp-mf2-total">
              <td>Ingreso bruto total</td>
              {ingresos.map((v, i) => <td key={i}>{ejMoney(v)}</td>)}
              {editable && <td></td>}
            </tr>
            <tr className="hp-mf2-total">
              <td>Costes</td>
              {costes.map((v, i) => <td key={i} className="hp-mf2-neg">{ejMoney(v)}</td>)}
              {editable && <td></td>}
            </tr>
            <tr className="hp-mf2-total hp-mf2-margen">
              <td>Margen</td>
              {ingresos.map((v, i) => {
                const m = v - costes[i];
                return <td key={i} className={m < 0 ? "hp-mf2-neg" : "hp-mf2-pos"}>{ejMoney(m)}</td>;
              })}
              {editable && <td></td>}
            </tr>
          </tbody>
        </table>
      </div>

      {(tiers.length > 0 || costeEquilibrio > 0) && (
        <div className="hp-mf2-bottom">
          {tiers.length > 0 && (
            <div className="hp-mf2-wf">
              <div className="hp-mf2-wf-title">¿Cuánto recupera cada tier bajo cada escenario?</div>
              {tiers.map((tr, idx) => (
                <div className="hp-mf2-wf-row" key={tr.tier}>
                  <span className="hp-mf2-wf-lbl" title={tr.socios.join(", ")}>
                    {tr.tier}
                    <small>{ejMoney(tr.total)}</small>
                  </span>
                  {MF_ESCENARIOS.map((e) => {
                    const r = recuperadoPorTier(e.key)[idx];
                    const tono = r.pct >= 100 ? "ok" : r.pct > 0 ? "warn" : "bad";
                    return (
                      <span className={`hp-mf2-wf-cell tono-${tono}`} key={e.key}>{r.pct}%</span>
                    );
                  })}
                </div>
              ))}
            </div>
          )}

          {costeEquilibrio > 0 && (
            <div className="hp-mf2-breakeven">
              <div className="hp-mf2-breakeven-title">Punto de equilibrio</div>
              <div className="hp-mf2-breakeven-fig">{ejMoney(costeEquilibrio)}</div>
              <div className="hp-mf2-breakeven-detail">
                {MF_ESCENARIOS.map((e, i) => {
                  const dif = ingresos[i] - costeEquilibrio;
                  return (
                    <div key={e.key} className={dif >= 0 ? "hp-mf2-pos" : "hp-mf2-neg"}>
                      {e.label}: {dif >= 0 ? `+${ejMoney(dif)}` : `-${ejMoney(-dif)}`}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {editable && (
        <div className="hp-actions">
          <button className="cp-btn cp-btn-acc" onClick={onCrear}>{t("addRow")}</button>
        </div>
      )}
    </div>
  );
}

// ---- Ficha con pestañas por entidad (Coproductores, Subvenciones, Agenda, ----
// ---- Deliverables, Historial de decisiones) ----
// Estas 5 herramientas comparten la misma forma: una LISTA de entidades
// (socios, expedientes, contactos, archivos, temas), donde cada fila abre
// una ficha con varias pestañas. Un mismo motor genérico, configurado por id
// (qué columna es el título, qué columnas resumir en la lista, cómo se
// agrupan las demás en pestañas) — igual de específico para cada oficio
// porque el contenido de cada pestaña sale de las columnas reales de
// herramientas.ts, no de un formulario genérico de 5 campos.
function parseArr<T>(s: string | undefined): T[] {
  if (!s) return [];
  try {
    const v = JSON.parse(s);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

const ENTIDAD_TABS_IDS = new Set(["ej-coproducciones", "ej-ayudas-subvenciones", "ej-agenda-ejecutivo", "ej-deliverables", "ej-notas-ejecutivo", "ej-derechos-pi", "ej-polizas-permisos", "dir-decisiones-visionado", "rrhh-plan-bienestar", "prod-checklist-vehiculos"]);

// Debajo de las tarjetas de riesgo de "rrhh-plan-bienestar": todos los
// empleados cargados a mano (sub-filas `empleados`, repetible) en una sola
// lista, agrupable por necesidad formativa / tipo de riesgo / departamento /
// cargo / nombre — pedido explícito de Nico (18/11/2026), no una tabla plana.
type RrhhEmpleadoRow = {
  nombre: string;
  cargo: string;
  departamento: string;
  necesidad: string; // nombre del riesgo (fila padre)
  tipoRiesgo: string; // columna "origen" de la fila padre
};
// Acento de color por tipo de riesgo (tarjetas de "rrhh-plan-bienestar"):
// un color con nombre de la paleta real (cp-theme.css) por cada opción de
// "Origen del riesgo", para que la tarjeta cerrada ya comunique de qué tipo
// de riesgo se trata de un vistazo (borde + badge), sin tener que abrirla.
const RRHH_ORIGEN_ACCENT: Record<string, string> = {
  "Trabajo en altura": "orange",
  "Proximidad a agua": "cyan",
  "Menor en escena": "rose",
  "Atrezzo/maquinaria": "violet",
  "Secuencia de riesgo (especialistas)": "gold",
  "Exposición prolongada/climática": "lime",
  Otro: "indigo",
};
function rrhhAccent(origen: string): string {
  return RRHH_ORIGEN_ACCENT[origen] || "indigo";
}

const RRHH_AGRUPADORES = [
  { key: "necesidad", label: "Necesidad formativa" },
  { key: "tipoRiesgo", label: "Tipo de riesgo" },
  { key: "departamento", label: "Departamento" },
  { key: "cargo", label: "Cargo" },
] as const;

function RrhhEmpleadosAgrupados({ filas }: { filas: Fila[] }) {
  const [agrupador, setAgrupador] = useState<(typeof RRHH_AGRUPADORES)[number]["key"]>("necesidad");

  const empleados: RrhhEmpleadoRow[] = [];
  for (const f of filas) {
    const subs = parseArr<Record<string, string>>(f.datos?.empleados);
    for (const s of subs) {
      if (!s?.nombre) continue;
      empleados.push({
        nombre: s.nombre,
        cargo: s.cargo || "—",
        departamento: s.departamento || "—",
        necesidad: f.datos?.riesgo || "—",
        tipoRiesgo: f.datos?.origen || "—",
      });
    }
  }

  if (empleados.length === 0) return null;

  const grupos = new Map<string, RrhhEmpleadoRow[]>();
  for (const e of empleados) {
    const k = e[agrupador] || "—";
    if (!grupos.has(k)) grupos.set(k, []);
    grupos.get(k)!.push(e);
  }

  return (
    <div className="hp-rrhh-emp">
      <div className="hp-rrhh-emp-head">
        <span className="hp-rrhh-emp-title">Empleados con formación pendiente ({empleados.length})</span>
        <div className="hp-rrhh-emp-tabs">
          {RRHH_AGRUPADORES.map((g) => (
            <span
              key={g.key}
              className={`hp-rrhh-emp-tab${agrupador === g.key ? " on" : ""}`}
              onClick={() => setAgrupador(g.key)}
            >
              Por {g.label.toLowerCase()}
            </span>
          ))}
        </div>
      </div>
      {[...grupos.entries()].map(([grupo, items]) => (
        <div className="hp-rrhh-emp-group" key={grupo}>
          <div className="hp-rrhh-emp-group-title">{grupo} <span className="hp-rrhh-emp-count">{items.length}</span></div>
          <div className="hp-rrhh-emp-rows">
            {items.map((e, i) => (
              <div className="hp-rrhh-emp-row" key={i}>
                <span className="hp-rrhh-emp-nombre">{e.nombre}</span>
                <span className="hp-rrhh-emp-meta">{e.cargo} · {e.departamento}</span>
                {agrupador !== "necesidad" && <span className="hp-rrhh-emp-chip">{e.necesidad}</span>}
                {agrupador !== "tipoRiesgo" && <span className="hp-rrhh-emp-chip">{e.tipoRiesgo}</span>}
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

type EntidadTab = { label: string; keys: string[] };
type EntidadConfig = {
  titleKey: string;
  subtitleKey?: string;
  listCols: string[];
  tabs: EntidadTab[];
  addLabel: string;
  special?: "waterfall" | "subvencion-risk" | "categorias-filtro" | "buscador" | "derechos-vencimiento" | "polizas-vencimiento" | "vehiculo-alerta";
};

const ENTIDAD_TABS_CONFIG: Record<string, EntidadConfig> = {
  "dir-decisiones-visionado": {
    titleKey: "escena",
    subtitleKey: "decision",
    listCols: ["toma_elegida", "fecha_visionado", "estado_aviso"],
    addLabel: "+ Registrar visionado",
    special: "buscador",
    tabs: [
      { label: "Decisión", keys: ["escena", "fecha_visionado", "decision", "toma_elegida", "tomas_backup"] },
      { label: "Notas", keys: ["nota_interpretacion", "nota_tecnica", "motivo_repeticion"] },
      { label: "Seguimiento", keys: ["avisar_a", "estado_aviso"] },
    ],
  },
  "rrhh-plan-bienestar": {
    titleKey: "riesgo",
    subtitleKey: "origen",
    listCols: ["formacion_obligatoria", "estado"],
    addLabel: "+ Agregar riesgo",
    tabs: [
      { label: "Normativa", keys: ["origen", "normativa", "cargos_afectados", "estado", "fuente"] },
      { label: "Formación y medidas", keys: ["formacion_obligatoria", "medidas"] },
      { label: "Empleados", keys: ["empleados"] },
    ],
  },
  "ej-coproducciones": {
    titleKey: "empresa",
    subtitleKey: "pais",
    listCols: ["tratado", "equity", "tier", "aportacion"],
    addLabel: "+ Agregar socio",
    special: "waterfall",
    tabs: [
      { label: "Términos", keys: ["pais", "rol", "equity", "aportacion", "tratado", "tier", "naturaleza"] },
      { label: "Territorios", keys: ["territorios"] },
      { label: "Calendario de aportes", keys: ["hitos"] },
      { label: "Documentos", keys: ["documentos"] },
      { label: "Contactos", keys: ["contactos"] },
    ],
  },
  "ej-ayudas-subvenciones": {
    titleKey: "organismo",
    subtitleKey: "expediente",
    listCols: ["concedido", "plazo_limite"],
    addLabel: "+ Agregar expediente",
    special: "subvencion-risk",
    tabs: [
      { label: "Datos de la resolución", keys: ["organismo", "expediente", "concedido", "fecha_concesion", "plazo_limite", "resolucion_doc"] },
      { label: "Partidas elegibles", keys: ["partidas"] },
      { label: "Obligaciones", keys: ["obligaciones"] },
      { label: "Documentos", keys: ["documentos"] },
      { label: "Historial", keys: ["historial"] },
    ],
  },
  "ej-agenda-ejecutivo": {
    titleKey: "nombre",
    subtitleKey: "organizacion",
    listCols: ["categorias"],
    addLabel: "+ Agregar contacto",
    special: "categorias-filtro",
    tabs: [
      { label: "Datos de contacto", keys: ["nombre", "organizacion", "pais", "cargo", "email", "telefono", "vinculo"] },
      { label: "Categorías", keys: ["categorias"] },
      { label: "Interacciones", keys: ["interacciones"] },
    ],
  },
  "ej-deliverables": {
    titleKey: "nombre_archivo",
    subtitleKey: "tipo_archivo",
    listCols: ["tipo_archivo", "fecha_recibido", "tamano"],
    addLabel: "+ Registrar archivo",
    special: "buscador",
    tabs: [
      { label: "Ficha técnica", keys: ["nombre_archivo", "tipo_archivo", "fecha_recibido", "tamano", "recibido_de", "checksum"] },
      { label: "Especificaciones", keys: ["especificaciones"] },
    ],
  },
  "ej-notas-ejecutivo": {
    titleKey: "nombre",
    subtitleKey: "area",
    listCols: ["area", "estado_tema"],
    addLabel: "+ Agregar tema",
    tabs: [
      { label: "Contexto", keys: ["nombre", "area", "estado_tema", "contexto", "vinculo"] },
      { label: "Registros de decisiones", keys: ["registros"] },
    ],
  },
  "ej-derechos-pi": {
    titleKey: "elemento",
    subtitleKey: "titular",
    listCols: ["tipo", "cesiones"],
    addLabel: "+ Agregar obra / elemento",
    special: "derechos-vencimiento",
    tabs: [
      { label: "Titularidad", keys: ["elemento", "titular", "tipo"] },
      { label: "Cesiones y licencias", keys: ["cesiones"] },
      { label: "Documentos", keys: ["documentos"] },
    ],
  },
  "ej-polizas-permisos": {
    titleKey: "item",
    subtitleKey: "aseguradora",
    listCols: ["tipo", "estado", "certificados"],
    addLabel: "+ Agregar póliza",
    special: "polizas-vencimiento",
    tabs: [
      { label: "Datos de la póliza", keys: ["item", "aseguradora", "tipo", "cobertura", "limite_cobertura", "prima", "desde", "hasta", "estado"] },
      { label: "Asegurados adicionales", keys: ["certificados"] },
      { label: "Documentos", keys: ["documentos"] },
    ],
  },
  "prod-checklist-vehiculos": {
    titleKey: "matricula",
    subtitleKey: "modelo",
    listCols: ["responsable_actual", "revision_tecnica", "carnet_vencimiento"],
    addLabel: "+ Agregar vehículo",
    special: "vehiculo-alerta",
    tabs: [
      { label: "Resumen", keys: ["matricula", "modelo", "anio", "responsable_actual", "km_actual", "revision_tecnica", "carnet_vencimiento"] },
      { label: "Kilometraje", keys: ["historial_km"] },
      { label: "Combustible y gastos", keys: ["historial_gastos"] },
      { label: "Carnet y responsable", keys: ["historial_responsables"] },
      { label: "Mantenimiento", keys: ["mantenimiento"] },
    ],
  },
};

// Alertas críticas de una tarjeta de vehículo ("prod-checklist-vehiculos"):
// carnet de conducir del responsable vencido, revisión técnica vencida, o
// algún punto de mantenimiento marcado "Urgente" — exactamente lo que Nico
// pidió poder ver "de un vistazo" sin entrar a la matrícula.
function vehiculoAlertas(f: Fila): string[] {
  const alertas: string[] = [];
  const hoy = Date.now();
  const carnet = f.datos?.carnet_vencimiento;
  if (carnet && !isNaN(Date.parse(carnet)) && new Date(carnet).getTime() < hoy) {
    alertas.push("Carnet del responsable vencido");
  }
  const revision = f.datos?.revision_tecnica;
  if (revision && !isNaN(Date.parse(revision)) && new Date(revision).getTime() < hoy) {
    alertas.push("Revisión técnica vencida");
  }
  for (const m of parseArr<Record<string, string>>(f.datos?.mantenimiento)) {
    if (m.estado === "Urgente") alertas.push(`Mantenimiento urgente: ${m.item || "ítem"}`);
  }
  return alertas;
}

// Campo simple (no repetible) dentro de una pestaña.
function EntidadCampo({
  col,
  valor,
  editable,
  departamento,
  herramientaId,
  filaId,
  onChange,
}: {
  col: Columna;
  valor: string;
  editable: boolean;
  departamento: string;
  herramientaId: string;
  filaId: string;
  onChange: (v: string) => void;
}) {
  if (col.tipo === "estado" && col.opciones) {
    return (
      <div className="hp-etb-field">
        <span>{col.label}</span>
        <EstadoSeg valor={valor} opciones={col.opciones} onPick={onChange} editable={editable} chip color />
      </div>
    );
  }
  if (col.tipo === "chips" && col.opciones) {
    const activos = parseArr<string>(valor);
    return (
      <div className="hp-etb-field">
        <span>{col.label}</span>
        <div className="hp-etb-chiplist">
          {col.opciones.map((op) => {
            const on = activos.includes(op);
            return (
              <button
                key={op}
                type="button"
                className={`hp-etb-chip${on ? " on" : ""}`}
                disabled={!editable}
                onClick={() => onChange(JSON.stringify(on ? activos.filter((a) => a !== op) : [...activos, op]))}
              >
                {op}
              </button>
            );
          })}
        </div>
      </div>
    );
  }
  if (col.tipo === "archivo") {
    return (
      <div className="hp-etb-field">
        <span>{col.label}</span>
        <ArchivoCell path={valor} editable={editable} departamento={departamento} herramientaId={herramientaId} filaId={filaId} colKey={col.key} onSave={onChange} />
      </div>
    );
  }
  if (col.tipo === "largo") {
    return (
      <div className="hp-etb-field">
        <span>{col.label}</span>
        <textarea defaultValue={valor} readOnly={!editable} rows={3} onBlur={(e) => onChange(e.target.value)} />
      </div>
    );
  }
  return (
    <div className="hp-etb-field">
      <span>{col.label}</span>
      <input
        type={col.tipo === "num" || col.tipo === "money" ? "number" : col.tipo === "fecha" ? "date" : "text"}
        defaultValue={valor}
        readOnly={!editable}
        onBlur={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

// Lista repetible dentro de una pestaña (hitos, documentos, obligaciones,
// interacciones, registros de decisión...). Cada fila hija tiene su propio
// mini-esquema de columnas (col.sub).
function EntidadRepetible({
  col,
  valor,
  editable,
  departamento,
  herramientaId,
  filaId,
  onChange,
}: {
  col: Columna;
  valor: string;
  editable: boolean;
  departamento: string;
  herramientaId: string;
  filaId: string;
  onChange: (v: string) => void;
}) {
  const items = parseArr<Record<string, string>>(valor);
  const sub = col.sub ?? [];
  function setItem(i: number, key: string, v: string) {
    const next = items.map((it, idx) => (idx === i ? { ...it, [key]: v } : it));
    onChange(JSON.stringify(next));
  }
  function addItem() {
    onChange(JSON.stringify([...items, {}]));
  }
  function delItem(i: number) {
    onChange(JSON.stringify(items.filter((_, idx) => idx !== i)));
  }
  return (
    <div className="hp-etb-repetible">
      {items.map((it, i) => (
        <div className="hp-etb-rep-row" key={i}>
          {sub.map((s) => (
            <span key={s.key} className="hp-etb-rep-cell">
              {s.tipo === "estado" && s.opciones ? (
                <EstadoSeg valor={it[s.key] ?? ""} opciones={s.opciones} onPick={(v) => setItem(i, s.key, v)} editable={editable} chip color />
              ) : s.tipo === "archivo" ? (
                <ArchivoCell path={it[s.key] ?? ""} editable={editable} departamento={departamento} herramientaId={herramientaId} filaId={`${filaId}-${col.key}-${i}`} colKey={s.key} onSave={(v) => setItem(i, s.key, v)} />
              ) : s.tipo === "largo" ? (
                <textarea defaultValue={it[s.key] ?? ""} placeholder={s.label} readOnly={!editable} rows={2} onBlur={(e) => setItem(i, s.key, e.target.value)} />
              ) : (
                <input
                  type={s.tipo === "num" || s.tipo === "money" ? "number" : s.tipo === "fecha" ? "date" : "text"}
                  defaultValue={it[s.key] ?? ""}
                  placeholder={s.label}
                  readOnly={!editable}
                  onBlur={(e) => setItem(i, s.key, e.target.value)}
                />
              )}
            </span>
          ))}
          {editable && <button className="hp-del" onClick={() => delItem(i)} title="Quitar">✕</button>}
        </div>
      ))}
      {editable && <div className="hp-etb-add-line" onClick={addItem}>+ Agregar {col.label.toLowerCase()}</div>}
    </div>
  );
}

export function EntidadTabsBoard({
  columnas,
  filas,
  editable,
  departamento,
  herramientaId,
  onCrear,
  onGuardar,
  onBorrar,
}: {
  columnas: Columna[];
  filas: Fila[];
  editable: boolean;
  departamento: string;
  herramientaId: string;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const cfg = ENTIDAD_TABS_CONFIG[herramientaId];
  const [abiertoId, setAbiertoId] = useState<string | null>(null);
  const [tab, setTab] = useState(0);
  const [filtroCategoria, setFiltroCategoria] = useState<string | null>(null);
  const [busqueda, setBusqueda] = useState("");
  if (!cfg) return null;

  const colByKey = new Map(columnas.map((c) => [c.key, c]));
  const colTitle = colByKey.get(cfg.titleKey);

  function set(f: Fila, key: string, v: string) {
    onGuardar(f.id, { ...f.datos, [key]: v }, f);
  }

  let visibles = filas;
  if (cfg.special === "categorias-filtro" && filtroCategoria) {
    visibles = filas.filter((f) => parseArr<string>(f.datos?.categorias).includes(filtroCategoria));
  }
  if (cfg.special === "buscador" && busqueda.trim()) {
    const q = busqueda.trim().toLowerCase();
    visibles = visibles.filter((f) => (f.datos?.[cfg.titleKey] ?? "").toLowerCase().includes(q));
  }

  const abierta = abiertoId ? filas.find((f) => f.id === abiertoId) ?? null : null;

  // Waterfall de recoupment (solo Coproductores): agrupa aportación por tier.
  const waterfall = cfg.special === "waterfall"
    ? (() => {
        const porTier = new Map<string, { total: number; nombres: string[] }>();
        for (const f of filas) {
          const tier = f.datos?.tier || "Sin tier";
          const cur = porTier.get(tier) ?? { total: 0, nombres: [] };
          cur.total += ejNum(f.datos?.aportacion);
          cur.nombres.push(f.datos?.empresa || "—");
          porTier.set(tier, cur);
        }
        return [...porTier.entries()];
      })()
    : null;

  // Riesgo de reintegro (solo Subvenciones): % justificado y días al plazo.
  function subvencionRiesgo(f: Fila) {
    const partidas = parseArr<Record<string, string>>(f.datos?.partidas);
    const presup = partidas.reduce((s, p) => s + ejNum(p.presupuesto), 0);
    const justif = partidas.reduce((s, p) => s + ejNum(p.justificado), 0);
    const pct = presup > 0 ? Math.round((justif / presup) * 100) : 0;
    const plazo = f.datos?.plazo_limite;
    const dias = plazo ? Math.ceil((new Date(plazo).getTime() - Date.now()) / 86400000) : null;
    const riesgo = dias !== null && dias >= 0 && dias < 30 && pct < 80;
    return { pct, dias, riesgo };
  }

  // Vencimientos de cesiones (solo Derechos de PI): mira TODAS las cesiones
  // de TODAS las obras y cuenta cuántas ya vencieron o vencen pronto (≤90
  // días), sin importar en qué obra ni qué pestaña esté el usuario.
  const derechosVencimiento = cfg.special === "derechos-vencimiento"
    ? (() => {
        let vencidas = 0, porVencer = 0;
        for (const f of filas) {
          for (const c of parseArr<Record<string, string>>(f.datos?.cesiones)) {
            if (!c.caducidad) continue;
            const dias = Math.ceil((new Date(c.caducidad).getTime() - Date.now()) / 86400000);
            if (dias < 0) vencidas++;
            else if (dias <= 90) porVencer++;
          }
        }
        return { vencidas, porVencer };
      })()
    : null;

  // Vencimientos de certificados de asegurado adicional (solo Pólizas de
  // seguro): mira TODOS los certificados de TODAS las pólizas y cuenta
  // cuántos ya vencieron o vencen pronto (≤90 días), sin importar en qué
  // póliza ni qué pestaña esté el usuario.
  const polizasVencimiento = cfg.special === "polizas-vencimiento"
    ? (() => {
        let vencidas = 0, porVencer = 0;
        for (const f of filas) {
          for (const c of parseArr<Record<string, string>>(f.datos?.certificados)) {
            if (!c.vigencia_hasta) continue;
            const dias = Math.ceil((new Date(c.vigencia_hasta).getTime() - Date.now()) / 86400000);
            if (dias < 0) vencidas++;
            else if (dias <= 90) porVencer++;
          }
        }
        return { vencidas, porVencer };
      })()
    : null;

  return (
    <div className="hp-etb-wrap">
      {derechosVencimiento && (derechosVencimiento.vencidas > 0 || derechosVencimiento.porVencer > 0) && (
        <div className="hp-etb-alert">
          {derechosVencimiento.vencidas > 0 && <span><b>{derechosVencimiento.vencidas}</b> cesión{derechosVencimiento.vencidas === 1 ? "" : "es"} vencida{derechosVencimiento.vencidas === 1 ? "" : "s"}. </span>}
          {derechosVencimiento.porVencer > 0 && <span><b>{derechosVencimiento.porVencer}</b> por vencer en los próximos 90 días.</span>}
        </div>
      )}
      {polizasVencimiento && (polizasVencimiento.vencidas > 0 || polizasVencimiento.porVencer > 0) && (
        <div className="hp-etb-alert">
          {polizasVencimiento.vencidas > 0 && <span><b>{polizasVencimiento.vencidas}</b> certificado{polizasVencimiento.vencidas === 1 ? "" : "s"} vencido{polizasVencimiento.vencidas === 1 ? "" : "s"}. </span>}
          {polizasVencimiento.porVencer > 0 && <span><b>{polizasVencimiento.porVencer}</b> por vencer en los próximos 90 días.</span>}
        </div>
      )}
      {cfg.special === "categorias-filtro" && (
        <div className="hp-etb-filtros">
          <button className={`hp-etb-fchip${!filtroCategoria ? " on" : ""}`} onClick={() => setFiltroCategoria(null)}>Todas</button>
          {(colByKey.get("categorias")?.opciones ?? []).map((op) => (
            <button key={op} className={`hp-etb-fchip${filtroCategoria === op ? " on" : ""}`} onClick={() => setFiltroCategoria(op)}>{op}</button>
          ))}
        </div>
      )}
      {cfg.special === "buscador" && (
        <input className="hp-etb-search" placeholder="Buscar por nombre de archivo..." value={busqueda} onChange={(e) => setBusqueda(e.target.value)} />
      )}

      {visibles.length === 0 ? (
        <div className="hp-tabla-empty">
          <span className="hex"></span>
          <p>{t("emptyTitle")}</p>
          {editable && <button className="cp-btn cp-btn-acc" onClick={() => onCrear()}>{t("addFirstRow")}</button>}
        </div>
      ) : (
        <div className={herramientaId === "rrhh-plan-bienestar" ? "hp-etb-list hp-etb-list-rail" : herramientaId === "prod-checklist-vehiculos" ? "hp-etb-list hp-etb-list-grid" : "hp-etb-list"}>
          {visibles.map((f) => {
            const isRrhh = herramientaId === "rrhh-plan-bienestar";
            const rrhhOrigen = isRrhh ? (f.datos?.origen || "") : "";
            const rrhhAccentColor = isRrhh ? rrhhAccent(rrhhOrigen) : "";
            const rrhhEmpleadosN = isRrhh ? parseArr<Record<string, string>>(f.datos?.empleados).length : 0;
            const rrhhFormacion = isRrhh ? (f.datos?.formacion_obligatoria || "") : "";
            const isVehiculo = cfg.special === "vehiculo-alerta";
            const vehAlertas = isVehiculo ? vehiculoAlertas(f) : [];
            return (
            <div
              className={isRrhh ? "hp-etb-row hp-etb-row-card hp-rrhh-card" : isVehiculo ? "hp-etb-row hp-etb-row-card hp-veh-card" : "hp-etb-row"}
              style={isRrhh ? { "--rrhh-accent": `var(--${rrhhAccentColor})` } as React.CSSProperties : undefined}
              key={f.id}
              onClick={() => { setAbiertoId(f.id); setTab(0); }}
            >
              {isRrhh && (
                <div className="hp-rrhh-card-top">
                  {rrhhOrigen && <span className="hp-rrhh-origen-badge">{rrhhOrigen}</span>}
                  {rrhhFormacion === "Sí — hipótesis, validar con PRL externo" && (
                    <Icon name="alert-triangle" className="hp-rrhh-warn-ico" />
                  )}
                </div>
              )}
              {isVehiculo && (
                <div className="hp-veh-card-top">
                  <span className="hp-veh-ico"><Icon name="car" /></span>
                  {vehAlertas.length > 0 && (
                    <span className="hp-veh-alert-badge" title={vehAlertas.join(" · ")}>
                      <Icon name="alert-triangle" /> {vehAlertas.length}
                    </span>
                  )}
                </div>
              )}
              <div className="hp-etb-row-title">
                <div className="hp-etb-row-name">{f.datos?.[cfg.titleKey] || colTitle?.label || "—"}</div>
                {cfg.subtitleKey && (() => {
                  const subCol = colByKey.get(cfg.subtitleKey);
                  const subVal = f.datos?.[cfg.subtitleKey] || "";
                  if (subVal && subCol?.tipo === "estado") {
                    return <span className={`hp-etb-badge seg-${estadoTono(subVal)}`}>{subVal}</span>;
                  }
                  return <div className="hp-etb-row-sub">{subVal}</div>;
                })()}
              </div>
              {isRrhh && (
                <div className="hp-rrhh-card-badges">
                  <span className="hp-rrhh-emp-count-badge">
                    <Icon name="users" /> {rrhhEmpleadosN} {rrhhEmpleadosN === 1 ? "empleado" : "empleados"}
                  </span>
                  {rrhhFormacion && (
                    <span className={`hp-rrhh-formacion-badge tono-${estadoTono(rrhhFormacion)}`}>{rrhhFormacion.replace("Sí — ", "")}</span>
                  )}
                </div>
              )}
              {isVehiculo && (
                <div className="hp-veh-card-body">
                  <div className="hp-veh-resp"><Icon name="id-card" /> {f.datos?.responsable_actual || "Sin responsable asignado"}</div>
                  <div className="hp-veh-fechas">
                    {(() => {
                      const rev = f.datos?.revision_tecnica;
                      const vencidaRev = rev && !isNaN(Date.parse(rev)) && new Date(rev).getTime() < Date.now();
                      return (
                        <span className={`hp-veh-fecha-chip ${vencidaRev ? "bad" : "ok"}`}>
                          <Icon name="wrench" /> Revisión {rev ? new Date(rev).toLocaleDateString("es-ES") : "sin dato"}
                        </span>
                      );
                    })()}
                    {(() => {
                      const carnet = f.datos?.carnet_vencimiento;
                      const vencidoCarnet = carnet && !isNaN(Date.parse(carnet)) && new Date(carnet).getTime() < Date.now();
                      return (
                        <span className={`hp-veh-fecha-chip ${vencidoCarnet ? "bad" : "ok"}`}>
                          <Icon name="id-card" /> Carnet {carnet ? new Date(carnet).toLocaleDateString("es-ES") : "sin dato"}
                        </span>
                      );
                    })()}
                  </div>
                  <div className="hp-veh-km"><Icon name="gauge" /> {f.datos?.km_actual ? `${Number(f.datos.km_actual).toLocaleString("es-ES")} km` : "Km sin registrar"}</div>
                </div>
              )}
              {!isRrhh && !isVehiculo && cfg.listCols.map((k) => {
                const c = colByKey.get(k);
                if (!c) return null;
                const v = f.datos?.[k] ?? "";
                if (c.tipo === "chips") {
                  const arr = parseArr<string>(v);
                  return (
                    <div className="hp-etb-row-cats" key={k}>
                      {arr.slice(0, 3).map((a) => <span className="hp-etb-cat" key={a}>{a}</span>)}
                    </div>
                  );
                }
                if (c.tipo === "money") return <div className="hp-etb-row-money" key={k}>{ejMoney(ejNum(v))}</div>;
                if (c.tipo === "repetible") {
                  const n = parseArr<Record<string, string>>(v).length;
                  return <div className="hp-etb-row-cell" key={k}>{n} {c.label.toLowerCase()}</div>;
                }
                if (k === "toma_elegida" && v) {
                  return <div className="hp-etb-row-take" key={k} title="Toma elegida (circled take)">● {v}</div>;
                }
                return <div className="hp-etb-row-cell" key={k}>{v || "—"}</div>;
              })}
              {cfg.special === "subvencion-risk" && (() => {
                const r = subvencionRiesgo(f);
                return (
                  <div className={`hp-etb-risk ${r.riesgo ? "bad" : "ok"}`}>
                    {r.pct}% justificado{r.dias !== null ? ` · ${r.dias}d` : ""}
                  </div>
                );
              })()}
              <span className="hp-etb-open">Abrir ›</span>
            </div>
          );})}
        </div>
      )}

      {waterfall && filas.length > 0 && (
        <div className="hp-etb-waterfall">
          <div className="hp-etb-wf-title">Waterfall de recoupment</div>
          {waterfall.map(([tier, info]) => (
            <div className="hp-etb-wf-row" key={tier}>
              <span className="hp-etb-wf-lbl">{tier}</span>
              <span className="hp-etb-wf-nombres">{info.nombres.join(", ")}</span>
              <span className="hp-etb-wf-total">{ejMoney(info.total)}</span>
            </div>
          ))}
        </div>
      )}

      {editable && (
        <div className="hp-actions">
          <button className="cp-btn cp-btn-acc" onClick={() => onCrear()}>{cfg.addLabel}</button>
        </div>
      )}

      {abierta && createPortal(
        <div className="hp-etb-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setAbiertoId(null); }}>
          <div className="hp-etb-modal">
            <button className="hp-etb-close" onClick={() => setAbiertoId(null)}>✕</button>
            <div className="hp-etb-m-head">
              <div className="hp-etb-m-name">{abierta.datos?.[cfg.titleKey] || "—"}</div>
              {editable && <button className="hp-del" onClick={() => { onBorrar(abierta.id); setAbiertoId(null); }}>Eliminar</button>}
            </div>
            <div className="hp-etb-tabs">
              {cfg.tabs.map((tb, i) => (
                <span key={tb.label} className={`hp-etb-tab${tab === i ? " on" : ""}`} onClick={() => setTab(i)}>{tb.label}</span>
              ))}
            </div>
            <div className="hp-etb-pane">
              {cfg.tabs[tab].keys.map((k) => {
                const c = colByKey.get(k);
                if (!c) return null;
                if (c.tipo === "repetible") {
                  return (
                    <div key={k} className="hp-etb-tab-repblock">
                      <span className="hp-etb-rep-label">{c.label}</span>
                      <EntidadRepetible col={c} valor={abierta.datos?.[k] ?? ""} editable={editable} departamento={departamento} herramientaId={herramientaId} filaId={abierta.id} onChange={(v) => set(abierta, k, v)} />
                    </div>
                  );
                }
                return (
                  <EntidadCampo
                    key={k}
                    col={c}
                    valor={abierta.datos?.[k] ?? ""}
                    editable={editable}
                    departamento={departamento}
                    herramientaId={herramientaId}
                    filaId={abierta.id}
                    onChange={(v) => set(abierta, k, v)}
                  />
                );
              })}
            </div>
          </div>
        </div>,
        typeof document !== "undefined" ? document.querySelector(".cp-dash") ?? document.body : (null as unknown as Element)
      )}
    </div>
  );
}

// ---- Panel de KPIs del proyecto ----
// Reemplaza la ficha genérica de campos por un panel: progreso de rodaje,
// presupuesto y páginas como barras, y el resto como tiles de número
// grande. Lo que un ejecutivo proyecta en una reunión.
function KpiDashboard({
  campos,
  fila,
  editable,
  asegurar,
  onGuardar,
}: {
  campos: Columna[];
  fila: Fila | undefined;
  editable: boolean;
  asegurar: () => Promise<Fila>;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
}) {
  const t = useTranslations("hp");
  async function set(key: string, v: string) {
    const f = fila ?? (await asegurar());
    onGuardar(f.id, { ...f.datos, [key]: v }, f);
  }
  const val = (key: string) => fila?.datos?.[key] ?? "";

  const pares: { num: string; den: string; money?: boolean }[] = [
    { num: "dias_rodados", den: "dias_rodaje_total" },
    { num: "presupuesto_ejecutado", den: "presupuesto_total", money: true },
    { num: "paginas_rodadas", den: "paginas_guion" },
  ];
  const campoDe = (key: string) => campos.find((c) => c.key === key);
  const usados = new Set<string>();
  const paresValidos = pares.filter((p) => campoDe(p.num) && campoDe(p.den));
  paresValidos.forEach((p) => { usados.add(p.num); usados.add(p.den); });
  const tiles = campos.filter((c) => !usados.has(c.key));

  function NumInput({ k, cls }: { k: string; cls: string }) {
    return (
      <input
        className={cls}
        type="number"
        defaultValue={val(k)}
        readOnly={!editable}
        placeholder="0"
        onBlur={(e) => set(k, e.target.value)}
      />
    );
  }

  return (
    <div className="hp-kpi">
      {paresValidos.length > 0 && (
        <div className="hp-kpi-progress">
          {paresValidos.map((p) => {
            const n = ejNum(val(p.num));
            const d = ejNum(val(p.den));
            const pct = d > 0 ? Math.min(100, (n / d) * 100) : 0;
            const tono = pct >= 100 ? "ok" : pct >= 60 ? "info" : "warn";
            return (
              <div className="hp-kpi-prog-card" key={p.num}>
                <span className="hp-kpi-prog-label">{campoDe(p.num)?.label}</span>
                <div className="hp-kpi-prog-nums">
                  <NumInput k={p.num} cls="hp-kpi-prog-num" />
                  <span className="hp-kpi-prog-sep">/</span>
                  <NumInput k={p.den} cls="hp-kpi-prog-den" />
                  {p.money && <span className="hp-pre-money-eur">€</span>}
                  <span className={`hp-kpi-prog-pct tono-${tono}`}>{Math.round(pct)}%</span>
                </div>
                <div className="hp-kpi-prog-bar">
                  <div className={`hp-pre-bar-fill tono-${tono}`} style={{ width: `${pct}%` }} />
                </div>
              </div>
            );
          })}
        </div>
      )}
      {tiles.length > 0 && (
        <div className="hp-kpi-tiles">
          {tiles.map((c) => (
            <div className="hp-kpi-tile" key={c.key}>
              <span className="hp-kpi-tile-val-wrap">
                <NumInput k={c.key} cls="hp-kpi-tile-val" />
                {c.tipo === "money" && <span className="hp-pre-money-eur">€</span>}
                {c.key.includes("pct") && <span className="hp-kpi-tile-pct">%</span>}
              </span>
              <span className="hp-kpi-tile-label">{c.label}</span>
            </div>
          ))}
        </div>
      )}
      {!fila && <p className="hp-kpi-hint">{editable ? t("startAddingRow") : t("waitForData")}</p>}
    </div>
  );
}

// ===========================================================================
// Carpeta de archivos por herramienta
// Cada herramienta tiene su propia carpeta en Storage: planos, permisos,
// referencias, PDFs. Viven con la herramienta, no sueltos en Documentos.
// ===========================================================================
function bytesLegibles(n: number): string {
  if (!n) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function CarpetaArchivos({
  departamento,
  herramientaId,
  editable,
}: {
  departamento: string;
  herramientaId: string;
  editable: boolean;
}) {
  const t = useTranslations("hp");
  const [archivos, setArchivos] = useState<{ name: string; size: number; created: string }[]>([]);
  const [cargando, setCargando] = useState(true);
  const [subiendo, setSubiendo] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const prefix = useMemo(() => {
    const projectId = typeof window !== "undefined" ? localStorage.getItem("cinepack-proyecto-id") : null;
    return projectId ? `${projectId}/${safeKey(departamento)}/herramientas/${safeKey(herramientaId)}/_carpeta` : null;
  }, [departamento, herramientaId]);

  const cargar = useCallback(async () => {
    if (!prefix) { setCargando(false); return; }
    setCargando(true);
    const supabase = createClient();
    const { data, error } = await supabase.storage.from("documentos").list(prefix, {
      limit: 200,
      sortBy: { column: "created_at", order: "desc" },
    });
    if (error) { setErr(error.message); setCargando(false); return; }
    setArchivos(
      (data ?? [])
        .filter((o) => o.name !== ".emptyFolderPlaceholder")
        .map((o) => ({ name: o.name, size: (o.metadata?.size as number) ?? 0, created: o.created_at ?? "" }))
    );
    setCargando(false);
  }, [prefix]);

  useEffect(() => { cargar(); }, [cargar]);

  async function subir(file: File) {
    if (!prefix) return;
    setSubiendo(true); setErr(null);
    const supabase = createClient();
    const path = `${prefix}/${Date.now()}-${safeKey(file.name)}`;
    const { error } = await supabase.storage.from("documentos").upload(path, file);
    setSubiendo(false);
    if (error) { setErr(t("uploadError", { msg: error.message })); return; }
    cargar();
  }
  async function abrir(name: string) {
    if (!prefix) return;
    const supabase = createClient();
    const { data } = await supabase.storage.from("documentos").createSignedUrl(`${prefix}/${name}`, 60);
    if (data) window.open(data.signedUrl, "_blank", "noopener,noreferrer");
  }
  async function quitar(name: string) {
    if (!prefix || !window.confirm(t("fileConfirmDelete"))) return;
    const supabase = createClient();
    await supabase.storage.from("documentos").remove([`${prefix}/${name}`]);
    cargar();
  }

  const nombreLimpio = (n: string) => n.replace(/^\d+-/, "");

  return (
    <div className="hp-carpeta">
      <div className="hp-carpeta-head">
        <span className="hp-carpeta-title"><Icon name="folder" size={15} /> {t("filesTitle")}</span>
        <span className="hp-carpeta-count">{archivos.length}</span>
        {editable && (
          <label className="cp-btn cp-btn-acc hp-carpeta-up">
            {subiendo ? t("importing") : <><Icon name="upload" size={13} /> {t("upload")}</>}
            <input type="file" style={{ display: "none" }} disabled={subiendo} onChange={(e) => { const f = e.target.files?.[0]; if (f) subir(f); e.target.value = ""; }} />
          </label>
        )}
      </div>
      {err && <div className="hp-error"><span>⚠ {err}</span><button onClick={() => setErr(null)}><Icon name="x" size={12} /></button></div>}
      {cargando ? (
        <p className="hp-carpeta-empty">{t("saving")}</p>
      ) : archivos.length === 0 ? (
        <div className="hp-carpeta-vacia">
          <span className="hex"></span>
          <p>{t("filesEmpty")}</p>
          {editable && <span className="hp-carpeta-hint">{t("filesHint")}</span>}
        </div>
      ) : (
        <div className="hp-carpeta-grid">
          {archivos.map((a) => (
            <div className="hp-file" key={a.name}>
              <button className="hp-file-open" onClick={() => abrir(a.name)} title={nombreLimpio(a.name)}>
                <Icon name="file-text" size={26} />
                <span className="hp-file-name">{nombreLimpio(a.name)}</span>
                <span className="hp-file-meta">{bytesLegibles(a.size)}</span>
              </button>
              {editable && <button className="hp-file-del" onClick={() => quitar(a.name)} title={t("delete")}><Icon name="x" size={12} /></button>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ===========================================================================
// STRIPBOARD — el corazón de la planificación de rodaje
// No es una tabla: es el orden del día en tiras de colores (convención
// universal: blanco INT-día, azul INT-noche, amarillo EXT-día, verde
// EXT-noche), agrupadas por jornada, con páginas en octavos sumadas por día.
// ===========================================================================
function stripTono(intext: string, dn: string): "intdia" | "intnoche" | "extdia" | "extnoche" {
  const ext = /ext/i.test(intext);
  const noche = /noche|atardecer/i.test(dn);
  if (ext) return noche ? "extnoche" : "extdia";
  return noche ? "intnoche" : "intdia";
}
function octavosDe(paginas: string): number {
  if (!paginas) return 0;
  const m = paginas.trim().match(/^(?:(\d+)\s+)?(?:(\d+)\/8)?$/);
  if (m) return (parseInt(m[1] || "0") * 8) + parseInt(m[2] || "0");
  const soloEnt = paginas.trim().match(/^(\d+)$/);
  if (soloEnt) return parseInt(soloEnt[1]) * 8;
  const soloFrac = paginas.trim().match(/^(\d+)\/8$/);
  if (soloFrac) return parseInt(soloFrac[1]);
  return 0;
}
function octavosAPag(oct: number): string {
  const ent = Math.floor(oct / 8);
  const frac = oct % 8;
  if (ent && frac) return `${ent} ${frac}/8`;
  if (ent) return `${ent}`;
  if (frac) return `${frac}/8`;
  return "0";
}

function StripboardTool({
  columnas,
  filas,
  editable,
  departamento,
  herramientaId,
  onCrear,
  onGuardar,
  onBorrar,
}: {
  columnas: Columna[];
  filas: Fila[];
  editable: boolean;
  departamento: string;
  herramientaId: string;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const [arrastrando, setArrastrando] = useState<string | null>(null);
  const colIntext = columnas.find((c) => c.key === "intext");
  const colDN = columnas.find((c) => c.key === "dianoche");

  function set(f: Fila, key: string, v: string) {
    onGuardar(f.id, { ...f.datos, [key]: v }, f);
  }

  // Control segmentado propio de CINEPACK — reemplaza el <select> nativo
  // (que arrastra el desplegable del SO y rompe la estética). Celdas que se
  // seleccionan, esquinas rectas, mismo lenguaje que las pestañas de la app.
  function Seg({ valor, opciones, onPick, ariaLabel }: { valor: string; opciones: string[]; onPick: (v: string) => void; ariaLabel: string }) {
    return (
      <div className="sb-seg" role="group" aria-label={ariaLabel}>
        {opciones.map((op) => (
          <button
            key={op}
            type="button"
            className={`sb-seg-cell ${valor === op ? "sb-seg-on" : ""}`}
            disabled={!editable}
            onClick={() => onPick(valor === op ? "" : op)}
          >
            {op}
          </button>
        ))}
      </div>
    );
  }
  const ord = (f: Fila) => {
    const o = parseFloat(f.datos?._orden ?? "");
    return isNaN(o) ? (f.orden ?? 0) : o;
  };

  const ordenadas = [...filas].sort((a, b) => ord(a) - ord(b));
  const dias = Array.from(new Set(ordenadas.map((f) => (f.datos?.dia ?? "").trim()))).sort((a, b) =>
    a.localeCompare(b, "es", { numeric: true })
  );

  function moverStrip(f: Fila, dia: string, beforeId: string | null) {
    const enDia = ordenadas.filter((x) => (x.datos?.dia ?? "").trim() === dia && x.id !== f.id);
    const idx = beforeId ? enDia.findIndex((x) => x.id === beforeId) : enDia.length;
    let prev: number, next: number;
    if (enDia.length === 0) { prev = 0; next = 2; }
    else if (idx <= 0) { next = ord(enDia[0]); prev = next - 2; }
    else if (idx >= enDia.length) { prev = ord(enDia[enDia.length - 1]); next = prev + 2; }
    else { prev = ord(enDia[idx - 1]); next = ord(enDia[idx]); }
    onGuardar(f.id, { ...f.datos, dia, _orden: String((prev + next) / 2) }, f);
  }

  function Tira({ f }: { f: Fila }) {
    const tono = stripTono(f.datos?.intext ?? "", f.datos?.dianoche ?? "");
    const elenco = (f.datos?.elenco ?? "").split(/[,\s]+/).filter(Boolean);
    return (
      <div
        className={`sb-strip sb-${tono} ${arrastrando === f.id ? "sb-dragging" : ""}`}
        draggable={editable}
        onDragStart={() => setArrastrando(f.id)}
        onDragEnd={() => setArrastrando(null)}
        onDragOver={(e) => { if (arrastrando && arrastrando !== f.id) e.preventDefault(); }}
        onDrop={(e) => {
          e.preventDefault();
          if (!arrastrando || arrastrando === f.id) return;
          const dragged = filas.find((x) => x.id === arrastrando);
          if (dragged) moverStrip(dragged, (f.datos?.dia ?? "").trim(), f.id);
          setArrastrando(null);
        }}
      >
        <div className="sb-row1">
          {editable && <span className="sb-grip"><Icon name="grip-vertical" size={16} /></span>}
          <input className="sb-escena" defaultValue={f.datos?.escena ?? ""} placeholder="—" readOnly={!editable} onBlur={(e) => set(f, "escena", e.target.value)} />
          <Seg valor={f.datos?.intext ?? ""} opciones={colIntext?.opciones ?? ["INT", "EXT", "INT/EXT"]} onPick={(v) => set(f, "intext", v)} ariaLabel={t("sbIntExt")} />
          <Seg valor={f.datos?.dianoche ?? ""} opciones={colDN?.opciones ?? ["Día", "Noche", "Amanecer", "Atardecer"]} onPick={(v) => set(f, "dianoche", v)} ariaLabel={t("sbDayNight")} />
          <input className="sb-loc" defaultValue={f.datos?.locacion ?? ""} placeholder={t("sbLocation")} readOnly={!editable} onBlur={(e) => set(f, "locacion", e.target.value)} />
          <div className="sb-pag" title={t("sbPages")}>
            <input className="sb-pag-input" defaultValue={f.datos?.paginas ?? ""} placeholder="0/8" readOnly={!editable} onBlur={(e) => set(f, "paginas", e.target.value)} />
            <span className="sb-pag-unit">pág</span>
          </div>
          <div className="sb-elenco" title={t("sbCast")}>
            {elenco.length > 0 ? elenco.map((c, i) => <span className="sb-cast" key={i}>{c}</span>) : <span className="sb-cast-empty">—</span>}
          </div>
          {editable && <button className="sb-del" onClick={() => onBorrar(f.id)} title={t("delete")}><Icon name="x" size={13} /></button>}
        </div>
        <div className="sb-row2">
          <input className="sb-sinopsis" defaultValue={f.datos?.sinopsis ?? ""} placeholder={t("sbSynopsis")} readOnly={!editable} onBlur={(e) => set(f, "sinopsis", e.target.value)} />
          <input className="sb-elenco-edit" defaultValue={f.datos?.elenco ?? ""} placeholder={t("sbCastEdit")} readOnly={!editable} onBlur={(e) => set(f, "elenco", e.target.value)} />
          <div className="sb-ref">
            <ArchivoCell path={f.datos?.ref ?? ""} editable={editable} departamento={departamento} herramientaId={herramientaId} filaId={f.id} colKey="ref" onSave={(v) => set(f, "ref", v)} />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="sb-board">
      <div className="sb-legend">
        <span className="sb-leg"><span className="sb-sw sb-sw-intdia"></span>{t("sbIntDay")}</span>
        <span className="sb-leg"><span className="sb-sw sb-sw-intnoche"></span>{t("sbIntNight")}</span>
        <span className="sb-leg"><span className="sb-sw sb-sw-extdia"></span>{t("sbExtDay")}</span>
        <span className="sb-leg"><span className="sb-sw sb-sw-extnoche"></span>{t("sbExtNight")}</span>
        {editable && (
          <button className="cp-btn cp-btn-acc sb-add" onClick={() => onCrear({ dia: dias[dias.length - 1] || "1" })}>
            <Icon name="plus" size={13} /> {t("sbAddStrip")}
          </button>
        )}
      </div>

      {filas.length === 0 ? (
        <div className="hp-tabla-empty">
          <span className="hex"></span>
          <p>{t("emptyTitle")}</p>
          {editable && <button className="cp-btn cp-btn-acc" onClick={() => onCrear({ dia: "1" })}>{t("sbAddStrip")}</button>}
        </div>
      ) : (
        dias.map((dia) => {
          const fs = ordenadas.filter((f) => (f.datos?.dia ?? "").trim() === dia);
          const oct = fs.reduce((s, f) => s + octavosDe(f.datos?.paginas ?? ""), 0);
          return (
            <div className="sb-day" key={dia || "_sin"}>
              <div
                className="sb-day-banner"
                onDragOver={(e) => { if (arrastrando) e.preventDefault(); }}
                onDrop={(e) => { e.preventDefault(); if (!arrastrando) return; const d = filas.find((x) => x.id === arrastrando); if (d) moverStrip(d, dia, null); setArrastrando(null); }}
              >
                <span className="sb-day-n">{dia ? t("sbDay", { n: dia }) : t("sbNoDay")}</span>
                <span className="sb-day-totals">{t("sbDayTotals", { escenas: fs.length, pag: octavosAPag(oct) })}</span>
              </div>
              {fs.map((f) => <Tira f={f} key={f.id} />)}
            </div>
          );
        })
      )}
    </div>
  );
}

// ---- Parte de producción diario — el documento maestro del día ----
// Reemplaza la ficha genérica de campos por un parte: cómo fue la jornada
// (horario + horas extra), qué se logró (escenas/páginas/figuración como
// cifras grandes), incidencias destacadas y firmas de cierre.
// Un DPR (Daily Production Report) real es uno por jornada — antes esto era
// una "ficha" de un solo registro (servía para UN día nada más). Ahora es
// tablero: una tarjeta resumen por jornada, que se expande a la misma ficha
// rica de siempre. El historial de tarjetas ES el log, no hace falta una
// tabla aparte para eso.
function ParteDiarioBoard({
  columnas,
  filas,
  editable,
  onCrear,
  onGuardar,
  onBorrar,
}: {
  columnas: Columna[];
  filas: Fila[];
  editable: boolean;
  onCrear: () => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const [abierta, setAbierta] = useState<string | null>(null);
  const ordenadas = [...filas].sort((a, b) => (b.datos?.fecha ?? "").localeCompare(a.datos?.fecha ?? ""));
  const fila = ordenadas.find((f) => f.id === abierta) ?? null;
  const lbl = (k: string) => columnas.find((c) => c.key === k)?.label ?? k;

  function set(f: Fila, key: string, v: string) {
    onGuardar(f.id, { ...f.datos, [key]: v }, f);
  }

  return (
    <div className="pd-wrap">
      {ordenadas.length === 0 && <div className="pd-empty">{t("waitForData")}</div>}
      <div className="pd-grid">
        {ordenadas.map((f) => {
          const d = f.datos ?? {};
          const horasExtra = ejNum(d.horas_extra ?? "");
          return (
            <button type="button" className="pd-card" key={f.id} onClick={() => setAbierta(f.id)}>
              <div className="pd-card-head">
                <span className="pd-pill">{d.dia ? t("sbDay", { n: d.dia }) : t("pdTitle")}</span>
                <span className="pd-card-fecha">{d.fecha || "—"}</span>
              </div>
              <div className="pd-card-loc">{d.locacion || "—"}</div>
              <div className="pd-card-stats">
                <span>{d.escenas_rodadas || "0"} {lbl("escenas_rodadas")}</span>
                <span>{d.paginas_rodadas || "0"} {lbl("paginas_rodadas")}</span>
                {horasExtra > 0 && <span className="pd-card-extra">{horasExtra} {lbl("horas_extra")}</span>}
                {(d.accidentes || d.retrasos) && <span className="pd-card-alerta">{t("pdIncidents")}</span>}
              </div>
            </button>
          );
        })}
      </div>
      {editable && <div className="hp-actions"><button className="cp-btn cp-btn-acc" onClick={onCrear}>{t("pdAddDay")}</button></div>}

      {fila && (
        <div className="gdes-overlay" onClick={() => setAbierta(null)}>
          <div className="pd-detail" onClick={(e) => e.stopPropagation()}>
            <ParteDiarioDetalle
              columnas={columnas}
              fila={fila}
              editable={editable}
              onSet={(k, v) => set(fila, k, v)}
              onCerrar={() => setAbierta(null)}
              onBorrar={editable ? () => { onBorrar(fila.id); setAbierta(null); } : undefined}
            />
          </div>
        </div>
      )}
    </div>
  );
}

function ParteDiarioDetalle({
  columnas,
  fila,
  editable,
  onSet,
  onCerrar,
  onBorrar,
}: {
  columnas: Columna[];
  fila: Fila;
  editable: boolean;
  onSet: (key: string, v: string) => void;
  onCerrar: () => void;
  onBorrar?: () => void;
}) {
  const t = useTranslations("hp");
  const v = (k: string) => fila.datos?.[k] ?? "";
  const lbl = (k: string) => columnas.find((c) => c.key === k)?.label ?? k;
  const horasExtra = ejNum(v("horas_extra"));

  function Campo({ k, cls, type }: { k: string; cls: string; type?: string }) {
    return (
      <input className={cls} type={type ?? "text"} defaultValue={v(k)} readOnly={!editable} placeholder="—" onBlur={(e) => onSet(k, e.target.value)} />
    );
  }
  function Stat({ k }: { k: string }) {
    return (
      <div className="pd-stat">
        <Campo k={k} cls="pd-stat-v" />
        <span className="pd-stat-l">{lbl(k)}</span>
      </div>
    );
  }
  function Incidencia({ k, tono }: { k: string; tono: "bad" | "warn" }) {
    return (
      <label className={`pd-inc tono-${tono}`}>
        <span className="pd-inc-l">{lbl(k)}</span>
        <textarea defaultValue={v(k)} readOnly={!editable} rows={2} placeholder="—" onBlur={(e) => onSet(k, e.target.value)} />
      </label>
    );
  }

  return (
    <div className="pd">
      <div className="pd-head">
        <span className="pd-pill">{t("pdTitle")}</span>
        <div className="pd-head-row">
          <div className="pd-metric"><span className="pd-metric-l">{lbl("fecha")}</span><Campo k="fecha" cls="pd-metric-v" type="date" /></div>
          <div className="pd-metric"><span className="pd-metric-l">{lbl("dia")}</span><Campo k="dia" cls="pd-metric-v" /></div>
          <div className="pd-metric pd-metric-grow"><span className="pd-metric-l">{lbl("locacion")}</span><Campo k="locacion" cls="pd-metric-v" /></div>
          <button type="button" className="gdes-close" onClick={onCerrar} aria-label={t("close")}>✕</button>
        </div>
      </div>

      <div className="pd-jornada">
        <div className="pd-time"><Icon name="clock" size={15} /><Campo k="hora_inicio" cls="pd-time-v" /><span className="pd-time-arrow">→</span><Campo k="hora_fin" cls="pd-time-v" /></div>
        <label className={`pd-extra ${horasExtra > 0 ? "pd-extra-on" : ""}`}>
          <span>{lbl("horas_extra")}</span>
          <Campo k="horas_extra" cls="pd-extra-v" type="number" />
        </label>
      </div>

      <div className="pd-stats">
        <Stat k="escenas_rodadas" />
        <Stat k="paginas_rodadas" />
        <Stat k="paginas_pendientes" />
        <Stat k="extras" />
      </div>

      <div className="pd-incs">
        <Incidencia k="accidentes" tono="bad" />
        <Incidencia k="retrasos" tono="warn" />
      </div>

      <label className="pd-notas-wrap">
        <span className="pd-sec-l"><Icon name="file-text" size={13} /> {lbl("notas")}</span>
        <textarea className="pd-notas" defaultValue={v("notas")} readOnly={!editable} rows={3} placeholder="—" onBlur={(e) => onSet("notas", e.target.value)} />
      </label>

      <div className="pd-firmas">
        <label className="pd-firma"><span>{lbl("firma_dir")}</span><Campo k="firma_dir" cls="pd-firma-v" /></label>
        <label className="pd-firma"><span>{lbl("firma_prod")}</span><Campo k="firma_prod" cls="pd-firma-v" /></label>
      </div>

      {onBorrar && <div className="hp-actions"><button className="btn" onClick={onBorrar}>{t("delete")}</button></div>}
    </div>
  );
}

// ---- Transporte — tablero de despacho de vehículos ----
// Cada vehículo es un despacho: ruta origen→destino, conductor, pasajeros,
// salida→llegada y estado. Se lee como una hoja de movimientos, no una tabla.
function TransporteBoard({
  columnas,
  filas,
  editable,
  departamento,
  herramientaId,
  onCrear,
  onGuardar,
  onBorrar,
}: {
  columnas: Columna[];
  filas: Fila[];
  editable: boolean;
  departamento: string;
  herramientaId: string;
  onCrear: () => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const label = (k: string) => columnas.find((c) => c.key === k)?.label ?? k;
  const colEstado = columnas.find((c) => c.tipo === "estado");
  const colParadas = columnas.find((c) => c.tipo === "repetible" && c.key === "paradas");
  const colNotas = columnas.find((c) => c.tipo === "largo" && c.key !== "pasajeros");
  const kSalida = columnas.find((c) => c.key === "hora_salida" || c.key === "salida")?.key ?? "hora_salida";
  const kLlegada = columnas.find((c) => c.key === "hora_llegada" || c.key === "llegada")?.key ?? "hora_llegada";
  const hasConductor = columnas.some((c) => c.key === "conductor");
  function set(f: Fila, k: string, v: string) {
    onGuardar(f.id, { ...f.datos, [k]: v }, f);
  }
  const ordenadas = [...filas].sort((a, b) => (a.datos?.[kSalida] ?? "").localeCompare(b.datos?.[kSalida] ?? ""));

  function Tarjeta(f: Fila) {
    return (
      <div className="tr-card" key={f.id}>
        <div className="tr-head">
          <span className="tr-veh-ico"><Icon name="map-pin" size={15} /></span>
          <input className="tr-veh" defaultValue={f.datos?.vehiculo ?? ""} placeholder={label("vehiculo")} readOnly={!editable} onBlur={(e) => set(f, "vehiculo", e.target.value)} />
          {colEstado && <EstadoSeg valor={f.datos?.[colEstado.key] ?? ""} opciones={colEstado.opciones ?? []} onPick={(v) => set(f, colEstado.key, v)} editable={editable} chip color />}
          {editable && <button className="od-x" onClick={() => onBorrar(f.id)} title={t("delete")}><Icon name="x" size={13} /></button>}
        </div>
        <div className="tr-route">
          <input className="tr-loc" defaultValue={f.datos?.origen ?? ""} placeholder={label("origen")} readOnly={!editable} onBlur={(e) => set(f, "origen", e.target.value)} />
          <span className="tr-arrow"><Icon name="arrow-right" size={15} /></span>
          <input className="tr-loc" defaultValue={f.datos?.destino ?? ""} placeholder={label("destino")} readOnly={!editable} onBlur={(e) => set(f, "destino", e.target.value)} />
        </div>
        <div className="tr-meta">
          <span className="tr-time"><Icon name="clock" size={13} /><input defaultValue={f.datos?.[kSalida] ?? ""} placeholder={label(kSalida)} readOnly={!editable} onBlur={(e) => set(f, kSalida, e.target.value)} /><span className="tr-time-arrow">→</span><input defaultValue={f.datos?.[kLlegada] ?? ""} placeholder={label(kLlegada)} readOnly={!editable} onBlur={(e) => set(f, kLlegada, e.target.value)} /></span>
        </div>
        {colParadas && (
          <div className="tr-paradas">
            <span className="hp-etb-rep-label">{colParadas.label}</span>
            <EntidadRepetible
              col={colParadas}
              valor={f.datos?.[colParadas.key] ?? ""}
              editable={editable}
              departamento={departamento}
              herramientaId={herramientaId}
              filaId={f.id}
              onChange={(v) => set(f, colParadas.key, v)}
            />
          </div>
        )}
        <div className="tr-people">
          {hasConductor && <label className="tr-field"><span>{label("conductor")}</span><input defaultValue={f.datos?.conductor ?? ""} readOnly={!editable} onBlur={(e) => set(f, "conductor", e.target.value)} /></label>}
          <label className="tr-field"><span>{label("pasajeros")}</span><input defaultValue={f.datos?.pasajeros ?? ""} readOnly={!editable} onBlur={(e) => set(f, "pasajeros", e.target.value)} /></label>
        </div>
        {colNotas && (
          <textarea className="tr-notas" defaultValue={f.datos?.[colNotas.key] ?? ""} placeholder={colNotas.label} readOnly={!editable} rows={1} onBlur={(e) => set(f, colNotas.key, e.target.value)} />
        )}
      </div>
    );
  }

  return (
    <div className="tr-board">
      {filas.length === 0 ? (
        <div className="hp-tabla-empty">
          <span className="hex"></span>
          <p>{t("emptyTitle")}</p>
          {editable && <button className="cp-btn cp-btn-acc" onClick={onCrear}>{t("addRow")}</button>}
        </div>
      ) : (
        <>
          <div className="tr-grid">{ordenadas.map(Tarjeta)}</div>
          {editable && <button className="cp-btn cp-btn-acc tr-add" onClick={onCrear}><Icon name="plus" size={13} /> {t("addRow")}</button>}
        </>
      )}
    </div>
  );
}

// ---- Catering — servicio de comidas por jornada ----
const CATERING_IDS = new Set(["prod-catering-general"]);
function CateringBoard({
  columnas,
  filas,
  editable,
  onCrear,
  onGuardar,
  onBorrar,
}: {
  columnas: Columna[];
  filas: Fila[];
  editable: boolean;
  onCrear: () => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const label = (k: string) => columnas.find((c) => c.key === k)?.label ?? k;
  function set(f: Fila, k: string, v: string) {
    onGuardar(f.id, { ...f.datos, [k]: v }, f);
  }
  const colWhen = columnas.find((c) => c.key === "jornada" || c.key === "fecha") ?? columnas[0];
  const colServicio = columnas.find((c) => c.tipo === "estado" && c.key === "servicio");
  const colEstado = columnas.find((c) => c.tipo === "estado" && c.key === "estado");
  const colComensales = columnas.find((c) => c.key === "comensales" || c.key === "personas");
  const colMenu = columnas.find((c) => c.key === "menu");
  const colEspeciales = columnas.find((c) => c.key === "especiales");
  const colHora = columnas.find((c) => /^hora/.test(c.key));
  const colCoste = columnas.find((c) => c.tipo === "money");
  const colProveedor = columnas.find((c) => c.key === "proveedor");

  function Tarjeta(f: Fila) {
    return (
      <div className="ct-card" key={f.id}>
        <div className="ct-head">
          <input className="ct-when" type={colWhen?.tipo === "fecha" ? "date" : "text"} defaultValue={f.datos?.[colWhen.key] ?? ""} placeholder={colWhen?.label} readOnly={!editable} onBlur={(e) => set(f, colWhen.key, e.target.value)} />
          {colServicio && <EstadoSeg valor={f.datos?.[colServicio.key] ?? ""} opciones={colServicio.opciones ?? []} onPick={(v) => set(f, colServicio.key, v)} editable={editable} chip />}
          {colEstado && <EstadoSeg valor={f.datos?.[colEstado.key] ?? ""} opciones={colEstado.opciones ?? []} onPick={(v) => set(f, colEstado.key, v)} editable={editable} chip color />}
          {editable && <button className="od-x" onClick={() => onBorrar(f.id)} title={t("delete")}><Icon name="x" size={13} /></button>}
        </div>
        <div className="ct-body">
          {colComensales && (
            <div className="ct-comensales">
              <Icon name="users" size={16} />
              <input defaultValue={f.datos?.[colComensales.key] ?? ""} type="number" readOnly={!editable} placeholder="0" onBlur={(e) => set(f, colComensales.key, e.target.value)} />
              <span>{label(colComensales.key)}</span>
            </div>
          )}
          <div className="ct-meta">
            {colHora && <span className="ct-hora"><Icon name="clock" size={13} /><input defaultValue={f.datos?.[colHora.key] ?? ""} readOnly={!editable} placeholder={label(colHora.key)} onBlur={(e) => set(f, colHora.key, e.target.value)} /></span>}
            {colCoste && <span className="ct-coste"><input type="number" defaultValue={f.datos?.[colCoste.key] ?? ""} readOnly={!editable} placeholder="0" onBlur={(e) => set(f, colCoste.key, e.target.value)} />€</span>}
          </div>
        </div>
        {colMenu && (
          <label className="ct-menu"><span>{label(colMenu.key)}</span><textarea defaultValue={f.datos?.[colMenu.key] ?? ""} readOnly={!editable} rows={2} placeholder="—" onBlur={(e) => set(f, colMenu.key, e.target.value)} /></label>
        )}
        {colEspeciales && (
          <label className="ct-esp"><span><Icon name="alert-triangle" size={12} /> {label(colEspeciales.key)}</span><textarea defaultValue={f.datos?.[colEspeciales.key] ?? ""} readOnly={!editable} rows={1} placeholder="—" onBlur={(e) => set(f, colEspeciales.key, e.target.value)} /></label>
        )}
        {colProveedor && (
          <label className="ct-prov"><span>{label(colProveedor.key)}</span><input defaultValue={f.datos?.[colProveedor.key] ?? ""} readOnly={!editable} onBlur={(e) => set(f, colProveedor.key, e.target.value)} /></label>
        )}
      </div>
    );
  }

  return (
    <div className="ct-board">
      {filas.length === 0 ? (
        <div className="hp-tabla-empty">
          <span className="hex"></span>
          <p>{t("emptyTitle")}</p>
          {editable && <button className="cp-btn cp-btn-acc" onClick={onCrear}>{t("addRow")}</button>}
        </div>
      ) : (
        <>
          <div className="ct-grid">{filas.map(Tarjeta)}</div>
          {editable && <button className="cp-btn cp-btn-acc tr-add" onClick={onCrear}><Icon name="plus" size={13} /> {t("addRow")}</button>}
        </>
      )}
    </div>
  );
}

// ---- Plan semanal — jornadas de la semana como tarjetas ----
function PlanSemanaBoard({
  columnas,
  filas,
  editable,
  onCrear,
  onGuardar,
  onBorrar,
}: {
  columnas: Columna[];
  filas: Fila[];
  editable: boolean;
  onCrear: () => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const label = (k: string) => columnas.find((c) => c.key === k)?.label ?? k;
  const colEstado = columnas.find((c) => c.tipo === "estado");
  const colNotas = columnas.find((c) => c.tipo === "largo");
  const kLoc = columnas.find((c) => c.key === "localizacion" || c.key === "locacion")?.key ?? "localizacion";
  const kFin = columnas.find((c) => c.key === "hora_fin_estimada" || c.key === "hora_fin")?.key ?? "hora_fin_estimada";
  const hasCrew = columnas.some((c) => c.key === "crew_necesario");
  const hasExtras = columnas.some((c) => c.key === "extras_necesarios");
  function set(f: Fila, k: string, v: string) {
    onGuardar(f.id, { ...f.datos, [k]: v }, f);
  }
  const ordenadas = [...filas].sort((a, b) => (a.datos?.dia ?? "").localeCompare(b.datos?.dia ?? "", "es", { numeric: true }));

  function Tarjeta(f: Fila) {
    const estadoVal = colEstado ? f.datos?.[colEstado.key] ?? "" : "";
    return (
      <div className={`ps-card tono-${estadoTono(estadoVal)}`} key={f.id}>
        <div className="ps-head">
          <input className="ps-dia" defaultValue={f.datos?.dia ?? ""} placeholder={label("dia")} readOnly={!editable} onBlur={(e) => set(f, "dia", e.target.value)} />
          {colEstado && <EstadoSeg valor={estadoVal} opciones={colEstado.opciones ?? []} onPick={(v) => set(f, colEstado.key, v)} editable={editable} chip color />}
          {editable && <button className="od-x" onClick={() => onBorrar(f.id)} title={t("delete")}><Icon name="x" size={13} /></button>}
        </div>
        <input className="ps-loc" defaultValue={f.datos?.[kLoc] ?? ""} placeholder={label(kLoc)} readOnly={!editable} onBlur={(e) => set(f, kLoc, e.target.value)} />
        <input className="ps-esc" defaultValue={f.datos?.escenas ?? ""} placeholder={label("escenas")} readOnly={!editable} onBlur={(e) => set(f, "escenas", e.target.value)} />
        {(hasCrew || hasExtras) && (
          <div className="ps-counts">
            {hasCrew && <span className="ps-count"><Icon name="users" size={13} /><input type="number" defaultValue={f.datos?.crew_necesario ?? ""} readOnly={!editable} placeholder="0" onBlur={(e) => set(f, "crew_necesario", e.target.value)} /><span>{label("crew_necesario")}</span></span>}
            {hasExtras && <span className="ps-count"><input type="number" defaultValue={f.datos?.extras_necesarios ?? ""} readOnly={!editable} placeholder="0" onBlur={(e) => set(f, "extras_necesarios", e.target.value)} /><span>{label("extras_necesarios")}</span></span>}
          </div>
        )}
        <div className="ps-time"><Icon name="clock" size={13} /><input defaultValue={f.datos?.hora_inicio ?? ""} readOnly={!editable} placeholder={label("hora_inicio")} onBlur={(e) => set(f, "hora_inicio", e.target.value)} /><span className="tr-time-arrow">→</span><input defaultValue={f.datos?.[kFin] ?? ""} readOnly={!editable} placeholder={label(kFin)} onBlur={(e) => set(f, kFin, e.target.value)} /></div>
        {colNotas && <textarea className="ps-notas" defaultValue={f.datos?.[colNotas.key] ?? ""} placeholder={colNotas.label} readOnly={!editable} rows={1} onBlur={(e) => set(f, colNotas.key, e.target.value)} />}
      </div>
    );
  }

  return (
    <div className="ps-board">
      {filas.length === 0 ? (
        <div className="hp-tabla-empty">
          <span className="hex"></span>
          <p>{t("emptyTitle")}</p>
          {editable && <button className="cp-btn cp-btn-acc" onClick={onCrear}>{t("addRow")}</button>}
        </div>
      ) : (
        <>
          <div className="ps-grid">{ordenadas.map(Tarjeta)}</div>
          {editable && <button className="cp-btn cp-btn-acc tr-add" onClick={onCrear}><Icon name="plus" size={13} /> {t("addRow")}</button>}
        </>
      )}
    </div>
  );
}

// ---- Tabla con registro de intervenciones ----
const ITEMS_POR_PAG = 50;

// Ancho por defecto de cada columna según su tipo (px). El <col> del colgroup
// lo usa como ancho base; el usuario lo pisa arrastrando (colWidths). Con
// esto el <col> gobierna el ancho y las celdas NO llevan width inline —
// permite mover la columna en vivo tocando un solo elemento por frame.
function anchoDefectoCol(c: Columna): number {
  switch (c.tipo) {
    case "largo": return 220;
    case "num": case "money": return 110;
    case "fecha": return 130;
    case "estado": return 140;
    case "archivo": case "link": return 150;
    default: return 150;
  }
}

// Ancho de la columna angosta de número de fila (`referenciasEstiloExcel`).
const GUTTER_W = 26;

// Letra de columna estilo Excel a partir de un índice 0-based: 0→A, 25→Z,
// 26→AA... (conversión base-26 sin cero, igual que la numeración de Excel).
function excelCol(idx: number): string {
  let n = idx + 1;
  let s = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

// ---- Fórmulas estilo Excel — TablaTool.permitirFormulas.
// Fase 1: aritmética entre celdas + SUM/AVERAGE sobre un rango.
// Fase 2: MIN/MAX sobre un rango + referencias a OTRO capítulo ("03!E5",
// "sheet!celda" al estilo Excel — 03 es el número de capítulo, no una
// pestaña de Excel real). Referencias tipo "E2": letra de columna (según
// excelCol, 0-based) + número de fila (1-based, igual al que se ve en la
// columna de número de fila de `referenciasEstiloExcel`).

// "E2" → col 4, row 1 (0-based). "03!E2" → mismo + sheet 3 (el capítulo).
// null si no matchea ninguno de los dos patrones.
function pcParseRef(ref: string): { col: number; row: number; sheet?: number } | null {
  const m = ref.match(/^(?:(\d+)!)?([A-Za-z]+)(\d+)$/);
  if (!m) return null;
  let col = 0;
  for (const ch of m[2].toUpperCase()) col = col * 26 + (ch.charCodeAt(0) - 64);
  return { col: col - 1, row: parseInt(m[3], 10) - 1, sheet: m[1] !== undefined ? parseInt(m[1], 10) : undefined };
}

// Evalúa una fórmula ("=E2*3", "=SUM(E2:E5)", "=03!E2*2") contra un resolver
// que da el valor numérico de una celda (col, row 0-based; sheet = número de
// capítulo si la referencia cruza a otro). `resolver` es responsable de
// manejar referencias circulares (recibe el mismo Set de "visitados" que
// arrancó la evaluación). Devuelve null si la fórmula es inválida o el
// resultado no es un número finito — la celda muestra "¡ERROR!" en ese caso.
function pcEvalFormula(formula: string, resolver: (col: number, row: number, sheet?: number) => number): number | null {
  const expr = formula.trim().replace(/^=/, "");
  if (!expr) return null;
  const refRango = /(?:(\d+)!)?([A-Za-z]+\d+)\s*:\s*(?:\d+!)?([A-Za-z]+\d+)/.source;
  const conFunciones = expr.replace(new RegExp(`\\b(SUM|AVERAGE|MIN|MAX)\\(\\s*${refRango}\\s*\\)`, "gi"), (_m, fnRaw, sheetStr, a, b) => {
    const fn = String(fnRaw).toUpperCase();
    const sheet = sheetStr !== undefined ? parseInt(sheetStr, 10) : undefined;
    const ra = pcParseRef(a), rb = pcParseRef(b);
    if (!ra || !rb) return "0";
    const c0 = Math.min(ra.col, rb.col), c1 = Math.max(ra.col, rb.col);
    const r0 = Math.min(ra.row, rb.row), r1 = Math.max(ra.row, rb.row);
    const vals: number[] = [];
    for (let c = c0; c <= c1; c++) for (let r = r0; r <= r1; r++) vals.push(resolver(c, r, sheet));
    if (!vals.length) return "0";
    const suma = vals.reduce((s, v) => s + v, 0);
    switch (fn) {
      case "SUM": return String(suma);
      case "AVERAGE": return String(suma / vals.length);
      case "MIN": return String(Math.min(...vals));
      case "MAX": return String(Math.max(...vals));
      default: return "0";
    }
  });
  const conRefs = conFunciones.replace(/\b(?:\d+!)?[A-Za-z]+\d+\b/g, (ref) => {
    const r = pcParseRef(ref);
    return r ? String(resolver(r.col, r.row, r.sheet)) : "0";
  });
  // Después de resolver funciones y referencias solo deberían quedar números
  // y operadores aritméticos — si queda cualquier otra cosa (una letra suelta,
  // un nombre de función mal escrito) se rechaza en vez de evaluarlo.
  if (!/^[\d\s+\-*/().]*$/.test(conRefs)) return null;
  try {
    // eslint-disable-next-line no-new-func
    const val = Function(`"use strict"; return (${conRefs});`)();
    return typeof val === "number" && isFinite(val) ? val : null;
  } catch {
    return null;
  }
}

export function TablaTool({
  columnas,
  filas,
  editable,
  fullName,
  departamento,
  herramientaId,
  herramientaNombre,
  onCrear,
  onDuplicar,
  onGuardar,
  onBorrar,
  onAgregarColumna,
  onImportarCSV,
  moneda,
  onCambiarMoneda,
  columnasCongeladas = 1,
  valoresComputados,
  agruparPor,
  ocultarSeleccion,
  referenciasEstiloExcel,
  permitirFormulas,
  filasGlobales,
}: {
  columnas: Columna[];
  filas: Fila[];
  editable: boolean;
  fullName: string;
  departamento: string;
  herramientaId: string;
  herramientaNombre: string;
  onCrear: () => void;
  onDuplicar?: (fila: Fila) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
  onAgregarColumna: (label: string, tipo?: ColTipo) => void;
  onImportarCSV?: (rows: Record<string, string>[]) => Promise<void>;
  moneda?: string;
  onCambiarMoneda?: (v: string) => void;
  // Cuántas columnas iniciales quedan fijas (position:sticky) al scrollear
  // horizontalmente. Por defecto 1 (la primera); Presupuesto pasa 2 para no
  // perder de vista con qué concepto/departamento está asociado el gasto al
  // scrollear hacia las columnas de importe.
  columnasCongeladas?: number;
  // Valor de celda calculado en vivo a partir de la fila y su posición
  // (índice dentro de `filasFiltradas`, ya con el orden real aplicado —
  // arrastre incluido), en vez de leer `datos[key]`. Se usa para columnas
  // como el código de Subgrupo de Presupuesto ("03.01"), que no se guardan
  // como texto sino que dependen 100% del orden de las filas — así se
  // recalculan solas ante cualquier arrastre, sin persistir nada ni
  // arriesgarse a que el guardado de OTRA celda de la misma fila escriba un
  // valor calculado como si fuera dato real.
  valoresComputados?: Record<string, (f: Fila, idx: number) => string>;
  // Nombre de columna por la que se agrupa visualmente con una fila
  // divisoria (más baja, ajustada al texto) cada vez que cambia el valor
  // respecto a la fila anterior — ej. Departamento en Presupuesto.
  agruparPor?: string;
  // Saca la columna de checkbox (selección por fila + "eliminar seleccionadas")
  // — Presupuesto no la necesita, ya tiene borrado por fila (columna de
  // acciones, congelada) y no gana nada con selección múltiple acá.
  ocultarSeleccion?: boolean;
  // Suma, de forma sutil, una fila de letras de columna (A, B, C...) arriba
  // de los encabezados y una columna angosta de número de fila a la
  // izquierda — igual referencia que un Excel. Preparación para poder
  // escribir fórmulas que referencien celdas ("=E2*3") más adelante.
  referenciasEstiloExcel?: boolean;
  // Fase 1 de fórmulas: aritmética entre celdas + SUM/AVERAGE sobre un rango,
  // en columnas "money". Requiere `referenciasEstiloExcel` (las referencias
  // "E2" solo tienen sentido con las letras/números visibles).
  permitirFormulas?: boolean;
  // Todas las filas del presupuesto (todos los capítulos, misma variante) —
  // solo para resolver referencias de fórmula a OTRO capítulo ("03!E5",
  // Fase 2). `filas` sigue siendo nada más que la pestaña/capítulo abierto.
  filasGlobales?: Fila[];
}) {
  const t = useTranslations("hp");
  // ── Estados existentes ──────────────────────────────────────────────────
  const [draft, setDraft] = useState<Record<string, Record<string, string>>>({});
  // Celda con foco actual, solo relevante con `permitirFormulas` — alimenta
  // la barra "fx" que reemplaza al buscador (espacio muerto en Presupuesto:
  // capítulos de ~20 filas, no hace falta buscar).
  const [celdaFoco, setCeldaFoco] = useState<{ filaId: string; colKey: string } | null>(null);
  const [busqueda, setBusqueda] = useState("");
  const [sortKey, setSortKey] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const [filtros, setFiltros] = useState<Record<string, string>>({});
  const [seleccionadas, setSeleccionadas] = useState<Set<string>>(new Set());
  const [expandida, setExpandida] = useState(false);
  // ── Estados nuevos (20 funciones Excel) ────────────────────────────────
  const [sortKey2, setSortKey2] = useState<string | null>(null);
  const [sortDir2, setSortDir2] = useState<"asc" | "desc">("asc");
  const [hiddenCols, setHiddenCols] = useState<Set<string>>(new Set());
  const [colWidths, setColWidths] = useState<Record<string, number>>({});
  const [rowHeights, setRowHeights] = useState<Record<string, number>>({});
  const [compacto, setCompacto] = useState(false);
  const [pagina, setPagina] = useState(0);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [nuevaColOpen, setNuevaColOpen] = useState(false);
  const [nuevaColLabel, setNuevaColLabel] = useState("");
  const [nuevaColTipo, setNuevaColTipo] = useState<ColTipo>("texto");
  const [batchCol, setBatchCol] = useState("");
  const [batchVal, setBatchVal] = useState("");
  const [showExtStats, setShowExtStats] = useState(false);
  const [importando, setImportando] = useState(false);
  // Integración real nivel 2 (ronda 2, 25/11/2026), solo para
  // dir-control-horarios-1ad, columna escena_setup: validación liviana de
  // substring contra GENERAL_PLAN_RODAJE.escenas (texto libre). Nunca
  // bloquea el guardado, solo pinta un icono de ayuda. null = sin verificar
  // todavía, undefined (ausente) = plan de rodaje sin cargar.
  const [planEscenasTexto, setPlanEscenasTexto] = useState<string[] | null>(null);
  const [escenaSetupCheck, setEscenaSetupCheck] = useState<Record<string, "ok" | "alerta">>({});
  async function verificarEscenaSetup(filaId: string, valor: string) {
    if (herramientaId !== "dir-control-horarios-1ad") return;
    const texto = valor.trim();
    if (!texto) {
      setEscenaSetupCheck((prev) => { const n = { ...prev }; delete n[filaId]; return n; });
      return;
    }
    let plan = planEscenasTexto;
    if (plan === null) {
      try {
        const projectId = typeof window !== "undefined" ? localStorage.getItem("cinepack-proyecto-id") : null;
        if (!projectId) return;
        const supabase = createClient();
        const { data } = await supabase
          .from("herramienta_filas")
          .select("datos")
          .eq("project_id", projectId)
          .eq("herramienta_id", "gen-plan-rodaje");
        plan = (data ?? []).map((r) => (r.datos as Record<string, string>)?.escenas ?? "").filter(Boolean);
        setPlanEscenasTexto(plan);
      } catch {
        return;
      }
    }
    if (!plan.length) {
      // Sin plan de rodaje todavía: no se muestra ni error ni alerta.
      setEscenaSetupCheck((prev) => { const n = { ...prev }; delete n[filaId]; return n; });
      return;
    }
    const buscado = texto.split("/")[0].trim().toLowerCase();
    const encontrada = plan.some((escenasJornada) => escenasJornada.toLowerCase().includes(buscado));
    setEscenaSetupCheck((prev) => ({ ...prev, [filaId]: encontrada ? "ok" : "alerta" }));
  }
  const [showLastEdit, setShowLastEdit] = useState(false);

  const tableRef = useRef<HTMLTableElement>(null);
  const importInputRef = useRef<HTMLInputElement>(null);
  const resizingRef = useRef<{key: string; startX: number; startW: number} | null>(null);
  const resizingRowRef = useRef<{id: string; startY: number; startH: number} | null>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [wrapMaxH, setWrapMaxH] = useState(480);

  // .hp-table-wrap es su propio contenedor de scroll (ver dashboard.css) con
  // una altura acotada al espacio real que queda hasta el fondo del
  // viewport — no un valor fijo adivinado, porque cuánto "chrome" hay arriba
  // (tabs de departamento, header del panel, etc.) varía según dónde esté
  // montada la herramienta. Se mide en vivo con getBoundingClientRect y se
  // recalcula al scrollear/resize — el mismo patrón que usa un toolbar
  // sticky para "llenar el resto de la pantalla".
  useEffect(() => {
    if (expandida) return; // en pantalla completa el CSS ya lo resuelve con flex
    function recalc() {
      const el = wrapRef.current;
      if (!el) return;
      const top = el.getBoundingClientRect().top;
      setWrapMaxH(Math.max(240, Math.floor(window.innerHeight - top - 16)));
    }
    recalc();
    const raf = requestAnimationFrame(recalc);
    window.addEventListener("scroll", recalc, { passive: true });
    window.addEventListener("resize", recalc);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("scroll", recalc);
      window.removeEventListener("resize", recalc);
    };
  }, [expandida]);

  // Columnas visibles (sin ocultas)
  const visibleCols = useMemo(() => columnas.filter(c => !hiddenCols.has(c.key)), [columnas, hiddenCols]);

  // Offset acumulado (px) de una columna congelada = suma de anchos de las
  // congeladas anteriores — cada una necesita su propio `left` para apilarse
  // una al lado de la otra en vez de superponerse todas en left:0.
  function frozenLeftOf(idx: number): number {
    let left = 0;
    for (let i = 0; i < idx; i++) left += colWidths[visibleCols[i].key] ?? anchoDefectoCol(visibleCols[i]);
    return referenciasEstiloExcel ? left + GUTTER_W : left;
  }

  // Ancho total de la tabla = suma de anchos de columna (los del usuario o el
  // default por tipo) + columnas fijas (check, acciones, editado). La tabla es
  // table-layout:fixed y se setea a este ancho: si supera el contenedor,
  // scrollea horizontal; si es menor, minWidth:100% la estira. Con layout
  // fixed una columna SÍ puede achicarse por debajo del ancho de su contenido
  // (ej. el input date, que en auto-layout tenía un mínimo intransigente).
  const totalAncho = useMemo(() => {
    let w = (editable ? 36 : 0) + (editable ? 118 : 0) + (showLastEdit ? 90 : 0);
    for (const c of visibleCols) w += colWidths[c.key] ?? anchoDefectoCol(c);
    return w;
  }, [visibleCols, colWidths, editable, showLastEdit]);

  // Valores únicos por columna (autocomplete)
  // texto y largo ahora son rich text (HTML) → sin autocomplete por datalist.
  const autocomplete = useMemo<Record<string, string[]>>(() => ({}), []);

  // Máximo por columna numérica (data bars)
  const maxVals = useMemo(() => {
    const map: Record<string, number> = {};
    for (const col of columnas) {
      if (col.tipo === "num" || col.tipo === "money") {
        const max = Math.max(0, ...filas.map(f => parseFloat(f.datos?.[col.key] || "0") || 0));
        if (max > 0) map[col.key] = max;
      }
    }
    return map;
  }, [filas, columnas]);

  const filasFiltradas = useMemo(() => {
    // Orden base = orden manual persistido (efOrden), no el de llegada del
    // fetch. Si hay sortKey activo se re-ordena más abajo y este paso solo
    // importa como fallback.
    let res = [...filas].sort((a, b) => efOrden(a) - efOrden(b));
    if (busqueda.trim()) {
      const q = busqueda.trim().toLowerCase();
      res = res.filter(f => columnas.some(c => stripHtml(f.datos?.[c.key] ?? "").toLowerCase().includes(q)));
    }
    for (const [k, v] of Object.entries(filtros)) {
      if (v) res = res.filter(f => (f.datos?.[k] ?? "") === v);
    }
    if (sortKey) {
      const col = columnas.find(c => c.key === sortKey);
      const col2 = sortKey2 ? columnas.find(c => c.key === sortKey2) : null;
      // Fecha se compara aparte (Date.parse + "sin fecha" siempre al final,
      // sea cual sea la dirección) — el resto de tipos ya trae la dirección
      // aplicada al comparar, no se vuelve a invertir después.
      res = [...res].sort((a, b) => {
        const va = stripHtml(a.datos?.[sortKey] ?? "");
        const vb = stripHtml(b.datos?.[sortKey] ?? "");
        let cmp: number;
        if (col?.tipo === "fecha") {
          cmp = compararFecha(va, vb, sortDir);
        } else if (col?.tipo === "num" || col?.tipo === "money") {
          cmp = sortDir === "asc"
            ? (parseFloat(va || "0") || 0) - (parseFloat(vb || "0") || 0)
            : (parseFloat(vb || "0") || 0) - (parseFloat(va || "0") || 0);
        } else {
          cmp = sortDir === "asc" ? va.localeCompare(vb, "es") : vb.localeCompare(va, "es");
        }
        if (cmp === 0 && sortKey2 && col2) {
          const va2 = stripHtml(a.datos?.[sortKey2] ?? "");
          const vb2 = stripHtml(b.datos?.[sortKey2] ?? "");
          if (col2.tipo === "fecha") {
            return compararFecha(va2, vb2, sortDir2);
          }
          if (col2.tipo === "num" || col2.tipo === "money") {
            return sortDir2 === "asc"
              ? (parseFloat(va2 || "0") || 0) - (parseFloat(vb2 || "0") || 0)
              : (parseFloat(vb2 || "0") || 0) - (parseFloat(va2 || "0") || 0);
          }
          return sortDir2 === "asc" ? va2.localeCompare(vb2, "es") : vb2.localeCompare(va2, "es");
        }
        return cmp;
      });
    }
    return res;
  }, [filas, busqueda, filtros, sortKey, sortDir, sortKey2, sortDir2, columnas]);

  const totalPaginas = Math.ceil(filasFiltradas.length / ITEMS_POR_PAG);
  const filasPagina = filasFiltradas.length > ITEMS_POR_PAG
    ? filasFiltradas.slice(pagina * ITEMS_POR_PAG, (pagina + 1) * ITEMS_POR_PAG)
    : filasFiltradas;

  const todosSeleccionados = seleccionadas.size > 0 && seleccionadas.size === filasFiltradas.length;

  function val(f: Fila, key: string) {
    return draft[f.id]?.[key] ?? f.datos?.[key] ?? "";
  }

  // Resuelve el valor numérico de la celda (col, row) — ambos 0-based, misma
  // referencia que ve el usuario en las letras/números de
  // `referenciasEstiloExcel`. Si esa celda a su vez tiene una fórmula, se
  // evalúa recursivamente. `visitados` corta una referencia circular (A1
  // que depende de A1, directa o indirectamente) devolviendo 0 en vez de
  // colgar el navegador. `sheet` (Fase 2) referencia OTRO capítulo — se
  // resuelve contra `filasGlobales` (todas las filas del presupuesto, no
  // solo el capítulo abierto) en vez de `filasFiltradas` (la pestaña actual).
  function resolverCelda(col: number, row: number, visitados: Set<string> = new Set(), sheet?: number): number {
    const clave = `${sheet ?? "_"}:${col}:${row}`;
    if (visitados.has(clave)) return 0;
    visitados.add(clave);
    let filasBase = filasFiltradas;
    if (sheet !== undefined && filasGlobales) {
      filasBase = filasGlobales
        .filter((f) => pcCapNum(f.datos?.capitulo ?? "") === sheet)
        .sort((a, b) => efOrden(a) - efOrden(b));
    }
    const colObj = visibleCols[col];
    const filaObj = filasBase[row];
    if (!colObj || !filaObj) return 0;
    const raw = val(filaObj, colObj.key);
    if (raw.trim().startsWith("=")) {
      const r = pcEvalFormula(raw, (c, r2, s2) => resolverCelda(c, r2, visitados, s2));
      return r ?? 0;
    }
    return parseFloat(raw.replace(",", ".")) || 0;
  }

  function setVal(f: Fila, key: string, v: string) {
    setDraft((d) => ({ ...d, [f.id]: { ...f.datos, ...d[f.id], [key]: v } }));
  }
  function commit(f: Fila) {
    if (draft[f.id]) {
      onGuardar(f.id, { ...f.datos, ...draft[f.id] });
      setDraft((d) => { const n = { ...d }; delete n[f.id]; return n; });
    }
  }
  function confirmarNuevaColumna() {
    if (!nuevaColLabel.trim()) return;
    onAgregarColumna(nuevaColLabel.trim(), nuevaColTipo);
    setNuevaColLabel(""); setNuevaColTipo("texto"); setNuevaColOpen(false);
  }
  function cancelarNuevaColumna() {
    setNuevaColLabel(""); setNuevaColTipo("texto"); setNuevaColOpen(false);
  }
  function toggleSort(key: string) {
    if (sortKey === key) setSortDir(d => d === "asc" ? "desc" : "asc");
    else { setSortKey(key); setSortDir("asc"); }
  }
  function toggleFila(id: string) {
    setSeleccionadas(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }
  function toggleTodos() {
    if (todosSeleccionados) setSeleccionadas(new Set());
    else setSeleccionadas(new Set(filasFiltradas.map(f => f.id)));
  }
  function borrarSeleccionadas() {
    if (!window.confirm(t("confirmDeleteRows", { n: seleccionadas.size }))) return;
    for (const id of seleccionadas) onBorrar(id);
    setSeleccionadas(new Set());
  }
  function cambiarColorFila(f: Fila, color: string) {
    onGuardar(f.id, { ...f.datos, ...draft[f.id], _rowColor: color });
  }
  function limpiarColorFila(f: Fila) {
    const datos = { ...f.datos, ...draft[f.id] };
    delete datos._rowColor;
    onGuardar(f.id, datos);
  }
  function exportarCSV() {
    const cols = columnas.filter((c) => c.tipo !== "archivo");
    const header = cols.map((c) => c.label);
    const lines = [header, ...filasFiltradas.map((f) => cols.map((c) => stripHtml(f.datos?.[c.key] ?? "").replace(/\n/g, " ")))];
    const csv = lines
      .map((row) => row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(","))
      .join("\r\n");
    const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${herramientaNombre.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function exportarPDF() {
    const { default: jsPDF } = await import("jspdf");
    const { default: autoTable } = await import("jspdf-autotable");
    const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
    const cols = columnas.filter((c) => c.tipo !== "archivo");
    const proyectoNombre = localStorage.getItem("cinepack-proyecto") ?? "";
    doc.setFontSize(13);
    doc.text(proyectoNombre ? `${herramientaNombre} · ${proyectoNombre}` : herramientaNombre, 14, 14);
    doc.setFontSize(8);
    doc.setTextColor(120);
    doc.text(`CINE PACK · ${new Date().toLocaleDateString("es-ES")}`, 14, 20);
    autoTable(doc, {
      startY: 25,
      head: [cols.map((c) => c.label)],
      body: filasFiltradas.map((f) => cols.map((c) => stripHtml(f.datos?.[c.key] ?? ""))),
      styles: { fontSize: 8, cellPadding: 2 },
      headStyles: { fillColor: [159, 232, 112], textColor: [13, 13, 18], fontStyle: "bold" },
      alternateRowStyles: { fillColor: [245, 245, 245] },
    });
    doc.save(`${herramientaNombre.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.pdf`);
  }

  // ── Funciones nuevas ────────────────────────────────────────────────────

  // Resize de columnas. CLAVE: durante el arrastre se escribe el ancho
  // DIRECTO al DOM (el elemento <col> de esa columna), sin tocar el estado
  // de React. Antes cada mousemove hacía setColWidths → re-render de TODA la
  // tabla (todas las celdas rich-text/contentEditable) en cada frame; en una
  // tabla real con muchas filas eso saturaba el hilo y el navegador mataba la
  // pestaña ("This page couldn't load", reportado varias veces). Se commitea
  // al estado UNA sola vez, en mouseup. El ancho se aplica sobre el <col>
  // (colgroup), no sobre cada <td>, así que un único write por frame mueve
  // toda la columna. Sin tope alto: el usuario puede resignar el ancho del
  // label si necesita el espacio (el label se trunca con ellipsis por CSS).
  function startResize(e: React.MouseEvent, key: string) {
    e.preventDefault();
    const th = (e.target as HTMLElement).closest("th");
    const startW = th?.getBoundingClientRect().width ?? 120;
    const colEl = tableRef.current?.querySelector<HTMLElement>(`colgroup col[data-ck="${CSS.escape(key)}"]`) ?? null;
    const tableEl = tableRef.current;
    const startTableW = tableEl?.offsetWidth ?? 0;
    resizingRef.current = { key, startX: e.clientX, startW };
    let lastW = startW;
    function onMove(ev: MouseEvent) {
      if (!resizingRef.current || !colEl) return;
      lastW = Math.max(28, startW + ev.clientX - resizingRef.current.startX);
      colEl.style.width = `${lastW}px`;
      // La tabla también crece/encoge con la columna (mismo delta): así las
      // demás columnas quedan quietas y la tabla scrollea/estira. table-layout
      // es fixed, con lo que el <col> manda el ancho exacto (ver CSS).
      if (tableEl) tableEl.style.width = `${startTableW + (lastW - startW)}px`;
    }
    function onUp() {
      resizingRef.current = null;
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      setColWidths(w => ({ ...w, [key]: lastW }));
    }
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  }

  // Resize de filas — mismo patrón directo-al-DOM que startResize. El alto se
  // aplica sobre el wrapper .hp-cell-body de cada celda de la fila (los <td>
  // ignoran max-height, pero un div interno con maxHeight+overflow sí recorta
  // el contenido). Commit al estado solo en mouseup.
  function startResizeRow(e: React.MouseEvent, id: string) {
    e.preventDefault();
    const tr = (e.target as HTMLElement).closest("tr");
    const startH = tr?.getBoundingClientRect().height ?? 36;
    const bodies = tr ? Array.from(tr.querySelectorAll<HTMLElement>(".hp-cell-body")) : [];
    resizingRowRef.current = { id, startY: e.clientY, startH };
    let lastH = startH;
    function onMove(ev: MouseEvent) {
      if (!resizingRowRef.current) return;
      lastH = Math.max(24, startH + ev.clientY - resizingRowRef.current.startY);
      for (const b of bodies) { b.style.height = `${lastH - 2}px`; b.style.maxHeight = `${lastH - 2}px`; }
    }
    function onUp() {
      resizingRowRef.current = null;
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      setRowHeights(h => ({ ...h, [id]: lastH }));
    }
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  }

  // Import CSV
  function handleImportCSV(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportando(true);
    const reader = new FileReader();
    reader.onload = async (ev) => {
      try {
        const text = ev.target?.result as string;
        const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n").filter(Boolean);
        if (lines.length < 2) return;
        function parseCSVLine(line: string): string[] {
          const result: string[] = []; let cur = ""; let inQ = false;
          for (let i = 0; i < line.length; i++) {
            const ch = line[i];
            if (inQ) { if (ch === '"' && line[i+1] === '"') { cur += '"'; i++; } else if (ch === '"') inQ = false; else cur += ch; }
            else { if (ch === '"') inQ = true; else if (ch === ',') { result.push(cur); cur = ""; } else cur += ch; }
          }
          result.push(cur); return result;
        }
        const headers = parseCSVLine(lines[0]);
        const colMap: Record<string, string> = {};
        for (const h of headers) {
          const col = columnas.find(c => c.label.toLowerCase() === h.toLowerCase() || c.key === h);
          if (col) colMap[h] = col.key;
        }
        const rows: Record<string, string>[] = [];
        for (let i = 1; i < lines.length; i++) {
          const vals = parseCSVLine(lines[i]);
          const datos: Record<string, string> = {};
          headers.forEach((h, idx) => { if (colMap[h]) datos[colMap[h]] = vals[idx] ?? ""; });
          if (Object.keys(datos).length > 0) rows.push(datos);
        }
        if (onImportarCSV) await onImportarCSV(rows);
      } finally {
        setImportando(false);
        if (importInputRef.current) importInputRef.current.value = "";
      }
    };
    reader.readAsText(file, "UTF-8");
  }

  // Copiar fila al portapapeles
  function copiarFila(f: Fila) {
    const text = columnas.map(c => `${c.label}: ${stripHtml(f.datos?.[c.key] ?? "")}`).join("\n");
    navigator.clipboard.writeText(text).catch(() => {});
  }

  // Edición en batch sobre filas seleccionadas
  function aplicarBatchEdit() {
    if (!batchCol) return;
    for (const id of seleccionadas) {
      const f = filas.find(x => x.id === id);
      if (f) onGuardar(f.id, { ...f.datos, [batchCol]: batchVal }, f);
    }
    setBatchVal("");
  }

  // Auto-fill: copiar valores de la primera fila seleccionada a las demás
  function autoFillDown() {
    const ids = filasFiltradas.filter(f => seleccionadas.has(f.id)).map(f => f.id);
    if (ids.length < 2) return;
    const primero = filas.find(f => f.id === ids[0]);
    if (!primero) return;
    for (let i = 1; i < ids.length; i++) {
      const f = filas.find(x => x.id === ids[i]);
      if (f) onGuardar(f.id, { ...f.datos, ...primero.datos }, f);
    }
  }

  const tieneOrdenManual = filas.some(f => f.datos?._orden !== undefined);
  function restablecerOrden() {
    for (const f of filas) {
      if (f.datos?._orden === undefined) continue;
      const datos = { ...f.datos };
      delete datos._orden;
      onGuardar(f.id, datos, f);
    }
  }

  // Drag & drop para reordenar filas
  function onDragStart(e: React.DragEvent, id: string) {
    setDraggingId(id); e.dataTransfer.effectAllowed = "move";
  }
  function onDragOver(e: React.DragEvent, id: string) {
    e.preventDefault(); setDragOverId(id);
  }
  function onDrop(e: React.DragEvent, targetId: string) {
    e.preventDefault();
    if (!draggingId || draggingId === targetId) { setDraggingId(null); setDragOverId(null); return; }
    const dragged = filas.find(f => f.id === draggingId);
    const visibles = filasFiltradas.filter(f => f.id !== draggingId);
    const to = visibles.findIndex(f => f.id === targetId);
    if (!dragged || to === -1) { setDraggingId(null); setDragOverId(null); return; }
    // Nueva posición = promedio del orden efectivo de los vecinos en el punto
    // de destino (mismo truco que el Stripboard con _orden fraccional). Se
    // persiste en datos._orden vía onGuardar: sobrevive a recargar/cerrar la
    // pestaña, a diferencia del estado local anterior que se perdía.
    const anterior = visibles[to - 1];
    const siguiente = visibles[to];
    const ordenAntes = anterior ? efOrden(anterior) : efOrden(siguiente) - 2;
    const ordenDespues = siguiente ? efOrden(siguiente) : (anterior ? efOrden(anterior) + 2 : 2);
    onGuardar(draggingId, { ...dragged.datos, _orden: String((ordenAntes + ordenDespues) / 2) }, dragged);
    setDraggingId(null); setDragOverId(null);
  }

  // Navegación de teclado entre celdas. Excepción: en columnas "largo" (rich
  // text multi-párrafo, ej. "Condiciones") Enter tiene que insertar un salto
  // de línea dentro de la celda como espera cualquier editor de texto — no
  // saltar a la fila de abajo. Se deja pasar el evento tal cual al
  // contentEditable en ese caso (nada de preventDefault ni foco manual).
  function handleCellKeyDown(e: React.KeyboardEvent, rowIdx: number, colIdx: number) {
    if (e.key === "Enter" && visibleCols[colIdx]?.tipo === "largo") return;
    if (!tableRef.current || (e.key !== "Tab" && e.key !== "Enter")) return;
    e.preventDefault();
    const nr = e.key === "Enter" ? rowIdx + 1 : rowIdx;
    const nc = e.key === "Tab" ? (e.shiftKey ? colIdx - 1 : colIdx + 1) : colIdx;
    const offset = editable ? 2 : 1;
    const sel = `tbody tr:nth-child(${nr + 1}) td:nth-child(${nc + offset}) input, tbody tr:nth-child(${nr + 1}) td:nth-child(${nc + offset}) textarea, tbody tr:nth-child(${rowIdx + 1}) td:nth-child(${nc + offset}) input, tbody tr:nth-child(${rowIdx + 1}) td:nth-child(${nc + offset}) textarea`;
    const el = tableRef.current.querySelector<HTMLElement>(sel);
    if (el) el.focus();
  }

  const fmtMon = (n: number) => new Intl.NumberFormat("es-ES", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
  const fmtNum = (n: number) => new Intl.NumberFormat("es-ES", { maximumFractionDigits: 2 }).format(n);

  const hayFiltroActivo = busqueda.trim() || Object.values(filtros).some(Boolean);
  const colsEstado = columnas.filter(c => c.tipo === "estado").slice(0, 4);
  const colEstado = columnas.find((c) => c.tipo === "estado");
  const tieneTotales = columnas.some(c => c.tipo === "money" || c.tipo === "num");
  const tieneColMoney = columnas.some(c => c.tipo === "money");

  const statsBar = (() => {
    const entries = colEstado
      ? Object.entries(
          filasFiltradas.reduce<Record<string, number>>((acc, f) => {
            const v = (f.datos?.[colEstado.key] ?? "").trim() || t("noStatus");
            acc[v] = (acc[v] ?? 0) + 1;
            return acc;
          }, {})
        ).sort((a, b) => b[1] - a[1]).slice(0, 6)
      : [];
    return (
      <div className="hp-stats-bar">
        <span className="hp-stats-total">
          {hayFiltroActivo
            ? t("recordsFiltered", { n: filasFiltradas.length, total: filas.length })
            : t("recordsCount", { n: filas.length })}
        </span>
        {entries.map(([v, n]) => (
          <span key={v} className={`hp-stats-pill tono-${estadoTono(v)}`}>{v} <b>{n}</b></span>
        ))}
        {hayFiltroActivo && (
          <button className="hp-stats-clear" onClick={() => { setBusqueda(""); setFiltros({}); }}>{t("clear")}</button>
        )}
      </div>
    );
  })();

  const mostrarCheckbox = editable && !ocultarSeleccion;
  const colSpanVacio =
    (referenciasEstiloExcel ? 1 : 0) + (mostrarCheckbox ? 1 : 0) + visibleCols.length + (editable ? 1 : 0) + (showLastEdit ? 1 : 0);

  const contenido = (
    <>
      {/* ── Datalists para autocomplete ──────────────────────────────── */}
      {Object.entries(autocomplete).map(([key, vals]) => (
        <datalist key={key} id={`dl-${herramientaId}-${key}`}>
          {vals.map(v => <option key={v} value={v} />)}
        </datalist>
      ))}

      {/* ── Toolbar principal ────────────────────────────────────────── */}
      <div className="hp-tabla-toolbar" ref={toolbarRef}>
        {permitirFormulas ? (
          // El buscador es espacio muerto acá (capítulos de ~20 filas, nadie
          // busca) — se reemplaza por una barra "fx" al estilo Excel: muestra
          // y deja editar la fórmula CRUDA de la celda con foco, en vez de
          // tener que borrar el resultado calculado para volver a verla.
          (() => {
            const filaFoco = celdaFoco ? filas.find(f => f.id === celdaFoco.filaId) : undefined;
            const valorFx = filaFoco && celdaFoco ? val(filaFoco, celdaFoco.colKey) : "";
            return (
              <div className="hp-fx-bar">
                <span className="hp-fx-label">fx</span>
                <input
                  className="hp-fx-input"
                  type="text"
                  disabled={!filaFoco}
                  placeholder="Hacé clic en una celda de importe para ver o editar su fórmula"
                  value={valorFx}
                  onChange={(e) => { if (filaFoco && celdaFoco) setVal(filaFoco, celdaFoco.colKey, e.target.value); }}
                  onBlur={() => { if (filaFoco) commit(filaFoco); }}
                />
              </div>
            );
          })()
        ) : (
          <input
            className="hp-tabla-search"
            type="search"
            placeholder={t("search")}
            value={busqueda}
            onChange={e => { setBusqueda(e.target.value); setPagina(0); }}
          />
        )}
        {/* Filtrar (selects por columna de estado, antes sueltos en el toolbar) */}
        {colsEstado.length > 0 && (
          <ToolMenu label={t("filter")} icon="filter" width={230}
            badge={colsEstado.filter(c => filtros[c.key]).length || undefined}>
            <div className="tm-section">
              {colsEstado.map(c => (
                <label key={c.key} className="tm-field">
                  <span>{c.label}</span>
                  <CpSelect
                    value={filtros[c.key] ?? ""}
                    options={c.opciones ?? []}
                    placeholder={t("all")}
                    onChange={v => { setFiltros(f => ({ ...f, [c.key]: v })); setPagina(0); }}
                  />
                </label>
              ))}
            </div>
          </ToolMenu>
        )}

        {/* Ordenar (primario, sincronizado con el clic en el encabezado + secundario de desempate) */}
        <ToolMenu label={t("sort")} icon="sort" width={260} badge={sortKey ? 1 : undefined}>
          <div className="tm-section">
            <label className="tm-field">
              <span>{t("sortBy")}</span>
              <CpSelect
                value={sortKey ?? ""}
                options={columnas.map(c => ({ value: c.key, label: c.label }))}
                placeholder={t("none")}
                onChange={v => { setSortKey(v || null); if (v) setSortDir("asc"); }}
              />
            </label>
            {sortKey && (
              <div className="cp-seg cp-seg-chip hp-sort-dirseg">
                <button type="button" className={`cp-seg-cell${sortDir === "asc" ? " cp-seg-on" : ""}`} onClick={() => setSortDir("asc")}>
                  <Icon name="chevron-up" size={11} /> {t("ascShort")}
                </button>
                <button type="button" className={`cp-seg-cell${sortDir === "desc" ? " cp-seg-on" : ""}`} onClick={() => setSortDir("desc")}>
                  <Icon name="chevron-down" size={11} /> {t("descShort")}
                </button>
              </div>
            )}
          </div>
          <div className="tm-section tm-section-bordered">
            <label className="tm-field">
              <span>{t("secondarySort")}</span>
              <CpSelect
                value={sortKey2 ?? ""}
                options={columnas.map(c => ({ value: c.key, label: c.label }))}
                placeholder={t("none")}
                onChange={v => setSortKey2(v || null)}
              />
            </label>
            {sortKey2 && (
              <div className="cp-seg cp-seg-chip hp-sort-dirseg">
                <button type="button" className={`cp-seg-cell${sortDir2 === "asc" ? " cp-seg-on" : ""}`} onClick={() => setSortDir2("asc")}>
                  <Icon name="chevron-up" size={11} /> {t("ascShort")}
                </button>
                <button type="button" className={`cp-seg-cell${sortDir2 === "desc" ? " cp-seg-on" : ""}`} onClick={() => setSortDir2("desc")}>
                  <Icon name="chevron-down" size={11} /> {t("descShort")}
                </button>
              </div>
            )}
          </div>
          {sortKey && (
            <div className="tm-section tm-section-bordered">
              <button className="tm-item" onClick={() => { setSortKey(null); setSortKey2(null); }}>
                <Icon name="x" size={13} /><span>{t("clearSort")}</span>
              </button>
            </div>
          )}
        </ToolMenu>

        {/* Vista (toggles + columnas visibles) */}
        <ToolMenu label={t("view")} icon="sliders" width={230}>
          <div className="tm-section">
            <button className={`tm-item${compacto ? " active" : ""}`} onClick={() => setCompacto(v => !v)}>
              {compacto && <Icon name="check" size={13} />}<span>{t("compactRows")}</span>
            </button>
            <button className={`tm-item${showExtStats ? " active" : ""}`} onClick={() => setShowExtStats(v => !v)}>
              {showExtStats && <Icon name="check" size={13} />}<span>{t("extendedStats")}</span>
            </button>
            <button className={`tm-item${showLastEdit ? " active" : ""}`} onClick={() => setShowLastEdit(v => !v)}>
              {showLastEdit && <Icon name="check" size={13} />}<span>{t("showLastEdit")}</span>
            </button>
          </div>
          <div className="tm-section tm-section-bordered">
            <span className="tm-section-title">{t("visibleColumns")}</span>
            {columnas.map(c => (
              <label key={c.key} className="tm-check">
                <input type="checkbox" checked={!hiddenCols.has(c.key)}
                  onChange={() => setHiddenCols(prev => { const next = new Set(prev); if (next.has(c.key)) next.delete(c.key); else next.add(c.key); return next; })} />
                <span>{c.label}</span>
              </label>
            ))}
          </div>
        </ToolMenu>

        {/* Moneda de las columnas tipo "money" (Importe, Cuota, etc.) — solo
            si la tabla tiene alguna. Se guarda en la fila meta (orden:-1),
            compartida por todo el equipo, no por navegador. */}
        {tieneColMoney && onCambiarMoneda && (
          <ToolMenu label={t("currency")} width={170}>
            <div className="tm-section">
              {MONEDAS.map((m) => (
                <button key={m.value} className={`tm-item${(moneda ?? "eur") === m.value ? " active" : ""}`} onClick={() => onCambiarMoneda(m.value)}>
                  {(moneda ?? "eur") === m.value && <Icon name="check" size={13} />}
                  <span>{m.label}{m.symbol ? ` (${m.symbol})` : ""}</span>
                </button>
              ))}
            </div>
          </ToolMenu>
        )}

        {/* Agregar fila / columna — antes vivían sueltos debajo de la tabla,
            sin relación visual con el resto de los controles. El menú
            "Herramientas" que agrupaba esto + buscar/reemplazar + formato
            condicional se sacó (agregaba un clic sin aportar nada); esas dos
            últimas quedan como íconos sueltos, sin perder la función. */}
        {editable && <button className="btn acc" onClick={onCrear}><Icon name="plus" size={13} /> {t("addRow")}</button>}
        {editable && !nuevaColOpen && (
          <button className="btn" onClick={() => setNuevaColOpen(true)}><Icon name="columns" size={13} /> {t("addColumn")}</button>
        )}
        {editable && nuevaColOpen && (
          <div className="hp-newcol">
            <input
              className="hp-cell-input"
              type="text"
              placeholder={t("newColumnPrompt")}
              value={nuevaColLabel}
              onChange={(e) => setNuevaColLabel(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") confirmarNuevaColumna(); if (e.key === "Escape") cancelarNuevaColumna(); }}
              autoFocus
            />
            <div className="cp-seg cp-seg-chip">
              {(["texto", "fecha", "num"] as const).map((tp) => (
                <button
                  key={tp}
                  type="button"
                  className={`cp-seg-cell${nuevaColTipo === tp ? " cp-seg-on" : ""}`}
                  onClick={() => setNuevaColTipo(tp)}
                >
                  {t(`colType${tp === "texto" ? "Texto" : tp === "fecha" ? "Fecha" : "Num"}`)}
                </button>
              ))}
            </div>
            <button className="cp-btn cp-btn-acc" onClick={confirmarNuevaColumna}>{t("addColumnConfirm")}</button>
            <button className="cp-btn" onClick={cancelarNuevaColumna}>{t("cancel")}</button>
          </div>
        )}

        {/* Exportar / importar */}
        <ToolMenu label={t("export")} icon="download" align="right" width={210}>
          {(close) => (<>
            <button className="tm-item" onClick={() => { exportarCSV(); close(); }}><Icon name="download" size={13} /><span>{t("downloadCsv")}</span></button>
            <button className="tm-item" onClick={() => { exportarPDF(); close(); }}><Icon name="download" size={13} /><span>{t("downloadPdf")}</span></button>
            <button className="tm-item" onClick={() => { window.print(); close(); }}><Icon name="file-text" size={13} /><span>{t("print")}</span></button>
            {onImportarCSV && (
              <button className="tm-item" disabled={importando} onClick={() => { importInputRef.current?.click(); close(); }}>
                <Icon name="plus" size={13} /><span>{importando ? t("importing") : t("importCsvItem")}</span>
              </button>
            )}
          </>)}
        </ToolMenu>
        {onImportarCSV && <input ref={importInputRef} type="file" accept=".csv" style={{display:"none"}} onChange={handleImportCSV} />}

        {columnas.some((c) => !c.tipo || c.tipo === "largo" || c.tipo === "texto") && (
          <>
            <span className="hp-nota-sep" />
            <RichToolbar inline />
          </>
        )}

        <div className="hp-tabla-toolbar-spacer" />

        {/* Seleccionadas: acciones en batch */}
        {seleccionadas.size > 0 && (
          <>
            <span className="hp-sel-label">{t("selected", { n: seleccionadas.size })}</span>
            <button className="btn" onClick={autoFillDown} title={t("fillDownHint")}><Icon name="sort" size={13} /> {t("fillDown")}</button>
            {onDuplicar && (
              <button className="btn" onClick={() => { for (const id of seleccionadas) { const f = filas.find(x => x.id === id); if (f) onDuplicar(f); } setSeleccionadas(new Set()); }}><Icon name="columns" size={13} /> {t("duplicate")}</button>
            )}
            <button className="btn hp-btn-danger" onClick={borrarSeleccionadas}><Icon name="trash" size={13} /> {t("delete")}</button>
          </>
        )}

        <button
          className="hp-expand-btn"
          onClick={() => setExpandida(v => !v)}
          title={expandida ? t("collapse") : t("expand")}
        >
          <Icon name={expandida ? "minimize" : "maximize"} size={15} />
        </button>
      </div>

      {/* ── Batch edit bar ───────────────────────────────────────────── */}
      {seleccionadas.size > 0 && (
        <div className="hp-batch-bar">
          <span>{t("editRows", { n: seleccionadas.size })}</span>
          <select className="hp-tabla-filter" value={batchCol} onChange={e => setBatchCol(e.target.value)}>
            <option value="">{t("selectField")}</option>
            {columnas.filter(c => c.tipo !== "archivo").map(c => <option key={c.key} value={c.key}>{c.label}</option>)}
          </select>
          <input
            className="hp-tabla-search"
            placeholder={t("newValue")}
            value={batchVal}
            onChange={e => setBatchVal(e.target.value)}
          />
          <button className="btn acc" onClick={aplicarBatchEdit} disabled={!batchCol}>{t("apply")}</button>
        </div>
      )}

      <div className="hp-print-area">
        <PrintHeader herramientaNombre={herramientaNombre} departamento={departamento} />
        <div className="hp-table-wrap" ref={wrapRef} style={expandida ? undefined : { maxHeight: wrapMaxH }}>
          <table className={`hp-table${compacto ? " hp-tabla-compacta" : ""}`} ref={tableRef} style={{ width: totalAncho, minWidth: "100%" }}>
            <colgroup>
              {referenciasEstiloExcel && <col style={{width:GUTTER_W}} />}
              {mostrarCheckbox && <col style={{width:36}} />}
              {visibleCols.map(c => (
                <col key={c.key} data-ck={c.key} style={{width: colWidths[c.key] ?? anchoDefectoCol(c)}} />
              ))}
              {editable && <col style={{width:118}} />}
              {showLastEdit && <col style={{width:90}} />}
            </colgroup>
            <thead>
              {referenciasEstiloExcel && (
                <tr className="hp-tr-letters">
                  <th className="hp-th-gutter" />
                  {mostrarCheckbox && <th />}
                  {visibleCols.map((c, ci) => (
                    <th key={c.key} className={ci < columnasCongeladas ? "hp-th-frozen" : ""} style={ci < columnasCongeladas ? { left: frozenLeftOf(ci) } : undefined}>
                      {excelCol(ci)}
                    </th>
                  ))}
                  {editable && <th />}
                  {showLastEdit && <th />}
                </tr>
              )}
              <tr>
                {referenciasEstiloExcel && <th className="hp-th-gutter" />}
                {mostrarCheckbox && (
                  <th className="hp-th-check">
                    <input type="checkbox" checked={todosSeleccionados} onChange={toggleTodos} title={t("selectAll")} />
                  </th>
                )}
                {visibleCols.map((c, ci) => {
                  const esFrozenCol = ci < columnasCongeladas;
                  const esFrozenEdge = ci === columnasCongeladas - 1;
                  return (
                  <th
                    key={c.key}
                    className={`hp-th-sortable${sortKey === c.key ? " hp-th-sorted" : ""}${esFrozenCol ? " hp-th-frozen" : ""}${esFrozenEdge ? " hp-th-frozen-edge" : ""}`}
                    style={esFrozenCol ? { left: frozenLeftOf(ci) } : undefined}
                  >
                    <div className="hp-th-inner">
                      <span className="hp-th-label" onClick={c.soloLectura ? undefined : () => toggleSort(c.key)} style={{cursor: c.soloLectura ? "default" : "pointer", flex:1}}>
                        {c.label}
                        {sortKey === c.key && (
                          <Icon name={sortDir === "asc" ? "chevron-up" : "chevron-down"} size={12} className="hp-th-sort-icon" />
                        )}
                        {sortKey2 === c.key && (
                          <Icon name={sortDir2 === "asc" ? "chevron-up" : "chevron-down"} size={10} className="hp-th-sort-icon hp-th-sort-icon-2" />
                        )}
                      </span>
                      <span className="hp-col-resizer" onMouseDown={e => startResize(e, c.key)} />
                    </div>
                  </th>
                  );
                })}
                {editable && <th className="hp-th-acciones">{t("rowActions")}</th>}
                {showLastEdit && <th className="hp-th-edit">{t("editedCol")}</th>}
              </tr>
            </thead>
            <tbody>
              {filasPagina.length === 0 && (
                <tr className="hp-tabla-empty-row">
                  <td colSpan={colSpanVacio}>
                    <div className="hp-tabla-empty-inner">
                      <span className="hex"></span>
                      {t("emptyTitle")}
                      {editable && (
                        <button className="btn acc" onClick={onCrear}>{t("addFirstRow")}</button>
                      )}
                    </div>
                  </td>
                </tr>
              )}
              {filasPagina.map((f, rowIdx) => {
                const rowColor = f.datos?._rowColor || "";
                const isSelected = seleccionadas.has(f.id);
                const isDragOver = dragOverId === f.id;
                const rowH = rowHeights[f.id];
                const absIdx = pagina * ITEMS_POR_PAG + rowIdx;
                // Fila divisoria: más baja, ajustada al texto, sin acciones —
                // aparece arriba de la primera fila de cada tramo consecutivo
                // con el mismo valor en `agruparPor` (ej. Departamento), para
                // separar visualmente los conceptos de cada departamento sin
                // necesidad de una columna de capítulo/depto repetida en cada
                // fila. No se recalcula contra la página anterior (los
                // capítulos de Presupuesto entran en una sola página).
                const valorGrupo = agruparPor ? (f.datos?.[agruparPor] ?? "").trim() : "";
                const valorGrupoAnterior = agruparPor && rowIdx > 0 ? (filasPagina[rowIdx - 1].datos?.[agruparPor] ?? "").trim() : undefined;
                const esInicioDeGrupo = !!agruparPor && valorGrupo !== valorGrupoAnterior;
                const colSpanDivisoria = (referenciasEstiloExcel ? 1 : 0) + (mostrarCheckbox ? 1 : 0) + visibleCols.length + (editable ? 1 : 0) + (showLastEdit ? 1 : 0);
                return (
                  <Fragment key={f.id}>
                    {esInicioDeGrupo && (
                      <tr className="hp-row-divisoria">
                        <td colSpan={colSpanDivisoria}>
                          {/* El <td> abarca TODA la fila (colSpan) — sin esto, al
                              scrollear horizontal el texto (que vive en el extremo
                              izquierdo de una celda gigante) se escondía por
                              completo. El span queda pegado (sticky) al borde
                              visible, con el mismo offset que las columnas
                              congeladas (el ancho del gutter de número de fila,
                              si está activo) para no quedar tapado por él. */}
                          <span className="hp-row-divisoria-label" style={{ left: referenciasEstiloExcel ? GUTTER_W : 0 }}>
                            {valorGrupo || t("noStatus")}
                          </span>
                        </td>
                      </tr>
                    )}
                    <tr
                      draggable={editable}
                      onDragStart={e => onDragStart(e, f.id)}
                      onDragOver={e => onDragOver(e, f.id)}
                      onDrop={e => onDrop(e, f.id)}
                      onDragEnd={() => { setDraggingId(null); setDragOverId(null); }}
                      style={rowColor ? { borderLeft: `3px solid ${rowColor}`, background: rowColor + "18" } : undefined}
                      className={[
                        isSelected ? "hp-row-selected" : "",
                        isDragOver ? "hp-row-drag-over" : "",
                        draggingId === f.id ? "hp-row-dragging" : "",
                      ].filter(Boolean).join(" ")}
                    >
                      {referenciasEstiloExcel && <td className="hp-td-gutter">{absIdx + 1}</td>}
                      {mostrarCheckbox && (
                        <td className="hp-td-check">
                          <input type="checkbox" checked={isSelected} onChange={() => toggleFila(f.id)} />
                        </td>
                      )}
                      {visibleCols.map((c, colIdx) => {
                        const cellVal = valoresComputados?.[c.key] ? valoresComputados[c.key](f, absIdx) : val(f, c.key);
                        const isNum = c.tipo === "num" || c.tipo === "money";
                        const dataBarPct = isNum && maxVals[c.key]
                          ? Math.min(100, (parseFloat(cellVal || "0") || 0) / maxVals[c.key] * 100)
                          : 0;
                        const esFrozen = colIdx < columnasCongeladas;
                        const esFrozenEdge = colIdx === columnasCongeladas - 1;
                        // La celda congelada tiene que quedar SIEMPRE opaca (si no, se
                        // transparenta y deja ver las columnas que scrollean por detrás
                        // — ver dashboard.css). El tinte de color de fila se pinta con
                        // box-shadow inset sobre ese fondo opaco en vez de reemplazar el
                        // background. La línea divisoria (2px) va solo en la última
                        // congelada (esFrozenEdge), no en cada una.
                        return (
                          <td
                            key={c.key}
                            className={[
                              "hp-td-cell",
                              c.tipo === "largo" ? "hp-td-largo" : "",
                              (c.tipo === "num" || c.tipo === "money") ? "hp-td-num" : "",
                              esFrozen ? "hp-td-frozen" : "",
                              esFrozenEdge ? "hp-td-frozen-edge" : "",
                            ].filter(Boolean).join(" ")}
                            style={{
                              ...(esFrozen ? { left: frozenLeftOf(colIdx) } : {}),
                              ...(esFrozen && rowColor
                                ? { boxShadow: [`inset 0 0 0 999px ${rowColor}18`, esFrozenEdge ? "2px 0 4px rgba(0,0,0,0.15)" : ""].filter(Boolean).join(", ") }
                                : {}),
                            }}
                            onKeyDown={e => handleCellKeyDown(e, rowIdx, colIdx)}
                          >
                            {colIdx === 0 && (
                              <span className="hp-row-resizer" onMouseDown={e => startResizeRow(e, f.id)} title={t("dragToResizeRow")} />
                            )}
                            {isNum && dataBarPct > 0 && !c.sinAcento && (
                              <div className="hp-databar" style={{width: `${dataBarPct}%`}} />
                            )}
                            <div
                              className="hp-cell-body"
                              style={rowH ? {height: rowH - 2, maxHeight: rowH - 2} : undefined}
                              onBlur={
                                herramientaId === "dir-control-horarios-1ad" && c.key === "escena_setup"
                                  ? () => verificarEscenaSetup(f.id, val(f, c.key))
                                  : undefined
                              }
                            >
                              <CeldaConAutocomp
                                col={c}
                                valor={cellVal}
                                editable={editable}
                                onChange={(v) => setVal(f, c.key, v)}
                                onCommit={() => commit(f)}
                                onSave={(v) => onGuardar(f.id, { ...f.datos, ...draft[f.id], [c.key]: v })}
                                departamento={departamento}
                                herramientaId={herramientaId}
                                filaId={f.id}
                                listId={autocomplete[c.key] ? `dl-${herramientaId}-${c.key}` : undefined}
                                moneda={moneda}
                                evaluarFormula={permitirFormulas && c.tipo === "money" ? () => resolverCelda(colIdx, absIdx) : undefined}
                                onFocusCelda={permitirFormulas ? () => setCeldaFoco({ filaId: f.id, colKey: c.key }) : undefined}
                              />
                              {herramientaId === "dir-control-horarios-1ad" && c.key === "escena_setup" && escenaSetupCheck[f.id] && (
                                <span
                                  className={`hp-escena-setup-check hp-esc-${escenaSetupCheck[f.id]}`}
                                  title={
                                    escenaSetupCheck[f.id] === "ok"
                                      ? "Aparece en el Plan de rodaje"
                                      : "No se encontró esta escena en el Plan de rodaje — revisá el número o seguí igual, no bloquea el guardado"
                                  }
                                >
                                  <Icon name={escenaSetupCheck[f.id] === "ok" ? "check" : "alert-triangle"} size={13} />
                                </span>
                              )}
                            </div>
                          </td>
                        );
                      })}
                      {editable && (
                        <td className="hp-td-acciones">
                          <div className="hp-row-actions">
                            <div className="hp-color-wrap">
                              <input
                                type="color"
                                className="hp-row-color-picker"
                                value={rowColor || "#9eee6a"}
                                onChange={(e) => cambiarColorFila(f, e.target.value)}
                                title={t("rowColor")}
                              />
                              {rowColor && (
                                <button className="hp-color-clear" onClick={() => limpiarColorFila(f)} title={t("removeColor")}>✕</button>
                              )}
                            </div>
                            <span className="hp-row-actions-sep" />
                            <button className="hp-row-action-btn" onClick={() => copiarFila(f)} title={t("copyClipboard")}>⎘</button>
                            {onDuplicar && (
                              <button className="hp-row-action-btn" onClick={() => onDuplicar(f)} title={t("duplicateRow")}>⧉</button>
                            )}
                            <button className="hp-row-action-btn hp-row-action-danger" onClick={() => onBorrar(f.id)} title={t("deleteRow")}><Icon name="trash" size={13} /></button>
                          </div>
                        </td>
                      )}
                      {showLastEdit && (
                        <td className="hp-td-edit" title={f.updated_at ? new Date(f.updated_at).toLocaleString("es-ES") : ""}>
                          {f.updated_at ? timeAgo(f.updated_at, t) : "—"}
                        </td>
                      )}
                    </tr>
                  </Fragment>
                );
              })}
            </tbody>
            {tieneTotales && (
              <tfoot>
                <tr className="hp-total-row">
                  {editable && <td></td>}
                  {visibleCols.map((c, i) => {
                    if (c.tipo === "money") {
                      const nums = filasFiltradas.map(f => parseFloat(f.datos?.[c.key] || "0") || 0);
                      const suma = nums.reduce((a, b) => a + b, 0);
                      const avg = nums.length ? suma / nums.length : 0;
                      const min = nums.length ? Math.min(...nums) : 0;
                      const max2 = nums.length ? Math.max(...nums) : 0;
                      return (
                        <td key={c.key} className="hp-total-money">
                          <div>∑ {fmtMon(suma)} €</div>
                          {showExtStats && <div className="hp-ext-stats">⌀ {fmtMon(avg)} · ↓ {fmtMon(min)} · ↑ {fmtMon(max2)}</div>}
                        </td>
                      );
                    }
                    if (c.tipo === "num") {
                      const nums = filasFiltradas.map(f => parseFloat(f.datos?.[c.key] || "0") || 0);
                      const suma = nums.reduce((a, b) => a + b, 0);
                      const avg = nums.length ? suma / nums.length : 0;
                      const min = nums.length ? Math.min(...nums) : 0;
                      const max2 = nums.length ? Math.max(...nums) : 0;
                      return (
                        <td key={c.key} className="hp-total-num">
                          <div>∑ {fmtNum(suma)}</div>
                          {showExtStats && <div className="hp-ext-stats">⌀ {fmtNum(avg)} · ↓ {fmtNum(min)} · ↑ {fmtNum(max2)}</div>}
                        </td>
                      );
                    }
                    return <td key={c.key}>{i === 0 ? t("total", { n: filasFiltradas.length }) : ""}</td>;
                  })}
                  <td></td>
                  {editable && <td></td>}
                  {editable && <td></td>}
                  {showLastEdit && <td></td>}
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>

      {/* ── Paginación ───────────────────────────────────────────────── */}
      {filasFiltradas.length > ITEMS_POR_PAG && (
        <div className="hp-paginacion">
          <button className="btn" disabled={pagina === 0} onClick={() => setPagina(0)}>«</button>
          <button className="btn" disabled={pagina === 0} onClick={() => setPagina(p => Math.max(0, p - 1))}>‹</button>
          <span>Pág. {pagina + 1} / {totalPaginas} ({filasFiltradas.length} registros)</span>
          <button className="btn" disabled={pagina >= totalPaginas - 1} onClick={() => setPagina(p => Math.min(totalPaginas - 1, p + 1))}>›</button>
          <button className="btn" disabled={pagina >= totalPaginas - 1} onClick={() => setPagina(totalPaginas - 1)}>»</button>
        </div>
      )}

      {editable && tieneOrdenManual && (
        <div className="hp-actions">
          <button className="btn" onClick={restablecerOrden}>{t("resetOrder")}</button>
        </div>
      )}
    </>
  );

  return expandida ? (
    <div className="hp-tabla-fullscreen">
      <div className="hp-fullscreen-header">
        <span className="hex"></span>
        <span className="hp-fullscreen-title">{herramientaNombre}</span>
        <button className="hp-fullscreen-close btn" onClick={() => setExpandida(false)}>⊡ Cerrar</button>
      </div>
      {contenido}
    </div>
  ) : contenido;
}

// ---- Imagen de galería (subida real al bucket "documentos") ----
function GaleriaImg({
  path,
  editable,
  departamento,
  herramientaId,
  filaId,
  onSave,
}: {
  path: string;
  editable: boolean;
  departamento: string;
  herramientaId: string;
  filaId: string;
  onSave: (v: string) => void;
}) {
  const t = useTranslations("hp");
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let activo = true;
    if (!path) { setUrl(null); return; }
    const supabase = createClient();
    supabase.storage.from("documentos").createSignedUrl(path, 3600).then(({ data, error }) => {
      if (!activo) return;
      if (error) console.error("createSignedUrl falló:", path, error);
      setUrl(data?.signedUrl ?? null);
    });
    return () => { activo = false; };
  }, [path]);

  async function subir(file: File) {
    const projectId = localStorage.getItem("cinepack-proyecto-id");
    if (!projectId) return;
    setBusy(true);
    setErr(null);
    const supabase = createClient();
    const p = `${projectId}/${safeKey(departamento)}/herramientas/${safeKey(herramientaId)}/${filaId}/img/${Date.now()}-${safeKey(file.name)}`;
    const { error } = await supabase.storage.from("documentos").upload(p, file);
    setBusy(false);
    if (error) {
      setErr(t("uploadError", { msg: error.message }));
      return;
    }
    onSave(p);
  }

  return (
    <>
      <div className="hp-gimg">
        {url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={url} alt="" />
        ) : (
          <span className="hp-gimg-empty"><span className="hex"></span></span>
        )}
      </div>
      {editable && (
        <label className="hp-archivo-up hp-gimg-up">
          {busy ? t("uploading") : path ? t("change") : t("upload")}
          <input
            type="file"
            accept="image/*"
            style={{ display: "none" }}
            disabled={busy}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) subir(f);
              e.target.value = "";
            }}
          />
        </label>
      )}
      {err && <span className="hp-archivo-err">{err}</span>}
    </>
  );
}

// ---- Galería ----
function GaleriaTool({
  columnas,
  filas,
  editable,
  fullName,
  departamento,
  herramientaId,
  onCrear,
  onGuardar,
  onBorrar,
  onVisionar,
  onAgregarColumna,
}: {
  columnas: Columna[];
  filas: Fila[];
  editable: boolean;
  fullName: string;
  departamento: string;
  herramientaId: string;
  onCrear: () => void;
  onGuardar: (id: string, datos: Record<string, string>) => void;
  onBorrar: (id: string) => void;
  onVisionar: (id: string) => void;
  onAgregarColumna: (label: string) => void;
}) {
  const t = useTranslations("hp");
  function set(f: Fila, key: string, v: string) {
    onGuardar(f.id, { ...f.datos, [key]: v });
  }
  function pedirColumna() {
    const label = window.prompt(t("newFieldPrompt"));
    if (label && label.trim()) onAgregarColumna(label.trim());
  }

  function tarjeta(f: Fila) {
    const yoVi = (f.visionado_por ?? []).some((v) => v.usuario === fullName);
    const path = f.datos?.img ?? "";
    return (
      <div className="hp-gcard" key={f.id}>
        <GaleriaImg
          path={path}
          editable={editable}
          departamento={departamento}
          herramientaId={herramientaId}
          filaId={f.id}
          onSave={(v) => set(f, "img", v)}
        />
        {columnas.map((c) => (
          <label className="hp-gfield" key={c.key}>
            <span>
              {c.label}
              {herramientaId === "dir-continuidad-foto" && c.key === "escena" && (f.datos?.escena ?? "").trim() && (
                <VerContinuidadArte escena={f.datos?.escena ?? ""} />
              )}
            </span>
            {c.tipo === "archivo" ? (
              <ArchivoCell
                path={f.datos?.[c.key] ?? ""}
                editable={editable}
                departamento={departamento}
                herramientaId={herramientaId}
                filaId={f.id}
                colKey={c.key}
                onSave={(v) => set(f, c.key, v)}
              />
            ) : c.tipo === "link" ? (
              <LinkCell valor={f.datos?.[c.key] ?? ""} editable={editable} onSave={(v) => set(f, c.key, v)} />
            ) : !c.tipo || c.tipo === "largo" || c.tipo === "texto" ? (
              <RichCell
                valor={f.datos?.[c.key] ?? ""}
                editable={editable}
                onCommit={(html) => set(f, c.key, html)}
                className="hp-gfield-rich hp-cell-rich"
              />
            ) : (
              <input defaultValue={f.datos?.[c.key] ?? ""} readOnly={!editable} onBlur={(e) => set(f, c.key, e.target.value)} />
            )}
          </label>
        ))}
        <div className="hp-gfoot">
          <button className={`hp-vis-mini ${yoVi ? "visto" : ""}`} onClick={() => onVisionar(f.id)}>
            {yoVi ? t("visMiniDone") : t("visMini")}
          </button>
          {editable && <button className="hp-del" onClick={() => onBorrar(f.id)}>✕</button>}
        </div>
      </div>
    );
  }

  // Galerías de continuidad (vestuario/maquillaje/peinado) comparten una columna
  // "personaje" — agruparlas por personaje es cómo el equipo realmente las usa
  // (revisar la continuidad DE alguien, no mirar fotos sueltas sin orden).
  const colPersonaje = columnas.find((c) => c.key === "personaje");
  const grupos = colPersonaje
    ? Object.entries(
        filas.reduce<Record<string, Fila[]>>((acc, f) => {
          const nombre = (f.datos?.personaje ?? "").trim() || t("noCharacter");
          (acc[nombre] ??= []).push(f);
          return acc;
        }, {})
      ).sort(([a], [b]) => a.localeCompare(b, "es"))
    : null;

  return (
    <>
      {editable && columnas.some((c) => !c.tipo || c.tipo === "largo" || c.tipo === "texto") && (
        <RichToolbar className="hp-tabla-richbar" />
      )}
      {filas.length === 0 ? (
        <div className="hp-tabla-empty">
          <span className="hex"></span>
          <p>{t("noRecordsYet")}</p>
          {editable && <button className="cp-btn cp-btn-acc" onClick={onCrear}>{t("addCard")}</button>}
        </div>
      ) : grupos ? (
        grupos.map(([nombre, fs]) => (
          <div className="hp-gal-group" key={nombre}>
            <div className="hp-gal-group-head">
              <span className="hex"></span>
              <span>{nombre}</span>
              <span className="hp-gal-group-count">{fs.length}</span>
            </div>
            <div className="hp-galeria">{fs.map(tarjeta)}</div>
          </div>
        ))
      ) : (
        <div className="hp-galeria">{filas.map(tarjeta)}</div>
      )}
      {editable && filas.length > 0 && (
        <div className="hp-actions">
          <button className="btn acc" onClick={onCrear}>{t("addCard")}</button>
          <button className="btn" onClick={pedirColumna}>{t("addField")}</button>
        </div>
      )}
    </>
  );
}

// ---- Ficha ----
function FichaTool({
  campos,
  fila,
  editable,
  fullName,
  departamento,
  herramientaId,
  herramientaNombre,
  asegurar,
  onGuardar,
  onVisionar,
  onAgregarCampo,
}: {
  campos: Columna[];
  fila: Fila | undefined;
  editable: boolean;
  fullName: string;
  departamento: string;
  herramientaId: string;
  herramientaNombre: string;
  asegurar: () => Promise<Fila>;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onVisionar: (id: string) => void;
  onAgregarCampo: (label: string) => void;
}) {
  const t = useTranslations("hp");
  async function set(key: string, v: string) {
    const f = fila ?? (await asegurar());
    onGuardar(f.id, { ...f.datos, [key]: v }, f);
  }
  function pedirCampo() {
    const label = window.prompt(t("newFieldPrompt"));
    if (label && label.trim()) onAgregarCampo(label.trim());
  }
  const yoVi = !!fila && (fila.visionado_por ?? []).some((v) => v.usuario === fullName);
  return (
    <div className="hp-print-area">
    <PrintHeader herramientaNombre={herramientaNombre} departamento={departamento} />
    {editable && campos.some((c) => !c.tipo || c.tipo === "largo" || c.tipo === "texto") && (
      <RichToolbar className="hp-ficha-richbar" />
    )}
    <div className="hp-ficha">
      {campos.map((c) => (
        <label className="hp-ficha-field" key={c.key}>
          <span>{c.label}</span>
          {c.tipo === "archivo" ? (
            fila ? (
              <ArchivoCell
                path={fila.datos?.[c.key] ?? ""}
                editable={editable}
                departamento={departamento}
                herramientaId={herramientaId}
                filaId={fila.id}
                colKey={c.key}
                onSave={(v) => set(c.key, v)}
              />
            ) : (
              <span className="hp-archivo-empty">—</span>
            )
          ) : c.tipo === "link" ? (
            <LinkCell
              valor={fila?.datos?.[c.key] ?? ""}
              editable={editable}
              onSave={(v) => set(c.key, v)}
            />
          ) : !c.tipo || c.tipo === "largo" || c.tipo === "texto" ? (
            <RichCell
              valor={fila?.datos?.[c.key] ?? ""}
              editable={editable}
              onCommit={(html) => set(c.key, html)}
              className="hp-ficha-rich hp-cell-rich"
            />
          ) : c.tipo === "estado" ? (
            <EstadoSeg valor={fila?.datos?.[c.key] ?? ""} opciones={c.opciones ?? []} onPick={(v) => set(c.key, v)} editable={editable} color />
          ) : c.tipo === "money" ? (
            <div className="hp-money-wrap">
              <input
                type="number"
                className="hp-cell-money"
                defaultValue={fila?.datos?.[c.key] ?? ""}
                readOnly={!editable}
                onBlur={(e) => set(c.key, e.target.value)}
              />
              <span className="hp-money-suffix">€</span>
            </div>
          ) : (
            <input
              type={c.tipo === "fecha" ? "date" : c.tipo === "num" ? "number" : "text"}
              defaultValue={fila?.datos?.[c.key] ?? ""}
              readOnly={!editable}
              onBlur={(e) => set(c.key, e.target.value)}
            />
          )}
        </label>
      ))}
      {editable && (
        <div className="hp-ficha-add">
          <button className="btn" onClick={pedirCampo}>{t("addField")}</button>
        </div>
      )}
      {fila && (
        <div className="hp-single-foot">
          <Firma fila={fila} />
          <button className={`btn ${yoVi ? "" : "acc"}`} onClick={() => onVisionar(fila.id)}>
            {yoVi ? t("unmarkVisited") : t("markVisited")}
          </button>
        </div>
      )}
    </div>
    {fila && (
      <div className="hp-actions">
        <button className="btn" onClick={() => window.print()}>📄 Exportar PDF</button>
      </div>
    )}
    </div>
  );
}

// ---- Nota ----
const NOTA_COLORS = ["#111111","#F4F4F6","#9EEE6A","#19CBE6","#E8A330","#F07A7A","#C084FC","#60A5FA","#FCD34D"];
const NOTA_HIGHLIGHT = ["#FCD34D","#86EFAC","#93C5FD","#F9A8D4","#FCA5A5","transparent"];

function NotaTool({
  fila,
  editable,
  fullName,
  asegurar,
  onGuardar,
  onVisionar,
  estiloDoc,
}: {
  fila: Fila | undefined;
  editable: boolean;
  fullName: string;
  asegurar: () => Promise<Fila>;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onVisionar: (id: string) => void;
  estiloDoc?: string;
}) {
  const t = useTranslations("hp");
  const editorRef = useRef<HTMLDivElement>(null);
  const initialised = useRef(false);
  const barRef = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<null | "color" | "highlight" | "size">(null);

  useEffect(() => {
    if (editorRef.current && (!initialised.current || fila?.id)) {
      editorRef.current.innerHTML = fila?.datos?.texto ?? "";
      initialised.current = true;
    }
  }, [fila?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Cerrar el popover abierto al hacer clic fuera del toolbar.
  useEffect(() => {
    if (!menu) return;
    function onDown(e: MouseEvent) {
      if (barRef.current && !barRef.current.contains(e.target as Node)) setMenu(null);
    }
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [menu]);

  async function commit() {
    const html = editorRef.current?.innerHTML ?? "";
    const f = fila ?? (await asegurar());
    onGuardar(f.id, { ...f.datos, texto: html }, f);
  }

  function exec(cmd: string, val?: string) {
    document.execCommand(cmd, false, val);
    editorRef.current?.focus();
  }

  function highlight(color: string) {
    // hiliteColor = only selected text; backColor = whole block. Try hiliteColor first (Firefox/Chrome).
    const cmd = document.queryCommandSupported("hiliteColor") ? "hiliteColor" : "backColor";
    exec(cmd, color === "transparent" ? "transparent" : color);
  }

  const yoVi = !!fila && (fila.visionado_por ?? []).some((v) => v.usuario === fullName);

  return (
    <div className="hp-nota-wrap">
      {editable && (
        <div className="hp-nota-toolbar" ref={barRef}>
          {/* Formato inline */}
          <div className="hp-tb-group">
            <button type="button" title={t("bold")} onMouseDown={(e) => { e.preventDefault(); exec("bold"); }}><Icon name="bold" /></button>
            <button type="button" title={t("italic")} onMouseDown={(e) => { e.preventDefault(); exec("italic"); }}><Icon name="italic" /></button>
            <button type="button" title={t("underline")} onMouseDown={(e) => { e.preventDefault(); exec("underline"); }}><Icon name="underline" /></button>
            <button type="button" title={t("strike")} onMouseDown={(e) => { e.preventDefault(); exec("strikeThrough"); }}><Icon name="strikethrough" /></button>
          </div>
          {/* Bloques */}
          <div className="hp-tb-group">
            <button type="button" title={t("titleBlock")} onMouseDown={(e) => { e.preventDefault(); exec("formatBlock", "H3"); }}><Icon name="heading" /></button>
            <button type="button" title={t("normalText")} onMouseDown={(e) => { e.preventDefault(); exec("formatBlock", "DIV"); }}><Icon name="paragraph" /></button>
            <button type="button" title={t("bulletList")} onMouseDown={(e) => { e.preventDefault(); exec("insertUnorderedList"); }}><Icon name="list" /></button>
            <button type="button" title={t("numberList")} onMouseDown={(e) => { e.preventDefault(); exec("insertOrderedList"); }}><Icon name="list-ordered" /></button>
          </div>
          {/* Alineación */}
          <div className="hp-tb-group">
            <button type="button" title={t("alignLeft")} onMouseDown={(e) => { e.preventDefault(); exec("justifyLeft"); }}><Icon name="align-left" /></button>
            <button type="button" title={t("alignCenter")} onMouseDown={(e) => { e.preventDefault(); exec("justifyCenter"); }}><Icon name="align-center" /></button>
            <button type="button" title={t("alignRight")} onMouseDown={(e) => { e.preventDefault(); exec("justifyRight"); }}><Icon name="align-right" /></button>
          </div>
          {/* Color, resaltado y tamaño: en popovers para no saturar el toolbar */}
          <div className="hp-tb-group">
            <div className="hp-tb-pop">
              <button type="button" className={`hp-tb-trigger${menu === "color" ? " open" : ""}`} title={t("textColor")}
                onMouseDown={(e) => { e.preventDefault(); setMenu(menu === "color" ? null : "color"); }}>
                <Icon name="text-color" /><Icon name="chevron-down" size={9} />
              </button>
              {menu === "color" && (
                <div className="hp-tb-menu hp-tb-swatches">
                  {NOTA_COLORS.map((c) => (
                    <button key={c} type="button" title={c} style={{ background: c }}
                      onMouseDown={(e) => { e.preventDefault(); exec("foreColor", c); setMenu(null); }} />
                  ))}
                </div>
              )}
            </div>
            <div className="hp-tb-pop">
              <button type="button" className={`hp-tb-trigger${menu === "highlight" ? " open" : ""}`} title={t("highlight")}
                onMouseDown={(e) => { e.preventDefault(); setMenu(menu === "highlight" ? null : "highlight"); }}>
                <Icon name="highlighter" /><Icon name="chevron-down" size={9} />
              </button>
              {menu === "highlight" && (
                <div className="hp-tb-menu hp-tb-swatches">
                  {NOTA_HIGHLIGHT.map((c) => (
                    <button key={c} type="button" title={c === "transparent" ? t("noHighlight") : c}
                      className={c === "transparent" ? "hp-tb-swatch-none" : ""}
                      style={{ background: c === "transparent" ? "transparent" : c }}
                      onMouseDown={(e) => { e.preventDefault(); highlight(c); setMenu(null); }}>
                      {c === "transparent" ? <Icon name="x" size={12} /> : ""}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="hp-tb-pop">
              <button type="button" className={`hp-tb-trigger${menu === "size" ? " open" : ""}`} title={t("textSize")}
                onMouseDown={(e) => { e.preventDefault(); setMenu(menu === "size" ? null : "size"); }}>
                <Icon name="type" /><Icon name="chevron-down" size={9} />
              </button>
              {menu === "size" && (
                <div className="hp-tb-menu hp-tb-sizes">
                  {([["2", t("sizeSmall")], ["3", t("sizeNormal")], ["4", t("sizeLarge")], ["5", t("sizeXLarge")]] as const).map(([v, label]) => (
                    <button key={v} type="button"
                      onMouseDown={(e) => { e.preventDefault(); exec("fontSize", v); setMenu(null); }}>{label}</button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      <div
        ref={editorRef}
        className={`hp-nota hp-nota-editor ${estiloDoc ?? ""} ${!editable ? "readonly" : ""}`}
        contentEditable={editable}
        suppressContentEditableWarning
        onBlur={commit}
        data-placeholder={t("writeHere")}
      />
      {fila && (
        <div className="hp-single-foot">
          <Firma fila={fila} />
          <button className={`btn ${yoVi ? "" : "acc"}`} onClick={() => onVisionar(fila.id)}>
            {yoVi ? t("unmarkVisited") : t("markVisited")}
          </button>
        </div>
      )}
    </div>
  );
}

// ---- Checklist ----
type Item = { texto: string; hecho: boolean };
function ChecklistTool({
  fila,
  editable,
  fullName,
  asegurar,
  onGuardar,
  onVisionar,
  itemsPrecargados,
}: {
  fila: Fila | undefined;
  editable: boolean;
  fullName: string;
  asegurar: () => Promise<Fila>;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onVisionar: (id: string) => void;
  itemsPrecargados?: string[];
}) {
  const t = useTranslations("hp");
  const sinGuardar = !fila?.datos?.items;
  const items: Item[] = (() => {
    if (sinGuardar && itemsPrecargados?.length) {
      return itemsPrecargados.map((texto) => ({ texto, hecho: false }));
    }
    try { return JSON.parse(fila?.datos?.items ?? "[]"); } catch { return []; }
  })();
  const [nuevo, setNuevo] = useState("");

  async function persist(next: Item[]) {
    const f = fila ?? (await asegurar());
    onGuardar(f.id, { ...f.datos, items: JSON.stringify(next) }, f);
  }
  const yoVi = !!fila && (fila.visionado_por ?? []).some((v) => v.usuario === fullName);
  const hechas = items.filter((i) => i.hecho).length;

  return (
    <div className="hp-checklist">
      {items.length > 0 && (
        <div className="hp-check-progress">
          <div className="hp-check-bar"><span style={{ width: `${(hechas / items.length) * 100}%` }}></span></div>
          <span>{hechas}/{items.length}</span>
        </div>
      )}
      {items.map((it, idx) => (
        <label key={idx} className={`hp-check-row ${it.hecho ? "done" : ""}`}>
          <input
            type="checkbox"
            checked={it.hecho}
            disabled={!editable}
            onChange={() => persist(items.map((x, i) => (i === idx ? { ...x, hecho: !x.hecho } : x)))}
          />
          <span>{it.texto}</span>
          {editable && <button className="hp-del" onClick={() => persist(items.filter((_, i) => i !== idx))}>✕</button>}
        </label>
      ))}
      {editable && (
        <div className="hp-check-add">
          <input
            value={nuevo}
            onChange={(e) => setNuevo(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && nuevo.trim()) { e.preventDefault(); persist([...items, { texto: nuevo.trim(), hecho: false }]); setNuevo(""); } }}
            placeholder={t("newPoint")}
          />
          <button className="btn" onClick={() => { if (nuevo.trim()) { persist([...items, { texto: nuevo.trim(), hecho: false }]); setNuevo(""); } }}>{t("add")}</button>
        </div>
      )}
      {fila && (
        <div className="hp-single-foot">
          <Firma fila={fila} />
          <button className={`btn ${yoVi ? "" : "acc"}`} onClick={() => onVisionar(fila.id)}>
            {yoVi ? t("unmarkVisited") : t("markVisited")}
          </button>
        </div>
      )}
    </div>
  );
}

// ============================================================
// EJEMPLOS — "nunca en blanco". Al abrir una herramienta sin filas se muestra
// el diagrama YA planteado con tarjetas de ejemplo (fantasma): contenido
// realista que enseña QUÉ va en cada campo. El usuario decide: "Comenzar con
// este ejemplo" (los adopta como filas reales editables) o "Empezar en blanco".
// Nunca un vacío con solo "Agregar". Reusable en todos los departamentos.
// ============================================================
type Ejemplo = Record<string, string>;

function ghostFilas(ejemplos: Ejemplo[]): Fila[] {
  return ejemplos.map((datos, i) => ({
    id: `__ej_${i}`,
    datos,
    orden: i,
    registro: [],
    visionado_por: [],
    autor_nombre: null,
    editor_nombre: null,
    updated_at: "",
    _ej: true,
  } as Fila & { _ej: true }));
}
function esGhost(f: Fila): boolean {
  return (f as Fila & { _ej?: boolean })._ej === true;
}

// Barra de adopción que acompaña a las tarjetas-ejemplo cuando la herramienta
// está vacía y es editable. Siembra los ejemplos como filas reales o arranca en blanco.
function AdoptarEjemplos({
  ejemplos,
  onCrear,
}: {
  ejemplos: Ejemplo[];
  onCrear: (datos?: Record<string, string>, ordenForzado?: number) => void;
}) {
  const t = useTranslations("hp");
  return (
    <div className="cp-ejbar">
      <div className="cp-ejbar-txt"><b>{t("ejTitle")}</b> {t("ejDesc")}</div>
      <div className="cp-ejbar-actions">
        {/* Antes había un botón "Comenzar con este ejemplo" que sembraba TODOS
            los ejemplos de golpe (crearFila() N veces). Se sacó: además del
            volumen de filas creadas sin revisar, en herramientas con un
            índice único legado a nivel de fila (ver Biblia §4.8) una
            segunda fila cualquiera rompe igual, ejemplo o no — el problema
            de fondo se resuelve en la base, no evitando el batch. Ahora un
            solo botón: descarta el ejemplo y arranca con una fila en blanco
            para cargar la propia. */}
        <button className="cp-btn cp-btn-acc" onClick={() => onCrear({})}>{t("ejBlank")}</button>
      </div>
    </div>
  );
}

// Wrapper "nunca en blanco" para vistas de 1ª generación (Foto/Arte/Ejecutivo)
// SIN tocar su interior: cuando no hay filas, inyecta filas-ejemplo (fantasma)
// en solo-lectura + barra de adopción. Render-prop: children(filasEfectivas, editableEfectivo).
export function VistaConEjemplos({ ejemplos, filas, editable, onCrear, children }: {
  ejemplos: Ejemplo[]; filas: Fila[]; editable: boolean;
  onCrear: (datos: Record<string, string>, ordenForzado?: number) => void;
  children: (filas: Fila[], editable: boolean) => React.ReactNode;
}) {
  const hay = filas.length > 0;
  const fs = hay ? filas : ghostFilas(ejemplos);
  return (
    <>
      {!hay && editable && <AdoptarEjemplos ejemplos={ejemplos} onCrear={(d, ord) => onCrear(d ?? {}, ord)} />}
      <div className={!hay ? "cp-ghost-grid" : ""}>{children(fs, editable && hay)}</div>
    </>
  );
}

// Ejemplos genéricos por componente 1ª gen (demuestran la estructura para
// cualquier herramienta que use ese componente — "Marea Oscura").
const EJ_FOCO: Ejemplo[] = [
  { escena: "12", a: "A — puerta del faro", b: "B — mesa de la bitácora", c: "C — ventana a la niebla", optica: "35mm", notas: "El foco sigue a Marea de A a C." },
  { escena: "8", a: "A — Marea en el muelle", b: "B — barca al fondo", c: "", optica: "50mm", notas: "Rack focus cuando llega la barca." },
];
const EJ_PLANO: Ejemplo[] = [
  { escena: "1", plano: "1A", num_plano: "1", objeto: "Plano general del faro al amanecer.", estado: "Pendiente" },
  { escena: "1", plano: "1B", num_plano: "2", objeto: "Primer plano de Marea observando la luz apagada.", estado: "Rodado" },
  { escena: "8", plano: "8A", num_plano: "1", objeto: "Travelling del muelle con figuración.", estado: "Pendiente" },
];
const EJ_PENDIENTES: Ejemplo[] = [
  { objeto: "Farol de aceite (atrezzo)", descripcion: "Se necesita para la escena 1 del faro.", estado: "Pendiente", prioridad: "Alta" },
  { objeto: "Cuaderno de bitácora", descripcion: "Con nombres tachados, encargado a utilería.", estado: "En proceso", prioridad: "Media" },
];
// Avisos y confirmaciones de citación — contenido rico y variado: varios
// destinatarios/departamentos reales de un rodaje, mezcla de canales y de
// estados (confirmado/no leído/pendiente), no un caso pelado de 2-3 filas.
const EJ_AVISOS_CITACION: Ejemplo[] = [
  {
    mensaje: "Cambio de citación: mañana 15/7 el equipo técnico entra 06:00 en vez de 07:00 por el traslado al Faro de Punta Alta (30 min más de viaje). Cámara y eléctricos, por favor confirmar.",
    destinatario: "Cámara y Eléctricos",
    fecha_envio: "2026-07-14T19:05",
    canal: "WhatsApp",
    estado_confirmacion: "Confirmado",
    confirmado_por: "Kepa Aguirre (Jefe de cámara)",
  },
  {
    mensaje: "Recordatorio: mañana rodamos en el muelle, exterior. Traer ropa de abrigo, el parte meteorológico anuncia viento fuerte desde las 09:00.",
    destinatario: "Reparto principal",
    fecha_envio: "2026-07-14T19:10",
    canal: "Callsheet",
    estado_confirmacion: "Confirmado",
    confirmado_por: "Irene Calvo",
  },
  {
    mensaje: "Se adelanta la hora de maquillaje de Pablo Yagüe a las 05:15 (antes 05:45) por la escena 14 de efectos (herida en la ceja).",
    destinatario: "Maquillaje/FX",
    fecha_envio: "2026-07-14T20:02",
    canal: "Llamada",
    estado_confirmacion: "Confirmado",
    confirmado_por: "Marina Sotelo",
  },
  {
    mensaje: "Convocatoria de figuración (8 extras) confirmada para el jueves en la plaza del ayuntamiento, 08:00. Traer vestuario de época según indicación de Arte.",
    destinatario: "Figuración",
    fecha_envio: "2026-07-14T20:30",
    canal: "WhatsApp",
    estado_confirmacion: "No leído",
    confirmado_por: "",
  },
  {
    mensaje: "Aviso a Transporte: la furgoneta de 9 plazas sale 20 min antes (05:30) por el cambio de citación de Cámara. Avisar al conductor Sergi Roma.",
    destinatario: "Transporte",
    fecha_envio: "2026-07-14T20:45",
    canal: "Llamada",
    estado_confirmacion: "No leído",
    confirmado_por: "",
  },
  {
    mensaje: "Se confirma catering para 32 personas en locación mañana, desayuno 06:30 y almuerzo 13:00. Hay 2 dietas sin gluten (ver lista de Producción).",
    destinatario: "Catering",
    fecha_envio: "2026-07-14T21:00",
    canal: "Presencial",
    estado_confirmacion: "Pendiente",
    confirmado_por: "",
  },
  {
    mensaje: "Aviso urgente: la escena 21 (Marta decide quedarse) se mueve del jueves al viernes por disponibilidad de grúa. Dirección de actores, reorganizar el ensayo previsto para el jueves.",
    destinatario: "Dirección de actores",
    fecha_envio: "2026-07-14T21:20",
    canal: "WhatsApp",
    estado_confirmacion: "Pendiente",
    confirmado_por: "",
  },
];

const EJ_TIMELINE_DEC: Ejemplo[] = [
  { decorado: "Interior del faro", inicio_construccion: "2026-06-20", fin_construccion: "2026-07-01", montaje: "2026-07-10", rodaje: "2026-07-14", desmontaje: "2026-07-16", responsable: "Dir. de arte", estado: "En construcción" },
  { decorado: "Casa de Elsa", inicio_construccion: "2026-07-02", fin_construccion: "2026-07-12", montaje: "2026-07-15", rodaje: "2026-07-16", desmontaje: "2026-07-18", responsable: "Ayudantía de arte", estado: "Pendiente" },
];
const EJ_FX: Ejemplo[] = [
  { escena: "20", personaje: "Elsa", tipo_efecto: "Herida", descripcion_tecnica: "Corte en la ceja con látex y sangre.", materiales: "Látex, sangre artificial, paleta.", foto_proceso: "", foto_resultado: "" },
  { escena: "14", personaje: "Marea", tipo_efecto: "Cansancio", descripcion_tecnica: "Ojeras y palidez para el clímax.", materiales: "Sombras, base pálida.", foto_proceso: "", foto_resultado: "" },
];
const EJ_GENERADOR: Ejemplo[] = [
  { jornada: "2026-07-14", localizacion: "Faro (exterior)", kw_consumidos: "18", kw_disponibles: "25", combustible_inicio: "100", combustible_fin: "40", incidencias: "Sin incidencias." },
  { jornada: "2026-07-15", localizacion: "Puerto", kw_consumidos: "22", kw_disponibles: "25", combustible_inicio: "80", combustible_fin: "15", incidencias: "Repostar antes de la próxima jornada." },
];
const EJ_CONTINUIDAD_G: Ejemplo[] = [
  { personaje: "Marea", escena: "1", estado: "Confirmado", fecha: "2026-07-14" },
  { personaje: "Marea", escena: "8", estado: "Pendiente", fecha: "2026-07-15" },
];
const EJ_PRESUP: Ejemplo[] = [
  { partida: "Equipo de cámara", presupuestado: "12000", real: "11200", estado: "En presupuesto" },
  { partida: "Localizaciones", presupuestado: "8000", real: "9500", estado: "Sobrepasado" },
];
const EJ_STRIPBOARD: Ejemplo[] = [
  { dia: "3", escena: "1", intext: "INT", dianoche: "Amanecer", locacion: "Faro (interior)", paginas: "2 1/8", elenco: "Marea", sinopsis: "Marea encuentra la luz apagada y sube corriendo la escalera.", ref: "" },
  { dia: "3", escena: "8", intext: "EXT", dianoche: "Día", locacion: "Puerto", paginas: "1 4/8", elenco: "Marea, Farero", sinopsis: "Marea busca al farero entre los pescadores del muelle.", ref: "" },
];
const EJ_TRANSPORTE: Ejemplo[] = [
  { fecha: "2026-07-14", vehiculo: "Furgón 9 plazas — 4521-KTP", conductor: "Sergi Roma", pasajeros: "Equipo de cámara", origen: "Base de producción", destino: "Faro de Punta Alta", hora_salida: "05:30", hora_llegada: "06:15", estado: "Llegó", notas: "" },
  { fecha: "2026-07-14", vehiculo: "Coche de producción — 7788-LMN", conductor: "Ana Puig", pasajeros: "Kepa Aguirre (DF)", origen: "Hotel equipo", destino: "Faro de Punta Alta", hora_salida: "05:45", hora_llegada: "06:20", estado: "En ruta", notas: "" },
];
const EJ_PARTE_DIARIO: Ejemplo[] = [
  { fecha: "2026-07-14", dia: "3", locacion: "Faro de Punta Alta", hora_inicio: "06:00", hora_fin: "19:30", horas_extra: "1.5", escenas_rodadas: "1, 3", paginas_rodadas: "3 1/8", paginas_pendientes: "0", extras: "0", accidentes: "", retrasos: "Viento retrasó 30 min el montaje de luces.", notas: "Buen ritmo, se ganó media página al plan.", firma_dir: "", firma_prod: "" },
];
const EJ_CATERING_GENERAL: Ejemplo[] = [
  { fecha: "2026-07-14", servicio: "Comida", personas: "32", especiales: "3 vegetarianos, 1 celíaco", menu: "Arroz de pescado + ensalada", hora_servicio: "13:30", proveedor: "Catering Costa", coste: "480", estado: "Confirmado" },
];
const EJ_PLAN_SEMANA: Ejemplo[] = [
  { dia: "Lunes 14/7", localizacion: "Faro de Punta Alta", escenas: "1, 3", crew_necesario: "22", extras_necesarios: "0", hora_inicio: "06:00", hora_fin_estimada: "19:30", notas: "Amanecer a las 06:12, cámara lista 05:45.", estado: "Confirmado" },
  { dia: "Martes 15/7", localizacion: "Puerto", escenas: "8", crew_necesario: "22", extras_necesarios: "8", hora_inicio: "08:00", hora_fin_estimada: "18:00", notas: "Figuración de pescadores, confirmar vestuario.", estado: "Planificado" },
];
const EJ_PLAN_LOCACIONES_JORNADA: Ejemplo[] = [
  { dia: "3", fecha: "2026-07-14", locacion: "Faro de Punta Alta", direccion: "Camino del Faro s/n", hora_llegada: "05:30", hora_inicio: "06:00", hora_fin: "19:30", escenas: "1, 3", notas_logistica: "Sin señal, llevar walkies. Parking limitado a 6 vehículos.", permiso_doc: "" },
];
const EJ_PLAN_REESCRITURA: Ejemplo[] = [
  { tipo_registro: "Pase", nombre: "Pase de estructura", estado_pase: "En curso", version_origen: "v4.0", version_destino: "v5.0", fecha_entrega: "2026-08-30", objetivo: "Resolver la caída del segundo acto señalada en el informe de Laura Sanz." },
  { tipo_registro: "Pase", nombre: "Pase de diálogo", estado_pase: "Planificado", version_origen: "v5.0", version_destino: "v6.0", objetivo: "Bajar el nivel expositivo, sobre todo en Elsa." },
  { tipo_registro: "Nota", texto: "Adelantar el hallazgo del cuaderno a la página 38.", origen: "Script doctor", escenas: "12, 13", pase: "Pase de estructura", estado_nota: "Hecha" },
  { tipo_registro: "Nota", texto: "Recortar la secuencia del puerto a la mitad.", origen: "Propia", escenas: "7", pase: "Pase de estructura", estado_nota: "Hecha" },
  { tipo_registro: "Nota", texto: "Reescribir la salida de Elsa: hoy no tiene consecuencia sobre Marea.", origen: "Script doctor", escenas: "22, 23, 30", pase: "Pase de estructura", estado_nota: "En el pase" },
  { tipo_registro: "Nota", texto: "Fusionar las secuencias 14 y 16, cumplen la misma función.", origen: "Script doctor", escenas: "14, 16", pase: "Pase de estructura", estado_nota: "En el pase" },
  { tipo_registro: "Nota", texto: "La secuencia 16 es la que se usa en el teaser, mantenerla entera.", origen: "Producción", escenas: "16", estado_nota: "Sin triar" },
  { tipo_registro: "Nota", texto: "Decidir de una vez si el faro se apaga antes o después del clímax.", origen: "Propia", estado_nota: "Sin triar" },
  { tipo_registro: "Nota", texto: "Probar un prólogo en el mar antes del título.", origen: "Dirección", estado_nota: "Pospuesta" },
];
const EJ_INFORMES: Ejemplo[] = [
  {
    version_analizada: "v4.0", origen: "Encargado", autor: "Laura Sanz", fecha: "2026-08-12",
    veredicto: "Necesita otro pase",
    logline: "Una farera que perdió la voz descubre que las cartas sin remite que recibe hace veinte años las escribió ella misma.",
    diagnostico: "El concepto sostiene la película entera, pero el segundo acto se apoya en repetición: tres secuencias distintas cumplen la misma función dramática. El ritmo cae entre las páginas 45 y 62.",
    valoracion: JSON.stringify([
      { categoria: "Concepto", nivel: "Excelente" }, { categoria: "Estructura", nivel: "Bueno" },
      { categoria: "Personajes", nivel: "Bueno" }, { categoria: "Diálogo", nivel: "Aceptable" },
      { categoria: "Ritmo", nivel: "Aceptable" },
    ]),
    recomendaciones: JSON.stringify([
      { severidad: "Bloqueante", escenas: "Esc. 14, 16 · pág. 45-62", texto: "Tres secuencias del segundo acto cumplen la misma función dramática. Fusionar dos o darle a una un giro que la justifique.", estado: "Sin triar" },
      { severidad: "Bloqueante", escenas: "Esc. 22", texto: "La salida de Elsa no tiene consecuencia sobre Marea. Sin eso el tercer acto arranca sin motor.", estado: "En el plan" },
      { severidad: "Opcional", escenas: "Esc. 3", texto: "Considerar abrir con la carta en vez del faro.", estado: "Descartada", motivo: "Rompe el punto de vista de Marea, ya se probó en v2.0." },
    ]),
  },
  {
    version_analizada: "v3.0", origen: "Coverage recibido", autor: "Ikusmira Berriak", fecha: "2026-06-18",
    veredicto: "Considerar",
    valoracion: JSON.stringify([
      { categoria: "Concepto", nivel: "Excelente" }, { categoria: "Estructura", nivel: "Aceptable" },
      { categoria: "Personajes", nivel: "Bueno" }, { categoria: "Diálogo", nivel: "Bueno" },
      { categoria: "Ritmo", nivel: "Flojo" },
    ]),
  },
];
const EJ_TAREAS_ADMIN: Ejemplo[] = [
  {
    tarea: "Renovar seguro de responsabilidad civil de rodaje", categoria: "Seguros", prioridad: "Alta",
    vencimiento: "2026-11-24", responsable: "Marta Oyarzun", estado: "En curso",
    subtareas: JSON.stringify([
      { item: "Pedir cotización renovación a Mapfre Producciones", hecha: "Sí" },
      { item: "Confirmar cobertura de drones para escena 22", hecha: "No" },
      { item: "Enviar póliza firmada a locación del faro", hecha: "No" },
    ]),
    notas: "La póliza actual vence antes de la jornada del faro — no se puede rodar ahí sin la renovación firmada.",
  },
  {
    tarea: "Pago de nóminas de la semana 3 al equipo técnico", categoria: "Pagos", prioridad: "Alta",
    vencimiento: "2026-11-25", responsable: "Asistencia de producción", estado: "Pendiente",
    subtareas: JSON.stringify([
      { item: "Verificar horas extra reportadas en partes diarios", hecha: "Sí" },
      { item: "Enviar planilla a gestoría", hecha: "Sí" },
      { item: "Confirmar transferencia con el banco", hecha: "No" },
    ]),
    notas: "Gestoría pide la planilla cerrada antes de las 10:00 para procesar el pago el mismo día.",
  },
  {
    tarea: "Permiso de rodaje en vía pública — escena del puerto", categoria: "Permisos", prioridad: "Alta",
    vencimiento: "2026-11-20", responsable: "Ana Puig", estado: "Bloqueada",
    subtareas: JSON.stringify([
      { item: "Presentar plano de ocupación de calle al ayuntamiento", hecha: "Sí" },
      { item: "Pagar tasa municipal de ocupación", hecha: "No" },
      { item: "Coordinar corte de tráfico con policía local", hecha: "No" },
    ]),
    notas: "El ayuntamiento no agenda la reunión de corte de tráfico hasta que la tasa esté pagada. Escalar a producción ejecutiva si no se resuelve hoy.",
  },
  {
    tarea: "Alta en Seguridad Social del nuevo auxiliar de cámara", categoria: "Trámites", prioridad: "Media",
    vencimiento: "2026-11-26", responsable: "Asistencia de producción", estado: "En curso",
    subtareas: JSON.stringify([
      { item: "Recoger DNI y datos bancarios", hecha: "Sí" },
      { item: "Dar de alta en TGSS antes del primer día de trabajo", hecha: "No" },
    ]),
    notas: "Empieza el lunes — el alta tiene que estar hecha antes de esa fecha, no el mismo día.",
  },
  {
    tarea: "Tramitar devolución de IVA de alquiler de equipo de cámara", categoria: "Trámites", prioridad: "Baja",
    vencimiento: "2026-12-10", responsable: "Gestoría externa", estado: "Pendiente",
    subtareas: JSON.stringify([
      { item: "Recopilar facturas de alquiler del mes", hecha: "No" },
      { item: "Enviar a gestoría con el modelo correspondiente", hecha: "No" },
    ]),
    notas: "",
  },
  {
    tarea: "Contrato de cesión de derechos de imagen — figuración del puerto", categoria: "Documentación legal", prioridad: "Media",
    vencimiento: "2026-11-19", responsable: "Marta Oyarzun", estado: "Hecha",
    subtareas: JSON.stringify([
      { item: "Imprimir formularios de cesión en castellano y euskera", hecha: "Sí" },
      { item: "Recoger firmas de los 8 figurantes", hecha: "Sí" },
      { item: "Escanear y archivar en carpeta del proyecto", hecha: "Sí" },
    ]),
    notas: "Archivado. Copia enviada a producción ejecutiva el 19/11.",
  },
  {
    tarea: "Renovar alquiler de furgón de producción", categoria: "Logística administrativa", prioridad: "Media",
    vencimiento: "2026-11-30", responsable: "Sergi Roma", estado: "Pendiente",
    subtareas: JSON.stringify([
      { item: "Confirmar kilometraje y estado con la empresa de alquiler", hecha: "No" },
      { item: "Negociar extensión por 2 semanas más de rodaje", hecha: "No" },
    ]),
    notas: "",
  },
  {
    tarea: "Pago de tasa de permiso de dron (AESA)", categoria: "Pagos", prioridad: "Alta",
    vencimiento: "2026-11-18", responsable: "Asistencia de producción", estado: "Hecha",
    subtareas: JSON.stringify([
      { item: "Confirmar NOTAM de la zona del faro", hecha: "Sí" },
      { item: "Pagar tasa y descargar justificante", hecha: "Sí" },
    ]),
    notas: "Justificante archivado junto al seguro de responsabilidad civil de drones.",
  },
];
const EJ_BANCO_INV: Ejemplo[] = [
  {
    tema: "Señales de niebla en faros del Cantábrico", tipo_fuente: "Archivo",
    fuente: "Autoridad Portuaria de Santander", referencia: "Expediente 1974/AP-233 · caja 12",
    cita: "La sirena emitía dos toques de tres segundos cada treinta segundos en condiciones de visibilidad reducida.",
    escenas: "1, 12", uso: "Dato de contexto", verificado: "Verificado",
    verificado_por: "Marta Ruiz", fecha_verificacion: "2026-06-03", consulta_legal: "No hace falta",
  },
  {
    tema: "Fotografía del faro, 1958", tipo_fuente: "Prensa",
    fuente: "Diario Montañés · hemeroteca", referencia: "14 nov 1958 · autor sin identificar",
    escenas: "5", uso: "Se reproduce en pantalla", verificado: "Sin verificar", consulta_legal: "Abierta",
  },
  {
    tema: "Afasia por trauma: recuperación parcial del habla", tipo_fuente: "Entrevista",
    fuente: "Dra. Iríbar, neuróloga",
    cita: "La recuperación no es lineal: puede volver una palabra suelta años antes que una frase.",
    escenas: "22, 30", uso: "Dato de contexto", verificado: "Verificado",
    verificado_por: "Marta Ruiz", fecha_verificacion: "2026-07-11",
    contradice_a: "Manual de afasia, Ed. Panamericana 2019",
    decision_contradiccion: "Se usa la entrevista: describe casos atípicos documentados. Se anota como licencia dramática consultada con especialista.",
  },
];
const EJ_TRATAMIENTO: Ejemplo[] = [
  { tipo_documento: "Logline", version: "v2", fecha: "2026-07-10",
    texto_original: "Una farera que perdió la voz descubre que las cartas sin remite que recibe hace veinte años las escribió ella misma.",
    traducciones: JSON.stringify([{ idioma: "Inglés", texto: "A lighthouse keeper who lost her voice discovers that the unsigned letters she's received for twenty years were written by herself.", estado: "Revisado por nativo" }]) },
  { tipo_documento: "Sinopsis", version: "v2", fecha: "2026-07-10",
    texto_original: "Marea vive sola en el faro desde que su madre desapareció. Cuando una carta sin remite la obliga a enfrentar su pasado, descubre un secreto que va a cambiar todo lo que creía saber sobre esa noche.",
    traducciones: JSON.stringify([{ idioma: "Inglés", texto: "Marea has lived alone at the lighthouse since her mother disappeared.", estado: "Traducción automática" }]) },
];
const EJ_TRADUCCION: Ejemplo[] = [
  { escena: "12", personaje: "Marea", texto_original: "No hay luz esta noche. El farol se apagó solo.", timecode_inicio: "00:14:22,100", timecode_fin: "00:14:24,800",
    traducciones: JSON.stringify([{ idioma: "Inglés", texto: "There's no light tonight. The lantern went out by itself.", estado: "Traducción automática" }]) },
  { escena: "12", personaje: "Elsa", texto_original: "Nunca se apaga solo. Alguien estuvo acá.", timecode_inicio: "00:14:25,200", timecode_fin: "00:14:27,900",
    traducciones: JSON.stringify([{ idioma: "Inglés", texto: "It never goes out on its own. Someone was here.", estado: "Revisado por nativo" }]) },
  { escena: "13", personaje: "Marea", texto_original: "¿Quién más tiene la llave del faro además de nosotras?", timecode_inicio: "00:14:31,000", timecode_fin: "00:14:32,400",
    traducciones: JSON.stringify([{ idioma: "Inglés", texto: "Who else has the key to the lighthouse besides the two of us?", estado: "Traducción automática" }]) },
];
const EJ_CASHFLOW: Ejemplo[] = [
  { periodo: "2026-08-03", concepto: "Cobro anticipo ICAA", ingresos_previstos: "50000", ingresos_reales: "50000", gastos_previstos: "30000", gastos_reales: "32000", saldo: "18000", estado: "OK" },
  { periodo: "2026-08-10", concepto: "Nómina semana de rodaje 2", ingresos_previstos: "0", ingresos_reales: "0", gastos_previstos: "25000", gastos_reales: "28000", saldo: "-10000", estado: "Déficit", notas: "Cubrir con el anticipo de la semana anterior." },
];
const EJ_PIPELINE: Ejemplo[] = [
  { fuente: "ICAA (ayuda selectiva)", importe: "180000", estado: "En negociación", estado_firma: "Pendiente" },
  { fuente: "Coproducción Francia", importe: "120000", estado: "Acordado", estado_firma: "Parcial" },
];
const EJ_MODELO: Ejemplo[] = [
  { concepto: "Taquilla (España)", tipo: "Ingreso", conservador: "120000", base: "180000", optimista: "260000", hipotesis: "35.000 espectadores en el escenario base." },
  { concepto: "Ventas internacionales", tipo: "Ingreso", conservador: "140000", base: "220000", optimista: "340000", hipotesis: "Mínimo garantizado del sales agent + 6 territorios." },
  { concepto: "VOD / streaming", tipo: "Ingreso", conservador: "60000", base: "90000", optimista: "130000", hipotesis: "" },
  { concepto: "TV / free-TV", tipo: "Ingreso", conservador: "40000", base: "60000", optimista: "80000", hipotesis: "" },
  { concepto: "Coste de producción", tipo: "Coste", conservador: "460000", base: "460000", optimista: "460000", hipotesis: "Presupuesto cerrado, no varía por escenario." },
];

// Registro central de ejemplos por herramienta, para las herramientas que
// reutilizan patrones compartidos (FichaEquipo / AgendaDia / DocStatusBoard).
// Los componentes bespoke definen sus ejemplos inline; estos son para el resto.
export const EJEMPLOS_POR_ID: Record<string, Ejemplo[]> = {
  // Dato real del proyecto de prueba (no inventado): Lúa Brizal, menor de 12
  // años con permiso de trabajo de menor (escenas 45-50), y la secuencia de
  // riesgo con doble de acción sobre el canal de desagüe (escenas 51-55) —
  // ambas "No apta"/"Requiere consentimiento". El resto son escenas sin
  // restricción, para que se vea la variedad real, no solo el caso crítico.
  "mo-memoria": [
    {
      escena: "Esc. 45-50 — Casa de los Brizal (menor en escena)",
      flag_redes: "No apta",
      motivo: "Lúa Brizal (ficticia), sobrina de Marta, 12 años — permiso de trabajo de menor, tutor/docente en set. El BTS de making of necesita autorización de imagen adicional y distinta del permiso de trabajo, que hoy no está firmada.",
      origen_restriccion: "RRHH (menores)",
      consentimiento_vinculado: "",
      revisado_por: "Dirección de making of",
      fecha_revision: "2026-11-18",
    },
    {
      escena: "Esc. 51-55 — Pasarela sobre canal de desagüe (de noche)",
      flag_redes: "No apta",
      motivo: "Secuencia de riesgo físico con doble de acción, coordinador de especialistas y protocolo de rescate acuático. No se publica hasta confirmar con Producción que el material no expone el procedimiento de seguridad.",
      origen_restriccion: "Producción (seguridad)",
      consentimiento_vinculado: "",
      revisado_por: "Dirección de making of",
      fecha_revision: "2026-11-18",
    },
    {
      escena: "Esc. 8 — Muelle, amanecer",
      flag_redes: "Apta",
      motivo: "Plano general de ambiente, sin reparto principal en primer plano. Buen material de clima para redes.",
      origen_restriccion: "Dirección de making of",
      consentimiento_vinculado: "",
      revisado_por: "Dirección de making of",
      fecha_revision: "2026-11-10",
    },
    {
      escena: "Esc. 14 — Cocina, discusión",
      flag_redes: "Apta",
      motivo: "Ensayo de bloqueo con el reparto adulto, ambos con cesión de imagen BTS firmada y vigente.",
      origen_restriccion: "Dirección de making of",
      consentimiento_vinculado: "Derechos de uso de material BTS — reparto principal",
      revisado_por: "Dirección de making of",
      fecha_revision: "2026-11-12",
    },
    {
      escena: "Esc. 31 — Oficina, despido",
      flag_redes: "Uso exclusivo de prensa",
      motivo: "Escena clave de trama (spoiler). Material autorizado solo para kit de prensa/EPK bajo embargo, no para redes antes del estreno.",
      origen_restriccion: "Dirección",
      consentimiento_vinculado: "",
      revisado_por: "Dirección de making of",
      fecha_revision: "2026-11-13",
    },
  ],
  "dir-decisiones-visionado": [
    {
      escena: "Esc. 14 — Cocina, discusión", fecha_visionado: "2026-11-10", decision: "Aprobada (circled)",
      toma_elegida: "Toma 7", tomas_backup: "Toma 4",
      nota_interpretacion: "La 7 tiene el quiebre de voz más contenido; mejor arco con el plano anterior.",
      nota_tecnica: "Cámara: foco impecable en la 7. Sonido: boom entra levemente en plano en la 4, por eso queda de backup.",
      avisar_a: JSON.stringify(["Montaje", "Script / continuidad"]),
      estado_aviso: "Confirmado por el destinatario",
    },
    {
      escena: "Esc. 22 — Auto, de noche", fecha_visionado: "2026-11-12", decision: "A repetir",
      toma_elegida: "", tomas_backup: "Toma 2 (de emergencia)",
      nota_interpretacion: "Interpretación correcta en todas las tomas.",
      nota_tecnica: "Discrepancia cámara/sonido: foco perdido en la 1 y la 3 (luz de calle muy baja); en la 2 el sonido tiene ruido de tránsito que tapa diálogo clave.",
      motivo_repeticion: "Ninguna toma cumple foto + sonido a la vez. Se repite con reflector adicional y bloqueo de calle.",
      avisar_a: JSON.stringify(["Fotografía", "Sonido", "Producción"]),
      estado_aviso: "Avisado",
    },
    {
      escena: "Esc. 31 — Oficina, despido", fecha_visionado: "2026-11-13", decision: "Backup",
      toma_elegida: "", tomas_backup: "Toma 5",
      nota_interpretacion: "La 5 queda como respaldo; falta ver la 6 y 7 (no transferidas aún) antes de circular.",
      nota_tecnica: "Sonido limpio en la 5. Pendiente de confirmar foco en 6/7 con DIT.",
      avisar_a: JSON.stringify(["Postproducción"]),
      estado_aviso: "Sin avisar",
    },
    {
      escena: "Esc. 8 — Balcón, amanecer", fecha_visionado: "2026-11-14", decision: "Pendiente de ver",
      toma_elegida: "", tomas_backup: "",
      nota_interpretacion: "",
      nota_tecnica: "Dailies de esta escena llegan hoy a la tarde desde el laboratorio.",
      avisar_a: JSON.stringify([]),
      estado_aviso: "Sin avisar",
    },
    {
      escena: "Esc. 45 — Hospital, despedida", fecha_visionado: "2026-11-15", decision: "Aprobada (circled)",
      toma_elegida: "Toma 3", tomas_backup: "Toma 1, Toma 6",
      nota_interpretacion: "La 3 es la única donde ambos actores llegan juntos al clímax emocional sin sobreactuar.",
      nota_tecnica: "Cámara y sonido limpios en las tres. Se eligió por interpretación, no por técnica.",
      avisar_a: JSON.stringify(["Montaje", "Script / continuidad", "Postproducción"]),
      estado_aviso: "Avisado",
    },
  ],
  "ej-coproducciones": [
    {
      empresa: "Atlántida Films", pais: "Francia", rol: "Coproductor oficial", equity: "18", aportacion: "70000",
      tratado: "En trámite", tier: "Tier 2", naturaleza: "Equity + distribución en Francia y Bélgica.",
      territorios: JSON.stringify(["Francia", "Bélgica"]),
      hitos: JSON.stringify([{ nombre: "A la firma", fecha: "2026-08-01", monto: "35000", estado: "Pendiente" }]),
      documentos: JSON.stringify([{ nombre: "Acuerdo de coproducción", estado: "Falta" }]),
      contactos: JSON.stringify([{ nombre: "Claire Dubois", rol: "Legal", email: "claire@atlantidafilms.fr" }]),
    },
    {
      empresa: "Petra Cine", pais: "Argentina", rol: "Coproductor oficial", equity: "22", aportacion: "90000",
      tratado: "Ibermedia", tier: "Tier 1 (pari passu)", naturaleza: "Equity + producción ejecutiva en Argentina.",
      territorios: JSON.stringify(["Argentina", "Cono Sur"]),
    },
  ],
  "ej-ayudas-subvenciones": [
    {
      organismo: "ICAA", expediente: "ICAA-2026-0451", concedido: "120000", fecha_concesion: "2026-05-10", plazo_limite: "2026-08-28",
      partidas: JSON.stringify([{ partida: "Guion y desarrollo", presupuesto: "15000", justificado: "15000" }, { partida: "Rodaje", presupuesto: "90000", justificado: "18000" }]),
      obligaciones: JSON.stringify([{ texto: "Rodaje mínimo 15 días en territorio español", cumplida: "Cumplida" }, { texto: "Estreno comercial antes de 24 meses", cumplida: "Pendiente" }]),
      documentos: JSON.stringify([{ nombre: "Memoria de actividades", estado: "Subido" }, { nombre: "Memoria económica", estado: "Falta" }]),
      historial: JSON.stringify([{ fecha: "2026-06-02", nota: "Consulta sobre partidas elegibles respondida por ICAA" }]),
    },
    {
      organismo: "Ibermedia", expediente: "IB-2026-0912", concedido: "80000", fecha_concesion: "2026-04-15", plazo_limite: "2026-07-01",
      partidas: JSON.stringify([{ partida: "Coproducción", presupuesto: "80000", justificado: "80000" }]),
    },
  ],
  "rrhh-plan-bienestar": [
    {
      riesgo: "Doble de acción en pasarela sobre el embalse (secuencia 20)", origen: "Secuencia de riesgo (especialistas)",
      normativa: "Ley 31/1995 de PRL, art. 19 — formación centrada en el puesto y en los riesgos específicos de la tarea real, no del guion.",
      cargos_afectados: JSON.stringify(["Reparto secundario (dobles)", "Dirección", "Producción"]),
      formacion_obligatoria: "Sí — confirmada", estado: "Evaluación en curso",
      medidas: "Arnés con doble anclaje, red de seguridad bajo la pasarela, briefing de coordinador de especialistas antes de cada toma, ambulancia en set.",
      fuente: "Risk XXI — PRL en rodajes con especialistas.",
      empleados: JSON.stringify([
        { nombre: "Rubén Castaños", cargo: "Doble de acción", departamento: "Reparto" },
        { nombre: "Iker Mendoza", cargo: "Coordinador de especialistas", departamento: "Dirección" },
        { nombre: "Laura Vidal", cargo: "Ayudante de dirección", departamento: "Dirección" },
      ]),
    },
    {
      riesgo: "Menor de 12 años en escena del funeral (secuencia 20)", origen: "Menor en escena",
      normativa: "Autorización de la autoridad laboral + evaluación de riesgos individualizada de la tarea concreta (no genérica).",
      cargos_afectados: JSON.stringify(["Casting (menores)", "Dirección", "Producción"]),
      formacion_obligatoria: "Sí — hipótesis, validar con PRL externo", estado: "Pendiente de evaluar",
      medidas: "Tutor legal y profesor en set, jornada reducida, zona de descanso propia, sin exposición a la secuencia de riesgo del embalse.",
      fuente: "Geseme — hipótesis, no confirmado con fuente oficial BOE.",
      empleados: JSON.stringify([
        { nombre: "Noa Ferreiro (menor)", cargo: "Actriz infantil", departamento: "Reparto" },
        { nombre: "Marina Ferreiro", cargo: "Tutora legal", departamento: "Reparto" },
        { nombre: "Pablo Esteve", cargo: "Casting de menores", departamento: "Casting" },
      ]),
    },
    {
      riesgo: "Proximidad a agua en el embalse (grúa y cámara en orilla)", origen: "Proximidad a agua",
      normativa: "Ley 31/1995, art. 20 — medidas de emergencia y primeros auxilios ante riesgo de inmersión.",
      cargos_afectados: JSON.stringify(["Dirección de fotografía", "Maquinista", "Todo el equipo"]),
      formacion_obligatoria: "Sí — confirmada", estado: "Cubierta",
      medidas: "Chalecos salvavidas en la orilla, socorrista acuático en set, perímetro balizado, protocolo de rescate acordado con el coordinador de especialistas.",
      fuente: "Ley 31/1995 de PRL.",
      empleados: JSON.stringify([
        { nombre: "Gonzalo Peix", cargo: "Director de fotografía", departamento: "Fotografía" },
        { nombre: "Edurne Lantz", cargo: "Maquinista", departamento: "Fotografía" },
        { nombre: "Tomás Abril", cargo: "Grip jefe", departamento: "Fotografía" },
        { nombre: "Cora Salinas", cargo: "DIT", departamento: "Fotografía" },
      ]),
    },
    {
      riesgo: "Manejo de grúa Technocrane y generador en exterior", origen: "Atrezzo/maquinaria",
      normativa: "III Convenio colectivo estatal de la industria audiovisual, BOE-A-2024-6846 — formación específica de maquinaria y seguro de accidentes.",
      cargos_afectados: JSON.stringify(["Maquinista", "Eléctricos/Gaffer"]),
      formacion_obligatoria: "Sí — confirmada", estado: "Evaluación en curso",
      medidas: "Certificado de operador de grúa, inspección diaria de cables y anclajes, zona de exclusión bajo el brazo de la grúa.",
      fuente: "BOE-A-2024-6846.",
      empleados: JSON.stringify([
        { nombre: "Edurne Lantz", cargo: "Maquinista", departamento: "Fotografía" },
        { nombre: "Dario Nuñez", cargo: "Eléctrico / Gaffer", departamento: "Fotografía" },
      ]),
    },
    {
      riesgo: "Rodaje exterior en ola de calor (más de 10 jornadas seguidas)", origen: "Exposición prolongada/climática",
      normativa: "Ley 31/1995, art. 19 — adaptación de la jornada a condiciones climáticas extremas.",
      cargos_afectados: JSON.stringify(["Todo el equipo"]),
      formacion_obligatoria: "No aplica", estado: "Pendiente de evaluar",
      medidas: "Pausas de hidratación cada 60 min, carpas de sombra en set, reprogramar tomas de exterior fuera de las horas de máxima radiación.",
      fuente: "Risk XXI.",
      empleados: JSON.stringify([
        { nombre: "Sofía Reyes", cargo: "Ayudante de producción", departamento: "Producción" },
        { nombre: "Kepa Aguirre", cargo: "Técnico de sonido", departamento: "Sonido" },
      ]),
    },
  ],
  "ej-agenda-ejecutivo": [
    {
      nombre: "Claire Dubois", organizacion: "Atlántida Films", pais: "Francia", cargo: "Directora de coproducción",
      email: "claire@atlantidafilms.fr", telefono: "+33 6 12 34 56 78", vinculo: "Coproductores · Atlántida Films",
      categorias: JSON.stringify(["Coproducción", "Mercados"]),
      interacciones: JSON.stringify([{ fecha: "2026-07-22", tipo: "Videollamada", resumen: "Acepta 18% de equity, pide sumar Bélgica al territorio.", tarea: "Enviar contraoferta por escrito", tarea_fecha: "2026-07-25" }]),
    },
    {
      nombre: "Sofía Reyes", organizacion: "Cinema Global Sales", pais: "España", cargo: "Directora de ventas",
      email: "sofia@cinemaglobal.com", categorias: JSON.stringify(["Venta", "Agencias distribuidoras", "Festivales"]),
    },
  ],
  "ej-deliverables": [
    {
      nombre_archivo: "DCPFINALv4", tipo_archivo: "DCP", fecha_recibido: "2026-07-18", tamano: "187 GB",
      recibido_de: "Posproducción · Estudio DCP Madrid", checksum: "a3f9c2e771",
      especificaciones: JSON.stringify([{ campo: "Resolución", valor: "2048×1080 (2K flat)" }, { campo: "Codec", valor: "JPEG2000, XYZ" }, { campo: "Frame rate", valor: "24 fps" }, { campo: "Audio", valor: "5.1 discreto, -27 dB FS" }]),
    },
    {
      nombre_archivo: "TrailerFULLHDv7.mov", tipo_archivo: "Trailer", fecha_recibido: "2026-07-20", tamano: "2.4 GB",
      recibido_de: "Posproducción · Montaje trailer",
      especificaciones: JSON.stringify([{ campo: "Resolución", valor: "1920×1080" }, { campo: "Codec", valor: "ProRes 422 HQ" }]),
    },
  ],
  "ej-pagos-nominas": [
    { tipo_registro: "Nómina", nombre: "Julio 2026 · Equipo de arte", personas: "8", total_bruto: "14200", estado_nomina: "Pendiente" },
    { tipo_registro: "Nómina", nombre: "Junio 2026 · Equipo de sonido", personas: "4", total_bruto: "7100", estado_nomina: "Pagada" },
    { tipo_registro: "Caja chica", nombre: "Diego Aramburu", cargo: "Producción", fondo_asignado: "800", rendido: "460" },
    { tipo_registro: "Caja chica", nombre: "Marta Gil", cargo: "Arte", fondo_asignado: "500", rendido: "460" },
    { tipo_registro: "Rendición", nombre: "Rendición #34 · Marta Gil", rendido: "460", estado_rendicion: "En revisión" },
    { tipo_registro: "Anticipo", nombre: "Sofía Reyes", monto_anticipo: "1200", a_descontar_de: "Rendición #36", estado_anticipo: "Sin reconciliar" },
    { tipo_registro: "Alta y Baja", nombre: "Sofía Reyes", cargo: "Ayudante de cámara", fecha_inicio: "2026-07-28" },
    { tipo_registro: "Alta y Baja", nombre: "Marta Gil", cargo: "Arte", fecha_inicio: "2026-06-10", fecha_alta_ss: "2026-06-05", fecha_fin: "2026-07-20", estado_finiquito: "Pendiente" },
    { tipo_registro: "Alta y Baja", nombre: "Kepa Aguirre", cargo: "Sonido", fecha_inicio: "2026-06-02", fecha_alta_ss: "2026-05-30", fecha_fin: "2026-07-15", fecha_baja_ss: "2026-07-17", estado_finiquito: "Pagado", monto_finiquito: "1800" },
  ],
  "ej-gestion-documental": [
    { nombre: "Libro diario 2020", categoria: "Contable", fecha_documento: "2020-12-31", anios_conservacion: "6", permanencia: "Conservación temporal", estado_digitalizacion: "Certificada" },
    { nombre: "Escritura de constitución", categoria: "Societario", fecha_documento: "2019-03-14", permanencia: "Permanente", estado_digitalizacion: "Certificada" },
    { nombre: "Póliza responsabilidad civil 2025", categoria: "Seguros", fecha_documento: "2025-01-01", anios_conservacion: "5", permanencia: "Conservación temporal", estado_digitalizacion: "Solo copia" },
    { nombre: "Licencia municipal de rodaje", categoria: "Licencias", fecha_documento: "2026-06-10", anios_conservacion: "2", permanencia: "Conservación temporal", estado_digitalizacion: "Certificada" },
    { nombre: "Modelo 190 · IRPF 2025", categoria: "Fiscal", fecha_documento: "2026-01-31", anios_conservacion: "4", permanencia: "Conservación temporal", estado_digitalizacion: "Sin digitalizar" },
  ],
  "dir-actas": [
    {
      titulo: "Reunión de producción — semana 3", tipo_reunion: "Producción", fecha: "2026-07-13",
      participantes: JSON.stringify(["Diego Aramburu (Jefe de producción)", "Marea Gil (1AD)", "Kepa Aguirre (Sonido)", "Ana Puig (Localizaciones)"]),
      decisiones: "Se confirma el traslado del rodaje del puerto al faro el día 15 por previsión de temporal. Se aprueba el refuerzo de transporte con una furgoneta adicional.",
      pendientes: "Reconfirmar permisos de la nueva localización con el ayuntamiento antes del jueves. Avisar a figuración del cambio de punto de encuentro.",
      responsable_pendientes: "Ana Puig", estado: "Firmada",
    },
    {
      titulo: "Reunión de seguridad — jornada en el faro (día 3)", tipo_reunion: "Seguridad", fecha: "2026-07-14",
      participantes: JSON.stringify(["Marea Gil (1AD, oficial de seguridad)", "Sergi Roma (Maquinista)", "Equipo de cámara"]),
      decisiones: "Zona del acantilado delimitada con cinta y vigía fijo durante los planos exteriores. Se revisa el plan de evacuación ante marea alta.",
      pendientes: "Confirmar que el seguro de rodaje cubre trabajo a menos de 5m del borde — consultar con Legal.",
      responsable_pendientes: "Diego Aramburu", estado: "Pendiente de firma",
    },
    {
      titulo: "Reunión de cambios de guion — escenas 22 y 23", tipo_reunion: "Cambios de guion", fecha: "2026-07-10",
      participantes: JSON.stringify(["Dirección", "Guion", "Script", "Producción ejecutiva"]),
      decisiones: "Se aprueba la reescritura de la salida de Elsa (pases v5.0) para que tenga consecuencia narrativa sobre Marea. Afecta a 2 jornadas ya planificadas.",
      pendientes: "Guion entrega páginas revisadas (azules) antes del viernes. Script actualiza el desglose de continuidad de esas escenas.",
      responsable_pendientes: "Script", estado: "Firmada",
    },
    {
      titulo: "Reunión administrativa — renovación de pólizas y permisos", tipo_reunion: "Administrativa", fecha: "2026-07-08",
      participantes: JSON.stringify(["Secretaría de rodaje", "Administración", "Legal"]),
      decisiones: "Se centraliza en Secretaría de rodaje el archivo físico y digital de permisos de localización vigentes, con copia a Gestión documental administrativa.",
      pendientes: "Digitalizar y archivar el permiso de la escena del puerto, vence el 30/7.",
      responsable_pendientes: "Secretaría de rodaje", estado: "Borrador",
    },
  ],
  "ej-derechos-pi": [
    {
      elemento: "Guion original \"Siempre te fui sincero\"", titular: "El Vínculo Producciones", tipo: "Guion",
      cesiones: JSON.stringify([
        { licenciado_a: "Atlántida Films (distribución)", territorio: "Francia, Bélgica", exclusividad: "Exclusiva", royalties_pct: "8", vigencia: "2026-01-15", caducidad: "2026-11-15", estado: "Firmado" },
        { licenciado_a: "Ventana Sur Media (VOD)", territorio: "México", exclusividad: "No exclusiva", royalties_pct: "5", vigencia: "2026-03-01", caducidad: "2028-03-01", estado: "Firmado" },
      ]),
      documentos: JSON.stringify([{ nombre: "Contrato de licencia — Atlántida" }]),
    },
    {
      elemento: "Banda sonora original", titular: "Compositor (cesión exclusiva a la productora)", tipo: "Música",
      cesiones: JSON.stringify([
        { licenciado_a: "El Vínculo Producciones", territorio: "Mundial", exclusividad: "Exclusiva", royalties_pct: "0", vigencia: "2025-09-01", caducidad: "", estado: "Firmado" },
      ]),
    },
  ],
  "ej-polizas-permisos": [
    {
      item: "Responsabilidad civil general", aseguradora: "AXA Seguros", tipo: "Responsabilidad civil general",
      cobertura: "Daños a terceros durante el rodaje, en cualquier locación del proyecto.",
      limite_cobertura: "600000", prima: "4200", desde: "2026-01-15", hasta: "2027-01-15", estado: "Vigente",
      certificados: JSON.stringify([
        { locacion_proveedor: "Estudio Ciudad Vieja", vigencia_desde: "2026-06-01", vigencia_hasta: "2026-09-20", estado: "Emitido" },
        { locacion_proveedor: "Ayuntamiento (rodaje en vía pública)", vigencia_desde: "2026-07-01", vigencia_hasta: "2028-07-01", estado: "Emitido" },
      ]),
      documentos: JSON.stringify([{ nombre: "Póliza completa — AXA" }]),
    },
    {
      item: "Equipo y cámara", aseguradora: "Mapfre", tipo: "Equipo y cámara",
      cobertura: "Cámaras, ópticas y equipo de grip/eléctrico alquilado o propio.",
      limite_cobertura: "180000", prima: "1500", desde: "2026-05-01", hasta: "2027-05-01", estado: "Vigente",
      certificados: JSON.stringify([
        { locacion_proveedor: "Proveedor de grúa técnica", vigencia_desde: "2026-05-01", vigencia_hasta: "2026-08-10", estado: "Emitido" },
      ]),
    },
  ],
  "ej-notas-ejecutivo": [
    {
      nombre: "Renegociación de territorios con Atlántida", area: "Coproducción", estado_tema: "En seguimiento",
      contexto: "Atlántida pidió incluir Bélgica en sus territorios a cambio de mantener Tier 2.",
      registros: JSON.stringify([{ fecha: "2026-07-23", decidido_por: "Nicolás Pecollo", decision: "Se acepta incluir Bélgica manteniendo su posición en Tier 2.", alternativas: "Subir a Tier 1 a cambio de Bélgica — descartado por diluir el recoupment de los socios originales.", impacto: "Cap table, Territorios de Coproductores" }]),
    },
    {
      nombre: "Cambio de fecha de estreno comercial", area: "Distribución", estado_tema: "Abierto",
      contexto: "Posible conflicto con la ventana de festivales de otoño.",
    },
  ],
  "rep-instrucciones-figuracion": [
    { jornada: "2026-07-18", escena: "Esc. 60 — Asamblea del pueblo (exterior, plaza)", grupo: "Vecinos de la asamblea", cantidad: "25", punto_encuentro: "Furgoneta de producción, entrada norte de la plaza", hora_citacion: "06:30", vestuario_requerido: "Ropa de campo de época, tonos tierra/ocre — vestuario provee 3 opciones por figurante, probarse antes de 06:50", instrucciones_escena: "Entran en grupo cuando el 1AD da la señal, se distribuyen en semicírculo alrededor del orador, reaccionan con murmullo creciente en la línea 'no vamos a ceder el almendral' — nunca mirar a cámara.", contacto_responsable: "Sofía Lema (Coordinación de figuración) — +34 622 000 111", estado: "Confirmado" },
    { jornada: "2026-07-19", escena: "Esc. 61-62 — Mercado del pueblo (exterior)", grupo: "Puesteros y compradores de mercado", cantidad: "12", punto_encuentro: "Calle Mayor esquina con la iglesia", hora_citacion: "07:00", vestuario_requerido: "Delantales y ropa de trabajo de mercado — atrezzo entrega cestas y productos a cada puesto", instrucciones_escena: "Movimiento de fondo constante y natural entre los puestos durante todas las tomas, sin detenerse ni mirar a los protagonistas que cruzan el encuadre.", contacto_responsable: "Sofía Lema (Coordinación de figuración) — +34 622 000 111", estado: "Pendiente" },
    { jornada: "2026-07-22", escena: "Esc. 70 — Velatorio (interior, casa)", grupo: "Dolientes", cantidad: "8", punto_encuentro: "Puerta trasera de la casa de rodaje", hora_citacion: "05:45", vestuario_requerido: "Ropa de luto oscura — confirmar con vestuario si traen prenda propia o se les asigna", instrucciones_escena: "Permanecen sentados en silencio durante toda la escena, reacción contenida — sin diálogo audible, solo gestos.", contacto_responsable: "Sofía Lema (Coordinación de figuración) — +34 622 000 111", estado: "Completado" },
  ],
  "cast-cal-audiciones": [
    { fecha: "2026-07-10", hora: "10:00", candidato: "Lucía Fernández", personaje: "Marea", sala: "Sala A", tipo: "Callback", resultado: "En lista corta", notas: "Gran química en la escena del faro. Repetir con el otro Elsa." },
    { fecha: "2026-07-10", hora: "11:30", candidato: "Diego Molina", personaje: "Farero", sala: "Sala A", tipo: "Prueba cámara", resultado: "Seleccionado", notas: "Presencia física ideal. Confirmar disponibilidad de fechas." },
    { fecha: "2026-07-11", hora: "16:00", candidato: "Ana Ruiz", personaje: "Elsa", sala: "Online", tipo: "Self-tape", resultado: "Pendiente", notas: "Recibido self-tape, a revisar con dirección." },
  ],
  "cast-agentes": [
    { agente: "María Soto — Talento Sur", actor: "Lucía Fernández", fecha: "2026-07-02", asunto: "Disponibilidad para callback y rango de caché.", estado: "En conversación" },
    { agente: "Kepa Aguirre — Norte Actores", actor: "Diego Molina", fecha: "2026-06-28", asunto: "Confirmada disponibilidad todo julio. Envían contrato tipo.", estado: "Cerrado" },
  ],
  "cast-ficha-reparto": [
    { actor: "Lucía Fernández", personaje: "Marea", tipo: "Protagonista", contacto: "María Soto (agencia)", contrato: "Firmado", foto: "" },
    { actor: "Diego Molina", personaje: "Farero", tipo: "Principal", contacto: "Kepa Aguirre (agencia)", contrato: "Pendiente", foto: "" },
    { actor: "Ana Ruiz", personaje: "Elsa", tipo: "Principal", contacto: "directo", contrato: "Pendiente", foto: "" },
  ],
  "cast-ficha-agencia": [
    { agencia: "Talento Sur", pais: "España", contacto_principal: "María Soto", email: "maria@talentosur.es", telefono: "+34 600 123 456", actores_con_ellos: "Lucía Fernández, Diego Ramos", comision_pct: "10", notas: "Responden rápido. Buen catálogo de jóvenes." },
    { agencia: "Norte Actores", pais: "España", contacto_principal: "Kepa Aguirre", email: "kepa@norteactores.com", telefono: "+34 688 555 010", actores_con_ellos: "Diego Molina", comision_pct: "12", notas: "Especializados en actores de carácter." },
  ],
  "cast-contratos-reparto": [
    { actor: "Lucía Fernández", personaje: "Marea", cache: "18000", jornadas: "22", imagen: "Firmada", estado: "Firmado", adjunto: "" },
    { actor: "Diego Molina", personaje: "Farero", cache: "9000", jornadas: "10", imagen: "Pendiente", estado: "Enviado", adjunto: "" },
    { actor: "Ana Ruiz", personaje: "Elsa", cache: "9000", jornadas: "12", imagen: "Pendiente", estado: "Pendiente", adjunto: "" },
  ],
  "rep-citaciones": [
    { fecha: "2026-07-14", convocatoria: "07:30", set: "Faro (exterior)", escenas: "1, 3", myp: "06:00 maq. + pelo" },
    { fecha: "2026-07-15", convocatoria: "09:00", set: "Puerto — muelle norte", escenas: "8", myp: "07:30 solo peinado" },
  ],
  "rep-agenda-personal": [
    { fecha: "2026-07-14", hora_citacion: "06:00", localizacion: "Faro (exterior)", escenas: "1, 3", hora_fin: "18:00", estado: "Confirmada", notas: "Escena del amanecer: llegar con el texto de la 3 memorizado." },
    { fecha: "2026-07-15", hora_citacion: "07:30", localizacion: "Puerto — muelle norte", escenas: "8", hora_fin: "15:00", estado: "Pendiente", notas: "Confirmar transporte desde el hotel." },
  ],
  "rep-agenda-personal-principal": [
    { fecha: "2026-07-16", hora_citacion: "08:00", localizacion: "Casa de Elsa", escenas: "20", estado: "Confirmada", notas: "Escena de la carta. Repasar subtexto con dirección antes." },
    { fecha: "2026-07-18", hora_citacion: "10:00", localizacion: "Faro (linterna)", escenas: "14", estado: "Pendiente", notas: "Clímax. Ensayo previo el día 17." },
  ],
  "son-inventario": [
    { equipo: "Grabador Sound Devices 833", categoria: "Grabador", cantidad: "1", proveedor: "Alquiler Pro Audio", numero_serie: "SD833-2291", estado: "OK", propietario: "Alquilado", seguro: "Sí", fecha_devolucion: "2026-08-30" },
    { equipo: "Lavalier DPA 4060 (x4)", categoria: "Micrófono", cantidad: "4", proveedor: "Propio", numero_serie: "DPA-4060-A/D", estado: "OK", propietario: "Propio", seguro: "No", fecha_devolucion: "" },
  ],
  "son-adr": [
    { escena: "14", personaje: "Marea", motivo: "Ruido de viento tapa el diálogo del clímax.", prioridad: "Alta", estado: "Pendiente" },
    { escena: "8", personaje: "Farero", motivo: "Mejorar intención en la última frase.", prioridad: "Media", estado: "Grabado" },
  ],
  "son-plan-adr": [
    { escena: "14", dialogo_original: "La luz lleva tres noches apagada.", actor: "Lucía Fernández", motivo: "Ruido", fecha_sesion_adr: "2026-09-05", estudio: "Estudio Aural", estado: "Pendiente" },
    { escena: "8", dialogo_original: "Aquí ya no queda nadie.", actor: "Diego Molina", motivo: "Interpretación", fecha_sesion_adr: "2026-09-06", estudio: "Estudio Aural", estado: "Grabado" },
  ],
  "son-plan-mezcla": [
    { elemento: "Diálogos (DX)", responsable: "Mezclador jefe", formato: "Pro Tools stems", fecha: "2026-09-20", estado: "En mezcla" },
    { elemento: "Ambientes (FX)", responsable: "Editor de sonido", formato: "5.1 stems", fecha: "2026-09-22", estado: "Pendiente" },
  ],
  "son-sinc-audio": [
    { escena: "1", toma: "3", pista_video: "A001_C003.mov", pista_audio: "ZOOM0003.wav", timecode_in: "01:15:02:12", claqueta: "1/3", estado: "Sincronizado", notas: "La buena marcada por script." },
    { escena: "8", toma: "2", pista_video: "A004_C002.mov", pista_audio: "ZOOM0021.wav", timecode_in: "03:22:10:04", claqueta: "8/2", estado: "Pendiente", notas: "Revisar deriva de TC." },
  ],
  "son-entrega-post": [
    { stem: "DX — Diálogos", descripcion: "Diálogos limpios sin ambiente.", formato: "WAV 24bit", sample_rate: "48000", bit_depth: "24", archivo_final: "", fecha_entrega: "2026-09-25", estado: "En mezcla" },
    { stem: "MX — Música", descripcion: "Score final del compositor.", formato: "WAV 24bit", sample_rate: "48000", bit_depth: "24", archivo_final: "", fecha_entrega: "2026-09-28", estado: "Pendiente" },
  ],
  "son-problemas-set": [
    { dia: "2026-07-14", escena: "1", tipo: "Viento", descripcion: "Rachas fuertes en el exterior del faro.", solucion: "Zeppelin + peluche, wildtrack de ambiente.", requiere_adr: "Por confirmar" },
    { dia: "2026-07-15", escena: "8", tipo: "Ruido externo", descripcion: "Barco de pesca al fondo durante la toma.", solucion: "Esperar paso del barco, repetir.", requiere_adr: "No" },
  ],
  "son-reportes": [
    { escena: "1 / T3", archivo: "ZOOM0003 · 01:15:02", canales: "1-2 boom, 3-4 lav", ok: "OK", circunstancias_sonido: "Exterior con viento", temperatura_ambiente: "14", humedad: "80", nivel_ruido_ambiente_db: "42", observaciones_post: "Viento controlado con zeppelin.", notas: "Wildtrack de olas grabado aparte." },
    { escena: "8 / T2", archivo: "ZOOM0021 · 03:22:10", canales: "1-2 boom", ok: "NG", circunstancias_sonido: "Exterior urbano", temperatura_ambiente: "18", humedad: "65", nivel_ruido_ambiente_db: "55", observaciones_post: "Barco al fondo.", notas: "Repetida en T3." },
  ],
  "son-reporte-boom": [
    { escena: "1 / T3", angulo: "Cenital frontal", ruido_fondo: "Limpio", alternativa: "—", wildtrack: "Sí", notas: "Buena cobertura, sin sombras de boom." },
    { escena: "8 / T2", angulo: "Lateral bajo", ruido_fondo: "Ruidoso", alternativa: "Lavalier Farero", wildtrack: "No", notas: "Ciudad al fondo, se pasa a lav." },
  ],
  "post-plan-montaje": [
    { hito: "Primer ensamblado (assembly)", inicio: "2026-08-03", fin: "2026-08-20", responsable: "Montador jefe", estado: "En curso" },
    { hito: "Fine cut", inicio: "2026-08-21", fin: "2026-09-10", responsable: "Montador jefe", estado: "Pendiente" },
  ],
  "post-notas-visionado": [
    { escena: "14", tc: "01:12:04", nota: "El corte al plano de Elsa llega tarde, se pierde tensión.", autor: "Dirección", estado: "Abierta" },
    { escena: "1", tc: "00:03:20", nota: "Alargar el amanecer 2 segundos.", autor: "Montaje", estado: "Resuelta" },
  ],
  "post-lista-vfx": [
    { plano: "VFX_012", escena: "12", tipo: "Cielo", desc: "Sustituir cielo plano por cielo tormentoso.", complejidad: "Media" },
    { plano: "VFX_034", escena: "20", tipo: "Limpieza", desc: "Borrar cable de la barra de lluvia.", complejidad: "Baja" },
  ],
  "post-plan-entregas": [
    { master: "Master DCP cine", formato: "DCP JPEG2000", destino: "Distribuidora", fecha: "2026-10-15", estado: "Pendiente" },
    { master: "Master plataformas", formato: "ProRes 4444", destino: "Filmin", fecha: "2026-10-20", estado: "En proceso" },
  ],
  "post-notas-corte-escena": [
    { escena: "1", num_cortes: "8", duracion_escena: "2:15", observaciones_montaje: "Ritmo lento a propósito para el amanecer.", musica_temp: "", decision_final: "Queda", notas: "Ojo con la música temp." },
    { escena: "14", num_cortes: "22", duracion_escena: "3:40", observaciones_montaje: "Demasiados cortes en la confrontación.", musica_temp: "", decision_final: "Reducir", notas: "Bajar a ~16 cortes." },
  ],
  "post-vfx-tracking": [
    { shot_id: "VFX_012", descripcion: "Cielo tormentoso sobre el faro.", tipo_vfx: "Compositing", empresa_vfx: "Píxel Norte", complejidad: "Media", precio: "1200", fecha_entrega: "2026-09-15", link_revision: "", estado: "En proceso" },
    { shot_id: "VFX_034", descripcion: "Limpieza de cable.", tipo_vfx: "Paint", empresa_vfx: "Píxel Norte", complejidad: "Baja", precio: "300", fecha_entrega: "2026-09-05", link_revision: "", estado: "Aprobado" },
  ],
  "post-dcp-deliverables": [
    { version: "OV (original)", resolucion: "4K", ratio: "2.39", audio_config: "5.1", idioma: "Español", subtitulos: "—", encriptacion: "No", archivo_dcp: "", fecha_creacion: "2026-10-10", estado: "QC" },
    { version: "VF subtitulada", resolucion: "2K", ratio: "2.39", audio_config: "5.1", idioma: "Español", subtitulos: "Inglés", encriptacion: "Sí", archivo_dcp: "", fecha_creacion: "2026-10-12", estado: "Pendiente" },
  ],
  "post-licencias-musica": [
    { tema: "The Sea, The Sea", compositor: "Ólafur Arnalds", editorial: "Mercury KX", tipo_uso: "Sincronización", fee: "3500", territorio: "Mundial", duracion: "0:45", archivo_licencia: "", estado: "En negociación" },
    { tema: "Score original", compositor: "Compositor del film", editorial: "Propia", tipo_uso: "Master", fee: "0", territorio: "Mundial", duracion: "—", archivo_licencia: "", estado: "Aprobado" },
  ],
  "post-timeline-montaje": [
    { secuencia: "Acto I — El faro", duracion: "18:30", orden: "1", estado: "Montada" },
    { secuencia: "Acto II — El pueblo", duracion: "24:10", orden: "2", estado: "Sin montar" },
  ],
  "post-sesiones-etalonaje": [
    { escena: "1", ajustes: "Bajar temperatura, potenciar azules del amanecer.", fecha: "2026-09-18", estado: "A revisar" },
    { escena: "8", ajustes: "Contraste alto, look desaturado del puerto.", fecha: "2026-09-19", estado: "Aprobado" },
  ],
  "post-tracking-vfx": [
    { plano: "VFX_012", proveedor: "Píxel Norte", version: "v3", entrega: "2026-09-15", estado: "Review" },
    { plano: "VFX_034", proveedor: "Píxel Norte", version: "v1", entrega: "2026-09-05", estado: "Aprobado" },
  ],
  "post-cal-maestro": [
    { hito: "Picture lock", area: "Montaje", fecha: "2026-09-10", responsable: "Montaje + Dirección", estado: "Pendiente" },
    { hito: "Entrega DCP", area: "Entrega", fecha: "2026-10-15", responsable: "Coordinación post", estado: "Pendiente" },
  ],
  "rrhh-listado-equipo": [
    { nombre: "Marta Ruiz", depto: "Guion", cargo: "Guionista", tel: "+34 600 111 222", email: "marta@marea.film" },
    { nombre: "Kepa Aguirre", depto: "Fotografía", cargo: "Director de fotografía", tel: "+34 688 333 444", email: "kepa@marea.film" },
  ],
  "rrhh-control-horas": [
    { fecha: "2026-07-14", persona: "Equipo cámara", entrada: "06:00", salida: "19:30", extra: "1.5" },
    { fecha: "2026-07-14", persona: "Equipo arte", entrada: "05:30", salida: "18:00", extra: "0.5" },
  ],
  "rrhh-altas-bajas": [
    { nombre: "Ana Soler", depto: "Producción", tipo: "Alta", fecha: "2026-07-01", estado: "Hecho" },
    { nombre: "Luis Vidal", depto: "Eléctricos", tipo: "Baja", fecha: "2026-07-20", estado: "Tramitando" },
  ],
  "rrhh-incidencias": [
    { fecha: "2026-07-15", tipo: "Seguridad", desc: "Suelo resbaladizo en el muelle durante el rodaje.", estado: "En gestión" },
    { fecha: "2026-07-12", tipo: "Laboral", desc: "Reclamación de horas extra del día 10.", estado: "Resuelta" },
  ],
  "rrhh-memoria": [
    {
      decision: "Turnos de la figurante menor (12 años) limitados a horario escolar",
      fecha_decision: "2026-11-10",
      normativa: "Estatuto de los Trabajadores (RDL 2/2015), art. 6 y 34 — trabajo de menores",
      cargo_departamento: "Reparto (figuración) / Producción",
      contexto: "Autorización de trabajo de la menor exige compatibilizar el rodaje con el calendario escolar; se acordó con la familia y el centro educativo un bloque fijo de rodaje de 10:00 a 15:00.",
      estado: "Vigente",
    },
    {
      decision: "Protocolo de calor extremo en exteriores (>35°C)",
      fecha_decision: "2026-07-18",
      normativa: "Ley 31/1995 de Prevención de Riesgos Laborales, art. 14-15",
      cargo_departamento: "Todo el equipo de rodaje en exteriores",
      contexto: "Tras 2 incidencias de insolación leve en el rodaje del embalse, se instauró pausa obligatoria de 15 min/hora entre las 13:00 y 17:00 y punto de hidratación fijo por departamento.",
      estado: "Vigente",
    },
    {
      decision: "Revisión del canal de incidencias anónimo",
      fecha_decision: "2026-06-02",
      normativa: "Ley 2/2023 de protección a los informantes",
      cargo_departamento: "Dirección de RRHH",
      contexto: "Propuesta de habilitar un canal anónimo adicional al actual — en evaluación junto con Legal antes de implementarlo.",
      estado: "En revisión",
    },
  ],
  // --- Sostenibilidad ---
  "sost-huella": [
    { fuente: "Transporte de equipo", categoria: "Transporte", actividad: "1.200 km en furgonetas diésel", co2: "320" },
    { fuente: "Generadores en set", categoria: "Energía", actividad: "180 L de gasoil", co2: "480" },
  ],
  "sost-energia": [
    { fecha: "2026-07-14", fuente: "Generador", consumo: "180", set: "Faro (exterior)" },
    { fecha: "2026-07-15", fuente: "Red", consumo: "95", set: "Casa de Elsa" },
  ],
  "sost-residuos": [
    { residuo: "Cartón y embalajes", gestion: "Reciclaje", responsable: "Producción", notas: "Punto limpio en base." },
    { residuo: "Restos de catering", gestion: "Compost", responsable: "Catering", notas: "Acuerdo con huerto local." },
  ],
  "sost-registro-residuos": [
    { fecha: "2026-07-14", tipo: "Plástico", cantidad: "12", destino: "Reciclaje" },
    { fecha: "2026-07-14", tipo: "Orgánico", cantidad: "8", destino: "Compost" },
  ],
  "sost-proveedores": [
    { proveedor: "EcoCatering Norte", servicio: "Catering", criterio: "Producto de km 0, sin plásticos de un solo uso.", cert: "ISO 14001" },
    { proveedor: "Alquiler Verde", servicio: "Transporte", criterio: "Flota híbrida y eléctrica.", cert: "—" },
  ],
  // --- Marketing ---
  "mkt-cal-redes": [
    { fecha: "2026-10-01", canal: "Instagram", contenido: "Teaser del primer plano del faro.", estado: "Programado" },
    { fecha: "2026-10-05", canal: "TikTok", contenido: "Clip BTS del amanecer.", estado: "Planeado" },
  ],
  "mkt-publicaciones-metricas": [
    { fecha: "2026-10-01", canal: "Instagram", pieza: "Teaser faro", alcance: "24000", interaccion: "1800" },
    { fecha: "2026-10-05", canal: "TikTok", pieza: "BTS amanecer", alcance: "51000", interaccion: "6400" },
  ],
  "mkt-solicitudes-piezas": [
    { pieza: "Póster teaser", brief: "Faro entre niebla, tono frío, título abajo.", formato: "A2 + digital", deadline: "2026-09-20", estado: "En diseño" },
    { pieza: "Banners RRSS", brief: "Set de 5 formatos para lanzamiento.", formato: "1:1, 9:16, 16:9", deadline: "2026-09-25", estado: "Solicitada" },
  ],
  // --- Difusión ---
  "dif-notas-prensa": [
    { titulo: "Marea Oscura inicia rodaje en la costa norte", fecha: "2026-07-10", angulo: "Rodaje local, empleo y paisaje.", estado: "Enviada" },
    { titulo: "El faro protagonista: localización real", fecha: "2026-08-01", angulo: "Historia del faro y su restauración.", estado: "Borrador" },
  ],
  "dif-tracking-envios": [
    { medio: "Diario de la Costa", envio: "Nota de prensa + fotos", fecha: "2026-07-10", respuesta: "Interesados en entrevista a la directora.", estado: "Interesado" },
    { medio: "Radio Norte", envio: "Nota de prensa", fecha: "2026-07-10", respuesta: "", estado: "Sin respuesta" },
  ],
  // --- Distribución ---
  "dist-plan": [
    { ventana: "Festivales (circuito A)", territorio: "Internacional", fecha: "2026-11-01", condiciones: "Estreno mundial en festival clase A.", estado: "Objetivo" },
    { ventana: "Salas España", territorio: "España", fecha: "2027-03-01", condiciones: "Estreno limitado + expansión.", estado: "En negociación" },
  ],
  "dist-acuerdos": [
    { contraparte: "Filmin", territorio: "España", ventana: "SVOD", importe: "40000", estado: "En negociación" },
    { contraparte: "Distribuidora Europa", territorio: "Francia + Benelux", ventana: "Salas", importe: "75000", estado: "Acordado" },
  ],
  "dist-inscripciones": [
    { festival: "San Sebastián", fecha: "2026-06-30", material: "Screener + prensakit + DCP de respaldo.", estado: "Inscrito" },
    { festival: "Berlinale", fecha: "2026-11-15", material: "Screener online.", estado: "Preparando" },
  ],
  // --- Making of ---
  "mo-cal-editorial": [
    { fecha: "2026-07-20", pieza: "Reel primera semana", formato: "Reel", responsable: "Community", estado: "En edición" },
    { fecha: "2026-07-25", pieza: "Entrevista a la directora", formato: "Entrevista", responsable: "Cámara BTS", estado: "En grabación" },
  ],
  "mo-cobertura-bts": [
    { jornada: "2026-07-14", momento: "Rodaje escena 1 (amanecer)", objetivo: "Capturar la niebla real y el equipo montando.", equipo: "Cámara BTS + foto fija" },
    { jornada: "2026-07-15", momento: "Escena 8 (puerto)", objetivo: "Ambiente de puerto, interacción con figurantes.", equipo: "Cámara BTS" },
  ],
  "mo-hoja-rodaje-bts": [
    { jornada: "2026-07-14", planos: "Timelapse de montaje, entrevista rápida a dirección de foto.", equipo: "1 cámara + gimbal", notas: "No molestar en tomas de sonido directo." },
    { jornada: "2026-07-15", planos: "Cobertura de figuración, detalles de atrezzo.", equipo: "1 cámara", notas: "" },
  ],
  "mo-redes-metricas": [
    { fecha: "2026-07-21", canal: "Instagram", pieza: "Reel semana 1", alcance: "32000", engagement: "2900" },
    { fecha: "2026-07-26", canal: "TikTok", pieza: "BTS niebla", alcance: "68000", engagement: "8100" },
  ],
  "mo-plan-rodaje-bts": [
    { jornada: "2026-07-14", escenas_previstas: "Escena 1 y montaje del faro.", crew_bts: "Ana (cámara)", equipo_bts: "Sony FX3 + gimbal", objetivo_contenido: "Reel de arranque de rodaje.", resultado_horas: "3", material_aprobado: "Aprobado" },
    { jornada: "2026-07-15", escenas_previstas: "Escena 8 en puerto.", crew_bts: "Ana (cámara)", equipo_bts: "Sony FX3", objetivo_contenido: "Contenido de figuración.", resultado_horas: "2", material_aprobado: "Pendiente" },
  ],
  "mo-material": [
    { fecha: "2026-07-14", clip: "BTS_D01_001.mp4", contenido: "Montaje del faro al amanecer.", ubicacion: "Disco BTS 01", estado: "Seleccionado", carpeta: "" },
    { fecha: "2026-07-15", clip: "BTS_D02_004.mp4", contenido: "Figuración en el puerto.", ubicacion: "Disco BTS 01", estado: "Crudo", carpeta: "" },
  ],
  "mo-banco-cortes": [
    { clip: "Amanecer faro (timelapse)", destino: "Reel semana 1", duracion: "0:15", estado: "Aprobado" },
    { clip: "Entrevista directora", destino: "Pieza larga YouTube", duracion: "2:30", estado: "En edición" },
  ],
  "bts-inventario-material": [
    { tipo: "Video", fecha: "2026-07-14", escena_relacionada: "1", descripcion: "Montaje del faro y niebla.", archivo_master: "", aprobado_publicacion: "Aprobado", fecha_publicacion: "2026-07-21" },
    { tipo: "Foto", fecha: "2026-07-15", escena_relacionada: "8", descripcion: "Foto fija del puerto.", archivo_master: "", aprobado_publicacion: "Pendiente", fecha_publicacion: "" },
  ],
  "bts-plan-contenido": [
    { semana: "Semana 1", plataforma: "Instagram", tipo_contenido: "Reels", descripcion: "Arranque de rodaje, teaser de localización.", recurso_necesario: "Cámara BTS + edición rápida.", responsable: "Community", estado: "En producción" },
    { semana: "Semana 2", plataforma: "TikTok", tipo_contenido: "Story", descripcion: "Día a día del equipo.", recurso_necesario: "Móvil.", responsable: "Community", estado: "Planificado" },
  ],
  "mo-entrevistas": [
    { entrevistado: "Marta Ruiz", cargo: "Directora", fecha: "2026-07-25", temas_tratados: "Origen del proyecto, el faro como personaje.", duracion_min: "35", archivo_video: "", fragmentos_usables: "El bloque sobre la niebla (min 12-15).", estado: "Grabada" },
    { entrevistado: "Kepa Aguirre", cargo: "Director de fotografía", fecha: "2026-07-26", temas_tratados: "Luz natural y el reto del amanecer.", duracion_min: "28", archivo_video: "", fragmentos_usables: "", estado: "Pendiente" },
  ],
  "bts-contactos-prensa": [
    { medio: "Fotogramas", periodista: "Elena Ríos", email: "elena@fotogramas.es", telefono: "+34 600 777 888", tipo_cobertura: "Set visit", estado_acreditacion: "Acreditado", notas: "Visita prevista semana 3." },
    { medio: "Cinemanía", periodista: "Pau Grau", email: "pau@cinemania.es", telefono: "+34 655 111 999", tipo_cobertura: "Entrevista", estado_acreditacion: "Pendiente", notas: "" },
  ],
  "prod-agenda-coord": [
    { fecha: "2026-07-08", tema: "Bloqueo de la escena del faro", deptos: "Dirección, Fotografía, Arte", acuerdo: "Se rueda con luz natural de amanecer, arte prepara la linterna practicable para las 6:00.", estado: "Cerrado" },
    { fecha: "2026-07-12", tema: "Figuración extra en escena de puerto", deptos: "Producción, Reparto, Vestuario", acuerdo: "Faltan confirmar 8 figurantes de pescadores. Vestuario necesita tallas antes del jueves.", estado: "En curso" },
  ],
  "prod-material-prestado": [
    { objeto: "Grúa Technocrane 15ft", propietario: "Alquiler Camera Grip", responsable: "Jefe de producción", salida: "2026-07-10", devolucion: "2026-07-17", estado: "En uso", coste_dia: "450", foto: "" },
    { objeto: "Generador 60kVA", propietario: "Devuelto — Genex Rental", responsable: "Eléctrico jefe", salida: "2026-07-01", devolucion: "2026-07-08", estado: "Devuelto", coste_dia: "180", foto: "" },
  ],
  "prod-ficha-localizacion": [
    { nombre: "Faro de Punta Alta", direccion: "Camino del Faro s/n, Punta Alta", contacto: "Ayuntamiento — Marisa Cobos", permiso: "Concedido", coste: "300/día", notas: "Sin señal de móvil, llevar walkies. Viento fuerte por la tarde.", permiso_doc: "", foto: "" },
    { nombre: "Casa de Elsa", direccion: "Calle Mayor 14", contacto: "Propietaria — Julia Ferrer", permiso: "Solicitado", coste: "150/día", notas: "Vecinos sensibles al ruido después de las 20:00.", permiso_doc: "", foto: "" },
  ],
  "prod-proveedores-detalle": [
    { nombre: "Camera Grip Barcelona", servicio: "Alquiler de cámara y grip", contacto: "Oriol Bas", telefono: "+34 933 445 566", email: "oriol@cameragrip.es", periodo: "10-17 jul", precio_acuerdo: "3200", forma_pago: "Transferencia", estado_pago: "Pagado", contrato: "", valoracion: "Excelente" },
    { nombre: "Genex Rental", servicio: "Generadores y eléctrico", contacto: "Marc Solé", telefono: "+34 655 222 111", email: "marc@genex.es", periodo: "1-8 jul", precio_acuerdo: "1260", forma_pago: "Transferencia", estado_pago: "Pendiente", contrato: "", valoracion: "Bueno" },
  ],
  "prod-equipo-tecnico": [
    { nombre: "Kepa Aguirre", cargo_real: "Director de fotografía", departamento: "Fotografía", fecha_inicio: "2026-07-05", fecha_fin: "2026-07-20", tarifa_dia: "600", dias_trabajados: "12", total: "7200", estado_contrato: "Firmado" },
    { nombre: "Marc Solé", cargo_real: "Eléctrico jefe", departamento: "Fotografía", fecha_inicio: "2026-07-05", fecha_fin: "2026-07-20", tarifa_dia: "280", dias_trabajados: "10", total: "2800", estado_contrato: "Pendiente" },
  ],
  "prod-permisos": [
    { tipo_permiso: "Rodaje en vía pública", entidad: "Ayuntamiento de Punta Alta", solicitado: "2026-06-15", concedido: "2026-06-28", archivo_permiso: "", coste: "0", estado: "Concedido", contacto: "Marisa Cobos" },
    { tipo_permiso: "Corte de tráfico 2h", entidad: "Policía Local", solicitado: "2026-07-01", concedido: "", archivo_permiso: "", coste: "120", estado: "Solicitado", contacto: "Marisa Cobos" },
  ],
  "prod-reporte-incidencias-loc": [
    { locacion: "Faro de Punta Alta", dia: "3", descripcion: "Viento levantó un panel de luz, sin daños en la estructura del faro.", responsable: "Grip jefe", estado: "Gestionada", foto: "" },
    { locacion: "Casa de Elsa", dia: "5", descripcion: "Vecino reclamó por ruido del generador después de las 20:00.", responsable: "Jefe de producción", estado: "Abierta", foto: "" },
  ],
  "prod-checklist-vehiculos": [
    {
      matricula: "4521-KBP", modelo: "Mercedes Sprinter (furgón de producción)", anio: "2022",
      responsable_actual: "Joan Ferrer", km_actual: "58420",
      revision_tecnica: "2027-03-14", carnet_vencimiento: "2029-05-02",
      historial_km: JSON.stringify([
        { fecha: "2026-06-30", km: "52100", foto: "", nota: "Lectura antes de salir de base hacia Punta Alta." },
        { fecha: "2026-07-10", km: "55680", foto: "", nota: "Mitad de rodaje, traslados diarios equipo/material." },
        { fecha: "2026-07-20", km: "58420", foto: "", nota: "Cierre de rodaje, devolución a base." },
      ]),
      historial_gastos: JSON.stringify([
        { fecha: "2026-07-01", tipo_gasto: "Combustible", monto: "92.40", foto: "" },
        { fecha: "2026-07-08", tipo_gasto: "Peaje", monto: "18.75", foto: "" },
        { fecha: "2026-07-14", tipo_gasto: "Combustible", monto: "101.10", foto: "" },
        { fecha: "2026-07-19", tipo_gasto: "Lavado", monto: "15.00", foto: "" },
      ]),
      historial_responsables: JSON.stringify([
        { fecha_desde: "2026-01-10", nombre: "Marta Solís", carnet_foto: "", vencimiento_carnet: "2026-06-01" },
        { fecha_desde: "2026-06-15", nombre: "Joan Ferrer", carnet_foto: "", vencimiento_carnet: "2029-05-02" },
      ]),
      mantenimiento: JSON.stringify([
        { fecha: "2026-05-20", item: "Aceite y filtros", estado: "OK", nota: "Cambio en taller Rodimotor, 50.000 km." },
        { fecha: "2026-06-25", item: "Neumáticos", estado: "OK", nota: "Rotación delante-atrás, desgaste parejo." },
        { fecha: "2026-07-15", item: "Frenos", estado: "Revisar", nota: "Ruido leve en freno trasero derecho, agendar taller al volver." },
      ]),
    },
    {
      matricula: "7830-LMN", modelo: "Toyota Hilux (producción/locaciones)", anio: "2020",
      responsable_actual: "Rubén Castaños", km_actual: "102340",
      revision_tecnica: "2026-11-30", carnet_vencimiento: "2026-10-05",
      historial_km: JSON.stringify([
        { fecha: "2026-07-02", km: "98900", foto: "bbb3808a-c926-4d06-99ca-38075405e931/produccion/herramientas/prod-checklist-vehiculos/veh-7830lmn/historial_km/1795625333-odometro-98900km.jpg", nota: "Recorrido base–Faro de Punta Alta (camino de tierra)." },
        { fecha: "2026-07-17", km: "102340", foto: "bbb3808a-c926-4d06-99ca-38075405e931/produccion/herramientas/prod-checklist-vehiculos/veh-7830lmn/historial_km/1795625333-odometro-102340km.jpg", nota: "Incluye traslados a localización del embalse." },
      ]),
      historial_gastos: JSON.stringify([
        { fecha: "2026-07-03", tipo_gasto: "Combustible", monto: "88.00", foto: "bbb3808a-c926-4d06-99ca-38075405e931/produccion/herramientas/prod-checklist-vehiculos/veh-7830lmn/historial_gastos/1795625333-ticket-combustible.jpg" },
        { fecha: "2026-07-09", tipo_gasto: "Taller", monto: "65.00", foto: "bbb3808a-c926-4d06-99ca-38075405e931/produccion/herramientas/prod-checklist-vehiculos/veh-7830lmn/historial_gastos/1795625333-ticket-taller.jpg" },
        { fecha: "2026-07-16", tipo_gasto: "Parking", monto: "12.50", foto: "bbb3808a-c926-4d06-99ca-38075405e931/produccion/herramientas/prod-checklist-vehiculos/veh-7830lmn/historial_gastos/1795625333-ticket-parking.jpg" },
      ]),
      historial_responsables: JSON.stringify([
        { fecha_desde: "2026-02-01", nombre: "Rubén Castaños", carnet_foto: "bbb3808a-c926-4d06-99ca-38075405e931/produccion/herramientas/prod-checklist-vehiculos/veh-7830lmn/historial_responsables/1795625333-carnet-ruben-castanos.jpg", vencimiento_carnet: "2026-10-05" },
      ]),
      mantenimiento: JSON.stringify([
        { fecha: "2026-06-10", item: "Neumáticos", estado: "Urgente", nota: "Neumático trasero izquierdo con desgaste irregular por el camino de tierra del faro — cambiar antes de volver a ir." },
        { fecha: "2026-06-10", item: "Luces", estado: "OK", nota: "" },
        { fecha: "2026-04-02", item: "Correa de distribución", estado: "OK", nota: "Cambiada a los 95.000 km según manual." },
      ]),
    },
    {
      matricula: "2290-FRT", modelo: "Renault Master (transporte de equipo técnico)", anio: "2023",
      responsable_actual: "Edurne Lantz", km_actual: "31050",
      revision_tecnica: "2027-01-18", carnet_vencimiento: "2028-02-11",
      historial_km: JSON.stringify([
        { fecha: "2026-07-05", km: "28700", foto: "", nota: "Salida de almacén central con grúa y rigging." },
        { fecha: "2026-07-18", km: "31050", foto: "", nota: "Vuelta a almacén tras el bloque de exteriores." },
      ]),
      historial_gastos: JSON.stringify([
        { fecha: "2026-07-05", tipo_gasto: "Combustible", monto: "110.30", foto: "" },
        { fecha: "2026-07-12", tipo_gasto: "Peaje", monto: "22.40", foto: "" },
      ]),
      historial_responsables: JSON.stringify([
        { fecha_desde: "2026-03-01", nombre: "Edurne Lantz", carnet_foto: "", vencimiento_carnet: "2028-02-11" },
      ]),
      mantenimiento: JSON.stringify([
        { fecha: "2026-07-01", item: "Aceite y filtros", estado: "OK", nota: "" },
        { fecha: "2026-07-01", item: "Batería", estado: "OK", nota: "" },
      ]),
    },
    {
      matricula: "9014-TZX", modelo: "Citroën Jumpy (van de maquillaje y peluquería)", anio: "2019",
      responsable_actual: "— sin asignar —", km_actual: "145200",
      revision_tecnica: "2026-08-02", carnet_vencimiento: "2026-01-20",
      historial_km: JSON.stringify([
        { fecha: "2026-06-20", km: "142800", foto: "", nota: "" },
        { fecha: "2026-07-15", km: "145200", foto: "", nota: "Pendiente de confirmar nuevo responsable tras baja de Iker Mendoza." },
      ]),
      historial_gastos: JSON.stringify([
        { fecha: "2026-06-22", tipo_gasto: "Combustible", monto: "79.90", foto: "" },
        { fecha: "2026-07-10", tipo_gasto: "Taller", monto: "210.00", foto: "" },
      ]),
      historial_responsables: JSON.stringify([
        { fecha_desde: "2025-09-01", nombre: "Iker Mendoza", carnet_foto: "", vencimiento_carnet: "2026-01-20" },
      ]),
      mantenimiento: JSON.stringify([
        { fecha: "2026-07-10", item: "Líquido refrigerante", estado: "Urgente", nota: "Pérdida detectada en taller — fuga en manguito, requiere reparación antes de volver a circular." },
        { fecha: "2026-05-01", item: "Frenos", estado: "OK", nota: "" },
      ]),
    },
  ],
};

// ============================================================
// DIRECCIÓN — vistas a medida. Acento: var(--lime).
// CSS: dd-* / psc-* / sclog-* / cgn-* / pfig-*
// ============================================================

// ---- Desglose técnico por escena ----
// Tarjetas ordenadas por nº de escena: número grande, decorado, actores
// como chips, alertas de FX/permisos/equipo especial, borde coloreado por estado.
const DESGLOSE_DIR_IDS = new Set(["dir-breakdown-tecnico"]);

const EJ_BREAKDOWN: Ejemplo[] = [
  { escena: "12", decorado: "Faro — base de la torre", actores_necesarios: "Marea, Elsa", efectos_especiales: "Niebla artificial en el exterior.", hora_dorada: "Sí", permisos_necesarios: "Permiso de rodaje nocturno del ayuntamiento.", equipo_especial: "Grúa pequeña para el plano cenital.", estado: "En preparación" },
  { escena: "8", decorado: "Puerto — muelle norte", actores_necesarios: "Marea, Pescadores", efectos_especiales: "", hora_dorada: "No", permisos_necesarios: "Corte de tráfico en el paseo marítimo.", equipo_especial: "", estado: "Listo" },
  { escena: "20", decorado: "Casa de Elsa — Salón", actores_necesarios: "Elsa", efectos_especiales: "Lluvia en ventana (barra de lluvia).", hora_dorada: "No", permisos_necesarios: "", equipo_especial: "Barra de lluvia + bomba de agua.", estado: "Pendiente" },
];
function DesgloseDir({
  columnas,
  filas,
  editable,
  onCrear,
  onGuardar,
  onBorrar,
}: {
  columnas: Columna[];
  filas: Fila[];
  editable: boolean;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const val = (f: Fila, k: string) => f.datos?.[k] ?? "";
  const lbl = (k: string) => columnas.find((c) => c.key === k)?.label ?? k;
  function set(f: Fila, k: string, v: string) { onGuardar(f.id, { ...f.datos, [k]: v }, f); }

  const colEstado = columnas.find((c) => c.key === "estado");
  const colHoraDorada = columnas.find((c) => c.key === "hora_dorada");
  const largoKeys = ["efectos_especiales", "permisos_necesarios", "equipo_especial"] as const;

  function borderCls(f: Fila) {
    const e = val(f, "estado");
    if (/listo/i.test(e)) return "dd-border-ok";
    if (/preparac/i.test(e)) return "dd-border-warn";
    return "dd-border-pend";
  }

  const hayFilas = filas.length > 0;
  const filasEff = hayFilas ? filas : ghostFilas(EJ_BREAKDOWN);
  const edEff = editable && hayFilas;
  const sorted = [...filasEff].sort((a, b) => {
    const na = parseInt(val(a, "escena")) || 999;
    const nb = parseInt(val(b, "escena")) || 999;
    return na !== nb ? na - nb : val(a, "escena").localeCompare(val(b, "escena"), "es", { numeric: true });
  });

  return (
    <div className="dd-board">
      {!hayFilas && editable && <AdoptarEjemplos ejemplos={EJ_BREAKDOWN} onCrear={onCrear} />}
      <div className="dd-grid">
        {sorted.map((f) => {
          const actors = val(f, "actores_necesarios").split(/[,;\/]/).map((s) => s.trim()).filter(Boolean);
          return (
            <div key={f.id} className={`dd-card ${borderCls(f)} ${!hayFilas ? "cp-ghost" : ""}`}>
              {!hayFilas && <span className="cp-ej-chip">{t("ejChip")}</span>}
              <div className="dd-head">
                {edEff
                  ? <input className="dd-num" defaultValue={val(f, "escena")} placeholder="Esc." onBlur={(e) => set(f, "escena", e.target.value)} />
                  : <span className="dd-num">{val(f, "escena") || "?"}</span>}
                <div className="dd-head-right">
                  <input className="dd-decorado" defaultValue={val(f, "decorado")} placeholder={lbl("decorado")} readOnly={!edEff} onBlur={(e) => set(f, "decorado", e.target.value)} />
                  {!edEff && actors.length > 0 && (
                    <div className="dd-actors">{actors.map((a, i) => <span key={i} className="dd-actor">{a}</span>)}</div>
                  )}
                  {val(f, "hora_dorada") === "Sí" && <span className="dd-gold-badge">◈ {lbl("hora_dorada")}</span>}
                </div>
                {edEff && <button className="hp-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>}
              </div>

              {edEff && (
                <label className="dd-field">
                  <span>{lbl("actores_necesarios")}</span>
                  <input className="dd-field-input" defaultValue={val(f, "actores_necesarios")} placeholder="Marc, Sofía…" onBlur={(e) => set(f, "actores_necesarios", e.target.value)} />
                </label>
              )}

              {largoKeys.map((k) => (edEff || val(f, k)) ? (
                <label key={k} className="dd-field">
                  <span>{lbl(k)}</span>
                  <textarea className="dd-field-ta" defaultValue={stripHtml(val(f, k))} placeholder={edEff ? "—" : ""} readOnly={!edEff} rows={2} onBlur={(e) => set(f, k, e.target.value)} />
                </label>
              ) : null)}

              {colHoraDorada && edEff && (
                <div className="dd-seg-row">
                  <span>{lbl("hora_dorada")}</span>
                  <EstadoSeg valor={val(f, "hora_dorada")} opciones={colHoraDorada.opciones ?? []} onPick={(v) => set(f, "hora_dorada", v)} editable={edEff} chip />
                </div>
              )}

              {colEstado && (
                <div className="dd-foot">
                  <EstadoSeg valor={val(f, "estado")} opciones={colEstado.opciones ?? []} onPick={(v) => set(f, "estado", v)} editable={edEff} color />
                </div>
              )}
            </div>
          );
        })}
      </div>
      {hayFilas && editable && <div className="hp-actions"><button className="cp-btn cp-btn-acc" onClick={() => onCrear()}>{t("addRow")}</button></div>}
    </div>
  );
}

// ---- Partes de script / continuidad por escena ----
// Raccord notes como contenido hero. Left border por estado.
// Por rodar=amber, Rodada=lime, Pendiente repetir=rose.
const EJ_PARTES: Ejemplo[] = [
  { escena: "8", toma: "3 OK · 1 NG", duracion: "0:45", raccord: "Marea entra por la izquierda con el farol en la mano derecha. La puerta queda entornada.", estado: "Rodada" },
  { escena: "12", toma: "—", duracion: "1:10", raccord: "Ojo: posición del cuaderno debe coincidir con la escena 20.", estado: "Por rodar" },
  { escena: "5", toma: "2 NG", duracion: "0:30", raccord: "El té debe estar servido antes del corte. Repetir por foco.", estado: "Pendiente repetir" },
];
function PartesScript({
  columnas,
  filas,
  editable,
  onCrear,
  onGuardar,
  onBorrar,
}: {
  columnas: Columna[];
  filas: Fila[];
  editable: boolean;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const val = (f: Fila, k: string) => f.datos?.[k] ?? "";
  const lbl = (k: string) => columnas.find((c) => c.key === k)?.label ?? k;
  function set(f: Fila, k: string, v: string) { onGuardar(f.id, { ...f.datos, [k]: v }, f); }

  const colEstado = columnas.find((c) => c.key === "estado");

  function borderCls(f: Fila) {
    const e = val(f, "estado");
    if (/rodada/i.test(e) && !/pendiente/i.test(e)) return "psc-border-ok";
    if (/pendiente.*repetir/i.test(e)) return "psc-border-bad";
    return "psc-border-warn";
  }

  const hayFilas = filas.length > 0;
  const filasEff = hayFilas ? filas : ghostFilas(EJ_PARTES);
  const edEff = editable && hayFilas;
  const sorted = [...filasEff].sort((a, b) => {
    const na = parseInt(val(a, "escena")) || 999;
    const nb = parseInt(val(b, "escena")) || 999;
    return na !== nb ? na - nb : val(a, "escena").localeCompare(val(b, "escena"), "es", { numeric: true });
  });

  return (
    <div className="psc-board">
      {!hayFilas && editable && <AdoptarEjemplos ejemplos={EJ_PARTES} onCrear={onCrear} />}
      {sorted.map((f) => (
        <div key={f.id} className={`psc-card ${borderCls(f)} ${!hayFilas ? "cp-ghost" : ""}`}>
          {!hayFilas && <span className="cp-ej-chip">{t("ejChip")}</span>}
          <div className="psc-top">
            <div className="psc-left">
              {edEff
                ? <input className="psc-esc-num" defaultValue={val(f, "escena")} placeholder="Esc." onBlur={(e) => set(f, "escena", e.target.value)} />
                : <span className="psc-esc-num">{val(f, "escena") || "?"}</span>}
              <div className="psc-meta">
                {(edEff || val(f, "toma")) ? (
                  <label className="psc-row">
                    <span>{lbl("toma")}</span>
                    <input className="psc-toma" defaultValue={val(f, "toma")} placeholder="3 OK / 2 NG" readOnly={!edEff} onBlur={(e) => set(f, "toma", e.target.value)} />
                  </label>
                ) : null}
                {(edEff || val(f, "duracion")) ? (
                  <label className="psc-row">
                    <span>{lbl("duracion")}</span>
                    <input className="psc-duracion" defaultValue={val(f, "duracion")} placeholder="0:45" readOnly={!edEff} onBlur={(e) => set(f, "duracion", e.target.value)} />
                  </label>
                ) : null}
              </div>
            </div>
            <div className="psc-raccord">
              <span className="psc-raccord-label">{lbl("raccord")}</span>
              <textarea
                className="psc-raccord-ta"
                defaultValue={stripHtml(val(f, "raccord"))}
                placeholder={edEff ? "Notas de raccord y continuidad…" : ""}
                readOnly={!edEff}
                rows={3}
                onBlur={(e) => set(f, "raccord", e.target.value)}
              />
            </div>
            {edEff && <button className="hp-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>}
          </div>
          {colEstado && (
            <div className="psc-foot">
              <EstadoSeg valor={val(f, "estado")} opciones={colEstado.opciones ?? []} onPick={(v) => set(f, "estado", v)} editable={edEff} color />
            </div>
          )}
        </div>
      ))}
      {hayFilas && editable && <div className="hp-actions"><button className="cp-btn cp-btn-acc" onClick={() => onCrear()}>{t("addRow")}</button></div>}
    </div>
  );
}

// ---- Log de tomas (Script supervisor) ----
// Filas compactas agrupadas por escena. Resultado coloreado:
// OK=lime / NG=rose / HOLD=amber / Print=cyan / Falsa=muted.
const EJ_SCRIPTLOG: Ejemplo[] = [
  { escena: "8", toma: "1", resultado: "OK", timecode: "01:12:04:10", duracion: "0:45", observaciones: "Buena toma, foco perfecto." },
  { escena: "8", toma: "2", resultado: "NG", timecode: "01:13:20:00", duracion: "0:42", observaciones: "Sombra de micro en el plano." },
  { escena: "8", toma: "3", resultado: "Print", timecode: "01:15:02:12", duracion: "0:46", observaciones: "La buena. Marcada para montaje." },
  { escena: "12", toma: "1", resultado: "HOLD", timecode: "02:04:00:00", duracion: "1:05", observaciones: "A la espera de decisión de dirección." },
];
function ScriptLog({
  columnas,
  filas,
  editable,
  onCrear,
  onGuardar,
  onBorrar,
}: {
  columnas: Columna[];
  filas: Fila[];
  editable: boolean;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const val = (f: Fila, k: string) => f.datos?.[k] ?? "";
  const lbl = (k: string) => columnas.find((c) => c.key === k)?.label ?? k;
  function set(f: Fila, k: string, v: string) { onGuardar(f.id, { ...f.datos, [k]: v }, f); }

  const colResultado = columnas.find((c) => c.key === "resultado");

  function resultadoCls(r: string): string {
    const v = r.trim().toUpperCase();
    if (v === "OK") return "sclog-ok";
    if (v === "NG") return "sclog-ng";
    if (v === "HOLD") return "sclog-hold";
    if (v === "PRINT") return "sclog-print";
    return "sclog-falsa";
  }

  const hayFilas = filas.length > 0;
  const filasEff = hayFilas ? filas : ghostFilas(EJ_SCRIPTLOG);
  const edEff = editable && hayFilas;

  const grupos = filasEff.reduce<Record<string, Fila[]>>((acc, f) => {
    const esc = (val(f, "escena") || t("noScene")).trim();
    (acc[esc] ??= []).push(f);
    return acc;
  }, {});
  const gruposSorted = Object.entries(grupos).sort(([a], [b]) =>
    a.localeCompare(b, "es", { numeric: true })
  );

  function tomaStats(fs: Fila[]): string {
    const counts: Record<string, number> = {};
    fs.forEach((f) => {
      const r = val(f, "resultado").toUpperCase() || "—";
      counts[r] = (counts[r] ?? 0) + 1;
    });
    return Object.entries(counts).map(([k, n]) => `${n} ${k}`).join(" · ");
  }

  return (
    <div className="sclog-board">
      {!hayFilas && editable && <AdoptarEjemplos ejemplos={EJ_SCRIPTLOG} onCrear={onCrear} />}
      {gruposSorted.map(([escena, fs]) => {
        const fsSorted = [...fs].sort((a, b) => {
          const na = parseInt(val(a, "toma")) || 0;
          const nb = parseInt(val(b, "toma")) || 0;
          return na - nb;
        });
        return (
          <div key={escena} className={`sclog-grupo ${!hayFilas ? "cp-ghost" : ""}`}>
            <div className="sclog-ghdr">
              <span className="sclog-gesc">{lbl("escena")} {escena}</span>
              <span className="sclog-gstats">{tomaStats(fs)}</span>
              {!hayFilas && <span className="cp-ej-chip">{t("ejChip")}</span>}
              {edEff && (
                <button className="cp-btn sclog-add" onClick={() => onCrear({ escena })}>
                  <Icon name="plus" size={10} /> {lbl("toma")}
                </button>
              )}
            </div>
            <div className="sclog-rows">
              {fsSorted.map((f) => (
                <div key={f.id} className={`sclog-row ${resultadoCls(val(f, "resultado"))}`}>
                  <input className="sclog-toma" type="number" defaultValue={val(f, "toma")} placeholder="T" readOnly={!edEff} onBlur={(e) => set(f, "toma", e.target.value)} />
                  {colResultado && (
                    <EstadoSeg valor={val(f, "resultado")} opciones={colResultado.opciones ?? []} onPick={(v) => set(f, "resultado", v)} editable={edEff} chip color />
                  )}
                  <input className="sclog-tc" defaultValue={val(f, "timecode")} placeholder="00:00:00:00" readOnly={!edEff} onBlur={(e) => set(f, "timecode", e.target.value)} />
                  <input className="sclog-dur" defaultValue={val(f, "duracion")} placeholder="0:00" readOnly={!edEff} onBlur={(e) => set(f, "duracion", e.target.value)} />
                  <input className="sclog-obs" defaultValue={val(f, "observaciones")} placeholder={edEff ? lbl("observaciones") : ""} readOnly={!edEff} onBlur={(e) => set(f, "observaciones", e.target.value)} />
                  {edEff && <button className="hp-del sclog-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>}
                </div>
              ))}
            </div>
          </div>
        );
      })}
      {hayFilas && editable && (
        <div className="hp-actions">
          <button className="cp-btn cp-btn-acc" onClick={() => onCrear()}>{t("addRow")}</button>
        </div>
      )}
    </div>
  );
}

// ---- Cambios de guión en set ----
// Agrupados por fecha. Vista de diff: versión anterior muted/italic,
// versión nueva con borde lime y texto prominente.
const EJ_CAMBIOS: Ejemplo[] = [
  { fecha: "2026-06-18", escena: "14", version_anterior: "MAREA: ¿Dónde está mi padre?", version_nueva: "MAREA: (sin preguntar, ya lo sabe) La luz lleva tres noches apagada.", motivo: "Ganar subtexto: que no pregunte lo que ya intuye.", aprobado_por: "Dirección" },
  { fecha: "2026-06-18", escena: "14", version_anterior: "Entran juntos a la torre.", version_nueva: "Marea sube sola; Elsa se queda abajo.", motivo: "Separar a los personajes de cara al clímax.", aprobado_por: "Dirección" },
];
function CambiosGuion({
  columnas,
  filas,
  editable,
  onCrear,
  onGuardar,
  onBorrar,
}: {
  columnas: Columna[];
  filas: Fila[];
  editable: boolean;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const val = (f: Fila, k: string) => f.datos?.[k] ?? "";
  const lbl = (k: string) => columnas.find((c) => c.key === k)?.label ?? k;
  function set(f: Fila, k: string, v: string) { onGuardar(f.id, { ...f.datos, [k]: v }, f); }

  const colFecha = columnas.find((c) => c.tipo === "fecha");
  const hayFilas = filas.length > 0;
  const filasEff = hayFilas ? filas : ghostFilas(EJ_CAMBIOS);
  const edEff = editable && hayFilas;

  function CambioCard(f: Fila) {
    return (
      <div key={f.id} className={`cgn-card ${!hayFilas ? "cp-ghost" : ""}`}>
        {!hayFilas && <span className="cp-ej-chip">{t("ejChip")}</span>}
        <div className="cgn-head">
          {edEff ? (
            <>
              <input className="cgn-esc-input" defaultValue={val(f, "escena")} placeholder={lbl("escena")} onBlur={(e) => set(f, "escena", e.target.value)} />
              <input className="cgn-ap-input" defaultValue={val(f, "aprobado_por")} placeholder={lbl("aprobado_por")} onBlur={(e) => set(f, "aprobado_por", e.target.value)} />
              {colFecha && <input className="cgn-fecha-input" type="date" defaultValue={val(f, colFecha.key)} onBlur={(e) => set(f, colFecha.key, e.target.value)} />}
              <button className="hp-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>
            </>
          ) : (
            <>
              <span className="cgn-esc">Esc. {val(f, "escena") || "—"}</span>
              {val(f, "aprobado_por") && <span className="cgn-aprobado">{val(f, "aprobado_por")}</span>}
            </>
          )}
        </div>
        <div className="cgn-antes">
          <span className="cgn-label cgn-label-antes">{lbl("version_anterior")}</span>
          <textarea className="cgn-ta cgn-ta-antes" defaultValue={stripHtml(val(f, "version_anterior"))} placeholder={edEff ? "—" : ""} readOnly={!edEff} rows={2} onBlur={(e) => set(f, "version_anterior", e.target.value)} />
        </div>
        <div className="cgn-ahora">
          <span className="cgn-label cgn-label-ahora">{lbl("version_nueva")}</span>
          <textarea className="cgn-ta cgn-ta-ahora" defaultValue={stripHtml(val(f, "version_nueva"))} placeholder={edEff ? "—" : ""} readOnly={!edEff} rows={2} onBlur={(e) => set(f, "version_nueva", e.target.value)} />
        </div>
        {(edEff || val(f, "motivo")) ? (
          <label className="cgn-motivo">
            <span>{lbl("motivo")}</span>
            <textarea defaultValue={stripHtml(val(f, "motivo"))} placeholder={edEff ? "—" : ""} readOnly={!edEff} rows={2} onBlur={(e) => set(f, "motivo", e.target.value)} />
          </label>
        ) : null}
      </div>
    );
  }

  const grupos = colFecha
    ? Object.entries(
        filasEff.reduce<Record<string, Fila[]>>((acc, f) => {
          const fecha = val(f, colFecha.key) || t("pendMoveTo");
          (acc[fecha] ??= []).push(f);
          return acc;
        }, {})
      ).sort(([a], [b]) => a.localeCompare(b))
    : null;

  return (
    <div className="cgn-board">
      {!hayFilas && editable && <AdoptarEjemplos ejemplos={EJ_CAMBIOS} onCrear={onCrear} />}
      {grupos ? (
        grupos.map(([fecha, fs]) => (
          <div key={fecha} className="cgn-grupo">
            <div className="cgn-ghdr">
              <span className="hex" />
              <span>{fecha}</span>
              <span className="cgn-gcount">{fs.length}</span>
            </div>
            {fs.map(CambioCard)}
          </div>
        ))
      ) : (
        filasEff.map(CambioCard)
      )}
      {hayFilas && editable && <div className="hp-actions"><button className="cp-btn cp-btn-acc" onClick={() => onCrear()}>{t("addRow")}</button></div>}
    </div>
  );
}

// ---- Plan de figuración / extras ----
// Número de figurantes como dato hero (Poppins 800, coloreado por estado).
// Agrupado por fecha (dir-plan-extras) o por escena (dir-figuracion-escena).
const PLAN_FIGURACION_IDS = new Set(["dir-plan-extras", "dir-figuracion-escena"]);
const EJ_FIGURACION: Ejemplo[] = [
  { escena: "8", fecha: "2026-07-03", tipo_figurante: "Pescadores", tipo: "Pescadores", cantidad: "12", descripcion_perfil: "Hombres y mujeres 40-70, aspecto curtido de mar.", indicaciones: "Aspecto curtido de mar, ropa de faena.", que_llevan: "Ropa de faena propia (gris/azul).", hora_citacion: "06:30", estado: "Confirmado" },
  { escena: "8", fecha: "2026-07-03", tipo_figurante: "Niños del pueblo", tipo: "Niños del pueblo", cantidad: "4", descripcion_perfil: "Niños 8-11 con autorización de rodaje.", indicaciones: "Con autorización de rodaje.", que_llevan: "Ropa de calle neutra.", hora_citacion: "09:00", estado: "Por cubrir" },
  { escena: "20", fecha: "2026-07-05", tipo_figurante: "Asistentes al funeral", tipo: "Asistentes al funeral", cantidad: "25", descripcion_perfil: "Adultos de luto riguroso.", indicaciones: "Vestidos de luto riguroso.", que_llevan: "Ropa negra formal.", hora_citacion: "07:45", estado: "Convocado" },
];

function PlanFiguracion({
  columnas,
  filas,
  editable,
  onCrear,
  onGuardar,
  onBorrar,
}: {
  columnas: Columna[];
  filas: Fila[];
  editable: boolean;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const val = (f: Fila, k: string) => f.datos?.[k] ?? "";
  const lbl = (k: string) => columnas.find((c) => c.key === k)?.label ?? k;
  function set(f: Fila, k: string, v: string) { onGuardar(f.id, { ...f.datos, [k]: v }, f); }

  const colEstado = columnas.find((c) => c.tipo === "estado");
  const colFecha = columnas.find((c) => c.tipo === "fecha");
  const colCantidad = columnas.find((c) => c.tipo === "num" && c.key === "cantidad");
  const colTipo = columnas.find((c) => c.key === "tipo_figurante" || c.key === "tipo");
  const colHora = columnas.find((c) => c.key === "hora_citacion");
  const largos = columnas.filter((c) => c.tipo === "largo");

  const hayFilas = filas.length > 0;
  const filasEff = hayFilas ? filas : ghostFilas(EJ_FIGURACION);
  const edEff = editable && hayFilas;

  const grupoKey = colFecha ? colFecha.key : "escena";
  const grupos = Object.entries(
    filasEff.reduce<Record<string, Fila[]>>((acc, f) => {
      const g = val(f, grupoKey) || "—";
      (acc[g] ??= []).push(f);
      return acc;
    }, {})
  ).sort(([a], [b]) => a.localeCompare(b, "es", { numeric: true }));

  function cantidadTono(f: Fila): string {
    const e = val(f, colEstado?.key ?? "estado");
    if (/confirmad/i.test(e)) return "tono-ok";
    if (/convocad/i.test(e)) return "tono-info";
    if (/cancelad/i.test(e)) return "tono-bad";
    return "tono-warn";
  }

  function Tarjeta(f: Fila) {
    const cantKey = colCantidad?.key ?? "cantidad";
    const tipoKey = colTipo?.key ?? "tipo";
    return (
      <div key={f.id} className={`pfig-card ${!hayFilas ? "cp-ghost" : ""}`}>
        {!hayFilas && <span className="cp-ej-chip">{t("ejChip")}</span>}
        <div className="pfig-head">
          <div className={`pfig-count ${cantidadTono(f)}`}>
            {edEff
              ? <input className="pfig-count-input" type="number" min={1} defaultValue={val(f, cantKey)} placeholder="0" onBlur={(e) => {
                  const n = parseInt(e.target.value, 10);
                  const v = Number.isNaN(n) || n < 1 ? "1" : String(n);
                  if (v !== e.target.value) e.target.value = v;
                  set(f, cantKey, v);
                }} />
              : <span className="pfig-count-num">{val(f, cantKey) || "—"}</span>}
            <span className="pfig-count-lbl">{colCantidad?.label ?? lbl(cantKey)}</span>
          </div>
          <div className="pfig-tipo-wrap">
            {edEff
              ? <input className="pfig-tipo-input" defaultValue={val(f, tipoKey)} placeholder={colTipo?.label ?? lbl(tipoKey)} onBlur={(e) => set(f, tipoKey, e.target.value)} />
              : <span className="pfig-tipo-label">{val(f, tipoKey) || "—"}</span>}
            <div className="pfig-meta">
              {colFecha && edEff && (
                <input className="pfig-fecha" type="date" defaultValue={val(f, colFecha.key)} onBlur={(e) => set(f, colFecha.key, e.target.value)} />
              )}
              {edEff
                ? <input className="pfig-esc" defaultValue={val(f, "escena")} placeholder={lbl("escena")} onBlur={(e) => set(f, "escena", e.target.value)} />
                : val(f, "escena") ? <span className="pfig-esc-badge">Esc. {val(f, "escena")}</span> : null}
              {colHora && (
                <label className="pfig-hora">
                  <span>{colHora.label}</span>
                  <input className="pfig-hora-input" defaultValue={val(f, colHora.key)} placeholder="06:30" readOnly={!edEff} onBlur={(e) => set(f, colHora.key, e.target.value)} />
                </label>
              )}
            </div>
          </div>
          {edEff && <button className="hp-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>}
        </div>
        {largos.map((c) => (edEff || val(f, c.key)) ? (
          <label key={c.key} className="pfig-field">
            <span>{c.label}</span>
            <textarea className="pfig-field-ta" defaultValue={stripHtml(val(f, c.key))} placeholder={edEff ? "—" : ""} readOnly={!edEff} rows={2} onBlur={(e) => set(f, c.key, e.target.value)} />
          </label>
        ) : null)}
        {colEstado && (
          <div className="pfig-foot">
            <EstadoSeg valor={val(f, colEstado.key)} opciones={colEstado.opciones ?? []} onPick={(v) => set(f, colEstado.key, v)} editable={edEff} color />
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="pfig-board">
      {!hayFilas && editable && <AdoptarEjemplos ejemplos={EJ_FIGURACION} onCrear={onCrear} />}
      {grupos.map(([grupo, fs]) => (
        <div key={grupo} className="pfig-grupo">
          <div className="pfig-ghdr">
            <span className="hex" />
            <span>{colFecha ? grupo : `Esc. ${grupo}`}</span>
            <span className="pfig-gcount">
              {fs.reduce((s, f) => s + (parseInt(val(f, colCantidad?.key ?? "cantidad")) || 0), 0)} fig.
            </span>
          </div>
          <div className="pfig-grid">{fs.map(Tarjeta)}</div>
        </div>
      ))}
      {hayFilas && editable && <div className="hp-actions"><button className="cp-btn cp-btn-acc" onClick={() => onCrear()}>{t("addRow")}</button></div>}
    </div>
  );
}

// ============================================================
// GUION — vistas a medida. Acento: var(--acc) (yellow).
// CSS: gesc-* (escaleta corcho) / ghist-* (timeline versiones) /
//      gdes-* (desglose) / gcom-* (comentarios). Todas "nunca en blanco".
// ============================================================

const gVal = (f: Fila, k: string) => f.datos?.[k] ?? "";
const gLbl = (columnas: Columna[], k: string) => columnas.find((c) => c.key === k)?.label ?? k;
const gChips = (s: string) => s.split(/[,;\/]/).map((x) => x.trim()).filter(Boolean);
const gNum = (s: string) => { const n = parseInt(s, 10); return isNaN(n) ? 9999 : n; };

// ---- Sinopsis y escaleta: fichas de corcho agrupadas por acto ----
const EJ_ESCALETA: Ejemplo[] = [
  { acto: "Acto I", num: "1", secuencia: "Amanecer en el faro", funcion: "Detonante", resumen: "Marea despierta antes del alba y descubre que la luz del faro lleva tres noches apagada. Algo no encaja." },
  { acto: "Acto I", num: "2", secuencia: "El pueblo que calla", funcion: "Presentación", resumen: "Baja al puerto. Nadie menciona al farero. Conocemos a Elsa, que sabe más de lo que dice." },
  { acto: "Acto I", num: "3", secuencia: "La carta sin remite", funcion: "Giro de acto I", resumen: "Bajo la puerta aparece una carta con la caligrafía del farero. Marea decide subir a la torre." },
  { acto: "Acto II", num: "4", secuencia: "Lo que guarda la linterna", funcion: "Punto medio", resumen: "Dentro del mecanismo, un cuaderno de bitácora con nombres tachados. El de Elsa entre ellos." },
  { acto: "Acto II", num: "5", secuencia: "Marea contra el pueblo", funcion: "Crisis", resumen: "Confronta a Elsa. La verdad parte en dos su idea de casa. La niebla cierra el único camino." },
];
const ACTO_ORDER = ["Acto I", "Acto II", "Acto III"];

function EscaletaCorkboard({ columnas, filas, editable, onCrear, onGuardar, onBorrar }: {
  columnas: Columna[]; filas: Fila[]; editable: boolean;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const set = (f: Fila, k: string, v: string) => onGuardar(f.id, { ...f.datos, [k]: v }, f);
  const hayFilas = filas.length > 0;
  const base = hayFilas ? filas : ghostFilas(EJ_ESCALETA);
  const actos = [...new Set(base.map((f) => gVal(f, "acto") || "—"))].sort((a, b) => {
    const ia = ACTO_ORDER.indexOf(a), ib = ACTO_ORDER.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });

  return (
    <div className="gesc-wrap">
      {!hayFilas && editable && <AdoptarEjemplos ejemplos={EJ_ESCALETA} onCrear={onCrear} />}
      {actos.map((acto) => {
        const grupo = base.filter((f) => (gVal(f, "acto") || "—") === acto).sort((a, b) => gNum(gVal(a, "num")) - gNum(gVal(b, "num")));
        return (
          <div key={acto} className="gesc-acto">
            <div className="gesc-acto-hdr"><span>{acto === "—" ? t("noScene") : acto}</span><i /></div>
            <div className="gesc-grid">
              {grupo.map((f) => {
                const gh = esGhost(f); const ed = editable && !gh;
                return (
                  <div key={f.id} className={`gesc-card ${gh ? "cp-ghost" : ""}`}>
                    {gh && <span className="cp-ej-chip">{t("ejChip")}</span>}
                    <span className="gesc-pin" />
                    <div className="gesc-card-in">
                      <div className="gesc-top">
                        {ed
                          ? <input className="gesc-num" defaultValue={gVal(f, "num")} placeholder="1" onBlur={(e) => set(f, "num", e.target.value)} />
                          : <span className="gesc-num">{gVal(f, "num") || "•"}</span>}
                        {ed
                          ? <input className="gesc-fn" defaultValue={gVal(f, "funcion")} placeholder={gLbl(columnas, "funcion")} onBlur={(e) => set(f, "funcion", e.target.value)} />
                          : gVal(f, "funcion") ? <span className="gesc-fn">{gVal(f, "funcion")}</span> : null}
                        {ed && <button className="hp-del gesc-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>}
                      </div>
                      {ed
                        ? <input className="gesc-seq" defaultValue={gVal(f, "secuencia")} placeholder={gLbl(columnas, "secuencia")} onBlur={(e) => set(f, "secuencia", e.target.value)} />
                        : <div className="gesc-seq">{gVal(f, "secuencia") || t("untitled")}</div>}
                      {ed
                        ? <textarea className="gesc-body" defaultValue={stripHtml(gVal(f, "resumen"))} placeholder={t("phEscaletaResumen")} rows={3} onBlur={(e) => set(f, "resumen", e.target.value)} />
                        : <div className="gesc-body">{stripHtml(gVal(f, "resumen"))}</div>}
                    </div>
                  </div>
                );
              })}
              {ed_actoAdd(acto, editable, hayFilas, onCrear, t)}
            </div>
          </div>
        );
      })}
    </div>
  );
}
// Botón "＋ secuencia" al final de cada acto (solo con datos reales).
function ed_actoAdd(acto: string, editable: boolean, hayFilas: boolean, onCrear: (d?: Record<string, string>) => void, t: ReturnType<typeof useTranslations>) {
  if (!editable || !hayFilas) return null;
  return (
    <button className="gesc-card gesc-add" onClick={() => onCrear(acto === "—" ? {} : { acto })}>
      <span className="gesc-add-plus">+</span>
      <span className="gesc-add-lbl">{t("addSequence")}</span>
    </button>
  );
}

// ===========================================================================
// INFORMES DE ANÁLISIS (Guion / Script doctor) — vista de quien ESCRIBE
// ---------------------------------------------------------------------------
// El doctor no tría sus propias recomendaciones: las escribe. El triaje vive
// en el Plan de reescritura del guionista y acá solo vuelve como estado.
// La matriz compara la valoración entre versiones; avisa cuando los informes
// son de autores distintos, porque la escala es la misma pero el criterio no.
// ===========================================================================
const IA_NIVEL_TONO: Record<string, string> = {
  "Flojo": "var(--rose)", "Aceptable": "var(--amber)", "Bueno": "var(--lime)", "Excelente": "var(--lime)",
};
const IA_EST_TONO: Record<string, string> = {
  "Sin triar": "esp", "En el plan": "plan", "Descartada": "desc",
};
export function InformesAnalisisBoard({
  columnas, filas, editable, departamento, herramientaId, onCrear, onGuardar, onBorrar,
}: {
  columnas: Columna[]; filas: Fila[]; editable: boolean; departamento: string; herramientaId: string;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const [abierto, setAbierto] = useState<string | null>(null);
  const [tab, setTab] = useState(0);
  const set = (f: Fila, k: string, v: string) => onGuardar(f.id, { ...f.datos, [k]: v }, f);
  const colByKey = new Map(columnas.map((c) => [c.key, c]));
  const colRec = colByKey.get("recomendaciones");
  const colVal = colByKey.get("valoracion");

  // Orden cronológico para la matriz, más nuevo primero para la lista.
  const porFecha = [...filas].sort((a, b) => (gVal(a, "fecha") || "").localeCompare(gVal(b, "fecha") || ""));
  const lista = [...filas].sort((a, b) => (gVal(b, "fecha") || "").localeCompare(gVal(a, "fecha") || ""));
  const conValoracion = porFecha.filter((f) => parseArr<Record<string, string>>(f.datos?.valoracion).length > 0);
  const autoresDistintos = new Set(conValoracion.map((f) => gVal(f, "autor")).filter(Boolean)).size > 1;

  function nivelDe(f: Fila, cat: string): string {
    return parseArr<Record<string, string>>(f.datos?.valoracion).find((v) => v.categoria === cat)?.nivel ?? "";
  }
  const nivelIdx = (n: string) => VALORACION_NIVELES.indexOf(n);
  const categorias = colVal?.sub?.find((s) => s.key === "categoria")?.opciones ?? VALORACION_CATEGORIAS;
  const catsUsadas = categorias.filter((c) => conValoracion.some((f) => nivelDe(f, c)));

  if (filas.length === 0) {
    return (
      <div className="hp-tabla-empty"><span className="hex"></span><p>{t("emptyTitle")}</p>
        {editable && <button className="cp-btn cp-btn-acc" onClick={() => onCrear()}>{t("addFirstRow")}</button>}</div>
    );
  }

  return (
    <div className="ia">
      <p className="ia-rol">Vista del cargo <b>Script doctor</b>: acá se escribe el informe. El triaje de las recomendaciones vive en el Plan de reescritura del guionista.</p>

      {conValoracion.length > 1 && catsUsadas.length > 0 && (
        <>
          <div className="ia-lbl">Evolución de la valoración</div>
          <div className="ia-mx">
            <div className="ia-mrow head" style={{ ["--cols" as string]: conValoracion.length }}>
              <span />
              {conValoracion.map((f) => (
                <span className="ia-mhc" key={f.id}>
                  <u>{gVal(f, "version_analizada") || "—"}</u>
                  <s>{gVal(f, "autor") || "sin autor"}</s>
                </span>
              ))}
              <span />
            </div>
            {catsUsadas.map((cat) => {
              const niveles = conValoracion.map((f) => nivelDe(f, cat));
              const prim = nivelIdx(niveles[0]), ult = nivelIdx(niveles[niveles.length - 1]);
              const d = prim >= 0 && ult >= 0 ? ult - prim : 0;
              return (
                <div className="ia-mrow" key={cat} style={{ ["--cols" as string]: conValoracion.length }}>
                  <span className="ia-mk">{cat}</span>
                  {niveles.map((n, i) => (
                    <span className="ia-lad" key={i} style={{ ["--t" as string]: IA_NIVEL_TONO[n] ?? "var(--line)" }}>
                      {VALORACION_NIVELES.map((_, j) => <i key={j} className={nivelIdx(n) >= j ? "on" : ""} />)}
                    </span>
                  ))}
                  <span className={`ia-dl ${d > 0 ? "up" : d < 0 ? "dn" : "eq"}`}>{d > 0 ? `+${d}` : d < 0 ? `${d}` : "="}</span>
                </div>
              );
            })}
            {autoresDistintos && (
              <div className="ia-warn"><b>Ojo</b>
                <span>Hay informes de autores distintos. La escala es la misma pero el criterio no: comparar entre ellos mezcla dos miradas.</span></div>
            )}
            <div className="ia-mleg">
              {VALORACION_NIVELES.map((n, i) => (
                <span key={n}><i>{VALORACION_NIVELES.map((_, j) => <b key={j} className={i >= j ? "on" : ""} />)}</i>{n}</span>
              ))}
            </div>
          </div>
        </>
      )}

      <div className="ia-lbl">Informes</div>
      {lista.map((f) => {
        const open = abierto === f.id;
        const recs = parseArr<Record<string, string>>(f.datos?.recomendaciones);
        const triadas = recs.filter((r) => r.estado && r.estado !== "Sin triar").length;
        const vals = parseArr<Record<string, string>>(f.datos?.valoracion);
        const tabs = ["Datos", "Valoración", `Recomendaciones ${recs.length}`, "Documento"];
        return (
          <div className={`ia-rep${open ? " open" : ""}`} key={f.id}>
            <div className="ia-rh" onClick={() => { setAbierto(open ? null : f.id); setTab(0); }}>
              <span className="ia-rv">{gVal(f, "version_analizada") || "—"}</span>
              {gVal(f, "origen") && <span className="ia-kind">{gVal(f, "origen")}</span>}
              {gVal(f, "veredicto") && <span className={`ia-verd t-${estadoTono(gVal(f, "veredicto"))}`}>{gVal(f, "veredicto")}</span>}
              {recs.length > 0 && <span className="ia-prog">{triadas} de {recs.length} triadas</span>}
              <span className="ia-rm"><span>{gVal(f, "autor")}</span><span>{gVal(f, "fecha")}</span></span>
            </div>

            {open && (
              <>
                <div className="ia-tabs">
                  {tabs.map((lb, i) => (
                    <button key={lb} className={`ia-tab${tab === i ? " on" : ""}`} onClick={() => setTab(i)}>{lb}</button>
                  ))}
                </div>
                <div className="ia-body">
                  {tab === 0 && (
                    <div className="ia-datos">
                      <label>Versión analizada<input defaultValue={gVal(f, "version_analizada")} placeholder="v4.0" readOnly={!editable} onBlur={(e) => set(f, "version_analizada", e.target.value)} /></label>
                      <label>Autor del informe<input defaultValue={gVal(f, "autor")} placeholder="Quién lo firma" readOnly={!editable} onBlur={(e) => set(f, "autor", e.target.value)} /></label>
                      <label>Fecha<input type="date" defaultValue={gVal(f, "fecha")} readOnly={!editable} onBlur={(e) => set(f, "fecha", e.target.value)} /></label>
                      <label className="ancho">Origen
                        <EstadoSeg valor={gVal(f, "origen")} opciones={colByKey.get("origen")?.opciones ?? []} onPick={(v) => set(f, "origen", v)} editable={editable} chip /></label>
                      <label className="ancho">Veredicto
                        <EstadoSeg valor={gVal(f, "veredicto")} opciones={colByKey.get("veredicto")?.opciones ?? []} onPick={(v) => set(f, "veredicto", v)} editable={editable} chip color /></label>
                      <label className="ancho">Logline<textarea rows={2} defaultValue={stripHtml(gVal(f, "logline"))} readOnly={!editable} onBlur={(e) => set(f, "logline", e.target.value)} /></label>
                      <label className="ancho">Diagnóstico<textarea rows={4} defaultValue={stripHtml(gVal(f, "diagnostico"))} readOnly={!editable} onBlur={(e) => set(f, "diagnostico", e.target.value)} /></label>
                      {editable && <div className="ia-borrar"><button className="cp-btn" onClick={() => onBorrar(f.id)}>Borrar informe</button></div>}
                    </div>
                  )}
                  {tab === 1 && colVal && (
                    <>
                      <p className="ia-note">Opcional. Solo hace falta si querés comparar la evolución del guion entre versiones.</p>
                      <EntidadRepetible col={colVal} valor={f.datos?.valoracion ?? ""} editable={editable}
                        departamento={departamento} herramientaId={herramientaId} filaId={f.id}
                        onChange={(v) => set(f, "valoracion", v)} />
                      {vals.length === 0 && <p className="ia-note">Sin valoración cargada: este informe no aparece en la matriz de arriba.</p>}
                    </>
                  )}
                  {tab === 2 && colRec && (
                    <>
                      <p className="ia-note">El estado lo devuelve el Plan de reescritura del guionista. Desde acá se escriben las recomendaciones, no se decide qué hacer con ellas.</p>
                      {recs.map((r, i) => (
                        <div className="ia-rec" key={i}>
                          <div className="ia-rec1">
                            {r.severidad && <span className={`ia-sev s-${(r.severidad || "").toLowerCase()}`}>{r.severidad}</span>}
                            {r.escenas && <span className="ia-rsc">{r.escenas}</span>}
                          </div>
                          {r.texto && <p className="ia-rtx">{r.texto}</p>}
                          <div className="ia-est">
                            <span className={`ia-estk ${IA_EST_TONO[r.estado || "Sin triar"]}`}>{r.estado || "Sin triar"}</span>
                            {r.motivo && <span className="ia-estn">{r.motivo}</span>}
                            {!r.motivo && (r.estado || "Sin triar") === "Sin triar" && <span className="ia-estn">El guionista todavía no la movió</span>}
                          </div>
                        </div>
                      ))}
                      {editable && (
                        <details className="ia-editor">
                          <summary>Escribir o editar recomendaciones</summary>
                          <EntidadRepetible col={colRec} valor={f.datos?.recomendaciones ?? ""} editable={editable}
                            departamento={departamento} herramientaId={herramientaId} filaId={f.id}
                            onChange={(v) => set(f, "recomendaciones", v)} />
                        </details>
                      )}
                    </>
                  )}
                  {tab === 3 && (
                    <>
                      <p className="ia-note">Con el veredicto y las recomendaciones alcanza para guardar el informe. El PDF es opcional.</p>
                      <ArchivoCell path={gVal(f, "documento")} editable={editable} departamento={departamento}
                        herramientaId={herramientaId} filaId={f.id} colKey="documento" onSave={(v) => set(f, "documento", v)} />
                    </>
                  )}
                </div>
              </>
            )}
          </div>
        );
      })}
      {editable && <div className="hp-actions"><button className="cp-btn cp-btn-acc" onClick={() => onCrear()}>+ Cargar informe</button></div>}
    </div>
  );
}

// ===========================================================================
// BANCO DE INVESTIGACIÓN (Guion / Documentación)
// ---------------------------------------------------------------------------
// Alta mínima: tema + fuente y listo. La verificación solo se EXIGE cuando el
// material se reproduce (ahí está el riesgo real, no en un dato de contexto).
// Archivar sin poder recuperar es un cementerio: por eso buscador y la
// relación con escenas, que se lee también desde el desglose.
// ===========================================================================
function biSeReproduce(f: Fila): boolean {
  return (gVal(f, "uso") || "").startsWith("Se reproduce");
}
export function BancoInvestigacionBoard({
  columnas, filas, editable, departamento, herramientaId, onCrear, onGuardar, onBorrar,
}: {
  columnas: Columna[]; filas: Fila[]; editable: boolean; departamento: string; herramientaId: string;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const [tema, setTema] = useState("");
  const [fuente, setFuente] = useState("");
  const [q, setQ] = useState("");
  const [filtro, setFiltro] = useState<string | null>(null);
  const [abierto, setAbierto] = useState<string | null>(null);
  const set = (f: Fila, k: string, v: string) => onGuardar(f.id, { ...f.datos, [k]: v }, f);
  const colByKey = new Map(columnas.map((c) => [c.key, c]));

  const riesgoVerif = filas.filter((f) => biSeReproduce(f) && gVal(f, "verificado") !== "Verificado");
  const riesgoLegal = filas.filter((f) => gVal(f, "consulta_legal") === "Abierta");
  const riesgoContra = filas.filter((f) => gVal(f, "contradice_a") && !gVal(f, "decision_contradiccion"));

  let visibles = filas;
  if (filtro === "reproduce") visibles = visibles.filter(biSeReproduce);
  else if (filtro === "sinverif") visibles = visibles.filter((f) => gVal(f, "verificado") !== "Verificado");
  else if (filtro === "legal") visibles = visibles.filter((f) => gVal(f, "consulta_legal") === "Abierta");
  else if (filtro === "contra") visibles = visibles.filter((f) => gVal(f, "contradice_a") && !gVal(f, "decision_contradiccion"));
  else if (filtro) visibles = visibles.filter((f) => gVal(f, "tipo_fuente") === filtro);
  if (q.trim()) {
    const s = q.trim().toLowerCase();
    visibles = visibles.filter((f) => ["tema", "fuente", "referencia", "cita", "escenas"]
      .some((k) => (gVal(f, k) || "").toLowerCase().includes(s)));
  }

  function alta() {
    if (!tema.trim()) return;
    onCrear({ tema: tema.trim(), fuente: fuente.trim(), verificado: "Sin verificar", uso: "Dato de contexto" });
    setTema(""); setFuente("");
  }

  return (
    <div className="bi">
      {editable && (
        <>
          <div className="bi-cap">
            <input className="bi-cap-in" value={tema} placeholder="Tema o hallazgo…"
              onChange={(e) => setTema(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") alta(); }} />
            <input className="bi-cap-in url" value={fuente} placeholder="Enlace o fuente"
              onChange={(e) => setFuente(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") alta(); }} />
            <button className="bi-cap-btn" onClick={alta}>Guardar</button>
          </div>
          <p className="bi-cap-hint">Con eso alcanza para crear la ficha. La cita, la verificación y el uso se completan cuando importan.</p>
        </>
      )}

      {filas.length > 0 && (
        <div className="bi-risk">
          <button className={`bi-rk r-bad${filtro === "reproduce" ? " on" : ""}`} onClick={() => setFiltro(filtro === "reproduce" ? null : "reproduce")}>
            <span className="bi-rkn">{riesgoVerif.length}</span>
            <span className="bi-rkl">Se reproducen y no están verificadas</span>
          </button>
          <button className={`bi-rk r-info${filtro === "legal" ? " on" : ""}`} onClick={() => setFiltro(filtro === "legal" ? null : "legal")}>
            <span className="bi-rkn">{riesgoLegal.length}</span>
            <span className="bi-rkl">Esperando autorización de Legal</span>
          </button>
          <button className={`bi-rk r-warn${filtro === "contra" ? " on" : ""}`} onClick={() => setFiltro(filtro === "contra" ? null : "contra")}>
            <span className="bi-rkn">{riesgoContra.length}</span>
            <span className="bi-rkl">Contradicción sin resolver</span>
          </button>
        </div>
      )}

      {filas.length > 0 && (
        <>
          <input className="bi-srch" value={q} placeholder="Buscar por tema, fuente, cita o escena…" onChange={(e) => setQ(e.target.value)} />
          <div className="bi-fils">
            <button className={`bi-fc${!filtro ? " on" : ""}`} onClick={() => setFiltro(null)}>Todas</button>
            <button className={`bi-fc${filtro === "sinverif" ? " on" : ""}`} onClick={() => setFiltro("sinverif")}>Sin verificar</button>
            {(colByKey.get("tipo_fuente")?.opciones ?? []).map((op) => (
              <button key={op} className={`bi-fc${filtro === op ? " on" : ""}`} onClick={() => setFiltro(filtro === op ? null : op)}>{op}</button>
            ))}
          </div>
        </>
      )}

      {filas.length === 0 ? (
        <div className="hp-tabla-empty"><span className="hex"></span><p>{t("emptyTitle")}</p></div>
      ) : visibles.length === 0 ? (
        <div className="bi-vacio">Ninguna ficha coincide con la búsqueda.</div>
      ) : visibles.map((f) => {
        const repro = biSeReproduce(f);
        const verif = gVal(f, "verificado");
        const tono = verif === "Verificado" ? "ok" : repro ? "bad" : "info";
        const open = abierto === f.id;
        return (
          <div className={`bi-f t-${tono}`} key={f.id}>
            <div className="bi-fst" />
            <div className="bi-fin">
              <div className="bi-f1">
                <input className="bi-tema" defaultValue={gVal(f, "tema")} placeholder="Tema o hallazgo"
                  readOnly={!editable} onBlur={(e) => set(f, "tema", e.target.value)} />
                {gVal(f, "tipo_fuente") && <span className="bi-tipo">{gVal(f, "tipo_fuente")}</span>}
                <span className={`bi-ver v-${tono}`}>
                  {verif === "Verificado" ? "Verificado" : repro ? "Verificar antes de usar" : "Verificación no exigida"}
                </span>
              </div>
              <input className="bi-fuente" defaultValue={gVal(f, "fuente")} placeholder="Enlace o fuente"
                readOnly={!editable} onBlur={(e) => set(f, "fuente", e.target.value)} />
              {gVal(f, "referencia") && <div className="bi-ref">{gVal(f, "referencia")}</div>}
              {verif === "Verificado" && gVal(f, "verificado_por") && (
                <div className="bi-traz">Verificado por {gVal(f, "verificado_por")}{gVal(f, "fecha_verificacion") ? ` el ${gVal(f, "fecha_verificacion")}` : ""}</div>
              )}
              {gVal(f, "cita") && <p className="bi-cita">{stripHtml(gVal(f, "cita"))}</p>}

              <div className="bi-row">
                <span className="bi-mini">Respalda</span>
                <input className="bi-esc-in" defaultValue={gVal(f, "escenas")} placeholder="Escenas (5, 12)"
                  readOnly={!editable} onBlur={(e) => set(f, "escenas", e.target.value)} />
              </div>
              <div className="bi-row">
                <span className="bi-mini">Uso</span>
                <EstadoSeg valor={gVal(f, "uso") || "Dato de contexto"} opciones={colByKey.get("uso")?.opciones ?? []}
                  onPick={(v) => set(f, "uso", v)} editable={editable} chip color />
              </div>
              {gVal(f, "consulta_legal") === "Abierta" && (
                <div className="bi-track"><span className="bi-trk">Consulta abierta</span><span>Esperando respuesta de Legal</span></div>
              )}
              {gVal(f, "contradice_a") && (
                <div className={`bi-cx${gVal(f, "decision_contradiccion") ? " resuelta" : ""}`}>
                  <div className="bi-cx-t">Contradice a: {gVal(f, "contradice_a")}</div>
                  <textarea className="bi-cx-in" rows={2} defaultValue={stripHtml(gVal(f, "decision_contradiccion"))}
                    readOnly={!editable} placeholder="Con cuál fuente te quedás y por qué…"
                    onBlur={(e) => set(f, "decision_contradiccion", e.target.value)} />
                </div>
              )}

              {editable && (
                <div className="bi-acc">
                  {repro && verif !== "Verificado" && (
                    <button className="cp-btn cp-btn-acc" onClick={() => onGuardar(f.id, { ...f.datos, verificado: "Verificado", fecha_verificacion: new Date().toISOString().slice(0, 10) }, f)}>Marcar verificado</button>
                  )}
                  {repro && gVal(f, "consulta_legal") !== "Abierta" && (
                    <button className="cp-btn" onClick={() => set(f, "consulta_legal", "Abierta")}>Abrir consulta a Legal</button>
                  )}
                  <button className="cp-btn" onClick={() => setAbierto(open ? null : f.id)}>{open ? "Ocultar detalle" : "Completar ficha"}</button>
                  <button className="hp-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>
                </div>
              )}

              {open && (
                <div className="bi-det">
                  <label>Tipo de fuente
                    <EstadoSeg valor={gVal(f, "tipo_fuente")} opciones={colByKey.get("tipo_fuente")?.opciones ?? []}
                      onPick={(v) => set(f, "tipo_fuente", v)} editable={editable} chip /></label>
                  <label>Referencia formal<input defaultValue={gVal(f, "referencia")} placeholder="Expediente, página, fecha de consulta…"
                    readOnly={!editable} onBlur={(e) => set(f, "referencia", e.target.value)} /></label>
                  <label className="ancho">Cita textual<textarea rows={2} defaultValue={stripHtml(gVal(f, "cita"))}
                    readOnly={!editable} onBlur={(e) => set(f, "cita", e.target.value)} /></label>
                  <label className="ancho">Verificación
                    <EstadoSeg valor={gVal(f, "verificado") || "Sin verificar"} opciones={colByKey.get("verificado")?.opciones ?? []}
                      onPick={(v) => set(f, "verificado", v)} editable={editable} chip color /></label>
                  <label>Verificado por<input defaultValue={gVal(f, "verificado_por")} readOnly={!editable}
                    onBlur={(e) => set(f, "verificado_por", e.target.value)} /></label>
                  <label>Fecha de verificación<input type="date" defaultValue={gVal(f, "fecha_verificacion")} readOnly={!editable}
                    onBlur={(e) => set(f, "fecha_verificacion", e.target.value)} /></label>
                  <label>Contradice a<input defaultValue={gVal(f, "contradice_a")} placeholder="Tema de la otra ficha"
                    readOnly={!editable} onBlur={(e) => set(f, "contradice_a", e.target.value)} /></label>
                  <label className="ancho">Documento
                    <ArchivoCell path={gVal(f, "archivo")} editable={editable} departamento={departamento}
                      herramientaId={herramientaId} filaId={f.id} colKey="archivo" onSave={(v) => set(f, "archivo", v)} /></label>
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ===========================================================================
// TRADUCCIÓN Y SUBTITULADO (Guion / Traductor)
// ---------------------------------------------------------------------------
// Cada fila es una línea maestra (escena, personaje, texto original,
// timecode in/out). Las traducciones viven anidadas por idioma DENTRO de la
// fila: el timecode se corrige una sola vez y vale para todos los idiomas.
// La interfaz se elige y se siente como "un proyecto por idioma" (más
// simple de usar), pero por dentro no hay nada duplicado.
// ===========================================================================
const TRAD_TONO: Record<string, string> = {
  "Sin traducir": "bad", "Traducción automática": "warn", "Revisado por nativo": "info", "Aprobado": "ok",
};
const TRAD_IDIOMAS_SUGERIDOS = ["Inglés", "Francés", "Alemán", "Italiano", "Portugués", "Otro"];

// Timecode SRT: HH:MM:SS,mmm (la coma es parte del estándar, no un error).
function tcASegundos(tc: string): number | null {
  const m = (tc || "").trim().match(/^(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})$/);
  if (!m) return null;
  const [, h, mi, s, ms] = m;
  return (+h) * 3600 + (+mi) * 60 + (+s) + (+ms.padEnd(3, "0")) / 1000;
}
function tcValido(tc: string): boolean {
  return tcASegundos(tc) !== null;
}
// CPS (caracteres por segundo): referencia de industria 17 = cómodo,
// 20 = techo (Netflix), más de eso es prácticamente ilegible.
function calcularCPS(texto: string, ini: string, fin: string): number | null {
  const a = tcASegundos(ini), b = tcASegundos(fin);
  if (a === null || b === null || b <= a) return null;
  const chars = stripHtml(texto || "").replace(/\n/g, "").length;
  return chars / (b - a);
}
function tonoCPS(cps: number | null): "ok" | "warn" | "bad" | "" {
  if (cps === null) return "";
  if (cps > 20) return "bad";
  if (cps > 17) return "warn";
  return "ok";
}
function lineasLargas(texto: string): boolean {
  const lineas = stripHtml(texto || "").split("\n").filter(Boolean);
  return lineas.length > 2 || lineas.some((l) => l.length > 42);
}
function traduccionesDe(f: Fila): Record<string, string>[] {
  return parseArr<Record<string, string>>(f.datos?.traducciones);
}
function traduccionPara(f: Fila, idioma: string): Record<string, string> | undefined {
  return traduccionesDe(f).find((t) => t.idioma === idioma);
}

export function TraduccionSubtituladoBoard({
  columnas, filas, editable, herramientaNombre, onCrear, onGuardar, onBorrar,
}: {
  columnas: Columna[]; filas: Fila[]; editable: boolean; herramientaNombre: string;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const [idioma, setIdioma] = useState<string>("");
  const [agregando, setAgregando] = useState(false);
  const [nuevoIdioma, setNuevoIdioma] = useState("");
  const [filtro, setFiltro] = useState<"todas" | "revisar" | "cps">("revisar");
  const [exportando, setExportando] = useState<"srt" | "pdf" | null>(null);

  const idiomasUsados = Array.from(new Set(filas.flatMap((f) => traduccionesDe(f).map((tr) => tr.idioma)).filter(Boolean))).sort();
  const idiomaActivo = idioma || idiomasUsados[0] || "";

  function set(f: Fila, k: string, v: string) {
    onGuardar(f.id, { ...f.datos, [k]: v }, f);
  }
  function setTraduccion(f: Fila, cambios: Record<string, string>) {
    const actuales = traduccionesDe(f);
    const idx = actuales.findIndex((tr) => tr.idioma === idiomaActivo);
    const next = idx >= 0
      ? actuales.map((tr, i) => (i === idx ? { ...tr, ...cambios } : tr))
      : [...actuales, { idioma: idiomaActivo, estado: "Traducción automática", ...cambios }];
    onGuardar(f.id, { ...f.datos, traducciones: JSON.stringify(next) }, f);
  }

  function agregarIdioma() {
    const nombre = nuevoIdioma.trim();
    if (!nombre) return;
    setIdioma(nombre);
    setNuevoIdioma("");
    setAgregando(false);
  }

  const conteos = { "Sin traducir": 0, "Traducción automática": 0, "Revisado por nativo": 0, "Aprobado": 0 } as Record<string, number>;
  for (const f of filas) {
    const tr = idiomaActivo ? traduccionPara(f, idiomaActivo) : undefined;
    conteos[tr?.estado || "Sin traducir"]++;
  }

  let visibles = filas;
  if (filtro === "revisar") {
    visibles = filas.filter((f) => {
      const tr = idiomaActivo ? traduccionPara(f, idiomaActivo) : undefined;
      return !tr || tr.estado === "Sin traducir" || tr.estado === "Traducción automática";
    });
  } else if (filtro === "cps") {
    visibles = filas.filter((f) => {
      const tr = idiomaActivo ? traduccionPara(f, idiomaActivo) : undefined;
      if (!tr?.texto) return false;
      const cps = calcularCPS(tr.texto, f.datos?.timecode_inicio ?? "", f.datos?.timecode_fin ?? "");
      return tonoCPS(cps) !== "ok" || lineasLargas(tr.texto);
    });
  }

  function descargar(nombreArchivo: string, contenido: string, mime: string) {
    const blob = new Blob(["﻿" + contenido], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = nombreArchivo;
    a.click();
    URL.revokeObjectURL(url);
  }

  function exportarSRT() {
    if (!idiomaActivo) return;
    setExportando("srt");
    try {
      let n = 0;
      const bloques: string[] = [];
      for (const f of filas) {
        const tr = traduccionPara(f, idiomaActivo);
        if (!tr?.texto) continue;
        const ini = f.datos?.timecode_inicio ?? "", fin = f.datos?.timecode_fin ?? "";
        if (!tcValido(ini) || !tcValido(fin)) continue;
        n++;
        bloques.push(`${n}\n${ini} --> ${fin}\n${stripHtml(tr.texto)}\n`);
      }
      const slug = `${idiomaActivo}`.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-");
      descargar(`${slug}.srt`, bloques.join("\n"), "text/srt;charset=utf-8;");
    } finally {
      setExportando(null);
    }
  }

  async function exportarPDF() {
    if (!idiomaActivo) return;
    setExportando("pdf");
    try {
      const { default: jsPDF } = await import("jspdf");
      const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
      const marginLeft = 25, dialogLeft = 55, dialogRight = 165, pageBottom = 280;
      let y = 20;
      doc.setFont("courier", "normal");
      function nuevaPagina() { doc.addPage(); y = 20; }
      function asegurarEspacio(lineas: number) { if (y + lineas * 5 > pageBottom) nuevaPagina(); }

      let escenaActual = "";
      for (const f of filas) {
        const tr = traduccionPara(f, idiomaActivo);
        if (!tr?.texto) continue;
        const escena = gVal(f, "escena") || "";
        if (escena && escena !== escenaActual) {
          escenaActual = escena;
          asegurarEspacio(3);
          doc.setFont("courier", "bold");
          doc.setFontSize(11);
          doc.text(`ESCENA ${escena}`.toUpperCase(), marginLeft, y);
          y += 8;
        }
        asegurarEspacio(2);
        doc.setFont("courier", "bold");
        doc.setFontSize(10);
        doc.text((gVal(f, "personaje") || "—").toUpperCase(), dialogLeft, y);
        y += 5;
        doc.setFont("courier", "normal");
        const lineasDialogo = doc.splitTextToSize(stripHtml(tr.texto), dialogRight - dialogLeft);
        asegurarEspacio(lineasDialogo.length);
        doc.text(lineasDialogo, dialogLeft, y);
        y += lineasDialogo.length * 5 + 5;
      }

      const slug = `${herramientaNombre}-${idiomaActivo}`.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-");
      doc.save(`${slug}.pdf`);
    } finally {
      setExportando(null);
    }
  }

  const sinTraducirOAuto = conteos["Sin traducir"] + conteos["Traducción automática"];
  const conCPSMalo = idiomaActivo ? filas.filter((f) => {
    const tr = traduccionPara(f, idiomaActivo);
    if (!tr?.texto) return false;
    return tonoCPS(calcularCPS(tr.texto, f.datos?.timecode_inicio ?? "", f.datos?.timecode_fin ?? "")) !== "ok" || lineasLargas(tr.texto);
  }).length : 0;

  if (filas.length === 0) {
    return (
      <div className="hp-tabla-empty"><span className="hex"></span><p>{t("emptyTitle")}</p>
        {editable && <button className="cp-btn cp-btn-acc" onClick={() => onCrear()}>{t("addFirstRow")}</button>}</div>
    );
  }

  return (
    <div className="trad">
      <div className="trad-langs">
        <span className="trad-lang muted">Original (ES)</span>
        {idiomasUsados.map((l) => (
          <button key={l} className={`trad-lang${l === idiomaActivo ? " on" : ""}`} onClick={() => setIdioma(l)}>{l}</button>
        ))}
        {agregando ? (
          <span className="trad-lang-add-in">
            <input autoFocus value={nuevoIdioma} placeholder="Nombre del idioma"
              list="trad-idiomas-sugeridos"
              onChange={(e) => setNuevoIdioma(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") agregarIdioma(); if (e.key === "Escape") setAgregando(false); }} />
            <button onClick={agregarIdioma}>Agregar</button>
          </span>
        ) : (
          editable && <button className="trad-lang add" onClick={() => setAgregando(true)}>+ Agregar idioma</button>
        )}
        <datalist id="trad-idiomas-sugeridos">
          {TRAD_IDIOMAS_SUGERIDOS.map((l) => <option key={l} value={l} />)}
        </datalist>
      </div>

      {!idiomaActivo ? (
        <div className="trad-vacio">Agregá un idioma para empezar a traducir.</div>
      ) : (
        <>
          <div className="trad-sumbar">
            <div className="trad-sum" data-tono="bad"><b>{conteos["Sin traducir"]}</b><span>Sin traducir</span></div>
            <div className="trad-sum" data-tono="warn"><b>{conteos["Traducción automática"]}</b><span>Traducción automática</span></div>
            <div className="trad-sum" data-tono="info"><b>{conteos["Revisado por nativo"]}</b><span>Revisado</span></div>
            <div className="trad-sum" data-tono="ok"><b>{conteos["Aprobado"]}</b><span>Aprobado</span></div>
            <div className="trad-filtros">
              <button className={`trad-fc${filtro === "revisar" ? " on" : ""}`} onClick={() => setFiltro("revisar")}>Por revisar</button>
              <button className={`trad-fc${filtro === "cps" ? " on" : ""}`} onClick={() => setFiltro("cps")}>Con CPS alto{conCPSMalo > 0 ? ` (${conCPSMalo})` : ""}</button>
              <button className={`trad-fc${filtro === "todas" ? " on" : ""}`} onClick={() => setFiltro("todas")}>Todas</button>
            </div>
          </div>

          {visibles.length === 0 ? (
            <div className="trad-vacio">Nada que mostrar con este filtro.</div>
          ) : visibles.map((f) => {
            const tr = traduccionPara(f, idiomaActivo);
            const cps = tr?.texto ? calcularCPS(tr.texto, f.datos?.timecode_inicio ?? "", f.datos?.timecode_fin ?? "") : null;
            const tono = tonoCPS(cps);
            const largas = tr?.texto ? lineasLargas(tr.texto) : false;
            const chars = tr?.texto ? stripHtml(tr.texto).split("\n").filter(Boolean).reduce((m, l) => Math.max(m, l.length), 0) : 0;
            return (
              <div className="trad-linea" key={f.id}>
                <div className="trad-l-top">
                  <input className="trad-l-esc" defaultValue={gVal(f, "escena")} placeholder="Esc." readOnly={!editable} onBlur={(e) => set(f, "escena", e.target.value)} />
                  <input className="trad-l-per" defaultValue={gVal(f, "personaje")} placeholder="Personaje" readOnly={!editable} onBlur={(e) => set(f, "personaje", e.target.value)} />
                  <input className="trad-l-tc" defaultValue={gVal(f, "timecode_inicio")} placeholder="00:00:00,000" readOnly={!editable} onBlur={(e) => set(f, "timecode_inicio", e.target.value)} />
                  <span className="trad-l-ar">→</span>
                  <input className="trad-l-tc" defaultValue={gVal(f, "timecode_fin")} placeholder="00:00:00,000" readOnly={!editable} onBlur={(e) => set(f, "timecode_fin", e.target.value)} />
                  <span className={`trad-l-est t-${TRAD_TONO[tr?.estado || "Sin traducir"]}`}>{tr?.estado || "Sin traducir"}</span>
                  {editable && <button className="hp-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>}
                </div>
                <div className="trad-cmp">
                  <div className="trad-orig">
                    <span className="trad-lbl">Original (ES)</span>
                    <textarea className="trad-otxt" rows={2} defaultValue={stripHtml(gVal(f, "texto_original"))}
                      readOnly={!editable} onBlur={(e) => set(f, "texto_original", e.target.value)} />
                  </div>
                  <div className="trad-tr">
                    <div className="trad-tr-top">
                      <span className="trad-lbl">{idiomaActivo} — reescribir acá</span>
                      {editable && (
                        <EstadoSeg valor={tr?.estado || "Traducción automática"} opciones={TRADUCCION_ESTADOS} chip color
                          editable onPick={(v) => setTraduccion(f, { estado: v })} />
                      )}
                    </div>
                    <textarea className="trad-ttxt" rows={2} defaultValue={stripHtml(tr?.texto ?? "")}
                      readOnly={!editable} placeholder="Escribí la traducción…"
                      onBlur={(e) => setTraduccion(f, { texto: e.target.value })} />
                    {tr?.texto && (
                      <div className="trad-cps-row">
                        <span className={`trad-cps t-${tono}`}>{cps !== null ? `${cps.toFixed(1)} CPS` : "—"}</span>
                        <div className="trad-cps-bar"><div className={`trad-cps-fill t-${tono}`} style={{ width: `${Math.min(100, ((cps ?? 0) / 26) * 100)}%` }} /></div>
                        <span className="trad-chars">{chars}/42 por línea{largas ? " — no entra" : ""}</span>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </>
      )}

      {editable && (
        <div className="hp-actions"><button className="cp-btn cp-btn-acc" onClick={() => onCrear()}>+ Agregar línea</button></div>
      )}

      {idiomaActivo && (
        <div className="trad-export">
          <div className="trad-export-lbl">Exportar {idiomaActivo}</div>
          <div className="trad-export-btns">
            <button className="cp-btn cp-btn-acc" disabled={exportando !== null} onClick={exportarSRT}>
              {exportando === "srt" ? "Generando…" : `Descargar ${idiomaActivo.toLowerCase()}.srt`}
            </button>
            <button className="cp-btn cp-btn-acc" disabled={exportando !== null} onClick={exportarPDF}>
              {exportando === "pdf" ? "Generando…" : `Descargar guion en PDF (${idiomaActivo})`}
            </button>
          </div>
          {(sinTraducirOAuto > 0 || conCPSMalo > 0) && (
            <div className="trad-export-warn">
              {sinTraducirOAuto > 0 && <span>{sinTraducirOAuto} línea{sinTraducirOAuto === 1 ? "" : "s"} sin traducir o sin revisión nativa. </span>}
              {conCPSMalo > 0 && <span>{conCPSMalo} línea{conCPSMalo === 1 ? "" : "s"} superan el CPS recomendado — se exportan igual.</span>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ===========================================================================
// TRATAMIENTO, SINOPSIS Y LOGLINE (Guion + Traductor, compartida)
// ---------------------------------------------------------------------------
// Mismo principio de comparar-y-reescribir que Traducción y subtitulado,
// pero sin timecode ni CPS: acá el contenido es de formato largo (venta,
// no subtitulado). A diferencia de esa herramienta, esta SÍ la comparten
// dos cargos (Guion + Traductor) a propósito — no hay nada que aislar,
// es material de venta, no el guion canónico.
// ===========================================================================
export function TratamientoTraducidoBoard({
  columnas, filas, editable, herramientaNombre, onCrear, onGuardar, onBorrar,
}: {
  columnas: Columna[]; filas: Fila[]; editable: boolean; herramientaNombre: string;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const colByKey = new Map(columnas.map((c) => [c.key, c]));
  const [idioma, setIdioma] = useState<string>("");
  const [agregando, setAgregando] = useState(false);
  const [nuevoIdioma, setNuevoIdioma] = useState("");
  const [filtro, setFiltro] = useState<"todas" | "revisar">("revisar");
  const [exportando, setExportando] = useState(false);

  const idiomasUsados = Array.from(new Set(filas.flatMap((f) => traduccionesDe(f).map((tr) => tr.idioma)).filter(Boolean))).sort();
  const idiomaActivo = idioma || idiomasUsados[0] || "";

  function set(f: Fila, k: string, v: string) {
    onGuardar(f.id, { ...f.datos, [k]: v }, f);
  }
  function setTraduccion(f: Fila, cambios: Record<string, string>) {
    const actuales = traduccionesDe(f);
    const idx = actuales.findIndex((tr) => tr.idioma === idiomaActivo);
    const next = idx >= 0
      ? actuales.map((tr, i) => (i === idx ? { ...tr, ...cambios } : tr))
      : [...actuales, { idioma: idiomaActivo, estado: "Traducción automática", ...cambios }];
    onGuardar(f.id, { ...f.datos, traducciones: JSON.stringify(next) }, f);
  }
  function agregarIdioma() {
    const nombre = nuevoIdioma.trim();
    if (!nombre) return;
    setIdioma(nombre);
    setNuevoIdioma("");
    setAgregando(false);
  }

  const conteos = { "Sin traducir": 0, "Traducción automática": 0, "Revisado por nativo": 0, "Aprobado": 0 } as Record<string, number>;
  for (const f of filas) {
    const tr = idiomaActivo ? traduccionPara(f, idiomaActivo) : undefined;
    conteos[tr?.estado || "Sin traducir"]++;
  }
  const visibles = filtro === "revisar"
    ? filas.filter((f) => {
        const tr = idiomaActivo ? traduccionPara(f, idiomaActivo) : undefined;
        return !tr || tr.estado === "Sin traducir" || tr.estado === "Traducción automática";
      })
    : filas;

  async function exportarPDF() {
    if (!idiomaActivo) return;
    setExportando(true);
    try {
      const { default: jsPDF } = await import("jspdf");
      const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
      const marginLeft = 25, marginRight = 185, pageBottom = 280;
      let y = 25;
      function nuevaPagina() { doc.addPage(); y = 25; }
      function asegurarEspacio(lineas: number) { if (y + lineas * 6 > pageBottom) nuevaPagina(); }

      doc.setFont("helvetica", "bold");
      doc.setFontSize(16);
      doc.text(herramientaNombre, marginLeft, y);
      y += 10;

      for (const f of filas) {
        const tr = traduccionPara(f, idiomaActivo);
        if (!tr?.texto) continue;
        asegurarEspacio(3);
        doc.setFont("helvetica", "bold");
        doc.setFontSize(12);
        doc.text((gVal(f, "tipo_documento") || "Documento").toUpperCase(), marginLeft, y);
        y += 7;
        doc.setFont("helvetica", "normal");
        doc.setFontSize(11);
        const lineas = doc.splitTextToSize(stripHtml(tr.texto), marginRight - marginLeft);
        asegurarEspacio(lineas.length);
        doc.text(lineas, marginLeft, y);
        y += lineas.length * 6 + 10;
      }

      const slug = `${herramientaNombre}-${idiomaActivo}`.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-");
      doc.save(`${slug}.pdf`);
    } finally {
      setExportando(false);
    }
  }

  if (filas.length === 0) {
    return (
      <div className="hp-tabla-empty"><span className="hex"></span><p>{t("emptyTitle")}</p>
        {editable && <button className="cp-btn cp-btn-acc" onClick={() => onCrear()}>{t("addFirstRow")}</button>}</div>
    );
  }

  return (
    <div className="trad">
      <div className="trad-langs">
        <span className="trad-lang muted">Original (ES)</span>
        {idiomasUsados.map((l) => (
          <button key={l} className={`trad-lang${l === idiomaActivo ? " on" : ""}`} onClick={() => setIdioma(l)}>{l}</button>
        ))}
        {agregando ? (
          <span className="trad-lang-add-in">
            <input autoFocus value={nuevoIdioma} placeholder="Nombre del idioma" list="trad-idiomas-sugeridos-2"
              onChange={(e) => setNuevoIdioma(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") agregarIdioma(); if (e.key === "Escape") setAgregando(false); }} />
            <button onClick={agregarIdioma}>Agregar</button>
          </span>
        ) : (
          editable && <button className="trad-lang add" onClick={() => setAgregando(true)}>+ Agregar idioma</button>
        )}
        <datalist id="trad-idiomas-sugeridos-2">
          {TRAD_IDIOMAS_SUGERIDOS.map((l) => <option key={l} value={l} />)}
        </datalist>
      </div>

      {!idiomaActivo ? (
        <div className="trad-vacio">Agregá un idioma para empezar a traducir.</div>
      ) : (
        <>
          <div className="trad-sumbar">
            <div className="trad-sum" data-tono="bad"><b>{conteos["Sin traducir"]}</b><span>Sin traducir</span></div>
            <div className="trad-sum" data-tono="warn"><b>{conteos["Traducción automática"]}</b><span>Traducción automática</span></div>
            <div className="trad-sum" data-tono="info"><b>{conteos["Revisado por nativo"]}</b><span>Revisado</span></div>
            <div className="trad-sum" data-tono="ok"><b>{conteos["Aprobado"]}</b><span>Aprobado</span></div>
            <div className="trad-filtros">
              <button className={`trad-fc${filtro === "revisar" ? " on" : ""}`} onClick={() => setFiltro("revisar")}>Por revisar</button>
              <button className={`trad-fc${filtro === "todas" ? " on" : ""}`} onClick={() => setFiltro("todas")}>Todas</button>
            </div>
          </div>

          {visibles.length === 0 ? (
            <div className="trad-vacio">Nada que mostrar con este filtro.</div>
          ) : visibles.map((f) => {
            const tr = traduccionPara(f, idiomaActivo);
            return (
              <div className="trad-linea" key={f.id}>
                <div className="trad-l-top">
                  <EstadoSeg valor={gVal(f, "tipo_documento") || "Otro"} opciones={colByKey.get("tipo_documento")?.opciones ?? []}
                    onPick={(v) => set(f, "tipo_documento", v)} editable={editable} chip />
                  <input className="trad-l-per" defaultValue={gVal(f, "version")} placeholder="Versión" readOnly={!editable} onBlur={(e) => set(f, "version", e.target.value)} />
                  <input type="date" className="trad-l-tc" defaultValue={gVal(f, "fecha")} readOnly={!editable} onBlur={(e) => set(f, "fecha", e.target.value)} />
                  <span className={`trad-l-est t-${TRAD_TONO[tr?.estado || "Sin traducir"]}`}>{tr?.estado || "Sin traducir"}</span>
                  {editable && <button className="hp-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>}
                </div>
                <div className="trad-cmp">
                  <div className="trad-orig">
                    <span className="trad-lbl">Original (ES)</span>
                    <textarea className="trad-otxt" rows={6} defaultValue={stripHtml(gVal(f, "texto_original"))}
                      readOnly={!editable} onBlur={(e) => set(f, "texto_original", e.target.value)} />
                  </div>
                  <div className="trad-tr">
                    <div className="trad-tr-top">
                      <span className="trad-lbl">{idiomaActivo} — reescribir acá</span>
                      {editable && (
                        <EstadoSeg valor={tr?.estado || "Traducción automática"} opciones={TRADUCCION_ESTADOS} chip color
                          editable onPick={(v) => setTraduccion(f, { estado: v })} />
                      )}
                    </div>
                    <textarea className="trad-ttxt" rows={6} defaultValue={stripHtml(tr?.texto ?? "")}
                      readOnly={!editable} placeholder="Escribí la traducción…"
                      onBlur={(e) => setTraduccion(f, { texto: e.target.value })} />
                  </div>
                </div>
              </div>
            );
          })}
        </>
      )}

      {editable && (
        <div className="hp-actions"><button className="cp-btn cp-btn-acc" onClick={() => onCrear()}>+ Agregar documento</button></div>
      )}

      {idiomaActivo && (
        <div className="trad-export">
          <div className="trad-export-lbl">Exportar {idiomaActivo}</div>
          <div className="trad-export-btns">
            <button className="cp-btn cp-btn-acc" disabled={exportando} onClick={exportarPDF}>
              {exportando ? "Generando…" : `Descargar documento en PDF (${idiomaActivo})`}
            </button>
          </div>
          {conteos["Sin traducir"] + conteos["Traducción automática"] > 0 && (
            <div className="trad-export-warn">
              {conteos["Sin traducir"] + conteos["Traducción automática"]} documento{conteos["Sin traducir"] + conteos["Traducción automática"] === 1 ? "" : "s"} sin traducir o sin revisión nativa — se exportan igual.
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ===========================================================================
// PLAN DE REESCRITURA (Guion) — bandeja de notas + pases
// ---------------------------------------------------------------------------
// Compite con un archivo de texto, no con otro software: si anotar una idea
// tarda más que escribirla en un txt, la herramienta muere. Por eso lo
// primero es un campo de captura de una línea y todo lo demás es opcional,
// salvo el motivo al descartar — el único dato que hoy se pierde siempre.
// Dos tipos de fila en una sola tabla (mismo patrón que Pagos y nóminas).
// ===========================================================================
const PR_ORIGEN_COLOR: Record<string, string> = {
  "Propia": "var(--amber)", "Script doctor": "var(--cyan)", "Coguionista": "var(--lime)",
  "Dirección": "var(--violet)", "Producción": "var(--rose)", "Otro": "var(--muted)",
};
// Escenas afectadas: texto libre "12, 14" → lista, para contar carga real.
function prEscenas(v: string): string[] {
  return (v || "").split(/[,;]/).map((s) => s.trim()).filter(Boolean);
}
export function PlanReescrituraBoard({
  columnas, filas, editable, onCrear, onGuardar, onBorrar,
}: {
  columnas: Columna[]; filas: Fila[]; editable: boolean;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const [captura, setCaptura] = useState("");
  const [descartando, setDescartando] = useState<string | null>(null);
  const [motivo, setMotivo] = useState("");
  const set = (f: Fila, k: string, v: string) => onGuardar(f.id, { ...f.datos, [k]: v }, f);
  const colByKey = new Map(columnas.map((c) => [c.key, c]));

  const pases = filas.filter((f) => gVal(f, "tipo_registro") === "Pase");
  const notas = filas.filter((f) => gVal(f, "tipo_registro") === "Nota");
  const bandeja = notas.filter((f) => (gVal(f, "estado_nota") || "Sin triar") === "Sin triar");
  const pospuestas = notas.filter((f) => gVal(f, "estado_nota") === "Pospuesta");
  // Las descartadas NO se ocultan: el motivo es el dato de más valor de la
  // herramienta y esconderlo la vaciaría de sentido. Se agrupan al final.
  const descartadas = notas.filter((f) => gVal(f, "estado_nota") === "Descartada");

  function notasDePase(nombre: string) {
    return notas.filter((f) => gVal(f, "pase") === nombre && ["En el pase", "Hecha"].includes(gVal(f, "estado_nota")));
  }
  // Carga de trabajo: escenas únicas que quedan por tocar en el pase.
  function cargaPase(nombre: string) {
    const items = notasDePase(nombre);
    const todas = new Set<string>(), pendientes = new Set<string>();
    for (const f of items) {
      const es = prEscenas(gVal(f, "escenas"));
      es.forEach((e) => todas.add(e));
      if (gVal(f, "estado_nota") !== "Hecha") es.forEach((e) => pendientes.add(e));
    }
    return { total: todas.size, pend: pendientes.size, items };
  }
  // Conflicto: dos notas vivas de origen distinto sobre la misma escena.
  // Heurística honesta — no interpreta el contenido, solo avisa.
  const conflictos = (() => {
    const vivas = notas.filter((f) => ["Sin triar", "En el pase"].includes(gVal(f, "estado_nota") || "Sin triar"));
    const porEscena = new Map<string, Fila[]>();
    for (const f of vivas) for (const e of prEscenas(gVal(f, "escenas"))) {
      porEscena.set(e, [...(porEscena.get(e) ?? []), f]);
    }
    const out: { escena: string; filas: Fila[] }[] = [];
    for (const [escena, fs] of porEscena) {
      if (fs.length < 2) continue;
      if (new Set(fs.map((f) => gVal(f, "origen"))).size < 2) continue;
      // El descarte es POR ESCENA, no por nota: una nota que toca 14 y 16
      // puede tener conflicto real en una y no en la otra.
      if (fs.some((f) => prEscenas(gVal(f, "_sin_conflicto")).includes(escena))) continue;
      out.push({ escena, filas: fs });
    }
    return out;
  })();

  function anotar() {
    const txt = captura.trim();
    if (!txt) return;
    onCrear({ tipo_registro: "Nota", texto: txt, origen: "Propia", estado_nota: "Sin triar" });
    setCaptura("");
  }
  function triar(f: Fila, estado: string, extra?: Record<string, string>) {
    onGuardar(f.id, { ...f.datos, estado_nota: estado, ...(extra ?? {}) }, f);
  }
  function confirmarDescarte(f: Fila) {
    if (!motivo.trim()) return;
    triar(f, "Descartada", { motivo_descarte: motivo.trim() });
    setDescartando(null); setMotivo("");
  }

  return (
    <div className="pr">
      {editable && (
        <>
          <div className="pr-cap">
            <input
              className="pr-cap-in"
              value={captura}
              placeholder="Escribí lo que se te ocurra y entra…"
              onChange={(e) => setCaptura(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") anotar(); }}
            />
            <button className="pr-cap-btn" onClick={anotar}>Anotar</button>
          </div>
          <p className="pr-cap-hint">Entra a la bandeja con origen &quot;Propia&quot;. El pase, la escena y lo demás se completa después, o nunca.</p>
        </>
      )}

      {conflictos.map((c) => (
        <div className="pr-conf" key={c.escena}>
          <div className="pr-conf-t">Posible conflicto en la escena {c.escena}</div>
          <div className="pr-conf-w">Dos notas abiertas de origen distinto tocan la misma escena. La app no interpreta el contenido, avisa para que lo revises.</div>
          {c.filas.map((f) => (
            <div className="pr-conf-r" key={f.id}>
              <b>{gVal(f, "origen") || "Sin origen"}</b>
              <span>{stripHtml(gVal(f, "texto"))}</span>
            </div>
          ))}
          {editable && (
            <div className="pr-conf-a">
              <button className="cp-btn" onClick={() => c.filas.forEach((f) => {
                const ya = prEscenas(gVal(f, "_sin_conflicto"));
                if (!ya.includes(c.escena)) set(f, "_sin_conflicto", [...ya, c.escena].join(", "));
              })}>No es conflicto en la escena {c.escena}</button>
            </div>
          )}
        </div>
      ))}

      <div className="pr-lbl">Bandeja de entrada <u>notas sin triar</u></div>
      {bandeja.length === 0 && <div className="pr-vacio">Nada sin triar.</div>}
      {bandeja.map((f) => (
        <div className={`pr-card${descartando === f.id ? " descartando" : ""}`} key={f.id}>
          <div className="pr-c1">
            <span className="pr-org" style={{ ["--o" as string]: PR_ORIGEN_COLOR[gVal(f, "origen")] ?? "var(--muted)" }}>
              {gVal(f, "origen") || "Sin origen"}
            </span>
            <input className="pr-esc-in" defaultValue={gVal(f, "escenas")} placeholder="Escenas (12, 14)"
              readOnly={!editable} onBlur={(e) => set(f, "escenas", e.target.value)} />
            {editable && <button className="hp-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>}
          </div>
          <textarea className="pr-txt" defaultValue={stripHtml(gVal(f, "texto"))} rows={2}
            readOnly={!editable} placeholder="Qué hay que cambiar…" onBlur={(e) => set(f, "texto", e.target.value)} />
          {descartando === f.id ? (
            <div className="pr-dsc">
              <div className="pr-dsc-t">Por qué se descarta</div>
              <textarea className="pr-dsc-in" rows={2} value={motivo} autoFocus
                placeholder="Dentro de un año no vas a acordarte. Escribilo ahora."
                onChange={(e) => setMotivo(e.target.value)} />
              <div className="pr-dsc-f">
                <button className="cp-btn cp-btn-acc" disabled={!motivo.trim()} onClick={() => confirmarDescarte(f)}>Confirmar descarte</button>
                <button className="cp-btn" onClick={() => { setDescartando(null); setMotivo(""); }}>Cancelar</button>
                <span className="pr-dsc-w">Único campo obligatorio: sin motivo, la decisión se pierde.</span>
              </div>
            </div>
          ) : editable && (
            <div className="pr-acc">
              <CpSelect value={gVal(f, "pase")} options={pases.map((p) => gVal(p, "nombre")).filter(Boolean)}
                placeholder="Elegí un pase" onChange={(v) => set(f, "pase", v)} />
              <button className="cp-btn cp-btn-acc" disabled={!gVal(f, "pase")}
                onClick={() => triar(f, "En el pase")}>Aplicar</button>
              <button className="cp-btn" onClick={() => triar(f, "Pospuesta")}>Posponer</button>
              <button className="cp-btn" onClick={() => { setDescartando(f.id); setMotivo(""); }}>Descartar</button>
            </div>
          )}
        </div>
      ))}

      <div className="pr-lbl">Pases</div>
      {pases.length === 0 && <div className="pr-vacio">Todavía no hay pases. Creá uno para agrupar el trabajo.</div>}
      {pases.map((p) => {
        const nombre = gVal(p, "nombre");
        const { total, pend, items } = cargaPase(nombre);
        const enCurso = gVal(p, "estado_pase") === "En curso";
        const sinResolver = items.filter((f) => gVal(f, "estado_nota") !== "Hecha").length;
        return (
          <div className={`pr-pase${enCurso ? " on" : ""}`} key={p.id}>
            <div className="pr-ph">
              <input className="pr-pn" defaultValue={nombre} placeholder="Nombre del pase"
                readOnly={!editable} onBlur={(e) => set(p, "nombre", e.target.value)} />
              <EstadoSeg valor={gVal(p, "estado_pase") || "Planificado"} opciones={colByKey.get("estado_pase")?.opciones ?? []}
                onPick={(v) => set(p, "estado_pase", v)} editable={editable} chip color />
              <span className="pr-pm">{items.length} item{items.length === 1 ? "" : "s"}</span>
              {editable && <button className="hp-del" onClick={() => onBorrar(p.id)} title={t("delete")}>✕</button>}
            </div>
            <textarea className="pr-pobj" defaultValue={stripHtml(gVal(p, "objetivo"))} rows={1}
              readOnly={!editable} placeholder="Objetivo del pase…" onBlur={(e) => set(p, "objetivo", e.target.value)} />
            <div className="pr-pv">
              <input className="pr-pv-in" defaultValue={gVal(p, "version_origen")} placeholder="v4.0"
                readOnly={!editable} onBlur={(e) => set(p, "version_origen", e.target.value)} />
              <span className="pr-pv-ar">→</span>
              <input className="pr-pv-in" defaultValue={gVal(p, "version_destino")} placeholder="v5.0"
                readOnly={!editable} onBlur={(e) => set(p, "version_destino", e.target.value)} />
              <input type="date" className="pr-pv-fe" defaultValue={gVal(p, "fecha_entrega")}
                readOnly={!editable} onBlur={(e) => set(p, "fecha_entrega", e.target.value)} />
            </div>
            {total > 0 && (
              <div className="pr-load">
                <span className="pr-load-n">{pend}</span>
                <span className="pr-load-l">escena{pend === 1 ? "" : "s"} por tocar<br />de {total} afectada{total === 1 ? "" : "s"}</span>
                <span className="pr-load-b">
                  {Array.from({ length: total }).map((_, i) => (
                    <i key={i} className={i < total - pend ? "on" : ""} />
                  ))}
                </span>
              </div>
            )}
            {items.map((f) => {
              const hecha = gVal(f, "estado_nota") === "Hecha";
              const enConf = conflictos.some((c) => c.filas.some((x) => x.id === f.id));
              const tono = hecha ? "ok" : enConf ? "warn" : "bad";
              return (
                <div className={`pr-it${hecha ? " done" : ""}`} key={f.id} data-tono={tono}>
                  <div className="pr-it-st" />
                  <div className="pr-it-in">
                    <div className="pr-it-r1">
                      <button className="pr-cb" disabled={!editable} aria-label="Marcar como hecha"
                        onClick={() => triar(f, hecha ? "En el pase" : "Hecha")} />
                      <span className="pr-it-txt">{stripHtml(gVal(f, "texto"))}</span>
                      {editable && <button className="hp-del" onClick={() => triar(f, "Sin triar", { pase: "" })} title="Devolver a la bandeja">↩</button>}
                    </div>
                    <div className="pr-it-r2">
                      <span className="pr-mini">Origen</span>
                      <span className="pr-ch">{gVal(f, "origen") || "—"}</span>
                      {prEscenas(gVal(f, "escenas")).length > 0 && <span className="pr-mini">Escenas</span>}
                      {prEscenas(gVal(f, "escenas")).map((e, i) => <span className="pr-ch" key={i}>{e}</span>)}
                      {enConf && <span className="pr-ch conf">En conflicto</span>}
                    </div>
                  </div>
                </div>
              );
            })}
            <div className="pr-leg">
              <span><i data-tono="ok" />Resuelto</span>
              <span><i data-tono="bad" />Pendiente</span>
              <span><i data-tono="warn" />Con conflicto abierto</span>
            </div>
            {editable && (
              <div className="pr-pfoot">
                <button className="cp-btn cp-btn-acc" disabled={sinResolver > 0 || gVal(p, "estado_pase") === "Cerrado"}
                  onClick={() => set(p, "estado_pase", "Cerrado")}>
                  Cerrar pase
                </button>
                <span className="pr-pfoot-w">
                  {gVal(p, "estado_pase") === "Cerrado"
                    ? `Pase cerrado. Cargá ${gVal(p, "version_destino") || "la versión nueva"} en Historial de versiones.`
                    : sinResolver > 0
                      ? `Quedan ${sinResolver} item${sinResolver === 1 ? "" : "s"} sin resolver`
                      : "Todo resuelto, se puede cerrar"}
                </span>
              </div>
            )}
          </div>
        );
      })}

      {pospuestas.length > 0 && (
        <>
          <div className="pr-lbl">Pospuestas <u>vuelven a la bandeja cuando las reactivás</u></div>
          {pospuestas.map((f) => (
            <div className="pr-posp" key={f.id}>
              <span className="pr-org" style={{ ["--o" as string]: PR_ORIGEN_COLOR[gVal(f, "origen")] ?? "var(--muted)" }}>
                {gVal(f, "origen") || "Sin origen"}
              </span>
              <span className="pr-posp-t">{stripHtml(gVal(f, "texto"))}</span>
              {editable && <>
                <button className="cp-btn" onClick={() => triar(f, "Sin triar")}>Reactivar</button>
                <button className="cp-btn" onClick={() => { setDescartando(f.id); setMotivo(""); }}>Descartar</button>
              </>}
            </div>
          ))}
        </>
      )}

      {descartadas.length > 0 && (
        <>
          <div className="pr-lbl">Descartadas <u>se guardan con el motivo, para no volver a discutirlas</u></div>
          {descartadas.map((f) => (
            <div className="pr-desc" key={f.id}>
              <div className="pr-desc-h">
                <span className="pr-org" style={{ ["--o" as string]: PR_ORIGEN_COLOR[gVal(f, "origen")] ?? "var(--muted)" }}>
                  {gVal(f, "origen") || "Sin origen"}
                </span>
                <span className="pr-desc-t">{stripHtml(gVal(f, "texto"))}</span>
                {editable && <button className="cp-btn" onClick={() => triar(f, "Sin triar", { motivo_descarte: "" })}>Reabrir</button>}
              </div>
              {gVal(f, "motivo_descarte") && (
                <div className="pr-desc-m"><b>Por qué se descartó</b>{stripHtml(gVal(f, "motivo_descarte"))}</div>
              )}
            </div>
          ))}
        </>
      )}

      {editable && (
        <div className="hp-actions">
          <button className="cp-btn cp-btn-acc" onClick={() => onCrear({ tipo_registro: "Pase", estado_pase: "Planificado" })}>+ Agregar pase</button>
        </div>
      )}
    </div>
  );
}

// ---- Historial de versiones: secuencia de colores de revisión + drafts ----
// En la industria del guion cada tanda de revisiones se imprime en el color
// siguiente de una secuencia fija (WGA) y solo se reparten las páginas que
// cambiaron, marcadas con asterisco. La herramienta refleja eso: la tira de
// arriba muestra la secuencia completa (entregadas en color pleno, pendientes
// atenuadas) con la versión que usó cada color, y el color siguiente se
// sugiere solo al agregar una revisión.
// Colores de PAPEL reales, no de la paleta de la app: son el dato, no la marca.
const REV_HEX: Record<string, string> = {
  "Blanco": "#EDEAE3", "Azul": "#5B8DD9", "Rosa": "#E8749B", "Amarillo": "#E8C34A",
  "Verde": "#7CC47F", "Dorado": "#D9A441", "Beige": "#D9C9A8", "Salmón": "#E89478",
  "Cereza": "#C1485E", "Bronceado": "#C4A582",
};
const EJ_HISTORIAL: Ejemplo[] = [
  { version: "v4.0", color_revision: "Amarillo", fecha: "2026-07-20", autor: "Marta Ruiz", cambios: "Reescritura del tercer acto: nuevo clímax en la torre. Se elimina la subtrama del hermano y se reordena la salida de Elsa.", paginas: "12, 13, 14, 15, 22", estado: "Aprobado" },
  { version: "v3.0", color_revision: "Rosa", fecha: "2026-06-08", autor: "Marta Ruiz", cambios: "Pulido de diálogos de Elsa. Ajuste de tono en secuencias 4 y 5 tras las notas de dirección.", paginas: "4, 5, 30", estado: "En revisión" },
  { version: "v2.0", color_revision: "Azul", fecha: "2026-05-02", autor: "Marta Ruiz", cambios: "Primera tanda de revisiones tras la lectura con producción. Se recorta el arranque en dos páginas.", paginas: "8, 9, 17", estado: "Aprobado" },
  { version: "v1.0", color_revision: "Blanco", fecha: "2026-03-15", autor: "Marta Ruiz", cambios: "Primer borrador completo a partir de la escaleta aprobada.", estado: "Aprobado" },
];
// Páginas revisadas: se guardan como texto libre ("12, 13, 22") y se
// muestran como chips. Tolera rangos y separadores sueltos del usuario.
function revPaginas(v: string): string[] {
  return v.split(/[,;]/).map((p) => p.trim()).filter(Boolean);
}
export function HistorialVersiones({ columnas, filas, editable, onCrear, onGuardar, onBorrar }: {
  columnas: Columna[]; filas: Fila[]; editable: boolean;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const set = (f: Fila, k: string, v: string) => onGuardar(f.id, { ...f.datos, [k]: v }, f);
  const colEstado = columnas.find((c) => c.key === "estado");
  const colColor = columnas.find((c) => c.key === "color_revision");
  const secuencia = colColor?.opciones ?? REVISION_COLORES;
  const hayFilas = filas.length > 0;
  const base = hayFilas ? filas : ghostFilas(EJ_HISTORIAL);
  // Más nueva arriba: es un historial de versiones, no una lectura cronológica.
  const sorted = [...base].sort((a, b) => (gVal(b, "fecha") || "").localeCompare(gVal(a, "fecha") || ""));

  // Qué versión usó cada color. La "actual" es la del color más avanzado de
  // la secuencia que ya se entregó, no la fila más reciente por fecha: si
  // alguien carga una versión con fecha vieja no se rompe el indicador.
  const versionPorColor = new Map<string, string>();
  for (const f of [...base].sort((a, b) => (gVal(a, "fecha") || "").localeCompare(gVal(b, "fecha") || ""))) {
    const c = gVal(f, "color_revision");
    if (c) versionPorColor.set(c, gVal(f, "version") || "—");
  }
  const usados = secuencia.filter((c) => versionPorColor.has(c));
  const colorActual = usados.length > 0 ? usados[usados.length - 1] : "";
  const idxActual = secuencia.indexOf(colorActual);
  const colorSiguiente = idxActual >= 0 && idxActual < secuencia.length - 1 ? secuencia[idxActual + 1] : "";
  const restantes = idxActual >= 0 ? secuencia.length - 1 - idxActual : secuencia.length;
  const nRevisiones = Math.max(0, usados.length - 1);

  return (
    <div className="ghist-wrap">
      {!hayFilas && editable && <AdoptarEjemplos ejemplos={EJ_HISTORIAL} onCrear={onCrear} />}

      <div className="ghist-seq">
        <div className="ghist-seq-hd">
          <span><i className="ghist-key" /> {t("revDelivered")}</span>
          <span><i className="ghist-key pend" /> {t("revPending")}</span>
        </div>
        <div className="ghist-seq-row">
          {secuencia.map((c) => {
            const usado = versionPorColor.has(c);
            const esActual = c === colorActual;
            const esSiguiente = c === colorSiguiente;
            return (
              <div
                key={c}
                className={`ghist-s${usado ? "" : " pend"}${esActual ? " here" : ""}`}
                style={{ ["--rev" as string]: REV_HEX[c] ?? "var(--muted)" }}
                title={usado ? `${c} · ${versionPorColor.get(c)}` : c}
              >
                <div className="ghist-s-sw" />
                <div className="ghist-s-ln" />
                <div className="ghist-s-lb">{c}</div>
                <div className="ghist-s-vr">{usado ? versionPorColor.get(c) : esSiguiente ? "·" : ""}</div>
              </div>
            );
          })}
        </div>
        {colorActual && (
          <div className="ghist-seq-ft">
            {t.rich("revProgress", {
              n: nRevisiones,
              restantes,
              b: (chunks) => <b>{chunks}</b>,
            })}
          </div>
        )}
      </div>

      {hayFilas && editable && (
        <button className="ghist-add" style={{ ["--rev" as string]: REV_HEX[colorSiguiente] ?? "var(--muted)" }}
          onClick={() => onCrear(colorSiguiente ? { color_revision: colorSiguiente } : {})}>
          <span className="ghist-add-sw" /> {t("addVersion")}
          {colorSiguiente && <span className="ghist-add-hint">{t("revNext", { color: colorSiguiente })}</span>}
        </button>
      )}

      <div className="ghist-line">
        {sorted.map((f) => {
          const gh = esGhost(f); const ed = editable && !gh;
          const color = gVal(f, "color_revision");
          const hex = REV_HEX[color] ?? "var(--line)";
          const esActual = !!color && color === colorActual;
          const pags = revPaginas(gVal(f, "paginas"));
          return (
            <div key={f.id} className={`ghist-node${gh ? " cp-ghost" : ""}${esActual ? " here" : ""}`}
              style={{ ["--rev" as string]: hex }}>
              {gh && <span className="cp-ej-chip">{t("ejChip")}</span>}
              <div className="ghist-edge" />
              <div className="ghist-card">
                <div className="ghist-head">
                  {ed
                    ? <input className="ghist-ver" defaultValue={gVal(f, "version")} placeholder="v1.0" onBlur={(e) => set(f, "version", e.target.value)} />
                    : <span className="ghist-ver">{gVal(f, "version") || "v—"}</span>}
                  {colColor && (
                    ed
                      ? <select className="ghist-color-sel" defaultValue={color} onChange={(e) => set(f, "color_revision", e.target.value)}>
                          <option value="">{colColor.label}</option>
                          {secuencia.map((c) => <option key={c} value={c}>{c}</option>)}
                        </select>
                      : color ? <span className="ghist-cname"><i /> {color}</span> : null
                  )}
                  {esActual && <span className="ghist-current">{t("versionCurrent")}</span>}
                  <div className="ghist-meta">
                    {ed
                      ? <input type="date" className="ghist-fecha" defaultValue={gVal(f, "fecha")} onBlur={(e) => set(f, "fecha", e.target.value)} />
                      : <span className="ghist-fecha">{gVal(f, "fecha")}</span>}
                    {ed
                      ? <input className="ghist-autor" defaultValue={gVal(f, "autor")} placeholder={gLbl(columnas, "autor")} onBlur={(e) => set(f, "autor", e.target.value)} />
                      : gVal(f, "autor") ? <span className="ghist-autor">{gVal(f, "autor")}</span> : null}
                  </div>
                  {ed && <button className="hp-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>}
                </div>
                {ed
                  ? <textarea className="ghist-cambios" defaultValue={stripHtml(gVal(f, "cambios"))} placeholder={t("phHistorialCambios")} rows={2} onBlur={(e) => set(f, "cambios", e.target.value)} />
                  : <div className="ghist-cambios">{stripHtml(gVal(f, "cambios"))}</div>}
                <div className="ghist-pgs">
                  <span className="ghist-pgs-lb">{gLbl(columnas, "paginas")}</span>
                  {ed
                    ? <input className="ghist-pgs-in" defaultValue={gVal(f, "paginas")} placeholder={t("phPaginas")} onBlur={(e) => set(f, "paginas", e.target.value)} />
                    : pags.length > 0
                      ? pags.map((p, i) => <span className="ghist-pg" key={i}>{p}*</span>)
                      : <span className="ghist-pgs-none">{t("revNoPages")}</span>}
                </div>
                {colEstado && (
                  <div className="ghist-foot">
                    <EstadoSeg valor={gVal(f, "estado")} opciones={colEstado.opciones ?? []} onPick={(v) => set(f, "estado", v)} editable={ed} color />
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ---- Desglose de escenas ----
const EJ_DESGLOSE_G: Ejemplo[] = [
  { escena: "1", loc: "INT. Faro — Linterna / Noche", personajes: "Marea, Elsa", atrezzo: "Cuaderno de bitácora, farol de aceite, mecanismo de la linterna.", notas: "Luz práctica motivada por el farol. Ojo raccord del cuaderno abierto." },
  { escena: "2", loc: "EXT. Puerto / Amanecer", personajes: "Marea, Pescadores (figuración)", atrezzo: "Redes, cajas de pescado, bicicleta de Marea.", notas: "Se rueda a hora dorada. Marea llega en bici desde el faro." },
  { escena: "3", loc: "INT. Casa de Elsa — Cocina / Día", personajes: "Marea, Elsa", atrezzo: "Carta sin remite, servicio de té, fotos antiguas en la pared.", notas: "La carta debe quedar legible en primer plano." },
];
// El desglose ya no se carga a mano: se genera solo (IA) cuando se confirma
// o se modifica una escena en Guion (ver GuionPanel.tsx → persistEscena).
// Acá solo se muestra, se corrige texto que la IA se equivocó, y se puede
// volver a generar por si algún campo se borró sin querer.
function camposExtraDe(f: Fila): Record<string, string>[] {
  return parseArr<Record<string, string>>(f.datos?.campos_extra);
}
function DesgloseEscenasBoard({ filas, editable, onGuardar }: {
  columnas: Columna[]; filas: Fila[]; editable: boolean;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const [abierta, setAbierta] = useState<string | null>(null);
  const [regenerando, setRegenerando] = useState<string | null>(null);
  const sorted = [...filas].sort((a, b) => gNum(gVal(a, "escena")) - gNum(gVal(b, "escena")));
  const fila = sorted.find((f) => f.id === abierta) ?? null;

  function set(f: Fila, k: string, v: string) {
    onGuardar(f.id, { ...f.datos, [k]: v }, f);
  }

  async function regenerar(f: Fila) {
    const escenaId = gVal(f, "escena_id");
    if (!escenaId) return;
    setRegenerando(f.id);
    try {
      const res = await fetch("/api/guion/desglose/generar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ escenaId }),
      });
      const json = await res.json();
      if (res.ok && json.datos) {
        onGuardar(f.id, { ...f.datos, ...json.datos }, f);
      }
    } finally {
      setRegenerando(null);
    }
  }

  return (
    <div className="gdes-wrap">
      {sorted.length === 0 && (
        <div className="gdes-empty">{t("desgloseEmpty")}</div>
      )}
      <div className="gdes-grid">
        {sorted.map((f) => {
          const pers = gChips(gVal(f, "personajes"));
          const extra = camposExtraDe(f);
          return (
            <button type="button" key={f.id} className="gdes-card" onClick={() => setAbierta(f.id)}>
              <div className="gdes-head">
                <span className="gdes-hex" />
                <span className="gdes-esc">{t("sceneShort")} {gVal(f, "escena") || "•"}</span>
                <span className="gdes-tag">{[gVal(f, "escena_int_ext"), gVal(f, "escena_dia_noche")].filter(Boolean).join(" · ")}</span>
              </div>
              {gVal(f, "resumen") && <p className="gdes-resumen">{stripHtml(gVal(f, "resumen"))}</p>}
              <div className="gdes-meta">
                {gVal(f, "loc") && <span>{gVal(f, "loc")}</span>}
                {(gVal(f, "tiempo_estimado") || gVal(f, "planos_estimados")) && (
                  <span>{[gVal(f, "tiempo_estimado"), gVal(f, "planos_estimados") && `${gVal(f, "planos_estimados")} ${t("shots")}`].filter(Boolean).join(" · ")}</span>
                )}
                {pers.length > 0 && <span>{pers.join(", ")}</span>}
                {extra.length > 0 && <span>{t("customFieldsCount", { n: extra.length })}</span>}
              </div>
            </button>
          );
        })}
      </div>

      {fila && (
        <div className="gdes-overlay" onClick={() => setAbierta(null)}>
          <div className="gdes-detail" onClick={(e) => e.stopPropagation()}>
            <div className="gdes-detail-head">
              <div>
                <p className="gdes-detail-sub">{t("sceneShort")} {gVal(fila, "escena")} · {[gVal(fila, "escena_int_ext"), gVal(fila, "escena_dia_noche")].filter(Boolean).join(" · ")}</p>
                <h3><span className="hex" />{gVal(fila, "loc") || t("noScene")}</h3>
              </div>
              <button type="button" className="gdes-close" onClick={() => setAbierta(null)} aria-label={t("close")}>✕</button>
            </div>

            <div className="gdes-detail-stats">
              <label className="gdes-field">
                <span>{t("colLoc")}</span>
                <input defaultValue={gVal(fila, "loc")} readOnly={!editable} onBlur={(e) => set(fila, "loc", e.target.value)} />
              </label>
              <label className="gdes-field">
                <span>{t("colTiempoEstimado")}</span>
                <input defaultValue={gVal(fila, "tiempo_estimado")} readOnly={!editable} onBlur={(e) => set(fila, "tiempo_estimado", e.target.value)} />
              </label>
              <label className="gdes-field">
                <span>{t("colPlanosEstimados")}</span>
                <input defaultValue={gVal(fila, "planos_estimados")} readOnly={!editable} onBlur={(e) => set(fila, "planos_estimados", e.target.value)} />
              </label>
            </div>

            <label className="gdes-field">
              <span>{t("colResumen")}</span>
              <textarea rows={2} defaultValue={stripHtml(gVal(fila, "resumen"))} readOnly={!editable} onBlur={(e) => set(fila, "resumen", e.target.value)} />
            </label>

            {gChips(gVal(fila, "personajes")).length > 0 && (
              <div className="gdes-field">
                <span>{t("colPersonajes")}</span>
                <div className="gdes-pers">{gChips(gVal(fila, "personajes")).map((p, i) => <span key={i} className="gdes-chip">{p}</span>)}</div>
              </div>
            )}

            <label className="gdes-field">
              <span>{t("colAtrezzo")}</span>
              <textarea rows={2} defaultValue={stripHtml(gVal(fila, "atrezzo"))} readOnly={!editable} onBlur={(e) => set(fila, "atrezzo", e.target.value)} />
            </label>

            {editable && (
              <div className="gdes-extra">
                <span className="gdes-extra-lbl">{t("customFields")}</span>
                {camposExtraDe(fila).map((c, idx) => (
                  <div className="gdes-extra-row" key={idx}>
                    <input
                      defaultValue={c.nombre}
                      placeholder={t("customFieldName")}
                      onBlur={(e) => {
                        const next = camposExtraDe(fila).map((x, i) => (i === idx ? { ...x, nombre: e.target.value } : x));
                        onGuardar(fila.id, { ...fila.datos, campos_extra: JSON.stringify(next) }, fila);
                      }}
                    />
                    <input
                      defaultValue={c.valor}
                      placeholder={t("customFieldValue")}
                      onBlur={(e) => {
                        const next = camposExtraDe(fila).map((x, i) => (i === idx ? { ...x, valor: e.target.value } : x));
                        onGuardar(fila.id, { ...fila.datos, campos_extra: JSON.stringify(next) }, fila);
                      }}
                    />
                    <button
                      type="button"
                      className="hp-del"
                      onClick={() => {
                        const next = camposExtraDe(fila).filter((_, i) => i !== idx);
                        onGuardar(fila.id, { ...fila.datos, campos_extra: JSON.stringify(next) }, fila);
                      }}
                    >✕</button>
                  </div>
                ))}
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    const next = [...camposExtraDe(fila), { nombre: "", valor: "" }];
                    onGuardar(fila.id, { ...fila.datos, campos_extra: JSON.stringify(next) }, fila);
                  }}
                >
                  {t("addCustomField")}
                </button>
              </div>
            )}

            {editable && (
              <div className="gdes-detail-actions">
                <button type="button" className="btn" disabled={regenerando === fila.id} onClick={() => regenerar(fila)}>
                  {regenerando === fila.id ? t("regenerating") : t("regenerateAi")}
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ---- Comentarios y sugerencias por escena: tablero por estado ----
const EJ_COMENTARIOS: Ejemplo[] = [
  { escena: "4", comentario: "El punto medio llega tarde. Adelantar el hallazgo del cuaderno para ganar tensión antes.", tipo: "Estructura", estado: "Abierto" },
  { escena: "2", comentario: "El diálogo de Elsa suena expositivo. Dejar que el subtexto haga el trabajo.", tipo: "Diálogo", estado: "Abierto" },
  { escena: "1", comentario: "Se aplicó el nuevo detonante: la luz apagada funciona mejor que el disparo original.", tipo: "Ritmo", estado: "Aplicado" },
  { escena: "3", comentario: "Se descartó el flashback: rompía el punto de vista de Marea.", tipo: "Personaje", estado: "Descartado" },
];
const GCOM_TIPO_CLS: Record<string, string> = { "Diálogo": "gcom-dialogo", "Estructura": "gcom-estructura", "Personaje": "gcom-personaje", "Ritmo": "gcom-ritmo" };
function ComentariosGuion({ columnas, filas, editable, onCrear, onGuardar, onBorrar }: {
  columnas: Columna[]; filas: Fila[]; editable: boolean;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const set = (f: Fila, k: string, v: string) => onGuardar(f.id, { ...f.datos, [k]: v }, f);
  const colTipo = columnas.find((c) => c.key === "tipo");
  const colEstado = columnas.find((c) => c.key === "estado");
  const estados = colEstado?.opciones ?? ["Abierto", "Aplicado", "Descartado"];
  const hayFilas = filas.length > 0;
  const base = hayFilas ? filas : ghostFilas(EJ_COMENTARIOS);

  return (
    <div className="gcom-wrap">
      {!hayFilas && editable && <AdoptarEjemplos ejemplos={EJ_COMENTARIOS} onCrear={onCrear} />}
      <div className="gcom-cols">
        {estados.map((est) => {
          const grupo = base.filter((f) => (gVal(f, "estado") || estados[0]) === est);
          return (
            <div key={est} className="gcom-col">
              <div className="gcom-col-hdr"><span>{est}</span><span className="gcom-count">{grupo.length}</span></div>
              <div className="gcom-list">
                {grupo.map((f) => {
                  const gh = esGhost(f); const ed = editable && !gh;
                  const tipoCls = GCOM_TIPO_CLS[gVal(f, "tipo")] ?? "gcom-neutral";
                  return (
                    <div key={f.id} className={`gcom-card ${tipoCls} ${gh ? "cp-ghost" : ""}`}>
                      {gh && <span className="cp-ej-chip">{t("ejChip")}</span>}
                      <div className="gcom-top">
                        <span className="gcom-esc">{t("sceneShort")} {ed
                          ? <input className="gcom-esc-in" defaultValue={gVal(f, "escena")} placeholder="1" onBlur={(e) => set(f, "escena", e.target.value)} />
                          : (gVal(f, "escena") || "—")}</span>
                        {colTipo && <EstadoSeg valor={gVal(f, "tipo")} opciones={colTipo.opciones ?? []} onPick={(v) => set(f, "tipo", v)} editable={ed} chip />}
                        {ed && <button className="hp-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>}
                      </div>
                      {ed
                        ? <textarea className="gcom-body" defaultValue={stripHtml(gVal(f, "comentario"))} placeholder={t("phComentario")} rows={3} onBlur={(e) => set(f, "comentario", e.target.value)} />
                        : <div className="gcom-body">{stripHtml(gVal(f, "comentario"))}</div>}
                      {colEstado && (
                        <div className="gcom-foot">
                          <EstadoSeg valor={gVal(f, "estado")} opciones={estados} onPick={(v) => set(f, "estado", v)} editable={ed} color />
                        </div>
                      )}
                    </div>
                  );
                })}
                {editable && hayFilas && (
                  <button className="gcom-add" onClick={() => onCrear({ estado: est })}><span>+</span> {t("addComment")}</button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ============================================================
// CASTING — vistas a medida. Acento: var(--acc) (orange).
// CSS: cwall-* (muro de casting) / cbrk-* (breakdown de actores) /
//      cdispo-* (matriz disponibilidad) / ceval-* (evaluación). "Nunca en blanco".
// ============================================================

// ---- Muro de casting: headshots agrupados por personaje ----
const EJ_CANDIDATOS: Ejemplo[] = [
  { personaje: "Marea", candidato: "Lucía Fernández", agencia: "Talento Sur", fase: "Callback", notas: "Gran verdad en la mirada. Química con el Farero.", foto: "", reel: "" },
  { personaje: "Marea", candidato: "Nerea Gil", agencia: "Directo", fase: "1ª audición", notas: "Buena voz, algo joven para el rango del personaje.", foto: "", reel: "" },
  { personaje: "Farero", candidato: "Diego Molina", agencia: "Norte Actores", fase: "Prueba de cámara", notas: "Presencia física ideal. Confirmar disponibilidad.", foto: "", reel: "" },
  { personaje: "Elsa", candidato: "Ana Ruiz", agencia: "Directo", fase: "Propuesto", notas: "Self-tape prometedor, a ver en callback.", foto: "", reel: "" },
];
function CastingWall({ columnas, filas, editable, departamento, herramientaId, onCrear, onGuardar, onBorrar }: {
  columnas: Columna[]; filas: Fila[]; editable: boolean; departamento: string; herramientaId: string;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const set = (f: Fila, k: string, v: string) => onGuardar(f.id, { ...f.datos, [k]: v }, f);
  const colFase = columnas.find((c) => c.key === "fase");
  const colFoto = columnas.find((c) => c.tipo === "archivo");
  const colReel = columnas.find((c) => c.tipo === "link");
  const hayFilas = filas.length > 0;
  const base = hayFilas ? filas : ghostFilas(EJ_CANDIDATOS);
  const personajes = [...new Set(base.map((f) => gVal(f, "personaje") || "—"))];

  return (
    <div className="cwall-wrap">
      {!hayFilas && editable && <AdoptarEjemplos ejemplos={EJ_CANDIDATOS} onCrear={onCrear} />}
      {personajes.map((pers) => {
        const grupo = base.filter((f) => (gVal(f, "personaje") || "—") === pers);
        return (
          <div key={pers} className="cwall-pers">
            <div className="cwall-pers-hdr"><span>{pers === "—" ? t("noScene") : pers}</span><span className="cwall-count">{grupo.length}</span><i /></div>
            <div className="cwall-grid">
              {grupo.map((f) => {
                const gh = esGhost(f); const ed = editable && !gh;
                return (
                  <div key={f.id} className={`cwall-card ${gh ? "cp-ghost" : ""}`}>
                    {gh && <span className="cp-ej-chip">{t("ejChip")}</span>}
                    <div className="cwall-photo">
                      {colFoto && !gh ? (
                        <ArchivoCell path={gVal(f, colFoto.key)} editable={ed} departamento={departamento} herramientaId={herramientaId} filaId={f.id} colKey={colFoto.key} onSave={(v) => set(f, colFoto.key, v)} />
                      ) : <span className="cwall-photo-ph hex" />}
                    </div>
                    <div className="cwall-body">
                      {ed
                        ? <input className="cwall-name" defaultValue={gVal(f, "candidato")} placeholder={gLbl(columnas, "candidato")} onBlur={(e) => set(f, "candidato", e.target.value)} />
                        : <div className="cwall-name">{gVal(f, "candidato") || t("untitled")}</div>}
                      {ed
                        ? <input className="cwall-agencia" defaultValue={gVal(f, "agencia")} placeholder={gLbl(columnas, "agencia")} onBlur={(e) => set(f, "agencia", e.target.value)} />
                        : gVal(f, "agencia") ? <div className="cwall-agencia">{gVal(f, "agencia")}</div> : null}
                      {colFase && <EstadoSeg valor={gVal(f, "fase")} opciones={colFase.opciones ?? []} onPick={(v) => set(f, "fase", v)} editable={ed} color />}
                      {(ed || gVal(f, "notas")) ? (
                        <textarea className="cwall-notas" defaultValue={stripHtml(gVal(f, "notas"))} placeholder={t("phCastNotas")} readOnly={!ed} rows={2} onBlur={(e) => set(f, "notas", e.target.value)} />
                      ) : null}
                      {colReel && !gh && (
                        <div className="cwall-reel"><span className="cwall-reel-lbl">{colReel.label}</span><LinkCell valor={gVal(f, colReel.key)} editable={ed} onSave={(v) => set(f, colReel.key, v)} /></div>
                      )}
                      {ed && <button className="hp-del cwall-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>}
                    </div>
                  </div>
                );
              })}
              {editable && hayFilas && (
                <button className="cwall-card cwall-add" onClick={() => onCrear(pers === "—" ? {} : { personaje: pers })}>
                  <span className="cwall-add-plus">+</span><span className="cwall-add-lbl">{t("addCandidate")}</span>
                </button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ---- Breakdown de actores: perfil buscado por personaje ----
const EJ_BREAKDOWN_ACT: Ejemplo[] = [
  { personaje: "Marea", genero: "M", edad_min: "22", edad_max: "30", tipo_fisico: "Complexión atlética, aspecto de quien vive junto al mar.", habilidades_especiales: "Nadar, remar. Se valora buceo.", disponibilidad_requerida: "Rodaje completo (8 semanas) + 2 de ensayos.", importancia: "Principal", estado_casting: "En proceso" },
  { personaje: "Farero", genero: "H", edad_min: "55", edad_max: "70", tipo_fisico: "Corpulento, manos grandes, rostro curtido.", habilidades_especiales: "Manejo de barca de remos.", disponibilidad_requerida: "4 semanas centrales del rodaje.", importancia: "Principal", estado_casting: "Cerrado" },
  { personaje: "Elsa", genero: "M", edad_min: "45", edad_max: "60", tipo_fisico: "Elegante, contenida.", habilidades_especiales: "Acento del norte.", disponibilidad_requerida: "6 jornadas repartidas.", importancia: "Secundario", estado_casting: "Abierto" },
];
function BreakdownActores({ columnas, filas, editable, onCrear, onGuardar, onBorrar }: {
  columnas: Columna[]; filas: Fila[]; editable: boolean;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const set = (f: Fila, k: string, v: string) => onGuardar(f.id, { ...f.datos, [k]: v }, f);
  const colGenero = columnas.find((c) => c.key === "genero");
  const colImportancia = columnas.find((c) => c.key === "importancia");
  const colEstado = columnas.find((c) => c.key === "estado_casting");
  const largos = ["tipo_fisico", "habilidades_especiales", "disponibilidad_requerida"] as const;
  const hayFilas = filas.length > 0;
  const base = hayFilas ? filas : ghostFilas(EJ_BREAKDOWN_ACT);

  return (
    <div className="cbrk-wrap">
      {!hayFilas && editable && <AdoptarEjemplos ejemplos={EJ_BREAKDOWN_ACT} onCrear={onCrear} />}
      <div className="cbrk-grid">
        {base.map((f) => {
          const gh = esGhost(f); const ed = editable && !gh;
          const edadMin = gVal(f, "edad_min"), edadMax = gVal(f, "edad_max");
          return (
            <div key={f.id} className={`cbrk-card ${gh ? "cp-ghost" : ""}`}>
              {gh && <span className="cp-ej-chip">{t("ejChip")}</span>}
              <div className="cbrk-head">
                {ed
                  ? <input className="cbrk-pers" defaultValue={gVal(f, "personaje")} placeholder={gLbl(columnas, "personaje")} onBlur={(e) => set(f, "personaje", e.target.value)} />
                  : <span className="cbrk-pers">{gVal(f, "personaje") || t("untitled")}</span>}
                {ed && <button className="hp-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>}
              </div>
              <div className="cbrk-tags">
                {colGenero && <EstadoSeg valor={gVal(f, "genero")} opciones={colGenero.opciones ?? []} onPick={(v) => set(f, "genero", v)} editable={ed} chip />}
                {ed ? (
                  <span className="cbrk-edad">
                    <input className="cbrk-edad-in" type="number" defaultValue={edadMin} placeholder="edad" onBlur={(e) => set(f, "edad_min", e.target.value)} />–
                    <input className="cbrk-edad-in" type="number" defaultValue={edadMax} placeholder="edad" onBlur={(e) => set(f, "edad_max", e.target.value)} />
                  </span>
                ) : (edadMin || edadMax) ? <span className="cbrk-edad-badge">{edadMin || "?"}–{edadMax || "?"} {t("years")}</span> : null}
                {colImportancia && <EstadoSeg valor={gVal(f, "importancia")} opciones={colImportancia.opciones ?? []} onPick={(v) => set(f, "importancia", v)} editable={ed} chip color />}
              </div>
              {largos.map((k) => (ed || gVal(f, k)) ? (
                <label key={k} className="cbrk-field">
                  <span>{gLbl(columnas, k)}</span>
                  <textarea className="cbrk-ta" defaultValue={stripHtml(gVal(f, k))} placeholder={ed ? "—" : ""} readOnly={!ed} rows={2} onBlur={(e) => set(f, k, e.target.value)} />
                </label>
              ) : null)}
              {colEstado && <div className="cbrk-foot"><EstadoSeg valor={gVal(f, "estado_casting")} opciones={colEstado.opciones ?? []} onPick={(v) => set(f, "estado_casting", v)} editable={ed} color /></div>}
            </div>
          );
        })}
      </div>
      {editable && hayFilas && <div className="hp-actions"><button className="cp-btn cp-btn-acc" onClick={() => onCrear()}>{t("addCharacter")}</button></div>}
    </div>
  );
}

// ---- Matriz de disponibilidad: actor × semanas ----
const EJ_DISPO: Ejemplo[] = [
  { actor: "Lucía Fernández", personaje: "Marea", sem1: "Disponible", sem2: "Disponible", sem3: "Con restricción", sem4: "Disponible", restricciones: "Semana 3: teatro por las tardes.", contacto_representante: "María Soto — 600 123 456" },
  { actor: "Diego Molina", personaje: "Farero", sem1: "No disponible", sem2: "Disponible", sem3: "Disponible", sem4: "Disponible", restricciones: "Semana 1 rodando otra cosa.", contacto_representante: "Kepa Aguirre — 688 555 010" },
  { actor: "Ana Ruiz", personaje: "Elsa", sem1: "Disponible", sem2: "Disponible", sem3: "Disponible", sem4: "Con restricción", restricciones: "Semana 4: solo primeras horas.", contacto_representante: "Directo — 611 222 333" },
];
function DisponibilidadMatriz({ columnas, filas, editable, onCrear, onGuardar, onBorrar }: {
  columnas: Columna[]; filas: Fila[]; editable: boolean;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const set = (f: Fila, k: string, v: string) => onGuardar(f.id, { ...f.datos, [k]: v }, f);
  const semCols = columnas.filter((c) => /^sem\d+$/.test(c.key));
  const colRestr = columnas.find((c) => c.key === "restricciones");
  const colContacto = columnas.find((c) => c.key === "contacto_representante");
  const hayFilas = filas.length > 0;
  const base = hayFilas ? filas : ghostFilas(EJ_DISPO);

  return (
    <div className="cdispo-wrap">
      {!hayFilas && editable && <AdoptarEjemplos ejemplos={EJ_DISPO} onCrear={onCrear} />}
      <div className={`cdispo-table ${!hayFilas ? "cp-ghost-grid" : ""}`}>
        <div className="cdispo-hrow">
          <div className="cdispo-hactor">{gLbl(columnas, "actor")}</div>
          {semCols.map((c) => <div key={c.key} className="cdispo-hsem">{c.label}</div>)}
        </div>
        {base.map((f) => {
          const gh = esGhost(f); const ed = editable && !gh;
          return (
            <div key={f.id} className={`cdispo-row ${gh ? "cp-ghost" : ""}`}>
              <div className="cdispo-actor">
                {ed
                  ? <input className="cdispo-actor-in" defaultValue={gVal(f, "actor")} placeholder={gLbl(columnas, "actor")} onBlur={(e) => set(f, "actor", e.target.value)} />
                  : <span className="cdispo-actor-name">{gVal(f, "actor") || t("untitled")}</span>}
                {gVal(f, "personaje") && <span className="cdispo-pers">{gVal(f, "personaje")}</span>}
                {(ed || gVal(f, "restricciones") || gVal(f, "contacto_representante")) ? (
                  <div className="cdispo-extra">
                    {colRestr && (ed || gVal(f, "restricciones")) && (
                      <input className="cdispo-restr" defaultValue={gVal(f, "restricciones")} placeholder={colRestr.label} readOnly={!ed} onBlur={(e) => set(f, "restricciones", e.target.value)} />
                    )}
                    {colContacto && (ed || gVal(f, "contacto_representante")) && (
                      <input className="cdispo-contacto" defaultValue={gVal(f, "contacto_representante")} placeholder={colContacto.label} readOnly={!ed} onBlur={(e) => set(f, "contacto_representante", e.target.value)} />
                    )}
                  </div>
                ) : null}
              </div>
              {semCols.map((c) => (
                <div key={c.key} className={`cdispo-cell tono-${estadoTono(gVal(f, c.key))}`}>
                  <EstadoSeg valor={gVal(f, c.key)} opciones={c.opciones ?? []} onPick={(v) => set(f, c.key, v)} editable={ed} chip color />
                </div>
              ))}
              {ed && <button className="hp-del cdispo-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>}
            </div>
          );
        })}
      </div>
      {editable && hayFilas && <div className="hp-actions"><button className="cp-btn cp-btn-acc" onClick={() => onCrear()}>{t("addActor")}</button></div>}
    </div>
  );
}

// ---- Evaluación de candidatos (comparativa / resultados / sesiones) ----
const CAST_EVAL_IDS = new Set(["cast-comparativa", "cast-resultados", "cast-sesiones-prueba"]);
const EJ_EVAL: Record<string, Ejemplo[]> = {
  "cast-comparativa": [
    { personaje: "Marea", candidato: "Lucía Fernández", fortaleza: "Verdad emocional, gran escucha.", debilidad: "Poca experiencia en cámara.", opinion_dir: "Mi favorita. Transmite la fragilidad justa.", estado: "Favorito", selfTape: "" },
    { personaje: "Marea", candidato: "Nerea Gil", fortaleza: "Muy técnica, versátil.", debilidad: "Le falta la crudeza del personaje.", opinion_dir: "Buena, pero más luminosa de lo que buscamos.", estado: "Reserva", selfTape: "" },
  ],
  "cast-resultados": [
    { candidato: "Lucía Fernández", personaje: "Marea", fecha: "2026-07-10", valoracion: "Callback muy sólido. Química inmediata con el Farero.", decision: "Avanza" },
    { candidato: "Diego Molina", personaje: "Farero", fecha: "2026-07-10", valoracion: "Prueba de cámara excelente. Físico y voz ideales.", decision: "Elegido" },
  ],
  "cast-sesiones-prueba": [
    { actor: "Lucía Fernández", fecha_sesion: "2026-07-10", tipo: "Presencial", escenas_leidas: "Esc. 1 (faro), Esc. 14 (confrontación).", resultado: "Avanza", notas_director: "Muy presente, decisiones valientes.", notas_casting: "Puntual, preparada, buena actitud." },
    { actor: "Ana Ruiz", fecha_sesion: "2026-07-11", tipo: "Video-llamada", escenas_leidas: "Esc. 3 (cocina).", resultado: "En lista corta", notas_director: "Interesante, verla en persona.", notas_casting: "Conexión algo justa por vídeo." },
  ],
};
function EvaluacionCasting({ columnas, filas, editable, departamento, herramientaId, onCrear, onGuardar, onBorrar }: {
  columnas: Columna[]; filas: Fila[]; editable: boolean; departamento: string; herramientaId: string;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const set = (f: Fila, k: string, v: string) => onGuardar(f.id, { ...f.datos, [k]: v }, f);
  const colPersonaje = columnas.find((c) => c.key === "personaje");
  const colActor = columnas.find((c) => c.key === "candidato" || c.key === "actor");
  const groupCol = colPersonaje ?? colActor;
  const tituloCol = colActor ?? colPersonaje;
  const colFecha = columnas.find((c) => c.tipo === "fecha");
  const colArchivo = columnas.find((c) => c.tipo === "archivo");
  const decisionKeys = ["decision", "resultado", "estado"];
  const colDecision = columnas.find((c) => c.tipo === "estado" && decisionKeys.includes(c.key));
  const chipEstados = columnas.filter((c) => c.tipo === "estado" && c.key !== colDecision?.key);
  const largos = columnas.filter((c) => c.tipo === "largo");
  const hayFilas = filas.length > 0;
  const base = hayFilas ? filas : ghostFilas(EJ_EVAL[herramientaId] ?? []);
  const grupos = [...new Set(base.map((f) => (groupCol ? gVal(f, groupCol.key) : "") || "—"))];

  function Card(f: Fila) {
    const gh = esGhost(f); const ed = editable && !gh;
    return (
      <div key={f.id} className={`ceval-card ${gh ? "cp-ghost" : ""}`}>
        {gh && <span className="cp-ej-chip">{t("ejChip")}</span>}
        <div className="ceval-head">
          {tituloCol && (ed
            ? <input className="ceval-name" defaultValue={gVal(f, tituloCol.key)} placeholder={tituloCol.label} onBlur={(e) => set(f, tituloCol.key, e.target.value)} />
            : <span className="ceval-name">{gVal(f, tituloCol.key) || t("untitled")}</span>)}
          {colFecha && (ed
            ? <input className="ceval-fecha" type="date" defaultValue={gVal(f, colFecha.key)} onBlur={(e) => set(f, colFecha.key, e.target.value)} />
            : gVal(f, colFecha.key) ? <span className="ceval-fecha">{gVal(f, colFecha.key)}</span> : null)}
          {ed && <button className="hp-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>}
        </div>
        {chipEstados.length > 0 && (
          <div className="ceval-chips">
            {chipEstados.map((c) => <EstadoSeg key={c.key} valor={gVal(f, c.key)} opciones={c.opciones ?? []} onPick={(v) => set(f, c.key, v)} editable={ed} chip />)}
          </div>
        )}
        {largos.map((c) => (ed || gVal(f, c.key)) ? (
          <label key={c.key} className="ceval-field">
            <span>{c.label}</span>
            <textarea className="ceval-ta" defaultValue={stripHtml(gVal(f, c.key))} placeholder={ed ? "—" : ""} readOnly={!ed} rows={2} onBlur={(e) => set(f, c.key, e.target.value)} />
          </label>
        ) : null)}
        {colArchivo && !gh && (
          <div className="ceval-file"><span className="ceval-file-lbl">{colArchivo.label}</span>
            <ArchivoCell path={gVal(f, colArchivo.key)} editable={ed} departamento={departamento} herramientaId={herramientaId} filaId={f.id} colKey={colArchivo.key} onSave={(v) => set(f, colArchivo.key, v)} />
          </div>
        )}
        {colDecision && <div className="ceval-foot"><EstadoSeg valor={gVal(f, colDecision.key)} opciones={colDecision.opciones ?? []} onPick={(v) => set(f, colDecision.key, v)} editable={ed} color /></div>}
      </div>
    );
  }

  return (
    <div className="ceval-wrap">
      {!hayFilas && editable && <AdoptarEjemplos ejemplos={EJ_EVAL[herramientaId] ?? []} onCrear={onCrear} />}
      {groupCol ? grupos.map((g) => {
        const fs = base.filter((f) => (gVal(f, groupCol.key) || "—") === g);
        return (
          <div key={g} className="ceval-grupo">
            <div className="ceval-ghdr"><span className="hex" /><span>{g === "—" ? t("noScene") : g}</span><span className="ceval-gcount">{fs.length}</span></div>
            <div className="ceval-grid">{fs.map(Card)}</div>
          </div>
        );
      }) : <div className="ceval-grid">{base.map(Card)}</div>}
      {editable && hayFilas && <div className="hp-actions"><button className="cp-btn cp-btn-acc" onClick={() => onCrear()}>{t("addRow")}</button></div>}
    </div>
  );
}

// ============================================================
// REPARTO — vistas a medida. Acento: var(--acc) (white).
// CSS: rasc-* (worksheet del actor) / rvm-* (vestuario/maq) / rpron-* (pronunciación).
// El punto de vista es el del ACTOR preparando su papel. "Nunca en blanco".
// ============================================================

// ---- Worksheet del actor por escena: análisis de interpretación ----
const EJ_ACTOR_SCENES: Ejemplo[] = [
  { escena: "1", paginas_guion: "1-2", objetivo_escena: "Entender por qué la luz del faro está apagada.", emociones_personaje: "Inquietud contenida, presentimiento.", relacion_con: "Con el recuerdo del padre ausente.", obstaculos: "El pueblo evita el tema; nadie le da respuestas.", beats_clave: "Descubrir la luz apagada → decidir investigar.", notas_del_director: "Menos gesto, más mirada. Que el miedo se intuya." },
  { escena: "14", paginas_guion: "22-24", objetivo_escena: "Sacarle la verdad a Elsa aunque duela.", emociones_personaje: "Rabia que tapa el miedo a perder su hogar.", relacion_con: "Elsa — figura casi materna que la traiciona.", obstaculos: "Elsa se cierra; la niebla la aísla.", beats_clave: "Pregunta directa → silencio → estallido → quiebre.", notas_del_director: "El estallido es un instante; enseguida vuelve el niño asustado." },
];
function ActorScenes({ columnas, filas, editable, onCrear, onGuardar, onBorrar }: {
  columnas: Columna[]; filas: Fila[]; editable: boolean;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const set = (f: Fila, k: string, v: string) => onGuardar(f.id, { ...f.datos, [k]: v }, f);
  const otrosLargos = ["emociones_personaje", "relacion_con", "obstaculos", "beats_clave"] as const;
  const colDir = columnas.find((c) => c.key === "notas_del_director");
  const hayFilas = filas.length > 0;
  const base = hayFilas ? filas : ghostFilas(EJ_ACTOR_SCENES);
  const sorted = [...base].sort((a, b) => gNum(gVal(a, "escena")) - gNum(gVal(b, "escena")));

  return (
    <div className="rasc-wrap">
      {!hayFilas && editable && <AdoptarEjemplos ejemplos={EJ_ACTOR_SCENES} onCrear={onCrear} />}
      <div className="rasc-grid">
        {sorted.map((f) => {
          const gh = esGhost(f); const ed = editable && !gh;
          return (
            <div key={f.id} className={`rasc-card ${gh ? "cp-ghost" : ""}`}>
              {gh && <span className="cp-ej-chip">{t("ejChip")}</span>}
              <div className="rasc-head">
                {ed
                  ? <input className="rasc-esc" defaultValue={gVal(f, "escena")} placeholder="1" onBlur={(e) => set(f, "escena", e.target.value)} />
                  : <span className="rasc-esc">{gVal(f, "escena") || "•"}</span>}
                <label className="rasc-pags">
                  <span>{gLbl(columnas, "paginas_guion")}</span>
                  <input className="rasc-pags-in" defaultValue={gVal(f, "paginas_guion")} placeholder="1-2" readOnly={!ed} onBlur={(e) => set(f, "paginas_guion", e.target.value)} />
                </label>
                {ed && <button className="hp-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>}
              </div>
              <div className="rasc-obj">
                <span className="rasc-obj-lbl">{gLbl(columnas, "objetivo_escena")}</span>
                <textarea className="rasc-obj-ta" defaultValue={stripHtml(gVal(f, "objetivo_escena"))} placeholder={t("phActorObjetivo")} readOnly={!ed} rows={2} onBlur={(e) => set(f, "objetivo_escena", e.target.value)} />
              </div>
              <div className="rasc-fields">
                {otrosLargos.map((k) => (ed || gVal(f, k)) ? (
                  <label key={k} className="rasc-field">
                    <span>{gLbl(columnas, k)}</span>
                    <textarea className="rasc-ta" defaultValue={stripHtml(gVal(f, k))} placeholder={ed ? "—" : ""} readOnly={!ed} rows={2} onBlur={(e) => set(f, k, e.target.value)} />
                  </label>
                ) : null)}
              </div>
              {colDir && (ed || gVal(f, "notas_del_director")) ? (
                <div className="rasc-dir">
                  <span className="rasc-dir-lbl">{colDir.label}</span>
                  <textarea className="rasc-dir-ta" defaultValue={stripHtml(gVal(f, "notas_del_director"))} placeholder={ed ? "—" : ""} readOnly={!ed} rows={2} onBlur={(e) => set(f, "notas_del_director", e.target.value)} />
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
      {editable && hayFilas && <div className="hp-actions"><button className="cp-btn cp-btn-acc" onClick={() => onCrear()}>{t("addScene")}</button></div>}
    </div>
  );
}

// ---- Marcas de continuidad (Reparto secundario) ----
// Continuidad FÍSICA observable por escena para el propio actor: dónde
// estaba, qué llevaba/sostenía, cómo entraba/salía de cuadro. El eje real
// no es la fila, es la ESCENA en el tiempo: agrupamos por escena y, dentro
// de cada grupo, la jornada MÁS RECIENTE queda arriba como ficha editable
// ("esta jornada"); cualquier jornada anterior de esa misma escena se
// muestra siempre al lado, de solo lectura, para resolver de un vistazo
// "¿cómo estaba la última vez que rodé esto?" sin tener que ir a buscarlo.
const EJ_MARCAS_CONTINUIDAD: Ejemplo[] = [
  {
    escena: "8", fecha_jornada: "2026-07-15",
    marca_posicion: "Cinta azul, a 3 pasos del poste de amarre izquierdo, de cara al muelle.",
    vestuario_prop: "Chubasquero amarillo gastado, boina gris, pipa apagada en la mano derecha (atrezzo, no se enciende).",
    entrada_salida: "Entra por la izquierda del muelle cargando una red; sale por el mismo lado hacia el almacén cuando Marea lo llama.",
    direccion_mirada: "Mirada al horizonte hasta que Marea grita su nombre; gira la cabeza a cámara.",
    ultima_frase_gesto: "\"Aquí no hay farero desde el 58\" — escupe al suelo justo después.",
    tomas_relevantes: "Toma 4 (la buena, según script).",
    notas_libres: "Probar la boina un poco más calada la próxima vez, en el monitor se veía la frente muy despejada.",
  },
  {
    escena: "5", fecha_jornada: "2026-07-16",
    marca_posicion: "Cinta roja junto a la escalera de caracol, pie derecho sobre el tercer escalón.",
    vestuario_prop: "Jersey de lana marrón con un agujero pequeño en el codo izquierdo, farol de aceite encendido en la mano izquierda.",
    entrada_salida: "Sube por la escalera desde fuera de cuadro; se detiene en el escalón marcado, no sigue subiendo.",
    direccion_mirada: "Mira hacia arriba, hacia la luz del faro, nunca a Marea hasta la última línea.",
    ultima_frase_gesto: "\"Ya no me quema\" — levanta el farol a la altura de los ojos.",
    tomas_relevantes: "Toma 2.",
    notas_libres: "El agujero del codo izquierdo del jersey tiene que verse igual la próxima vez que rodemos esta escena.",
  },
  {
    escena: "5", fecha_jornada: "2026-10-02",
    marca_posicion: "Misma cinta roja (reutilizada), mismo escalón — confirmado contra la ficha de julio.",
    vestuario_prop: "Mismo jersey marrón, mismo agujero en el codo izquierdo (vestuario lo guardó aparte para este pickup). Farol apagado esta vez, por guion.",
    entrada_salida: "Igual que la jornada anterior: sube por la escalera desde fuera de cuadro y se detiene en el mismo escalón.",
    direccion_mirada: "Igual, mirada arriba hasta la última línea — esta vez además mira el farol apagado un segundo antes de hablar.",
    ultima_frase_gesto: "\"Ya no me quema\" — esta vez no levanta el farol, lo deja caer.",
    tomas_relevantes: "Toma 1 (pickup único).",
    notas_libres: "Cambié el gesto final por pedido de dirección: en vez de levantar el farol, lo deja caer. Avisar si hace falta repetir para raccord con el resto de la secuencia.",
  },
  {
    escena: "19", fecha_jornada: "2026-08-03",
    marca_posicion: "Cinta verde a la derecha de la verja, de perfil respecto a cámara.",
    vestuario_prop: "Mismo chubasquero amarillo que en la esc. 8, esta vez sin boina ni pipa.",
    entrada_salida: "Entra caminando desde el camino de tierra; no sale de cuadro, queda fijo mirando el coche irse.",
    direccion_mirada: "Sigue el coche con la mirada de izquierda a derecha hasta que desaparece.",
    ultima_frase_gesto: "Sin diálogo — asiente una sola vez con la cabeza.",
    tomas_relevantes: "Toma 6.",
    notas_libres: "Sin prop en mano esta vez, a diferencia de la esc. 8 — confirmar con vestuario que es intencional antes de rodar el resto de la secuencia.",
  },
];

// Popover liviano "Ver escena en el guion" (pedido explícito de Nico,
// 21/11/2026): lee en vivo (nunca escribe) la fila de `guion-desglose-escenas`
// que coincide con el número de escena del grupo, y muestra locación/
// personajes/resumen sin salir de la herramienta. No navega a otra pantalla
// (no existe hoy un mecanismo de deep-link entre herramientas de distintos
// departamentos) — es una consulta puntual, acotada y real.
function VerEscenaGuion({ escena }: { escena: string }) {
  const [abierto, setAbierto] = useState(false);
  const [estado, setEstado] = useState<"idle" | "cargando" | "ok" | "vacio" | "error">("idle");
  const [datos, setDatos] = useState<{ loc: string; personajes: string; resumen: string } | null>(null);

  async function abrir() {
    setAbierto((v) => !v);
    if (estado !== "idle") return;
    setEstado("cargando");
    try {
      const projectId = typeof window !== "undefined" ? localStorage.getItem("cinepack-proyecto-id") : null;
      if (!projectId) { setEstado("error"); return; }
      const supabase = createClient();
      const { data } = await supabase
        .from("herramienta_filas")
        .select("datos")
        .eq("project_id", projectId)
        .eq("herramienta_id", "guion-desglose-escenas")
        .eq("datos->>escena", escena)
        .limit(1)
        .maybeSingle();
      if (!data) { setEstado("vacio"); return; }
      const d = data.datos as Record<string, string>;
      setDatos({ loc: d.loc ?? "", personajes: d.personajes ?? "", resumen: stripHtml(d.resumen ?? "") });
      setEstado("ok");
    } catch {
      setEstado("error");
    }
  }

  return (
    <div className="hp-mc-guion-wrap">
      <button type="button" className="hp-mc-guion-btn" onClick={abrir} title="Ver esta escena en el guion">
        <Icon name="file-text" size={12} /> Ver en el guion
      </button>
      {abierto && (
        <div className="hp-mc-guion-pop">
          {estado === "cargando" && <p>Buscando la escena…</p>}
          {estado === "error" && <p>No se pudo consultar el desglose de guion ahora.</p>}
          {estado === "vacio" && <p>Esta escena todavía no está en el desglose de guion.</p>}
          {estado === "ok" && datos && (
            <>
              {datos.loc && <div><dt>Locación</dt><dd>{datos.loc}</dd></div>}
              {datos.personajes && <div><dt>Personajes</dt><dd>{datos.personajes}</dd></div>}
              {datos.resumen && <div><dt>Resumen</dt><dd>{datos.resumen}</dd></div>}
            </>
          )}
        </div>
      )}
    </div>
  );
}

// Integración real nivel 1 (ronda 2, 25/11/2026): mismo patrón que
// VerEscenaGuion pero consultando, en paralelo, las dos herramientas de
// continuidad de Arte (vestuario/maquillaje) para la misma escena. Solo
// lectura — nunca escribe en esas tablas ni en dir-continuidad-foto.
function VerContinuidadArte({ escena }: { escena: string }) {
  const [abierto, setAbierto] = useState(false);
  const [estado, setEstado] = useState<"idle" | "cargando" | "ok" | "vacio" | "error">("idle");
  const [vestuario, setVestuario] = useState<Record<string, string>[]>([]);
  const [maquillaje, setMaquillaje] = useState<Record<string, string>[]>([]);

  async function abrir() {
    setAbierto((v) => !v);
    if (estado !== "idle") return;
    setEstado("cargando");
    try {
      const projectId = typeof window !== "undefined" ? localStorage.getItem("cinepack-proyecto-id") : null;
      if (!projectId) { setEstado("error"); return; }
      const supabase = createClient();
      const [vRes, mRes] = await Promise.all([
        supabase
          .from("herramienta_filas")
          .select("datos")
          .eq("project_id", projectId)
          .eq("herramienta_id", "arte-continuidad-vestuario")
          .eq("datos->>escena", escena)
          .limit(5),
        supabase
          .from("herramienta_filas")
          .select("datos")
          .eq("project_id", projectId)
          .eq("herramienta_id", "arte-continuidad-maquillaje")
          .eq("datos->>escena", escena)
          .limit(5),
      ]);
      const v = (vRes.data ?? []).map((r) => r.datos as Record<string, string>);
      const m = (mRes.data ?? []).map((r) => r.datos as Record<string, string>);
      setVestuario(v);
      setMaquillaje(m);
      setEstado(v.length === 0 && m.length === 0 ? "vacio" : "ok");
    } catch {
      setEstado("error");
    }
  }

  return (
    <div className="hp-mc-guion-wrap">
      <button type="button" className="hp-mc-guion-btn" onClick={abrir} title="Ver continuidad de Arte para esta escena">
        <Icon name="file-text" size={12} /> Ver continuidad de Arte
      </button>
      {abierto && (
        <div className="hp-mc-guion-pop">
          {estado === "cargando" && <p>Buscando continuidad de Arte para esta escena…</p>}
          {estado === "error" && <p>No se pudo consultar la continuidad de Arte ahora.</p>}
          {estado === "vacio" && <p>Arte todavía no registró continuidad de vestuario ni maquillaje para esta escena.</p>}
          {estado === "ok" && (
            <>
              {vestuario.length > 0 && (
                <div>
                  <dt>Vestuario</dt>
                  {vestuario.map((d, i) => (
                    <dd key={i}>
                      {d.personaje ?? "—"} — {d.look ?? ""}{" "}
                      {d.cambio && (
                        <span className={`seg seg-${MC_CONCEPTO_TONO.vestuario_prop}`}>{d.cambio}</span>
                      )}
                      {d.nota ? ` · ${d.nota}` : ""}
                    </dd>
                  ))}
                </div>
              )}
              {maquillaje.length > 0 && (
                <div>
                  <dt>Maquillaje</dt>
                  {maquillaje.map((d, i) => (
                    <dd key={i}>
                      {d.personaje ?? "—"} — {d.tipo ?? ""}
                      {d.nota ? ` · ${d.nota}` : ""}
                    </dd>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

// Color por concepto (pedido explícito de Nico, 21/11/2026: "no es lo mismo
// acotaciones de vestuario, que de personaje, que de continuidad emotiva —
// sino parece todo lo mismo"). Reusa las clases .seg-*/tono-* ya existentes
// en dashboard.css, no se inventa paleta nueva.
const MC_CONCEPTO_TONO: Record<string, string> = {
  marca_posicion: "info", // posición física en plató
  direccion_mirada: "info",
  entrada_salida: "info",
  vestuario_prop: "warn", // vestuario / prop en mano
  ultima_frase_gesto: "ok", // interpretación / gesto
  tomas_relevantes: "neutral", // referencia técnica de rodaje
  notas_libres: "neutral", // notas personales, sin acento fuerte
};

function MarcasContinuidad({
  columnas, filas, editable, departamento, herramientaId, onCrear, onGuardar, onBorrar,
}: {
  columnas: Columna[]; filas: Fila[]; editable: boolean; departamento: string; herramientaId: string;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const set = (f: Fila, k: string, v: string) => onGuardar(f.id, { ...f.datos, [k]: v }, f);
  const colFoto = columnas.find((c) => c.tipo === "archivo");
  const hayFilas = filas.length > 0;
  const base = hayFilas ? filas : ghostFilas(EJ_MARCAS_CONTINUIDAD);

  // Una ficha sin fecha todavía (recién creada) se trata como la más
  // reciente: es la que se está llenando ahora mismo, tiene que quedar
  // arriba como ficha editable, no perderse detrás de jornadas ya cerradas.
  const dateKey = (f: Fila) => gVal(f, "fecha_jornada") || "9999-99-99";

  const grupos = Object.entries(
    base.reduce<Record<string, Fila[]>>((acc, f) => {
      const esc = gVal(f, "escena").trim() || t("noScene");
      (acc[esc] ??= []).push(f);
      return acc;
    }, {})
  )
    .map(([escena, fs]) => [escena, [...fs].sort((a, b) => dateKey(b).localeCompare(dateKey(a)))] as const)
    .sort((a, b) => dateKey(b[1][0]).localeCompare(dateKey(a[1][0])));

  function campoCorto(f: Fila, key: string, ed: boolean) {
    return (
      <label className={`hp-mc-field tono-${MC_CONCEPTO_TONO[key] ?? "neutral"}`} key={key}>
        <span>{gLbl(columnas, key)}</span>
        <input className="hp-mc-in" defaultValue={gVal(f, key)} placeholder={ed ? "—" : ""} readOnly={!ed} onBlur={(e) => set(f, key, e.target.value)} />
      </label>
    );
  }
  function campoLargo(f: Fila, key: string, ed: boolean, rows = 2) {
    return (
      <label className={`hp-mc-field hp-mc-field-wide tono-${MC_CONCEPTO_TONO[key] ?? "neutral"}`} key={key}>
        <span>{gLbl(columnas, key)}</span>
        <textarea className="hp-mc-ta" defaultValue={stripHtml(gVal(f, key))} placeholder={ed ? "—" : ""} readOnly={!ed} rows={rows} onBlur={(e) => set(f, key, e.target.value)} />
      </label>
    );
  }

  function FichaActual(f: Fila) {
    const gh = esGhost(f); const ed = editable && !gh;
    return (
      // key={f.id}: fuerza a React a desmontar y remontar los inputs
      // (defaultValue, no controlados) cuando cambia la fila real detrás de
      // esta ficha — sin esto, si el primer render pinta el ejemplo/ghost y
      // luego llegan los datos reales de Supabase, los <input> quedan
      // "pegados" al texto del ejemplo aunque el dato real ya cargó (hallazgo
      // de QA post-fix, 21/11/2026).
      <div className="hp-mc-actual" key={f.id}>
        {gh && <span className="cp-ej-chip">{t("ejChip")}</span>}
        <div className="hp-mc-actual-head">
          <label className="hp-mc-esc">
            <span>{gLbl(columnas, "escena")}</span>
            <input
              className="hp-mc-esc-in"
              defaultValue={gVal(f, "escena")}
              placeholder="1"
              readOnly={!ed}
              onBlur={(e) => set(f, "escena", e.target.value)}
            />
          </label>
          <input
            type="date"
            className="hp-mc-fecha"
            defaultValue={gVal(f, "fecha_jornada")}
            readOnly={!ed}
            onBlur={(e) => set(f, "fecha_jornada", e.target.value)}
          />
          <span className="hp-mc-actual-tag">{t("mcCurrent")}</span>
          {ed && <button className="hp-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>}
        </div>
        <div className="hp-mc-grid">
          {campoCorto(f, "marca_posicion", ed)}
          {campoCorto(f, "direccion_mirada", ed)}
          {campoCorto(f, "ultima_frase_gesto", ed)}
          {campoCorto(f, "tomas_relevantes", ed)}
        </div>
        {campoLargo(f, "vestuario_prop", ed)}
        {campoLargo(f, "entrada_salida", ed)}
        {campoLargo(f, "notas_libres", ed, 3)}
        {colFoto && (
          <div className="hp-mc-foto">
            <span className="hp-mc-foto-lbl">{colFoto.label}</span>
            <ArchivoCell
              path={gVal(f, colFoto.key)}
              editable={ed}
              departamento={departamento}
              herramientaId={herramientaId}
              filaId={f.id}
              colKey={colFoto.key}
              onSave={(v) => set(f, colFoto.key, v)}
            />
          </div>
        )}
      </div>
    );
  }

  function FichaAnterior(f: Fila) {
    const fecha = gVal(f, "fecha_jornada");
    return (
      <div className="hp-mc-prev" key={f.id}>
        <div className="hp-mc-prev-head">
          <span className="hp-mc-prev-tag">{t("mcPrevious")}</span>
          <span className="hp-mc-prev-fecha">{fecha || t("noDate")}</span>
        </div>
        <dl className="hp-mc-prev-list">
          <div><dt>{gLbl(columnas, "marca_posicion")}</dt><dd>{gVal(f, "marca_posicion") || "—"}</dd></div>
          <div><dt>{gLbl(columnas, "vestuario_prop")}</dt><dd>{stripHtml(gVal(f, "vestuario_prop")) || "—"}</dd></div>
          <div><dt>{gLbl(columnas, "entrada_salida")}</dt><dd>{stripHtml(gVal(f, "entrada_salida")) || "—"}</dd></div>
          <div><dt>{gLbl(columnas, "direccion_mirada")}</dt><dd>{gVal(f, "direccion_mirada") || "—"}</dd></div>
          <div><dt>{gLbl(columnas, "ultima_frase_gesto")}</dt><dd>{gVal(f, "ultima_frase_gesto") || "—"}</dd></div>
          {gVal(f, "tomas_relevantes") && <div><dt>{gLbl(columnas, "tomas_relevantes")}</dt><dd>{gVal(f, "tomas_relevantes")}</dd></div>}
          {stripHtml(gVal(f, "notas_libres")) && <div><dt>{gLbl(columnas, "notas_libres")}</dt><dd>{stripHtml(gVal(f, "notas_libres"))}</dd></div>}
        </dl>
      </div>
    );
  }

  return (
    <div className="hp-mc-wrap">
      {!hayFilas && editable && <AdoptarEjemplos ejemplos={EJ_MARCAS_CONTINUIDAD} onCrear={onCrear} />}
      <div className="hp-mc-groups">
        {grupos.map(([escena, fs]) => {
          const [actual, ...anteriores] = fs;
          return (
            <div className="hp-mc-group" key={escena}>
              <div className="hp-mc-group-head">
                <span className="hex"></span>
                <span className="hp-mc-group-title">{t("mcScene", { n: escena })}</span>
                {anteriores.length > 0 && <span className="hp-mc-group-count">{t("mcTimesShot", { n: fs.length })}</span>}
                {escena !== t("noScene") && <VerEscenaGuion escena={escena} />}
              </div>
              <div className="hp-mc-group-body">
                {FichaActual(actual)}
                {anteriores.length > 0 && (
                  <div className="hp-mc-prev-wrap">{anteriores.map(FichaAnterior)}</div>
                )}
              </div>
              {editable && hayFilas && (
                <button
                  className="hp-mc-reshoot"
                  onClick={() => onCrear({ escena: escena === t("noScene") ? "" : escena })}
                >
                  {t("mcAddShoot")}
                </button>
              )}
            </div>
          );
        })}
      </div>
      {editable && hayFilas && (
        <div className="hp-actions">
          <button className="cp-btn cp-btn-acc" onClick={() => onCrear({})}>{t("mcAddScene")}</button>
        </div>
      )}
    </div>
  );
}

// ---- Vestuario y maquillaje asignado por escena ----
const EJ_VESTMAQ: Ejemplo[] = [
  { escena: "1", vestuario: "Jersey de lana gastado, pantalón impermeable, botas de agua.", maquillaje: "Piel lavada, ojeras marcadas, pelo húmedo por la niebla.", notas: "Continuidad: el jersey debe verse igual de sucio que en la esc. 3." },
  { escena: "20", vestuario: "Abrigo negro de luto, guantes.", maquillaje: "Maquillaje neutro, ojos ligeramente enrojecidos.", notas: "El guante izquierdo se quita al leer la carta — ojo raccord." },
];
function VestMaqReparto({ columnas, filas, editable, onCrear, onGuardar, onBorrar }: {
  columnas: Columna[]; filas: Fila[]; editable: boolean;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const set = (f: Fila, k: string, v: string) => onGuardar(f.id, { ...f.datos, [k]: v }, f);
  const hayFilas = filas.length > 0;
  const base = hayFilas ? filas : ghostFilas(EJ_VESTMAQ);
  const sorted = [...base].sort((a, b) => gNum(gVal(a, "escena")) - gNum(gVal(b, "escena")));

  return (
    <div className="rvm-wrap">
      {!hayFilas && editable && <AdoptarEjemplos ejemplos={EJ_VESTMAQ} onCrear={onCrear} />}
      <div className="rvm-grid">
        {sorted.map((f) => {
          const gh = esGhost(f); const ed = editable && !gh;
          return (
            <div key={f.id} className={`rvm-card ${gh ? "cp-ghost" : ""}`}>
              {gh && <span className="cp-ej-chip">{t("ejChip")}</span>}
              <div className="rvm-head">
                {ed
                  ? <input className="rvm-esc" defaultValue={gVal(f, "escena")} placeholder="1" onBlur={(e) => set(f, "escena", e.target.value)} />
                  : <span className="rvm-esc">{gVal(f, "escena") || "•"}</span>}
                {ed && <button className="hp-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>}
              </div>
              <div className="rvm-cols">
                <label className="rvm-col">
                  <span>{gLbl(columnas, "vestuario")}</span>
                  <textarea className="rvm-ta" defaultValue={stripHtml(gVal(f, "vestuario"))} placeholder={ed ? "—" : ""} readOnly={!ed} rows={3} onBlur={(e) => set(f, "vestuario", e.target.value)} />
                </label>
                <label className="rvm-col">
                  <span>{gLbl(columnas, "maquillaje")}</span>
                  <textarea className="rvm-ta" defaultValue={stripHtml(gVal(f, "maquillaje"))} placeholder={ed ? "—" : ""} readOnly={!ed} rows={3} onBlur={(e) => set(f, "maquillaje", e.target.value)} />
                </label>
              </div>
              {(ed || gVal(f, "notas")) ? (
                <label className="rvm-notas">
                  <span>{gLbl(columnas, "notas")}</span>
                  <textarea className="rvm-notas-ta" defaultValue={stripHtml(gVal(f, "notas"))} placeholder={ed ? "—" : ""} readOnly={!ed} rows={2} onBlur={(e) => set(f, "notas", e.target.value)} />
                </label>
              ) : null}
            </div>
          );
        })}
      </div>
      {editable && hayFilas && <div className="hp-actions"><button className="cp-btn cp-btn-acc" onClick={() => onCrear()}>{t("addScene")}</button></div>}
    </div>
  );
}

// ---- Guía de pronunciación (dialect coach) ----
const EJ_PRONUNCIACION: Ejemplo[] = [
  { palabra_frase: "Aberri", pronunciacion_fonotica: "/aˈβe.ri/", idioma: "Acento especial", grabacion: "", aprobado: "Aprobado" },
  { palabra_frase: "The lighthouse keeper", pronunciacion_fonotica: "/ðə ˈlaɪt.haʊs ˌkiː.pər/", idioma: "Inglés", grabacion: "", aprobado: "Pendiente" },
];
function GuiaPronunciacion({ columnas, filas, editable, departamento, herramientaId, onCrear, onGuardar, onBorrar }: {
  columnas: Columna[]; filas: Fila[]; editable: boolean; departamento: string; herramientaId: string;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const set = (f: Fila, k: string, v: string) => onGuardar(f.id, { ...f.datos, [k]: v }, f);
  const colIdioma = columnas.find((c) => c.key === "idioma");
  const colAprobado = columnas.find((c) => c.key === "aprobado");
  const colAudio = columnas.find((c) => c.tipo === "archivo");
  const hayFilas = filas.length > 0;
  const base = hayFilas ? filas : ghostFilas(EJ_PRONUNCIACION);

  return (
    <div className="rpron-wrap">
      {!hayFilas && editable && <AdoptarEjemplos ejemplos={EJ_PRONUNCIACION} onCrear={onCrear} />}
      <div className="rpron-grid">
        {base.map((f) => {
          const gh = esGhost(f); const ed = editable && !gh;
          return (
            <div key={f.id} className={`rpron-card ${gh ? "cp-ghost" : ""}`}>
              {gh && <span className="cp-ej-chip">{t("ejChip")}</span>}
              <div className="rpron-top">
                {ed
                  ? <input className="rpron-palabra" defaultValue={gVal(f, "palabra_frase")} placeholder={gLbl(columnas, "palabra_frase")} onBlur={(e) => set(f, "palabra_frase", e.target.value)} />
                  : <div className="rpron-palabra">{gVal(f, "palabra_frase") || t("untitled")}</div>}
                {ed && <button className="hp-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>}
              </div>
              {ed
                ? <input className="rpron-fon" defaultValue={gVal(f, "pronunciacion_fonotica")} placeholder="/…/" onBlur={(e) => set(f, "pronunciacion_fonotica", e.target.value)} />
                : gVal(f, "pronunciacion_fonotica") ? <div className="rpron-fon">{gVal(f, "pronunciacion_fonotica")}</div> : null}
              <div className="rpron-meta">
                {colIdioma && <EstadoSeg valor={gVal(f, "idioma")} opciones={colIdioma.opciones ?? []} onPick={(v) => set(f, "idioma", v)} editable={ed} chip />}
              </div>
              {colAudio && !gh && (
                <div className="rpron-audio"><span className="rpron-audio-lbl">{colAudio.label}</span>
                  <ArchivoCell path={gVal(f, colAudio.key)} editable={ed} departamento={departamento} herramientaId={herramientaId} filaId={f.id} colKey={colAudio.key} onSave={(v) => set(f, colAudio.key, v)} />
                </div>
              )}
              {colAprobado && <div className="rpron-foot"><EstadoSeg valor={gVal(f, "aprobado")} opciones={colAprobado.opciones ?? []} onPick={(v) => set(f, "aprobado", v)} editable={ed} color /></div>}
            </div>
          );
        })}
      </div>
      {editable && hayFilas && <div className="hp-actions"><button className="cp-btn cp-btn-acc" onClick={() => onCrear()}>{t("addRow")}</button></div>}
    </div>
  );
}

// ============================================================
// SONIDO — vistas a medida. Acento: var(--acc) (gold).
// CSS: smic-* (mapa de micros) / sdir-* (plan de directo) /
//      sbat-* (control de baterías) / splay-* (playlist temp). "Nunca en blanco".
// ============================================================

// ---- Mapa/lista de micrófonos por escena ----
const SON_MIC_IDS = new Set(["son-lista-micros", "son-mapa-micros-escena"]);
const EJ_MICROS: Ejemplo[] = [
  { escena: "1", personaje: "Marea", micro: "Lavalier", tipo_micro: "Inalámbrico", frecuencia: "606.250 MHz", canal_grabacion: "1", nivel_grabacion: "-12", notas: "Oculto bajo el jersey de lana." },
  { escena: "1", personaje: "Farero", micro: "Pértiga", tipo_micro: "Boom", frecuencia: "—", canal_grabacion: "2", nivel_grabacion: "-10", notas: "Cenital, cuidado sombra." },
  { escena: "8", personaje: "Marea", micro: "Lavalier", tipo_micro: "Inalámbrico", frecuencia: "606.250 MHz", canal_grabacion: "1", nivel_grabacion: "-14", notas: "Viento: peluche en la cápsula." },
];
function MicMapa({ columnas, filas, editable, onCrear, onGuardar, onBorrar }: {
  columnas: Columna[]; filas: Fila[]; editable: boolean;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const set = (f: Fila, k: string, v: string) => onGuardar(f.id, { ...f.datos, [k]: v }, f);
  const colMicro = columnas.find((c) => c.key === "micro" || c.key === "tipo_micro");
  const colFreq = columnas.find((c) => c.key === "frecuencia");
  const colCanal = columnas.find((c) => c.key === "canal_grabacion");
  const colNivel = columnas.find((c) => c.key === "nivel_grabacion");
  const colNotas = columnas.find((c) => c.tipo === "largo");
  const hayFilas = filas.length > 0;
  const base = hayFilas ? filas : ghostFilas(EJ_MICROS);
  const escenas = [...new Set(base.map((f) => gVal(f, "escena") || "—"))].sort((a, b) => gNum(a) - gNum(b));

  return (
    <div className="smic-wrap">
      {!hayFilas && editable && <AdoptarEjemplos ejemplos={EJ_MICROS} onCrear={onCrear} />}
      {escenas.map((esc) => {
        const grupo = base.filter((f) => (gVal(f, "escena") || "—") === esc);
        return (
          <div key={esc} className="smic-grupo">
            <div className="smic-ghdr"><span className="smic-esc">{t("sceneShort")} {esc}</span><i /><span className="smic-count">{grupo.length}</span></div>
            <div className="smic-rows">
              {grupo.map((f) => {
                const gh = esGhost(f); const ed = editable && !gh;
                return (
                  <div key={f.id} className={`smic-row ${gh ? "cp-ghost" : ""}`}>
                    {gh && <span className="cp-ej-chip">{t("ejChip")}</span>}
                    <div className="smic-pers">
                      {ed
                        ? <input className="smic-pers-in" defaultValue={gVal(f, "personaje")} placeholder={gLbl(columnas, "personaje")} onBlur={(e) => set(f, "personaje", e.target.value)} />
                        : <span className="smic-pers-name">{gVal(f, "personaje") || "—"}</span>}
                    </div>
                    {colMicro && <div className="smic-mic"><EstadoSeg valor={gVal(f, colMicro.key)} opciones={colMicro.opciones ?? []} onPick={(v) => set(f, colMicro.key, v)} editable={ed} chip color /></div>}
                    {colFreq && <label className="smic-chip"><span>{colFreq.label}</span><input className="smic-mono" defaultValue={gVal(f, "frecuencia")} placeholder="MHz" readOnly={!ed} onBlur={(e) => set(f, "frecuencia", e.target.value)} /></label>}
                    {colCanal && <label className="smic-chip smic-chip-sm"><span>CH</span><input className="smic-mono" type="number" defaultValue={gVal(f, "canal_grabacion")} readOnly={!ed} onBlur={(e) => set(f, "canal_grabacion", e.target.value)} /></label>}
                    {colNivel && <label className="smic-chip smic-chip-sm"><span>dB</span><input className="smic-mono" type="number" defaultValue={gVal(f, "nivel_grabacion")} readOnly={!ed} onBlur={(e) => set(f, "nivel_grabacion", e.target.value)} /></label>}
                    {colNotas && (ed || gVal(f, colNotas.key)) ? <input className="smic-notas" defaultValue={gVal(f, colNotas.key)} placeholder={colNotas.label} readOnly={!ed} onBlur={(e) => set(f, colNotas.key, e.target.value)} /> : null}
                    {ed && <button className="hp-del smic-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>}
                  </div>
                );
              })}
              {editable && hayFilas && <button className="smic-add" onClick={() => onCrear(esc === "—" ? {} : { escena: esc })}><span>+</span> {gLbl(columnas, "personaje")}</button>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ---- Plan de sonido directo por escena ----
const EJ_PLANDIR: Ejemplo[] = [
  { escena: "1", estrategia: "Boom cenital + lavaliers ocultos. Priorizar diálogo íntimo sobre ambiente.", retos: "Viento del mar y olas constantes. Faro con eco interior.", wildtrack: "Olas, viento, mecanismo del faro" },
  { escena: "8", estrategia: "Lavaliers por el ruido del puerto; boom de apoyo.", retos: "Barcos, gaviotas, gente al fondo.", wildtrack: "Ambiente de puerto, gaviotas" },
];
function PlanDirecto({ columnas, filas, editable, onCrear, onGuardar, onBorrar }: {
  columnas: Columna[]; filas: Fila[]; editable: boolean;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const set = (f: Fila, k: string, v: string) => onGuardar(f.id, { ...f.datos, [k]: v }, f);
  const hayFilas = filas.length > 0;
  const base = hayFilas ? filas : ghostFilas(EJ_PLANDIR);
  const sorted = [...base].sort((a, b) => gNum(gVal(a, "escena")) - gNum(gVal(b, "escena")));

  return (
    <div className="sdir-wrap">
      {!hayFilas && editable && <AdoptarEjemplos ejemplos={EJ_PLANDIR} onCrear={onCrear} />}
      <div className="sdir-grid">
        {sorted.map((f) => {
          const gh = esGhost(f); const ed = editable && !gh;
          return (
            <div key={f.id} className={`sdir-card ${gh ? "cp-ghost" : ""}`}>
              {gh && <span className="cp-ej-chip">{t("ejChip")}</span>}
              <div className="sdir-head">
                {ed
                  ? <input className="sdir-esc" defaultValue={gVal(f, "escena")} placeholder="1" onBlur={(e) => set(f, "escena", e.target.value)} />
                  : <span className="sdir-esc">{gVal(f, "escena") || "•"}</span>}
                {ed && <button className="hp-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>}
              </div>
              <div className="sdir-estrat">
                <span className="sdir-lbl">{gLbl(columnas, "estrategia")}</span>
                <textarea className="sdir-estrat-ta" defaultValue={stripHtml(gVal(f, "estrategia"))} placeholder={ed ? "—" : ""} readOnly={!ed} rows={2} onBlur={(e) => set(f, "estrategia", e.target.value)} />
              </div>
              {(ed || gVal(f, "retos")) ? (
                <label className="sdir-field">
                  <span>{gLbl(columnas, "retos")}</span>
                  <textarea className="sdir-ta" defaultValue={stripHtml(gVal(f, "retos"))} placeholder={ed ? "—" : ""} readOnly={!ed} rows={2} onBlur={(e) => set(f, "retos", e.target.value)} />
                </label>
              ) : null}
              {(ed || gVal(f, "wildtrack")) ? (
                <div className="sdir-wild"><span className="sdir-wild-lbl">{gLbl(columnas, "wildtrack")}</span>
                  <input className="sdir-wild-in" defaultValue={gVal(f, "wildtrack")} placeholder={ed ? "—" : ""} readOnly={!ed} onBlur={(e) => set(f, "wildtrack", e.target.value)} /></div>
              ) : null}
            </div>
          );
        })}
      </div>
      {editable && hayFilas && <div className="hp-actions"><button className="cp-btn cp-btn-acc" onClick={() => onCrear()}>{t("addScene")}</button></div>}
    </div>
  );
}

// ---- Control de baterías por jornada (inicio → mediodía → fin) ----
const EJ_BATERIAS: Ejemplo[] = [
  { dispositivo: "TX Marea (lavalier)", tipo_pila: "AA litio", inicio: "100%", medio_dia: "50%", fin: "25%", notas: "Reemplazar en cada corte de comida." },
  { dispositivo: "TX Farero (lavalier)", tipo_pila: "AA litio", inicio: "100%", medio_dia: "75%", fin: "50%", notas: "" },
  { dispositivo: "Grabador 833", tipo_pila: "L-mount", inicio: "100%", medio_dia: "Reemplazada", fin: "75%", notas: "Batería de repuesto lista." },
];
function bateriaTono(v: string): string {
  if (/reemplazada|100|75/i.test(v)) return "tono-ok";
  if (/50/i.test(v)) return "tono-warn";
  if (/25/i.test(v)) return "tono-bad";
  return "tono-neutral";
}
function BateriasControl({ columnas, filas, editable, onCrear, onGuardar, onBorrar }: {
  columnas: Columna[]; filas: Fila[]; editable: boolean;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const set = (f: Fila, k: string, v: string) => onGuardar(f.id, { ...f.datos, [k]: v }, f);
  const momentos = ["inicio", "medio_dia", "fin"].map((k) => columnas.find((c) => c.key === k)).filter(Boolean) as Columna[];
  const colNotas = columnas.find((c) => c.tipo === "largo");
  const hayFilas = filas.length > 0;
  const base = hayFilas ? filas : ghostFilas(EJ_BATERIAS);

  return (
    <div className="sbat-wrap">
      {!hayFilas && editable && <AdoptarEjemplos ejemplos={EJ_BATERIAS} onCrear={onCrear} />}
      <div className={`sbat-grid ${!hayFilas ? "cp-ghost-grid" : ""}`}>
        {base.map((f) => {
          const gh = esGhost(f); const ed = editable && !gh;
          return (
            <div key={f.id} className={`sbat-card ${gh ? "cp-ghost" : ""}`}>
              {gh && <span className="cp-ej-chip">{t("ejChip")}</span>}
              <div className="sbat-head">
                {ed
                  ? <input className="sbat-disp" defaultValue={gVal(f, "dispositivo")} placeholder={gLbl(columnas, "dispositivo")} onBlur={(e) => set(f, "dispositivo", e.target.value)} />
                  : <span className="sbat-disp">{gVal(f, "dispositivo") || "—"}</span>}
                {ed
                  ? <input className="sbat-pila" defaultValue={gVal(f, "tipo_pila")} placeholder={gLbl(columnas, "tipo_pila")} onBlur={(e) => set(f, "tipo_pila", e.target.value)} />
                  : gVal(f, "tipo_pila") ? <span className="sbat-pila">{gVal(f, "tipo_pila")}</span> : null}
                {ed && <button className="hp-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>}
              </div>
              <div className="sbat-timeline">
                {momentos.map((c, i) => (
                  <div key={c.key} className={`sbat-mom ${bateriaTono(gVal(f, c.key))}`}>
                    <span className="sbat-mom-lbl">{c.label}</span>
                    <EstadoSeg valor={gVal(f, c.key)} opciones={c.opciones ?? []} onPick={(v) => set(f, c.key, v)} editable={ed} chip />
                    {i < momentos.length - 1 && <span className="sbat-arrow">→</span>}
                  </div>
                ))}
              </div>
              {colNotas && (ed || gVal(f, colNotas.key)) ? (
                <input className="sbat-notas" defaultValue={gVal(f, colNotas.key)} placeholder={colNotas.label} readOnly={!ed} onBlur={(e) => set(f, colNotas.key, e.target.value)} />
              ) : null}
            </div>
          );
        })}
      </div>
      {editable && hayFilas && <div className="hp-actions"><button className="cp-btn cp-btn-acc" onClick={() => onCrear()}>{t("addDevice")}</button></div>}
    </div>
  );
}

// ---- Playlist de música temporal ----
const EJ_PLAYLIST: Ejemplo[] = [
  { escena: "1", cancion: "The Sea, The Sea", artista: "Ólafur Arnalds", sello_discografico: "Mercury KX", duracion: "3:42", uso: "Score temp", derechos_disponibles: "Por gestionar", link: "" },
  { escena: "20", cancion: "Re: Stacks", artista: "Bon Iver", sello_discografico: "Jagjaguwar", duracion: "6:40", uso: "Ambiente", derechos_disponibles: "No", link: "" },
];
function PlaylistMusica({ columnas, filas, editable, onCrear, onGuardar, onBorrar }: {
  columnas: Columna[]; filas: Fila[]; editable: boolean;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const set = (f: Fila, k: string, v: string) => onGuardar(f.id, { ...f.datos, [k]: v }, f);
  const colUso = columnas.find((c) => c.key === "uso");
  const colDerechos = columnas.find((c) => c.key === "derechos_disponibles");
  const colLink = columnas.find((c) => c.tipo === "link");
  const hayFilas = filas.length > 0;
  const base = hayFilas ? filas : ghostFilas(EJ_PLAYLIST);

  return (
    <div className="splay-wrap">
      {!hayFilas && editable && <AdoptarEjemplos ejemplos={EJ_PLAYLIST} onCrear={onCrear} />}
      <div className="splay-grid">
        {base.map((f) => {
          const gh = esGhost(f); const ed = editable && !gh;
          return (
            <div key={f.id} className={`splay-card ${gh ? "cp-ghost" : ""}`}>
              {gh && <span className="cp-ej-chip">{t("ejChip")}</span>}
              <div className="splay-top">
                <span className="splay-play">▶</span>
                <div className="splay-title">
                  {ed
                    ? <input className="splay-cancion" defaultValue={gVal(f, "cancion")} placeholder={gLbl(columnas, "cancion")} onBlur={(e) => set(f, "cancion", e.target.value)} />
                    : <div className="splay-cancion">{gVal(f, "cancion") || t("untitled")}</div>}
                  {ed
                    ? <input className="splay-artista" defaultValue={gVal(f, "artista")} placeholder={gLbl(columnas, "artista")} onBlur={(e) => set(f, "artista", e.target.value)} />
                    : <div className="splay-artista">{gVal(f, "artista")}</div>}
                </div>
                {ed && <button className="hp-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>}
              </div>
              <div className="splay-meta">
                {(ed || gVal(f, "sello_discografico")) ? <input className="splay-sello" defaultValue={gVal(f, "sello_discografico")} placeholder={gLbl(columnas, "sello_discografico")} readOnly={!ed} onBlur={(e) => set(f, "sello_discografico", e.target.value)} /> : null}
                {(ed || gVal(f, "duracion")) ? <input className="splay-dur" defaultValue={gVal(f, "duracion")} placeholder="0:00" readOnly={!ed} onBlur={(e) => set(f, "duracion", e.target.value)} /> : null}
                {gVal(f, "escena") && !ed ? <span className="splay-esc">{t("sceneShort")} {gVal(f, "escena")}</span> : null}
              </div>
              <div className="splay-chips">
                {colUso && <EstadoSeg valor={gVal(f, "uso")} opciones={colUso.opciones ?? []} onPick={(v) => set(f, "uso", v)} editable={ed} chip />}
                {colDerechos && <EstadoSeg valor={gVal(f, "derechos_disponibles")} opciones={colDerechos.opciones ?? []} onPick={(v) => set(f, "derechos_disponibles", v)} editable={ed} chip color />}
              </div>
              {colLink && !gh && <div className="splay-link"><LinkCell valor={gVal(f, colLink.key)} editable={ed} onSave={(v) => set(f, colLink.key, v)} /></div>}
            </div>
          );
        })}
      </div>
      {editable && hayFilas && <div className="hp-actions"><button className="cp-btn cp-btn-acc" onClick={() => onCrear()}>{t("addTrack")}</button></div>}
    </div>
  );
}

// ============================================================
// POSTPRODUCCIÓN — vistas a medida. Acento: var(--acc) (rose).
// CSS: pcut-* (versiones de corte) / pcol-* (guía de color). "Nunca en blanco".
// ============================================================

// ---- Versiones de corte (EDL) con doble aprobación ----
const EJ_VERSIONES: Ejemplo[] = [
  { version: "Picture Lock v1", fecha: "2026-09-10", duracion: "1:38:20", duracion_exacta: "01:38:20:04", timecode_in: "01:00:00:00", timecode_out: "02:38:20:04", cambios: "Cerrado el tercer acto. Eliminada la subtrama del hermano.", link_visionado: "", aprobado_dir: "Aprobado", aprobado_prod: "Aprobado", notas_dir: "Por fin respira el clímax.", notas_prod: "Dentro de metraje objetivo.", estado: "Picture lock" },
  { version: "Fine cut v3", fecha: "2026-08-28", duracion: "1:42:10", duracion_exacta: "01:42:10:12", timecode_in: "01:00:00:00", timecode_out: "02:42:10:12", cambios: "Ajustado ritmo del segundo acto, -2 min.", link_visionado: "", aprobado_dir: "Cambios", aprobado_prod: "Aprobado", notas_dir: "Reducir aún la escena 14.", notas_prod: "OK.", estado: "Fine cut" },
  { version: "Rough cut v1", fecha: "2026-08-05", duracion: "1:51:00", duracion_exacta: "01:51:00:00", timecode_in: "01:00:00:00", timecode_out: "02:51:00:00", cambios: "Primer ensamblado completo.", link_visionado: "", aprobado_dir: "Pendiente", aprobado_prod: "Pendiente", notas_dir: "", notas_prod: "", estado: "Rough cut" },
];
function VersionesCorte({ columnas, filas, editable, onCrear, onGuardar, onBorrar }: {
  columnas: Columna[]; filas: Fila[]; editable: boolean;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const set = (f: Fila, k: string, v: string) => onGuardar(f.id, { ...f.datos, [k]: v }, f);
  const colEstado = columnas.find((c) => c.key === "estado");
  const colAprDir = columnas.find((c) => c.key === "aprobado_dir");
  const colAprProd = columnas.find((c) => c.key === "aprobado_prod");
  const colLink = columnas.find((c) => c.tipo === "link");
  const hayFilas = filas.length > 0;
  const base = hayFilas ? filas : ghostFilas(EJ_VERSIONES);
  const sorted = [...base].sort((a, b) => (gVal(b, "fecha") || "").localeCompare(gVal(a, "fecha") || ""));

  function stageCls(f: Fila) {
    const e = gVal(f, "estado").toLowerCase();
    if (/picture lock/.test(e)) return "pcut-lock";
    if (/fine/.test(e)) return "pcut-fine";
    return "pcut-rough";
  }

  return (
    <div className="pcut-wrap">
      {!hayFilas && editable && <AdoptarEjemplos ejemplos={EJ_VERSIONES} onCrear={onCrear} />}
      <div className="pcut-line">
        {sorted.map((f, i) => {
          const gh = esGhost(f); const ed = editable && !gh;
          return (
            <div key={f.id} className={`pcut-node ${gh ? "cp-ghost" : ""} ${i === 0 ? "pcut-latest" : ""}`}>
              {gh && <span className="cp-ej-chip">{t("ejChip")}</span>}
              <div className="pcut-dot"><span /></div>
              <div className={`pcut-card ${stageCls(f)}`}>
                <div className="pcut-head">
                  {ed
                    ? <input className="pcut-ver" defaultValue={gVal(f, "version")} placeholder={gLbl(columnas, "version")} onBlur={(e) => set(f, "version", e.target.value)} />
                    : <span className="pcut-ver">{gVal(f, "version") || "—"}</span>}
                  {colEstado && <div className="pcut-stage"><EstadoSeg valor={gVal(f, "estado")} opciones={colEstado.opciones ?? []} onPick={(v) => set(f, "estado", v)} editable={ed} chip color /></div>}
                  {ed && <button className="hp-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>}
                </div>
                <div className="pcut-meta">
                  {ed
                    ? <input type="date" className="pcut-fecha" defaultValue={gVal(f, "fecha")} onBlur={(e) => set(f, "fecha", e.target.value)} />
                    : gVal(f, "fecha") ? <span className="pcut-fecha">{gVal(f, "fecha")}</span> : null}
                  {(ed || gVal(f, "duracion")) ? <label className="pcut-dur"><span>{gLbl(columnas, "duracion")}</span><input defaultValue={gVal(f, "duracion")} placeholder="0:00:00" readOnly={!ed} onBlur={(e) => set(f, "duracion", e.target.value)} /></label> : null}
                  {(ed || gVal(f, "duracion_exacta")) ? <label className="pcut-tc"><span>TC</span><input defaultValue={gVal(f, "duracion_exacta")} placeholder="00:00:00:00" readOnly={!ed} onBlur={(e) => set(f, "duracion_exacta", e.target.value)} /></label> : null}
                </div>
                {(ed || gVal(f, "cambios")) ? (
                  <div className="pcut-cambios">
                    <span className="pcut-lbl">{gLbl(columnas, "cambios")}</span>
                    <textarea defaultValue={stripHtml(gVal(f, "cambios"))} placeholder={ed ? "—" : ""} readOnly={!ed} rows={2} onBlur={(e) => set(f, "cambios", e.target.value)} />
                  </div>
                ) : null}
                <div className="pcut-aprobaciones">
                  {colAprDir && <div className="pcut-apr"><span className="pcut-apr-lbl">{colAprDir.label}</span><EstadoSeg valor={gVal(f, "aprobado_dir")} opciones={colAprDir.opciones ?? []} onPick={(v) => set(f, "aprobado_dir", v)} editable={ed} chip color /></div>}
                  {colAprProd && <div className="pcut-apr"><span className="pcut-apr-lbl">{colAprProd.label}</span><EstadoSeg valor={gVal(f, "aprobado_prod")} opciones={colAprProd.opciones ?? []} onPick={(v) => set(f, "aprobado_prod", v)} editable={ed} chip color /></div>}
                </div>
                {colLink && !gh && <div className="pcut-link"><span className="pcut-apr-lbl">{colLink.label}</span><LinkCell valor={gVal(f, colLink.key)} editable={ed} onSave={(v) => set(f, colLink.key, v)} /></div>}
              </div>
            </div>
          );
        })}
      </div>
      {editable && hayFilas && <div className="hp-actions"><button className="cp-btn cp-btn-acc" onClick={() => onCrear()}>{t("addVersion")}</button></div>}
    </div>
  );
}

// ---- Guía de color / LUT por escena ----
const EJ_GUIACOLOR: Ejemplo[] = [
  { escena: "1", look: "Frío y azulado, luz de amanecer entre niebla. Sombras densas.", lut: "LUT_Marea_Amanecer_v2", estado: "Etalonado" },
  { escena: "8", look: "Desaturado, grises del puerto. Contraste alto en las caras.", lut: "LUT_Puerto_v1", estado: "Por etalonar" },
  { escena: "20", look: "Cálido interior, contraste de la lámpara contra la lluvia fría en ventana.", lut: "LUT_Casa_Elsa", estado: "Aprobado" },
];
function GuiaColorLook({ columnas, filas, editable, onCrear, onGuardar, onBorrar }: {
  columnas: Columna[]; filas: Fila[]; editable: boolean;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const set = (f: Fila, k: string, v: string) => onGuardar(f.id, { ...f.datos, [k]: v }, f);
  const colEstado = columnas.find((c) => c.key === "estado");
  const hayFilas = filas.length > 0;
  const base = hayFilas ? filas : ghostFilas(EJ_GUIACOLOR);
  const sorted = [...base].sort((a, b) => gNum(gVal(a, "escena")) - gNum(gVal(b, "escena")));

  return (
    <div className="pcol-wrap">
      {!hayFilas && editable && <AdoptarEjemplos ejemplos={EJ_GUIACOLOR} onCrear={onCrear} />}
      <div className="pcol-grid">
        {sorted.map((f) => {
          const gh = esGhost(f); const ed = editable && !gh;
          return (
            <div key={f.id} className={`pcol-card ${gh ? "cp-ghost" : ""}`}>
              {gh && <span className="cp-ej-chip">{t("ejChip")}</span>}
              <div className="pcol-head">
                {ed
                  ? <input className="pcol-esc" defaultValue={gVal(f, "escena")} placeholder="1" onBlur={(e) => set(f, "escena", e.target.value)} />
                  : <span className="pcol-esc">{gVal(f, "escena") || "•"}</span>}
                {ed && <button className="hp-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>}
              </div>
              <div className="pcol-look">
                <span className="pcol-lbl">{gLbl(columnas, "look")}</span>
                <textarea className="pcol-look-ta" defaultValue={stripHtml(gVal(f, "look"))} placeholder={ed ? "—" : ""} readOnly={!ed} rows={3} onBlur={(e) => set(f, "look", e.target.value)} />
              </div>
              {(ed || gVal(f, "lut")) ? (
                <div className="pcol-lut"><span className="pcol-lut-icon">◑</span>
                  <input className="pcol-lut-in" defaultValue={gVal(f, "lut")} placeholder={gLbl(columnas, "lut")} readOnly={!ed} onBlur={(e) => set(f, "lut", e.target.value)} /></div>
              ) : null}
              {colEstado && <div className="pcol-foot"><EstadoSeg valor={gVal(f, "estado")} opciones={colEstado.opciones ?? []} onPick={(v) => set(f, "estado", v)} editable={ed} color /></div>}
            </div>
          );
        })}
      </div>
      {editable && hayFilas && <div className="hp-actions"><button className="cp-btn cp-btn-acc" onClick={() => onCrear()}>{t("addScene")}</button></div>}
    </div>
  );
}

// ============================================================
// RRHH — vista a medida. Acento: var(--acc) (sky).
// CSS: rdesc-* (descansos legales / turnaround). "Nunca en blanco".
// ============================================================
const EJ_DESCANSOS: Ejemplo[] = [
  { fecha: "2026-07-14", fin: "19:30", siguiente: "07:30", descanso: "12", ok: "Sí" },
  { fecha: "2026-07-15", fin: "22:00", siguiente: "08:00", descanso: "10", ok: "Revisar" },
  { fecha: "2026-07-16", fin: "23:30", siguiente: "07:00", descanso: "7.5", ok: "No" },
];
function DescansoLegal({ columnas, filas, editable, onCrear, onGuardar, onBorrar }: {
  columnas: Columna[]; filas: Fila[]; editable: boolean;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const set = (f: Fila, k: string, v: string) => onGuardar(f.id, { ...f.datos, [k]: v }, f);
  const colOk = columnas.find((c) => c.key === "ok");
  const colFecha = columnas.find((c) => c.tipo === "fecha");
  const hayFilas = filas.length > 0;
  const base = hayFilas ? filas : ghostFilas(EJ_DESCANSOS);
  const sorted = [...base].sort((a, b) => (gVal(a, colFecha?.key ?? "fecha") || "").localeCompare(gVal(b, colFecha?.key ?? "fecha") || ""));
  const okTono = (v: string) => /sí|si/i.test(v) ? "tono-ok" : /revisar/i.test(v) ? "tono-warn" : /no/i.test(v) ? "tono-bad" : "tono-neutral";

  return (
    <div className="rdesc-wrap">
      {!hayFilas && editable && <AdoptarEjemplos ejemplos={EJ_DESCANSOS} onCrear={onCrear} />}
      <div className="rdesc-grid">
        {sorted.map((f) => {
          const gh = esGhost(f); const ed = editable && !gh;
          return (
            <div key={f.id} className={`rdesc-card ${okTono(gVal(f, "ok"))} ${gh ? "cp-ghost" : ""}`}>
              {gh && <span className="cp-ej-chip">{t("ejChip")}</span>}
              <div className="rdesc-head">
                {ed && colFecha
                  ? <input type="date" className="rdesc-fecha" defaultValue={gVal(f, colFecha.key)} onBlur={(e) => set(f, colFecha.key, e.target.value)} />
                  : <span className="rdesc-fecha">{gVal(f, colFecha?.key ?? "fecha") || "—"}</span>}
                {ed && <button className="hp-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>}
              </div>
              <div className="rdesc-turn">
                <label className="rdesc-t">
                  <span>{gLbl(columnas, "fin")}</span>
                  <input className="rdesc-hora" defaultValue={gVal(f, "fin")} placeholder="22:00" readOnly={!ed} onBlur={(e) => set(f, "fin", e.target.value)} />
                </label>
                <span className="rdesc-arrow">→</span>
                <label className="rdesc-t">
                  <span>{gLbl(columnas, "siguiente")}</span>
                  <input className="rdesc-hora" defaultValue={gVal(f, "siguiente")} placeholder="07:00" readOnly={!ed} onBlur={(e) => set(f, "siguiente", e.target.value)} />
                </label>
              </div>
              <div className="rdesc-gauge">
                {ed
                  ? <input className="rdesc-num" type="number" step="0.5" defaultValue={gVal(f, "descanso")} placeholder="12" onBlur={(e) => set(f, "descanso", e.target.value)} />
                  : <span className="rdesc-num">{gVal(f, "descanso") || "—"}</span>}
                <span className="rdesc-unit">h {t("rest")}</span>
              </div>
              {colOk && <div className="rdesc-foot"><EstadoSeg valor={gVal(f, "ok")} opciones={colOk.opciones ?? []} onPick={(v) => set(f, "ok", v)} editable={ed} color /></div>}
            </div>
          );
        })}
      </div>
      {editable && hayFilas && <div className="hp-actions"><button className="cp-btn cp-btn-acc" onClick={() => onCrear()}>{t("addRow")}</button></div>}
    </div>
  );
}

// ============================================================
// SOSTENIBILIDAD / MARKETING / DIFUSIÓN / DISTRIBUCIÓN / MAKING OF
// Vistas a medida (faro por depto). Acento var(--acc) por departamento.
// CSS: simp-* / mktc-* / dmed-* / fest-* / mopub-*. "Nunca en blanco".
// ============================================================
const cpMoney = (v: string) => { const n = parseFloat(String(v).replace(/[^\d.-]/g, "")); return isNaN(n) ? "" : n.toLocaleString("es-ES") + " €"; };

// ---- Sostenibilidad: panel de indicadores de impacto ----
const EJ_INDICADORES: Ejemplo[] = [
  { indicador: "Huella CO₂", valor: "18.4", unidad: "t CO₂e", objetivo: "15", tendencia: "Empeora" },
  { indicador: "Energía", valor: "3200", unidad: "kWh", objetivo: "3500", tendencia: "Mejora" },
  { indicador: "Residuos", valor: "72", unidad: "% reciclado", objetivo: "80", tendencia: "Estable" },
];
function IndicadoresImpacto({ columnas, filas, editable, onCrear, onGuardar, onBorrar }: {
  columnas: Columna[]; filas: Fila[]; editable: boolean;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const set = (f: Fila, k: string, v: string) => onGuardar(f.id, { ...f.datos, [k]: v }, f);
  const colInd = columnas.find((c) => c.key === "indicador");
  const colTend = columnas.find((c) => c.key === "tendencia");
  const hayFilas = filas.length > 0;
  const base = hayFilas ? filas : ghostFilas(EJ_INDICADORES);
  const tendData = (v: string) => /mejora/i.test(v) ? { cls: "tono-ok", ar: "↑" } : /empeora/i.test(v) ? { cls: "tono-bad", ar: "↓" } : { cls: "tono-neutral", ar: "→" };

  return (
    <div className="simp-wrap">
      {!hayFilas && editable && <AdoptarEjemplos ejemplos={EJ_INDICADORES} onCrear={onCrear} />}
      <div className="simp-grid">
        {base.map((f) => {
          const gh = esGhost(f); const ed = editable && !gh;
          const td = tendData(gVal(f, "tendencia"));
          return (
            <div key={f.id} className={`simp-card ${td.cls} ${gh ? "cp-ghost" : ""}`}>
              {gh && <span className="cp-ej-chip">{t("ejChip")}</span>}
              <div className="simp-head">
                {colInd && <EstadoSeg valor={gVal(f, "indicador")} opciones={colInd.opciones ?? []} onPick={(v) => set(f, "indicador", v)} editable={ed} chip />}
                {ed && <button className="hp-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>}
              </div>
              <div className="simp-val">
                {ed
                  ? <input className="simp-num" type="number" defaultValue={gVal(f, "valor")} placeholder="0" onBlur={(e) => set(f, "valor", e.target.value)} />
                  : <span className="simp-num">{gVal(f, "valor") || "—"}</span>}
                {ed
                  ? <input className="simp-unit" defaultValue={gVal(f, "unidad")} placeholder={gLbl(columnas, "unidad")} onBlur={(e) => set(f, "unidad", e.target.value)} />
                  : <span className="simp-unit">{gVal(f, "unidad")}</span>}
              </div>
              <div className="simp-foot">
                <span className="simp-obj">{t("goal")}: {ed ? <input className="simp-obj-in" type="number" defaultValue={gVal(f, "objetivo")} onBlur={(e) => set(f, "objetivo", e.target.value)} /> : <b>{gVal(f, "objetivo") || "—"}</b>}</span>
                {colTend && <span className="simp-tend"><span className="simp-arrow">{td.ar}</span>{ed ? <EstadoSeg valor={gVal(f, "tendencia")} opciones={colTend.opciones ?? []} onPick={(v) => set(f, "tendencia", v)} editable chip /> : gVal(f, "tendencia")}</span>}
              </div>
            </div>
          );
        })}
      </div>
      {editable && hayFilas && <div className="hp-actions"><button className="cp-btn cp-btn-acc" onClick={() => onCrear()}>{t("addRow")}</button></div>}
    </div>
  );
}

// ---- Marketing: campañas ----
const EJ_CAMPANAS: Ejemplo[] = [
  { campana: "Teaser de lanzamiento", objetivo: "Generar expectativa antes del primer tráiler.", canal: "Instagram, TikTok", inicio: "2026-10-01", presup: "8000", estado: "En curso" },
  { campana: "Campaña de festivales", objetivo: "Posicionar la película ante programadores y prensa.", canal: "Prensa, LinkedIn", inicio: "2026-11-01", presup: "5000", estado: "Idea" },
];
function CampanasMarketing({ columnas, filas, editable, onCrear, onGuardar, onBorrar }: {
  columnas: Columna[]; filas: Fila[]; editable: boolean;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const set = (f: Fila, k: string, v: string) => onGuardar(f.id, { ...f.datos, [k]: v }, f);
  const colEstado = columnas.find((c) => c.key === "estado");
  const colInicio = columnas.find((c) => c.tipo === "fecha");
  const colPresup = columnas.find((c) => c.tipo === "money");
  const hayFilas = filas.length > 0;
  const base = hayFilas ? filas : ghostFilas(EJ_CAMPANAS);

  return (
    <div className="mktc-wrap">
      {!hayFilas && editable && <AdoptarEjemplos ejemplos={EJ_CAMPANAS} onCrear={onCrear} />}
      <div className="mktc-grid">
        {base.map((f) => {
          const gh = esGhost(f); const ed = editable && !gh;
          return (
            <div key={f.id} className={`mktc-card ${gh ? "cp-ghost" : ""}`}>
              {gh && <span className="cp-ej-chip">{t("ejChip")}</span>}
              <div className="mktc-head">
                {ed
                  ? <input className="mktc-name" defaultValue={gVal(f, "campana")} placeholder={gLbl(columnas, "campana")} onBlur={(e) => set(f, "campana", e.target.value)} />
                  : <span className="mktc-name">{gVal(f, "campana") || t("untitled")}</span>}
                {ed && <button className="hp-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>}
              </div>
              {(ed || gVal(f, "objetivo")) ? (
                <textarea className="mktc-obj" defaultValue={stripHtml(gVal(f, "objetivo"))} placeholder={ed ? gLbl(columnas, "objetivo") : ""} readOnly={!ed} rows={2} onBlur={(e) => set(f, "objetivo", e.target.value)} />
              ) : null}
              <div className="mktc-meta">
                {(ed || gVal(f, "canal")) ? <input className="mktc-canal" defaultValue={gVal(f, "canal")} placeholder={gLbl(columnas, "canal")} readOnly={!ed} onBlur={(e) => set(f, "canal", e.target.value)} /> : null}
                {colInicio && (ed
                  ? <input className="mktc-fecha" type="date" defaultValue={gVal(f, colInicio.key)} onBlur={(e) => set(f, colInicio.key, e.target.value)} />
                  : gVal(f, colInicio.key) ? <span className="mktc-fecha">{gVal(f, colInicio.key)}</span> : null)}
              </div>
              <div className="mktc-bottom">
                {colPresup && (ed
                  ? <span className="mktc-presup-wrap"><input className="mktc-presup-in" type="number" defaultValue={gVal(f, colPresup.key)} placeholder="0" onBlur={(e) => set(f, colPresup.key, e.target.value)} /><span>€</span></span>
                  : gVal(f, colPresup.key) ? <span className="mktc-presup">{cpMoney(gVal(f, colPresup.key))}</span> : <span />)}
                {colEstado && <EstadoSeg valor={gVal(f, "estado")} opciones={colEstado.opciones ?? []} onPick={(v) => set(f, "estado", v)} editable={ed} color />}
              </div>
            </div>
          );
        })}
      </div>
      {editable && hayFilas && <div className="hp-actions"><button className="cp-btn cp-btn-acc" onClick={() => onCrear()}>{t("addCampaign")}</button></div>}
    </div>
  );
}

// ---- Difusión: directorio de medios con temperatura de relación ----
const EJ_MEDIOS: Ejemplo[] = [
  { medio: "Diario de la Costa", tipo: "Prensa", contacto: "Rosa Lima", email: "rosa@diariocosta.es", relacion: "Confirmado" },
  { medio: "Radio Norte", tipo: "Radio", contacto: "Jon Aranda", email: "jon@radionorte.es", relacion: "Contactado" },
  { medio: "@cinefila", tipo: "Influencer", contacto: "—", email: "dm", relacion: "Frío" },
];
function PrensaMedios({ columnas, filas, editable, onCrear, onGuardar, onBorrar }: {
  columnas: Columna[]; filas: Fila[]; editable: boolean;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const set = (f: Fila, k: string, v: string) => onGuardar(f.id, { ...f.datos, [k]: v }, f);
  const colTipo = columnas.find((c) => c.key === "tipo");
  const colRel = columnas.find((c) => c.key === "relacion");
  const hayFilas = filas.length > 0;
  const base = hayFilas ? filas : ghostFilas(EJ_MEDIOS);
  const relTono = (v: string) => /confirmad/i.test(v) ? "tono-ok" : /contactad/i.test(v) ? "tono-warn" : "tono-bad";

  return (
    <div className="dmed-wrap">
      {!hayFilas && editable && <AdoptarEjemplos ejemplos={EJ_MEDIOS} onCrear={onCrear} />}
      <div className="dmed-grid">
        {base.map((f) => {
          const gh = esGhost(f); const ed = editable && !gh;
          return (
            <div key={f.id} className={`dmed-card ${colRel ? relTono(gVal(f, "relacion")) : ""} ${gh ? "cp-ghost" : ""}`}>
              {gh && <span className="cp-ej-chip">{t("ejChip")}</span>}
              <div className="dmed-head">
                {ed
                  ? <input className="dmed-medio" defaultValue={gVal(f, "medio")} placeholder={gLbl(columnas, "medio")} onBlur={(e) => set(f, "medio", e.target.value)} />
                  : <span className="dmed-medio">{gVal(f, "medio") || t("untitled")}</span>}
                {colTipo && <EstadoSeg valor={gVal(f, "tipo")} opciones={colTipo.opciones ?? []} onPick={(v) => set(f, "tipo", v)} editable={ed} chip />}
                {ed && <button className="hp-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>}
              </div>
              <div className="dmed-contacto">
                {(ed || gVal(f, "contacto")) ? <input className="dmed-cont-in" defaultValue={gVal(f, "contacto")} placeholder={gLbl(columnas, "contacto")} readOnly={!ed} onBlur={(e) => set(f, "contacto", e.target.value)} /> : null}
                {(ed || gVal(f, "email")) ? <input className="dmed-email" defaultValue={gVal(f, "email")} placeholder={gLbl(columnas, "email")} readOnly={!ed} onBlur={(e) => set(f, "email", e.target.value)} /> : null}
              </div>
              {colRel && <div className="dmed-foot"><span className="dmed-rel-lbl">{colRel.label}</span><EstadoSeg valor={gVal(f, "relacion")} opciones={colRel.opciones ?? []} onPick={(v) => set(f, "relacion", v)} editable={ed} color /></div>}
            </div>
          );
        })}
      </div>
      {editable && hayFilas && <div className="hp-actions"><button className="cp-btn cp-btn-acc" onClick={() => onCrear()}>{t("addMedia")}</button></div>}
    </div>
  );
}

// ---- Distribución: festivales con cuenta atrás de deadline ----
const EJ_FESTIVALES: Ejemplo[] = [
  { festival: "San Sebastián", categoria: "Sección oficial", deadline: "2026-06-30", cuota: "75", prioridad: "Alta", estado: "Inscrito" },
  { festival: "Berlinale", categoria: "Panorama", deadline: "2026-11-15", cuota: "60", prioridad: "Alta", estado: "Objetivo" },
  { festival: "Málaga", categoria: "Largometraje", deadline: "2026-12-01", cuota: "40", prioridad: "Media", estado: "Objetivo" },
];
function Festivales({ columnas, filas, editable, onCrear, onGuardar, onBorrar }: {
  columnas: Columna[]; filas: Fila[]; editable: boolean;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const set = (f: Fila, k: string, v: string) => onGuardar(f.id, { ...f.datos, [k]: v }, f);
  const colDeadline = columnas.find((c) => c.tipo === "fecha");
  const colCuota = columnas.find((c) => c.tipo === "money");
  const colPrioridad = columnas.find((c) => c.key === "prioridad");
  const colEstado = columnas.find((c) => c.key === "estado");
  const hayFilas = filas.length > 0;
  const base = hayFilas ? filas : ghostFilas(EJ_FESTIVALES);
  const sorted = [...base].sort((a, b) => (gVal(a, colDeadline?.key ?? "deadline") || "9").localeCompare(gVal(b, colDeadline?.key ?? "deadline") || "9"));
  const dias = (d: string) => { if (!d) return null; const ms = new Date(d).getTime(); if (isNaN(ms)) return null; return Math.ceil((ms - Date.now()) / 86400000); };

  return (
    <div className="fest-wrap">
      {!hayFilas && editable && <AdoptarEjemplos ejemplos={EJ_FESTIVALES} onCrear={onCrear} />}
      <div className="fest-grid">
        {sorted.map((f) => {
          const gh = esGhost(f); const ed = editable && !gh;
          const dl = colDeadline ? gVal(f, colDeadline.key) : "";
          const d = dias(dl);
          const dcls = d == null ? "" : d < 0 ? "tono-bad" : d <= 14 ? "tono-warn" : "tono-ok";
          return (
            <div key={f.id} className={`fest-card ${gh ? "cp-ghost" : ""}`}>
              {gh && <span className="cp-ej-chip">{t("ejChip")}</span>}
              <div className="fest-head">
                {ed
                  ? <input className="fest-name" defaultValue={gVal(f, "festival")} placeholder={gLbl(columnas, "festival")} onBlur={(e) => set(f, "festival", e.target.value)} />
                  : <span className="fest-name">{gVal(f, "festival") || t("untitled")}</span>}
                {colPrioridad && <EstadoSeg valor={gVal(f, "prioridad")} opciones={colPrioridad.opciones ?? []} onPick={(v) => set(f, "prioridad", v)} editable={ed} chip color />}
                {ed && <button className="hp-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>}
              </div>
              {(ed || gVal(f, "categoria")) ? <input className="fest-cat" defaultValue={gVal(f, "categoria")} placeholder={gLbl(columnas, "categoria")} readOnly={!ed} onBlur={(e) => set(f, "categoria", e.target.value)} /> : null}
              <div className="fest-deadline">
                {colDeadline && (ed
                  ? <input className="fest-dl-in" type="date" defaultValue={dl} onBlur={(e) => set(f, colDeadline.key, e.target.value)} />
                  : dl ? <span className="fest-dl">{dl}</span> : null)}
                {d != null && !ed && <span className={`fest-count ${dcls}`}>{d < 0 ? t("closed") : t("inDays", { n: d })}</span>}
              </div>
              <div className="fest-bottom">
                {colCuota && (ed
                  ? <span className="fest-cuota-wrap"><input className="fest-cuota-in" type="number" defaultValue={gVal(f, colCuota.key)} placeholder="0" onBlur={(e) => set(f, colCuota.key, e.target.value)} /><span>€</span></span>
                  : gVal(f, colCuota.key) ? <span className="fest-cuota">{cpMoney(gVal(f, colCuota.key))}</span> : <span />)}
                {colEstado && <EstadoSeg valor={gVal(f, "estado")} opciones={colEstado.opciones ?? []} onPick={(v) => set(f, "estado", v)} editable={ed} color />}
              </div>
            </div>
          );
        })}
      </div>
      {editable && hayFilas && <div className="hp-actions"><button className="cp-btn cp-btn-acc" onClick={() => onCrear()}>{t("addFestival")}</button></div>}
    </div>
  );
}

// ---- Making of: calendario de publicaciones (bilingüe) ----
const EJ_PUBLICACIONES: Ejemplo[] = [
  { fecha: "2026-10-01", canal: "Instagram", pieza: "Teaser faro", copy_es: "La luz lleva tres noches apagada. Muy pronto.", copy_en: "The light's been out for three nights. Coming soon.", imagen_principal: "", hashtags: "#MareaOscura #cine", plataforma_principal: "Instagram", resultado_alcance: "24000", estado: "Programado" },
  { fecha: "2026-10-05", canal: "TikTok", pieza: "BTS amanecer", copy_es: "Rodar el amanecer real. Sin trucos.", copy_en: "Shooting the real sunrise. No tricks.", imagen_principal: "", hashtags: "#BTS #filmmaking", plataforma_principal: "TikTok", resultado_alcance: "51000", estado: "Borrador" },
];
function CalendarioPublicaciones({ columnas, filas, editable, departamento, herramientaId, onCrear, onGuardar, onBorrar }: {
  columnas: Columna[]; filas: Fila[]; editable: boolean; departamento: string; herramientaId: string;
  onCrear: (datos?: Record<string, string>) => void;
  onGuardar: (id: string, datos: Record<string, string>, filaActual?: Fila) => void;
  onBorrar: (id: string) => void;
}) {
  const t = useTranslations("hp");
  const set = (f: Fila, k: string, v: string) => onGuardar(f.id, { ...f.datos, [k]: v }, f);
  const colFecha = columnas.find((c) => c.tipo === "fecha");
  const colFoto = columnas.find((c) => c.tipo === "archivo");
  const colPlat = columnas.find((c) => c.key === "plataforma_principal");
  const colEstado = columnas.find((c) => c.key === "estado");
  const colAlcance = columnas.find((c) => c.key === "resultado_alcance");
  const hayFilas = filas.length > 0;
  const base = hayFilas ? filas : ghostFilas(EJ_PUBLICACIONES);
  const sorted = [...base].sort((a, b) => (gVal(a, colFecha?.key ?? "fecha") || "").localeCompare(gVal(b, colFecha?.key ?? "fecha") || ""));

  return (
    <div className="mopub-wrap">
      {!hayFilas && editable && <AdoptarEjemplos ejemplos={EJ_PUBLICACIONES} onCrear={onCrear} />}
      <div className="mopub-grid">
        {sorted.map((f) => {
          const gh = esGhost(f); const ed = editable && !gh;
          return (
            <div key={f.id} className={`mopub-card ${gh ? "cp-ghost" : ""}`}>
              {gh && <span className="cp-ej-chip">{t("ejChip")}</span>}
              <div className="mopub-photo">
                {colFoto && !gh ? <ArchivoCell path={gVal(f, colFoto.key)} editable={ed} departamento={departamento} herramientaId={herramientaId} filaId={f.id} colKey={colFoto.key} onSave={(v) => set(f, colFoto.key, v)} /> : <span className="mopub-photo-ph hex" />}
              </div>
              <div className="mopub-body">
                <div className="mopub-top">
                  {colFecha && (ed ? <input className="mopub-fecha" type="date" defaultValue={gVal(f, colFecha.key)} onBlur={(e) => set(f, colFecha.key, e.target.value)} /> : <span className="mopub-fecha">{gVal(f, colFecha.key)}</span>)}
                  {colPlat && <EstadoSeg valor={gVal(f, "plataforma_principal")} opciones={colPlat.opciones ?? []} onPick={(v) => set(f, "plataforma_principal", v)} editable={ed} chip />}
                  {ed && <button className="hp-del" onClick={() => onBorrar(f.id)} title={t("delete")}>✕</button>}
                </div>
                {ed
                  ? <input className="mopub-pieza" defaultValue={gVal(f, "pieza")} placeholder={gLbl(columnas, "pieza")} onBlur={(e) => set(f, "pieza", e.target.value)} />
                  : gVal(f, "pieza") ? <div className="mopub-pieza">{gVal(f, "pieza")}</div> : null}
                <div className="mopub-copies">
                  <label className="mopub-copy"><span>ES</span><textarea defaultValue={stripHtml(gVal(f, "copy_es"))} placeholder={ed ? "Copy español…" : ""} readOnly={!ed} rows={2} onBlur={(e) => set(f, "copy_es", e.target.value)} /></label>
                  <label className="mopub-copy"><span>EN</span><textarea defaultValue={stripHtml(gVal(f, "copy_en"))} placeholder={ed ? "English copy…" : ""} readOnly={!ed} rows={2} onBlur={(e) => set(f, "copy_en", e.target.value)} /></label>
                </div>
                {(ed || gVal(f, "hashtags")) ? <input className="mopub-hashtags" defaultValue={gVal(f, "hashtags")} placeholder={gLbl(columnas, "hashtags")} readOnly={!ed} onBlur={(e) => set(f, "hashtags", e.target.value)} /> : null}
                <div className="mopub-foot">
                  {colAlcance && (gVal(f, "resultado_alcance") || ed) ? <span className="mopub-alcance">{gVal(f, "resultado_alcance") ? Number(gVal(f, "resultado_alcance")).toLocaleString("es-ES") : "—"} <em>{t("reach")}</em></span> : <span />}
                  {colEstado && <EstadoSeg valor={gVal(f, "estado")} opciones={colEstado.opciones ?? []} onPick={(v) => set(f, "estado", v)} editable={ed} color />}
                </div>
              </div>
            </div>
          );
        })}
      </div>
      {editable && hayFilas && <div className="hp-actions"><button className="cp-btn cp-btn-acc" onClick={() => onCrear()}>{t("addPost")}</button></div>}
    </div>
  );
}

function Firma({ fila }: { fila: Fila }) {
  const t = useTranslations("hp");
  const vis = fila.visionado_por ?? [];
  return (
    <span className="hp-firma">
      <Icon name="pencil" size={12} /> {fila.editor_nombre ?? fila.autor_nombre ?? "—"} · {timeAgo(fila.updated_at, t)}
      {vis.length > 0 && <> · <Icon name="eye" size={12} /> {vis.map((v) => v.usuario).join(", ")}</>}
    </span>
  );
}
