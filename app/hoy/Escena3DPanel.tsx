"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { createClient } from "@/lib/supabase/client";
import { HERRAMIENTA_POR_ID } from "../herramientas";
import Icon, { type IconName } from "../components/Icon";

// Mismo mapa real de acento por departamento que EquipoPanel.tsx (DEPTO_HEX)
// — nunca un color inventado fuera del sistema de diseño.
const DEPTO_HEX: Record<string, string> = {
  "Dirección": "#9EEE6A",
  "Producción": "#19CBE6",
  "Reparto": "#F4F4F6",
  "Fotografía": "#1F7DE2",
  "Guion": "#F5E26A",
  "Arte": "#F37FB5",
  "Sonido": "#E6B019",
};

const ICONO_CARA: Record<string, IconName> = {
  resumen: "layout",
  guion: "book",
  fotografia: "camera",
  storyboard: "image",
  "plan-rodaje": "calendar",
  "horarios-1ad": "clock",
  reparto: "users",
  vestuario: "palette",
  continuidad: "eye",
  sonido: "sound",
  luces: "sun",
};

type DialogoLinea = { personaje: string; parentetico?: string; texto: string };

type Escena = {
  id: string;
  numero: number;
  int_ext: string | null;
  lugar: string | null;
  dia_noche: string | null;
  encabezado: string;
  descripcion: string | null;
  personajes: string[];
  dialogo: DialogoLinea[];
  estado: string;
};

type Plano = {
  id: string;
  escena: string;
  plano: string;
  tipo: string | null;
  mov_camara: string | null;
  lente: string | null;
  descripcion: string;
  notas: string | null;
};

type Propuesta = {
  departamento: string;
  herramienta_id: string;
  datos: Record<string, string>;
};

type SetupHorario1AD = {
  id: string;
  escena_setup?: string;
  cargo?: string;
  hora_prevista_wrap?: string;
  hora_real_wrap?: string;
  overtime?: string;
};
type DeptoHorario1AD = { nombre?: string; setups?: SetupHorario1AD[] };

// dir-control-horarios-1ad (RONDA 2, 25/11) no tiene un campo "escena" plano
// — es panel bespoke con datos.departamentos (JSON) → setups[].escena_setup
// por cita. El matching genérico de 3 claves (CAMPOS_ESCENA) no lo alcanza
// sin falsos positivos, así que esta cara busca directo en esa estructura
// real en vez de adivinar o inventar un campo nuevo.
function setupsDeEscena(datos: Record<string, unknown>, numero: number): SetupHorario1AD[] {
  let deptos: DeptoHorario1AD[] = [];
  try {
    const raw = (datos as { departamentos?: unknown }).departamentos;
    deptos = typeof raw === "string" ? JSON.parse(raw) : Array.isArray(raw) ? (raw as DeptoHorario1AD[]) : [];
  } catch {
    deptos = [];
  }
  const match: SetupHorario1AD[] = [];
  for (const d of deptos) {
    for (const s of d.setups ?? []) {
      if (tokensNumericos(s.escena_setup ?? "").includes(String(numero))) {
        match.push({ ...s, cargo: s.cargo ? (d.nombre ? `${s.cargo} (${d.nombre})` : s.cargo) : d.nombre });
      }
    }
  }
  return match;
}

const CAMPOS_ESCENA = ["escena", "escenas", "secuencia"];

function tokensNumericos(s: string): string[] {
  return s.match(/\d+/g) ?? [];
}

function propuestaDeEscena(datos: Record<string, string>, numero: number): boolean {
  const refs = CAMPOS_ESCENA.map((k) => datos[k] ?? "").join(" ");
  return tokensNumericos(refs).includes(String(numero));
}

