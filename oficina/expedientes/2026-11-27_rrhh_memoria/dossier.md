# Memoria de RRHH — Dirección de RRHH

## 1. Resumen ejecutivo
"Memoria de RRHH" pasa de un cuadro de texto libre vacío (`tipo: "nota"`) a **una línea de tiempo institucional propia** (`MemoriaRrhhTimeline`) de decisiones y políticas, agrupada por año, con la normativa española que respalda cada decisión siempre visible (no un campo de texto más), chips de cargo/departamento afectado, contexto plegable, buscador y filtro por estado con conteos en vivo. **Ronda 2 (28/11/2026)**: la primera entrega (reutilizaba el componente genérico `DocStatusBoard`) fue rebotada por Nico — "le falta bastante... quiero que superes las expectativas... actúes como un experto en originalidad" — y se reconstruyó desde cero con un patrón propio, deliberadamente distinto del tablero agrupado que ya usan ~40 herramientas. Sin migración de base de datos.

## 2. Origen de la idea
Único ítem confirmado en `inventario.md` como "básico/vacío sin ningún trabajo en curso" tras el repaso del 26/11/2026 — el resto de las 16 herramientas originalmente vacías ya habían sido entregadas o estaban en curso. Nico pidió explícitamente este expediente para el ciclo del 27/11.

## 3. El cargo
La Dirección de RRHH es responsable de las políticas laborales del rodaje: protocolos de seguridad, condiciones especiales (menores, descansos), y decisiones que afectan a cargos o departamentos puntuales. Hoy existen herramientas operativas puntuales (listado de equipo, altas/bajas, control de horas, descansos legales, protocolo de riesgos, canal de incidencias), pero ninguna registra el histórico de **decisiones de política** tomadas y por qué — la "memoria institucional" del departamento.

## 4. Necesidades y dolores
- Sin esta herramienta, una decisión como "los turnos de un menor se limitan al horario escolar" vive solo en la cabeza de quien la tomó o en un chat perdido — no hay rastro de cuándo se decidió, con qué base legal, ni a quién afecta.
- Riesgo real: una decisión se olvida o se contradice meses después sin que nadie recuerde el motivo original.

## 5. Estado del arte
No se investigó competencia dedicada para este punto específico (herramientas de gestión de rodaje como StudioBinder/Movie Magic no tienen un módulo de "memoria de políticas de RRHH" — es una necesidad propia de producción audiovisual, no un estándar de la industria de gestión de proyectos general). **Marcado como hipótesis, no investigado a fondo por el alcance de este pase.**

## 6. Propuesta (ronda 2 — rediseño real tras el rebote)
**Por qué no un tablero agrupado**: un tablero por estado (lo que se rebotó) trata la memoria de RRHH como "una tabla más" — exactamente lo que Nico objetó. Una memoria institucional se lee cronológicamente: qué se decidió, cuándo, y por qué, en orden. Se eligió un **riel vertical tipo libro de actas**, con separadores por año, en vez de agrupar por estado como primer nivel (el estado pasa a ser un filtro, no la estructura).

Patrones de interacción nuevos, propios de esta herramienta (ninguno reciclado de otra):
- **Riel cronológico con punto de color por estado** (verde=Vigente, ámbar=En revisión, rojo=Derogada) — la memoria se lee de arriba a abajo como una línea de tiempo real, agrupada por año.
- **Normativa siempre visible como referencia con icono de libro**, nunca un campo de texto suelto entre otros — es el dato que justifica la decisión, se trata como cita, no como metadato.
- **Cargo/departamento afectado como chips**, parseados del campo real (separados por `/` o `,`) — más legible que una celda de texto, y permite más de un afectado por decisión.
- **Contexto y justificación plegado por defecto**, con un botón explícito "Ver contexto y justificación" — la memoria se hojea rápido (título + normativa + afectados) y se profundiza solo cuando hace falta, en vez de ocupar toda la tarjeta siempre.
- **Buscador + chips de filtro por estado con conteo en vivo** ("Vigente · 2", "En revisión · 1") — pensado para cuando la memoria tenga docenas de decisiones acumuladas a lo largo de un rodaje largo, no solo las 3 de ejemplo.

3 decisiones de ejemplo reales, con normativa española verificable:
- Turnos de la figurante menor limitados a horario escolar (Estatuto de los Trabajadores, art. 6 y 34).
- Protocolo de calor extremo en exteriores (Ley 31/1995 PRL, art. 14-15).
- Revisión de canal de incidencias anónimo (Ley 2/2023 de protección a los informantes) — en estado "En revisión", mostrando que no todo es definitivo.

## 7. Integración
- **Departamento**: es de uso exclusivo de Dirección de RRHH, no comparte datos con otras herramientas del mismo departamento.
- **Proyecto completo**: ninguna integración cruzada automática en esta versión — es un registro de referencia, no dispara acciones en otras herramientas.
- **Otros departamentos**: ninguna en esta versión. Posible extensión futura: vincular una decisión a una fila concreta del canal de incidencias que la originó (no implementado, fuera de alcance de este pase).

## 8. Diseño visual (ronda 2)
Capturas reales, cuenta de prueba `qa.rrhh-direccion4@mailinator.com`, proyecto `[PROYECTO TEST] La sed de los almendros`, Exclusivas → Memoria de RRHH, interactuando de verdad (búsqueda, filtro por estado, expandir contexto, alta de decisión nueva, edición y persistencia tras recarga confirmadas con Playwright antes de capturar):
![captura 390px](capturas/390px.png)
![captura 820px](capturas/820px.png)
![captura 1440px](capturas/1440px.png)

Confirmado sin scroll horizontal en los 3 anchos (`document.documentElement.scrollWidth === clientWidth`), sin errores de consola.

## 9. Especificación técnica (ronda 2)
- `app/herramientas.ts`: `rrhh-memoria` mantiene `tipo:"tabla"` con las mismas 6 columnas (decision, fecha_decision, normativa, cargo_departamento, contexto, estado) — el modelo de datos no cambió, sin migración.
- `app/hoy/HerramientaPanel.tsx`: se **saca** `"rrhh-memoria"` de `DOC_STATUS_IDS` y se agrega un componente nuevo, `MemoriaRrhhTimeline` (~230 líneas), con su propio dispatch en `tablaTieneVistaBespoke`. Usa `AdoptarEjemplos`/`ghostFilas`/`EstadoSeg` del motor compartido (mismo contrato que el resto de paneles a medida), pero la estructura visual (riel cronológico agrupado por año, buscador+filtros, normativa/afectados/contexto) es exclusiva de esta herramienta.
- `app/hoy/dashboard.css`: ~95 líneas de reglas `.hp-mem-*` nuevas (acento por tono de estado vía clases `.tono-ok/.tono-warn/.tono-bad`, siguiendo la paleta real de `cp-theme.css`).
- Motor genérico `herramienta_filas`, sin migración de base de datos.

## 10. Riesgos y preguntas abiertas
- No se investigó competencia a fondo (sección 5, marcado como hipótesis).
- No hay vínculo automático con `rrhh-incidencias` todavía — queda como mejora futura si Nico lo pide.
- **Bug transversal relacionado, no de esta herramienta**: RRHH no está en `MODULOS_BETA_ACTIVOS` en `main` real — un usuario real de RRHH no-admin no puede ver esta herramienta (ni ninguna otra del departamento) hasta que ese bug crítico, ya reportado por separado, se corrija con su propio Corte.

## 11. Fuentes
- Estatuto de los Trabajadores (Real Decreto Legislativo 2/2015).
- Ley 31/1995, de 8 de noviembre, de Prevención de Riesgos Laborales.
- Ley 2/2023, de 20 de febrero, reguladora de la protección de las personas que informen sobre infracciones normativas.