function resumenPropuesta(p: Propuesta): string {
  const h = HERRAMIENTA_POR_ID[p.herramienta_id];
  const cols = h?.columnas ?? [];
  const partes = cols
    .filter((c) => !CAMPOS_ESCENA.includes(c.key))
    .map((c) => (p.datos[c.key] ?? "").trim())
    .filter(Boolean);
  return partes.slice(0, 4).join(" · ");
}

// Las 10 caras del cubo. "guion"/"reparto"/"fotografia" leen directo de
// escenas/planos; el resto son genéricas: filtran las propuestas (filas de
// herramienta_filas de cualquier departamento) por los herramienta_id dados,
// mismo mecanismo ya usado por EscenasPanel — no inventa una fuente nueva.
type CaraDef = {
  id: string;
  label: string;
  depto: string;
  kind: "resumen" | "guion" | "fotografia" | "reparto" | "horarios1ad" | "generica" | "storyboard" | "moodboard";
  herramientaIds?: string[];
};

const CARAS: CaraDef[] = [
  { id: "resumen", label: "Resumen", depto: "General", kind: "resumen" },
  { id: "guion", label: "Guion", depto: "Guion", kind: "guion" },
  { id: "fotografia", label: "Fotografía", depto: "Fotografía", kind: "fotografia" },
  { id: "storyboard", label: "Storyboard", depto: "Fotografía", kind: "storyboard", herramientaIds: ["foto-guion-tecnico"] },
  { id: "plan-rodaje", label: "Plan de rodaje", depto: "Producción", kind: "generica", herramientaIds: ["gen-plan-rodaje"] },
  { id: "horarios-1ad", label: "Horarios del día", depto: "Dirección", kind: "horarios1ad", herramientaIds: ["dir-control-horarios-1ad"] },
  { id: "reparto", label: "Reparto", depto: "Reparto", kind: "reparto" },
  { id: "vestuario", label: "Vestuario / Maquillaje", depto: "Arte", kind: "moodboard", herramientaIds: ["vest-desglose-escenas", "maq-desglose-escenas"] },
  { id: "continuidad", label: "Continuidad", depto: "Dirección", kind: "generica", herramientaIds: ["dir-continuidad-foto"] },
  { id: "sonido", label: "Sonido", depto: "Sonido", kind: "generica", herramientaIds: ["son-plan-directo"] },
  { id: "luces", label: "Planta de luces", depto: "Fotografía", kind: "generica", herramientaIds: ["luz-plan-iluminacion"] },
];

// Siluetas simples por tipo de plano — no es una foto real, es una
// composición SVG que le da al storyboard algo que "mirar" en vez de texto
// plano (pedido explícito de Nico, ronda 6: "necesito ver, aunque sean
// imágenes inventadas, cómo se va a previsualizar esa información").
function SiluetaPlano({ tipo, movimiento }: { tipo: string; movimiento: string }) {
  const t = tipo.toLowerCase();
  const esPrimerPlano = t.includes("primer") || t.includes("close") || t.includes("detalle");
  const esGeneral = t.includes("general") || t.includes("gran");
  const esMedio = t.includes("medio") || t.includes("americano");
  return (
    <svg viewBox="0 0 160 90" className="e3d-sb-silueta" aria-hidden="true">
      <rect x="0" y="0" width="160" height="90" fill="var(--hl1)" />
      {esGeneral && <rect x="10" y="55" width="140" height="25" fill="var(--hl2)" />}
      {esPrimerPlano ? (
        <circle cx="80" cy="45" r="30" fill="var(--cara-acc)" opacity="0.55" />
      ) : esMedio ? (
        <rect x="55" y="15" width="50" height="70" rx="18" fill="var(--cara-acc)" opacity="0.55" />
      ) : (
        <>
          <circle cx="60" cy="40" r="10" fill="var(--cara-acc)" opacity="0.55" />
          <rect x="52" y="50" width="16" height="30" fill="var(--cara-acc)" opacity="0.4" />
          {esGeneral && (
            <>
              <circle cx="100" cy="42" r="8" fill="var(--cara-acc)" opacity="0.4" />
              <rect x="93" y="50" width="14" height="26" fill="var(--cara-acc)" opacity="0.3" />
            </>
          )}
        </>
      )}
      {movimiento.toLowerCase().includes("travelling") && (
        <path d="M8 10 L20 10 L14 2 M8 10 L14 18" stroke="var(--cara-acc)" strokeWidth="2" fill="none" />
      )}
      {movimiento.toLowerCase().includes("panoramica") && (
        <path d="M140 10 a 10 10 0 0 1 10 10" stroke="var(--cara-acc)" strokeWidth="2" fill="none" />
      )}
    </svg>
  );
}

const N = CARAS.length;
const ANGULO = 360 / N;

export default function Escena3DPanel({ departamento }: { departamento: string }) {
  const t = useTranslations("escenas");
  const [escenas, setEscenas] = useState<Escena[]>([]);
  const [planos, setPlanos] = useState<Plano[]>([]);
  const [propuestas, setPropuestas] = useState<Propuesta[]>([]);
  const [loading, setLoading] = useState(true);
  const [numeroEscena, setNumeroEscena] = useState<number | null>(null);
  const [activo, setActivo] = useState(0);
  const [radio, setRadio] = useState(220);
  const [filtroEscena, setFiltroEscena] = useState("");
  const [pulso, setPulso] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const ruletaRef = useRef<HTMLDivElement>(null);
  const cardRefs = useRef<Record<number, HTMLButtonElement | null>>({});
  const ruletaScrollTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const centrandoProgramaticamente = useRef(false);

  const load = useCallback(async () => {
    const projectId = localStorage.getItem("cinepack-proyecto-id");
    if (!projectId) {
      setLoading(false);
      return;
    }
    const supabase = createClient();
    const [{ data: esc }, { data: pl }, { data: prop }] = await Promise.all([
      supabase.from("escenas").select("*").eq("project_id", projectId)
        .order("orden", { ascending: true }).order("numero", { ascending: true }),
      supabase.from("planos").select("*").eq("project_id", projectId),
      supabase.from("herramienta_filas").select("departamento, herramienta_id, datos").eq("project_id", projectId),
    ]);
    setEscenas(esc ?? []);
    setPlanos(pl ?? []);
    setPropuestas((prop ?? []) as Propuesta[]);
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (escenas.length > 0 && numeroEscena === null) setNumeroEscena(escenas[0].numero);
  }, [escenas, numeroEscena]);

  // Radio del cubo: depende del ancho real de la cara para que no se vea
  // "flotando" en ningún viewport (fórmula estándar de carrusel poligonal).
  useEffect(() => {
    const calc = () => {
      const w = stageRef.current?.clientWidth ?? 320;
      const anchoCara = Math.min(w - 32, 420);
      setRadio(Math.round(anchoCara / (2 * Math.tan(Math.PI / N))));
    };
    calc();
    window.addEventListener("resize", calc);
    return () => window.removeEventListener("resize", calc);
  }, []);

  const escena = escenas.find((e) => e.numero === numeroEscena) ?? null;

  // Filtro real por número, encabezado o localización — para no obligar a
  // scrollear una lista plana cuando el guion tiene muchas escenas.
  const escenasFiltradas = useMemo(() => {
    const q = filtroEscena.trim().toLowerCase();
    if (!q) return escenas;
    return escenas.filter(
      (e) =>
        String(e.numero).includes(q) ||
        e.encabezado?.toLowerCase().includes(q) ||
        e.lugar?.toLowerCase().includes(q)
    );
  }, [escenas, filtroEscena]);

  // Pulso de entrada: un breve destello del cubo cada vez que se cambia de
  // escena, para que el cambio se sienta como un evento real y no un simple
  // refresco de datos — el eje "dinamismo" que exigió Nico.
  useEffect(() => {
    if (numeroEscena === null) return;
    setPulso(true);
    const t = setTimeout(() => setPulso(false), 420);
    return () => clearTimeout(t);
  }, [numeroEscena]);

  // Navegación por teclado (← →) para no depender solo de tocar una pestaña
  // o un botón — nunca cuando el foco está en un campo de texto (el buscador
  // de escena, u otro input de la página).
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      const tag = (ev.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (ev.key === "ArrowRight") setActivo((a) => (a + 1) % N);
      else if (ev.key === "ArrowLeft") setActivo((a) => (a - 1 + N) % N);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Ruleta de escenas (rebote de Nico, 28/11: "scroll horizontal al iniciar
  // para ir pasando por las escenas como si fuera una ruleta"). La tarjeta
  // activa queda centrada (scroll-snap-align:center) y el usuario puede
  // arrastrar/deslizar con el dedo o el trackpad para pasar de escena sin
  // tocar nada — el scroll nativo hace el snap, este efecto solo detecta
  // cuál tarjeta quedó centrada cuando el scroll se asienta y actualiza el
  // estado real (no es decorativo: cambia la escena de verdad).
  const centrarEscena = useCallback((numero: number, smooth: boolean) => {
    const el = cardRefs.current[numero];
    if (!el) return;
    centrandoProgramaticamente.current = true;
    el.scrollIntoView({ behavior: smooth ? "smooth" : "auto", inline: "center", block: "nearest" });
    window.setTimeout(() => { centrandoProgramaticamente.current = false; }, smooth ? 500 : 50);
  }, []);

  useEffect(() => {
    const rail = ruletaRef.current;
    if (!rail) return;
    const onScroll = () => {
      if (centrandoProgramaticamente.current) return;
      if (ruletaScrollTimeout.current) clearTimeout(ruletaScrollTimeout.current);
      ruletaScrollTimeout.current = setTimeout(() => {
        const railRect = rail.getBoundingClientRect();
        const centroRail = railRect.left + railRect.width / 2;
        let masCercana: { numero: number; dist: number } | null = null;
        for (const [numStr, el] of Object.entries(cardRefs.current)) {
          if (!el) continue;
          const r = el.getBoundingClientRect();
          const centroCard = r.left + r.width / 2;
          const dist = Math.abs(centroCard - centroRail);
          if (!masCercana || dist < masCercana.dist) masCercana = { numero: Number(numStr), dist };
        }
        if (masCercana && masCercana.numero !== numeroEscena) setNumeroEscena(masCercana.numero);
      }, 110);
    };
    rail.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      rail.removeEventListener("scroll", onScroll);
      if (ruletaScrollTimeout.current) clearTimeout(ruletaScrollTimeout.current);
    };
  }, [numeroEscena]);

  // Si la escena activa cambió por otra vía (buscador, click directo, carga
  // inicial), recentrar la ruleta para que siempre refleje la selección real.
  useEffect(() => {
    if (numeroEscena === null) return;
    centrarEscena(numeroEscena, true);
  }, [numeroEscena, centrarEscena]);

  const propuestasEscena = useMemo(() => {
    if (!escena) return [];
    return propuestas.filter((p) => propuestaDeEscena(p.datos, escena.numero));
  }, [propuestas, escena]);

  const planosEscena = useMemo(
    () => (escena ? planos.filter((p) => p.escena === String(escena.numero)) : []),
    [planos, escena]
  );

  const setupsHorarios1ad = useMemo(() => {
    if (!escena) return [];
    const filas = propuestas.filter((p) => p.herramienta_id === "dir-control-horarios-1ad");
    return filas.flatMap((f) => setupsDeEscena(f.datos, escena.numero));
  }, [propuestas, escena]);

  // Qué caras tienen contenido real para esta escena — para el punto de
  // las pestañas de acceso directo (objetivo: ver de un vistazo qué vale
  // la pena abrir, antes de entrar a esa cara).
  const tieneDatos = useMemo(() => {
    const map: Record<string, boolean> = {};
    for (const c of CARAS) {
      if (c.kind === "resumen") map[c.id] = false; // la cara de resumen no necesita el punto, siempre está
      else if (c.kind === "guion") map[c.id] = !!escena && escena.dialogo?.length > 0;
      else if (c.kind === "fotografia") map[c.id] = planosEscena.length > 0;
      else if (c.kind === "horarios1ad") map[c.id] = setupsHorarios1ad.length > 0;
      else if (c.kind === "reparto") map[c.id] = !!escena && (escena.personajes?.length ?? 0) > 0;
      else map[c.id] = propuestasEscena.some((p) => (c.herramientaIds ?? []).includes(p.herramienta_id));
    }
    return map;
  }, [escena, planosEscena, setupsHorarios1ad, propuestasEscena]);

  const irA = (idx: number) => {
    if (idx === activo) return;
    setActivo(idx);
  };

  const rotY = -activo * ANGULO;
  // Duración del giro: proporcional a cuántas caras cruza, para que un
  // acceso directo lejano se sienta como "la rueda gira rápido" en vez de
  // tele-transportarse — nunca más de ~1.1s para no sentirse lento.
  const [anguloAnterior, setAnguloAnterior] = useState(0);
  const prevActivoRef = useRef(0);
  useEffect(() => {
    const saltos = Math.min(
      Math.abs(activo - prevActivoRef.current),
      N - Math.abs(activo - prevActivoRef.current)
    );
    prevActivoRef.current = activo;
    setAnguloAnterior(saltos);
  }, [activo]);
  const duracionMs = Math.min(300 + anguloAnterior * 90, 1100);

  if (loading) return <p className="cons-text">{t("loading")}</p>;

  if (escenas.length === 0) {
    return (
      <div className="soon-box">
        <span className="hex"></span>
        <h4>{t("noScenesTitle")}</h4>
        <p>{t("noScenesDesc", { name: "Escena 3D", script: "Guion", dept: departamento })}</p>
      </div>
    );
  }

  return (
    <div className="e3d-wrap">
      <div className="e3d-selector">
        <div className="e3d-buscador">
          <Icon name="search" size={14} />
          <input
            type="text"
            placeholder="Buscar escena por número, encabezado o lugar…"
            value={filtroEscena}
            onChange={(ev) => setFiltroEscena(ev.target.value)}
            aria-label="Buscar escena"
          />
        </div>
        <div className="e3d-ruleta-wrap">
          <div className="e3d-ruleta-fade e3d-ruleta-fade-l" aria-hidden />
          <div className="e3d-ruleta" ref={ruletaRef} role="listbox" aria-label="Ruleta de escenas — deslizá para pasar de escena">
            {escenasFiltradas.length === 0 ? (
              <span className="e3d-escena-sin-resultados">Sin escenas que coincidan con &quot;{filtroEscena}&quot;.</span>
            ) : (
              escenasFiltradas.map((e) => {
                const esDia = (e.dia_noche ?? "").toLowerCase().startsWith("d");
                return (
                  <button
                    key={e.id}
                    ref={(el) => { cardRefs.current[e.numero] = el; }}
                    role="option"
                    aria-selected={e.numero === numeroEscena}
                    className={`e3d-ruleta-card ${e.numero === numeroEscena ? "on" : ""} ${esDia ? "dia" : "noche"}`}
                    onClick={() => { setNumeroEscena(e.numero); centrarEscena(e.numero, true); }}
                  >
                    <span className="e3d-ruleta-n">{e.numero}</span>
                    <b className="e3d-ruleta-encabezado">{e.encabezado}</b>
                    <small className="e3d-ruleta-meta">{e.int_ext ?? ""} · {e.dia_noche ?? ""}</small>
                    <small className="e3d-ruleta-lugar">{e.lugar ?? ""}</small>
                  </button>
                );
              })
            )}
          </div>
          <div className="e3d-ruleta-fade e3d-ruleta-fade-r" aria-hidden />
        </div>
      </div>

      <div className="e3d-shortcuts" role="tablist" aria-label="Acceso directo por departamento">
        {CARAS.map((c, i) => (
          <button
            key={c.id}
            role="tab"
            aria-selected={i === activo}
            className={`e3d-shortcut ${i === activo ? "on" : ""}`}
            onClick={() => irA(i)}
            style={{ "--cara-acc": DEPTO_HEX[c.depto] ?? "var(--acc)" } as React.CSSProperties}
          >
            <Icon name={ICONO_CARA[c.id]} size={14} />
            {c.label}
            {tieneDatos[c.id] && <span className="e3d-shortcut-dot" aria-label="Con contenido" />}
          </button>
        ))}
      </div>

      <div className="e3d-stage" ref={stageRef}>
        <div className="e3d-glow" style={{ "--cara-acc": DEPTO_HEX[CARAS[activo].depto] ?? "var(--acc)" } as React.CSSProperties} />
        <div
          className={`e3d-cube ${pulso ? "pulso" : ""}`}
          style={{
            transform: `translateZ(-${radio}px) rotateY(${rotY}deg)`,
            transition: `transform ${duracionMs}ms cubic-bezier(.22,.9,.25,1)`,
          }}
        >
          {CARAS.map((c, i) => {
            // Con 10 caras (36° entre sí), más de una queda "de frente" a la
            // vez dentro de los ±90° que backface-visibility no oculta — un
            // cubo de 4 caras no tiene este problema, el de 10 sí. Primer
            // intento (opacity:0.08 fijo en reposo) seguía siendo legible —
            // confirmado en QA real a 1440px, la cara vecina (36° de
            // distancia) se leía perfectamente encima de la activa. Fix de
            // raíz: en reposo la opacidad real es 0 (invisible, no solo
            // "tenue") — la transición de opacity (misma duración que el
            // giro) es lo único que deja ver un destello de las caras
            // intermedias mientras el cubo gira de verdad (el efecto que
            // pidió Nico), nunca un valor legible una vez que frena.
            const esActiva = i === activo;
            return (
            <div
              key={c.id}
              className="e3d-face"
              style={{
                transform: `rotateY(${i * ANGULO}deg) translateZ(${radio}px)`,
                opacity: esActiva ? 1 : 0,
                pointerEvents: esActiva ? "auto" : "none",
                transition: `opacity ${duracionMs}ms ease`,
                "--cara-acc": DEPTO_HEX[c.depto] ?? "var(--acc)",
              } as React.CSSProperties}
            >
              <div className="e3d-cara-head">
                <Icon name={ICONO_CARA[c.id]} size={18} />
                <span>{c.label}</span>
                <span className="e3d-cara-depto">{c.depto}</span>
              </div>
              <CaraContenido
                cara={c}
                escena={escena}
                planosEscena={planosEscena}
                propuestasEscena={propuestasEscena}
                setupsHorarios1ad={setupsHorarios1ad}
              />
            </div>
            );
          })}
        </div>
      </div>

      <div className="e3d-nav">
        <button onClick={() => irA((activo - 1 + N) % N)} aria-label="Cara anterior">‹</button>
        <span className="e3d-nav-label">{CARAS[activo].label}</span>
        <button onClick={() => irA((activo + 1) % N)} aria-label="Cara siguiente">›</button>
      </div>
    </div>
  );
}

function CaraContenido({
  cara,
  escena,
  planosEscena,
  propuestasEscena,
  setupsHorarios1ad,
}: {
  cara: CaraDef;
  escena: Escena | null;
  planosEscena: Plano[];
  propuestasEscena: Propuesta[];
  setupsHorarios1ad: SetupHorario1AD[];
}) {
  if (!escena) return <p className="e3d-vacio">Elegí una escena arriba.</p>;

  if (cara.kind === "resumen") {
    const otras = CARAS.filter((c) => c.kind !== "resumen");
    const conDatos = (c: CaraDef) => {
      if (c.kind === "guion") return escena.dialogo?.length > 0;
      if (c.kind === "fotografia") return planosEscena.length > 0;
      if (c.kind === "horarios1ad") return setupsHorarios1ad.length > 0;
      if (c.kind === "reparto") return (escena.personajes?.length ?? 0) > 0;
      return propuestasEscena.some((p) => (c.herramientaIds ?? []).includes(p.herramienta_id));
    };
    const disponibles = otras.filter(conDatos);
    return (
      <div className="e3d-resumen">
        <h5>{escena.encabezado}</h5>
        <p className="e3d-meta">{escena.int_ext} · {escena.dia_noche} · {escena.lugar}</p>
        <p className="e3d-resumen-conteo">
          <b>{disponibles.length}</b> de {otras.length} departamentos tienen contenido cargado para esta escena.
        </p>
        <div className="e3d-resumen-grid">
          {otras.map((c) => {
            const hay = conDatos(c);
            return (
              <div
                key={c.id}
                className={`e3d-resumen-item ${hay ? "con-datos" : "sin-datos"}`}
                style={{ "--cara-acc": DEPTO_HEX[c.depto] ?? "var(--acc)" } as React.CSSProperties}
              >
                <Icon name={ICONO_CARA[c.id]} size={14} />
                <span>{c.label}</span>
                {hay ? <Icon name="check" size={12} /> : <span className="e3d-resumen-dash">—</span>}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  if (cara.kind === "guion") {
    return (
      <div className="e3d-cara-body">
        <h5>{escena.encabezado}</h5>
        <p className="e3d-meta">{escena.int_ext} · {escena.dia_noche} · {escena.lugar}</p>
        {escena.descripcion && <p className="e3d-desc">{escena.descripcion}</p>}
        {escena.dialogo?.length > 0 ? (
          <ul className="e3d-dialogo">
            {escena.dialogo.slice(0, 6).map((d, i) => (
              <li key={i}><b>{d.personaje}</b>{d.parentetico ? ` (${d.parentetico})` : ""}: {d.texto}</li>
            ))}
          </ul>
        ) : (
          <p className="e3d-vacio">Sin diálogo cargado todavía para esta escena.</p>
        )}
      </div>
    );
  }

  if (cara.kind === "fotografia") {
    if (planosEscena.length === 0) {
      return <p className="e3d-vacio">Sin planos del guion técnico cargados todavía para esta escena.</p>;
    }
    return (
      <div className="e3d-cards">
        {planosEscena.map((p) => (
          <div className="e3d-card" key={p.id}>
            <b>{p.plano}</b>
            <span className="e3d-card-chips">
              <span className="e3d-chip">{p.tipo ?? "sin encuadre"}</span>
              <span className="e3d-chip">{p.mov_camara ?? "sin movimiento"}</span>
              {p.lente && <span className="e3d-chip">{p.lente}</span>}
            </span>
            {p.descripcion ? <div className="e3d-desc-chica">{p.descripcion}</div> : null}
          </div>
        ))}
      </div>
    );
  }

  if (cara.kind === "horarios1ad") {
    if (setupsHorarios1ad.length === 0) {
      return <p className="e3d-vacio">Sin horarios del día cargados todavía para esta escena.</p>;
    }
    return (
      <div className="e3d-cards">
        {setupsHorarios1ad.map((s) => (
          <div className="e3d-card" key={s.id}>
            <b>{s.cargo ?? "Sin cargo"}</b>
            <span className="e3d-card-chips">
              <span className="e3d-chip">previsto {s.hora_prevista_wrap || "?"}</span>
              <span className="e3d-chip">real {s.hora_real_wrap || "?"}</span>
              {s.overtime && <span className="e3d-chip e3d-chip-alerta">overtime: {s.overtime}</span>}
            </span>
          </div>
        ))}
      </div>
    );
  }

  if (cara.kind === "reparto") {
    if (!escena.personajes || escena.personajes.length === 0) {
      return <p className="e3d-vacio">Sin personajes asignados a esta escena todavía.</p>;
    }
    return (
      <div className="e3d-cards e3d-cards-grid">
        {escena.personajes.map((p, i) => (
          <div className="e3d-card e3d-card-persona" key={i}>
            <Icon name="users" size={14} /> {p}
          </div>
        ))}
      </div>
    );
  }

  // genérica: filtra por los herramienta_id de esta cara dentro de las
  // propuestas ya traídas para la escena.
  const filas = (cara.herramientaIds ?? []).length
    ? propuestasEscena.filter((p) => cara.herramientaIds!.includes(p.herramienta_id))
    : [];

  if (filas.length === 0) {
    return <p className="e3d-vacio">Sin {cara.label.toLowerCase()} cargado todavía para esta escena.</p>;
  }

  if (cara.kind === "storyboard") {
    return (
      <div className="e3d-sb-filmstrip">
        {filas.map((p, i) => {
          const d = p.datos;
          return (
            <div className="e3d-sb-panel" key={i}>
              <SiluetaPlano tipo={d.tipo_plano ?? ""} movimiento={d.movimiento ?? ""} />
              <div className="e3d-sb-numero">#{d.num_plano || i + 1}</div>
              <div className="e3d-sb-body">
                <p className="e3d-sb-desc">{d.descripcion_plano || "Sin descripción."}</p>
                <div className="e3d-card-chips">
                  <span className="e3d-chip">{d.tipo_plano || "sin encuadre"}</span>
                  {d.movimiento && <span className="e3d-chip">{d.movimiento}</span>}
                  {d.estado && <span className="e3d-chip">{d.estado}</span>}
                </div>
                {d.iluminacion_clave && <p className="e3d-sb-luz">💡 {d.iluminacion_clave}</p>}
              </div>
            </div>
          );
        })}
      </div>
    );
  }

  if (cara.kind === "moodboard") {
    return (
      <div className="e3d-mb-grid">
        {filas.map((p, i) => {
          const d = p.datos;
          const esMaquillaje = p.herramienta_id === "maq-desglose-escenas";
          const estadoKey = esMaquillaje ? d.estado : d.aprobado_dir;
          const desc = esMaquillaje ? d.descripcion_look : d.descripcion_completa;
          return (
            <div className="e3d-mb-swatch" key={i}>
              <div className="e3d-mb-color" />
              <div className="e3d-mb-body">
                <b>{d.personaje || "Personaje"}</b>
                <span className="e3d-mb-tag">{esMaquillaje ? "Maquillaje" : `Look ${d.look_numero || ""}`}</span>
                <p className="e3d-sb-desc">{desc || "Sin detalle cargado."}</p>
                {estadoKey && <span className="e3d-chip">{estadoKey}</span>}
                {esMaquillaje && d.efectos_especiales && d.efectos_especiales !== "Sin efectos" && (
                  <span className="e3d-chip e3d-chip-alerta">{d.efectos_especiales}</span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div className="e3d-cards">
      {filas.map((p, i) => {
        const h = HERRAMIENTA_POR_ID[p.herramienta_id];
        const cols = (h?.columnas ?? []).filter((c) => !CAMPOS_ESCENA.includes(c.key));
        return (
          <div className="e3d-card e3d-card-estructurada" key={i}>
            {cols.slice(0, 5).map((c) => {
              const v = (p.datos[c.key] ?? "").trim();
              if (!v) return null;
              return (
                <div className="e3d-card-campo" key={c.key}>
                  <span className="e3d-card-campo-label">{c.label}</span>
                  <span className="e3d-card-campo-valor">{v}</span>
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}
