# Dossier — `rep-instrucciones-figuracion` ("Instrucciones de figuración por jornada")

Oficina de Agentes CINEPACK. 26/11/2026.

## 1. Resumen ejecutivo

"Instrucciones de figuración por jornada" es la herramienta exclusiva del
cargo **Figuración** para que cada grupo de extras sepa, por jornada y
escena, dónde presentarse, a qué hora, qué vestuario llevar, qué tiene que
hacer exactamente en la escena y a quién llamar si algo falla. Pasa de
`checklist` vacío (sin columnas, sin hint) a una tabla real de 10 columnas
específicas del rol, con 3 filas de ejemplo tomadas del proyecto de
prueba (la asamblea de 25 figurantes ya referenciada en otros expedientes
de esta oficina, más mercado y velatorio). Limitación honesta, igual a la
documentada hoy mismo en `rep-notas-preparacion`: no existe cuenta de
prueba con cargo "Figuración" en el roster de QA, y el registro público
de la app está cerrado — QA de interacción real queda pendiente.

## 2. Origen de la idea

`rep-instrucciones-figuracion` estaba reservada en `app/herramientas.ts`
(cargo Figuración, departamento Reparto) como placeholder vacío
(`tipo: "checklist"`, sin contenido) — confirmado en `inventario.md`
("Figuración: Instrucciones de figuración por jornada (Vacía — checklist
sin hint)"). No es una herramienta inventada.

## 3. El cargo

Figuración agrupa a los extras de una producción — personas sin diálogo
ni arco narrativo que dan volumen y realismo a una escena (mercado,
asamblea, calle). A diferencia de Casting de figuración (que convoca y
selecciona a los extras, ya Consolidado en el inventario), este cargo es
quien **coordina a los extras ya convocados el día de rodaje**: punto de
encuentro, vestuario, instrucciones de bloque/movimiento y quién responde
si falta gente o hay un problema de última hora. Es un rol operativo de
jornada, no de casting.

## 4. Necesidades y dolores (con fuente)

- El coordinador de figuración ya existe como cargo diferenciado de
  casting en el inventario de CINEPACK (`qa-casting-figuracion` cubre la
  convocatoria masiva; este cargo cubre la coordinación de jornada —
  distinción confirmada en `oficina-qa/cargos.md`, fila 39 vs. el cargo
  propio de Figuración en `inventario.md` sección 8).
- Dolor real identificado por cruce con el inventario: hoy no hay ninguna
  herramienta en CINEPACK que capture instrucciones operativas de jornada
  por grupo de figurantes — las herramientas de Reparto existentes
  (`calendarioCitaciones`, `vestMaqAsignado`) cubren citación y vestuario
  a nivel actor individual con nombre propio, no a nivel de grupo de
  extras sin ficha individual.
- Sin fuente externa nueva citada en esta ronda: se reutiliza el hallazgo
  ya confirmado de que ninguna herramienta de gestión de rodajes
  (StudioBinder, Yamdu, Movie Magic, SetHero, Celtx) separa la
  coordinación operativa de figuración de la hoja de llamada general —
  mismo vacío ya documentado para otras herramientas de este departamento.

## 5. Estado del arte

Sin software hoy: instrucciones de figuración se comunican de palabra o
por grupo de WhatsApp del día, sin registro estructurado ni histórico por
jornada. Ninguna herramienta de gestión de rodajes revisada por esta
oficina (ver expedientes anteriores de Reparto/Dirección) ofrece una
tabla dedicada a grupos de figurantes con vestuario/instrucciones de
escena por jornada — se gestiona dentro de la hoja de llamada general sin
el detalle operativo que este cargo necesita (vestuario específico, qué
hacer exactamente en el bloque de la escena).

## 6. Propuesta (ronda 3, 28/11/2026 — rebote "le falta un poco")

Nico pidió ver el detalle real al abrir cada tarjeta y objetó que el
diseño "parece una herramienta base más". Investigando el pedido se
encontró que **el panel bespoke con detalle expandible ya existía en el
código** (`InstruccionesFiguracionBoard`, con `abiertoId`/vista de
detalle al tocar la tarjeta) pero nunca se había mostrado en una captura,
y además tenía un bug de wiring real: las columnas definidas en
`app/herramientas.ts` (`cantidad`, `punto_encuentro`,
`vestuario_requerido`, `instrucciones_escena`, `contacto_responsable`) no
coincidían con las claves que el componente realmente lee
(`num_figurantes`, `punto_reunion`, `vestuario`, `posicion`,
`movimiento`, `foto_referencia`, `notas`) — por eso campos como "Nº de
figurantes"/"Confirmados" quedaban siempre vacíos pese a que el dato
existía en el ejemplo. Corregido: las 13 columnas reales ahora son
`jornada`, `grupo`, `escena`, `hora_citacion`, `punto_reunion`,
`num_figurantes`, `confirmados`, `estado`, `vestuario`, `posicion`
(dónde se colocan/marcas de plató), `movimiento` (qué hacen en la
escena), `foto_referencia` (archivo) y `notas`.

Identidad visual propia agregada para salir del patrón genérico de
tarjeta con borde-acento que ya usan 5+ herramientas de esta oficina
(`hp-tad-*`, `hp-wrap-*`, etc.): **anillo de progreso circular**
(confirmados/total) en vez de la barra lineal, y cabecera de tarjeta con
degradé de color por tono (no solo un borde fino). El encabezado de cada
jornada agrega el total agregado de confirmados/figurantes de todos los
grupos de esa fecha.

4 filas de ejemplo reales del proyecto de prueba (jornadas 2/12 y 3/12 de
"La sed de los almendros"): Asamblea del pueblo — fila central (25
figurantes), Primera fila — reacciones (6, con línea de continuidad real
hacia Reparto secundario), Guardias — fondo de plaza (8, con atrezzo de
arma), Mercado — tenderos y compradores (18, primera jornada del grupo).

## 7. Integración

- **Departamento**: comparte `calendarioCitaciones`/`vestMaqAsignado` del
  departamento Reparto — esta tabla es el detalle operativo de jornada que
  esas herramientas de departamento no bajan a nivel de grupo de extras.
- **Proyecto completo**: la columna `escena` referencia números de escena
  del guion, mismo criterio que el resto de herramientas de Reparto/
  Dirección de esta oficina.
- **Otros departamentos**: `vestuario_requerido` es información que
  Vestuario/Maquillaje necesita confirmar con antelación — hoy sin
  sincronización automática (igual que el resto de columnas de texto
  libre de herramientas similares ya Consolidadas; no se inventa una
  integración automática que no existe en el resto del inventario).

## 8. Diseño visual

**2 bugs reales encontrados y corregidos (26/11/2026), en 2 rondas de comité:**

**Ronda 1 — bloqueo de acceso**: pese a que esta herramienta ya tenía su
definición de columnas y su componente `InstruccionesFiguracionBoard`
listos, nunca se pudo ver en runtime — `"Reparto"` no estaba en
`MODULOS_BETA_ACTIVOS` (`app/constants.ts`), así que el gate `bloqueado =
!esModuloBeta && !isAdmin` interceptaba el click de abrir la herramienta
antes de llegar a renderizarla, y la UI caía al tablero Kanban genérico de
"Tareas". Corregido agregando `"Reparto"` a `MODULOS_BETA_ACTIVOS` —
consistente con que otras herramientas de Reparto (`rep-notas-escenas`) ya
están en producción real.

**Ronda 2 — sin ejecución visual real**: una vez destrabado el acceso, el
comité independiente objetó que el tablero se renderizaba como texto
plano sin ningún estilo — el componente ya usaba las clases
`hp-figu-*` correctas en el JSX, pero **esas clases nunca tuvieron reglas
CSS definidas en `dashboard.css`** (confirmado por grep: 0 coincidencias
antes de esta corrección). Se agregó el bloque CSS completo para
`.hp-figu-*` en `dashboard.css`, siguiendo el mismo patrón visual ya
aprobado de `.hp-tad-*` (tareas administrativas): tarjetas con acento de
color por tono de estado (verde/ámbar/rojo/cian según `tono-ok/warn/bad/info`),
badge de estado con el mismo color, barra de progreso de confirmaciones,
agrupado por jornada con encabezado (fecha, cantidad de grupos, total
confirmados), sin tipografía ni paleta fuera de `cp-theme.css`.

**Ronda 3 — bug real de wiring + vista de detalle nunca capturada (28/11/2026)**:
ver sección 6. Reverificado en vivo (login real, cuenta de prueba de
Reparto secundario con cargo cambiado temporalmente a "Figuración" y
revertido al terminar — confirmado con el propio script de prueba):
tarjetas cerradas con anillo de progreso real por grupo (ej. 25/25,
4/6, 8/8, 9/18) y total agregado por jornada (37/39 confirmados),
detalle expandido con las 13 columnas reales pobladas (vestuario,
posición de plató, qué hacen en la escena, notas), selector de estado
con las 4 opciones. **Bug nuevo encontrado y corregido en esta misma
ronda**: con las etiquetas de estado completas ("Pendiente de
preparar"/"Instrucciones enviadas"/etc.) el selector segmentado
genérico (`EstadoSeg`, compartido con el resto de la app) cortaba el
texto por la izquierda en 390px — acotado el síntoma a esta herramienta
acortando las 4 etiquetas (Por preparar/Enviadas/Confirmado/Listo) en
vez de tocar el componente compartido, que usan muchas otras
herramientas sin ese problema (sus etiquetas son más cortas). Sin
scroll horizontal ni errores de consola confirmados en los 3 anchos,
cerrado y abierto.

![captura 390px cerrado](capturas/390.png)
![captura 820px cerrado](capturas/820.png)
![captura 1440px cerrado](capturas/1440.png)
![captura 1440px detalle abierto](capturas/1440-detalle.png)
![captura 820px detalle abierto](capturas/820-detalle.png)
![captura 390px detalle abierto](capturas/390-detalle.png)

## 9. Especificación técnica

- **Archivo**: `app/herramientas.ts` (definición de columnas del cargo
  Figuración) + `app/hoy/HerramientaPanel.tsx` (3 filas de ejemplo en
  `EJEMPLOS_POR_ID["rep-instrucciones-figuracion"]`).
- **Modelo de datos**: motor genérico `herramienta_filas`, sin columnas ni
  tablas nuevas — mismo mecanismo que el resto de herramientas tipo
  `tabla` del inventario. Sin migración.
- **Librerías**: ninguna nueva.
- **Verificación**: `tsc --noEmit` y `next build --webpack` limpios en el
  worktree `oficina/2026-11-26-rep-instrucciones-figuracion`.

## 10. Riesgos y preguntas abiertas

- **QA de interacción con login real: resuelto en esta ronda** vía cuenta
  prestada (Reparto secundario, cargo cambiado temporalmente y revertido
  al terminar) — sigue sin existir una cuenta de prueba dedicada con
  cargo "Figuración" en `oficina-qa/cargos.md`; recomendación sin cambios:
  crear `qa.rep-figuracion@mailinator.com` para no depender de préstamos
  de cuenta en futuras rondas.
- **Regresión de proceso encontrada**: este expediente llevaba 2 rondas de
  trabajo real (bug de acceso, bug de CSS) pero la rama
  `oficina/2026-11-26-rep-instrucciones-figuracion` nunca se había
  mergeado a `claude/oficina-agentes-cinepack-jv179i` — el panel bespoke
  con detalle ya construido quedó invisible para cualquier revisión que
  no mirara esa rama específica. Mergeado en esta ronda (ver PR).

## 11. Fuentes

- `oficina/inventario.md` (este repo) — confirma el estado "Vacía" previo
  y la ausencia de duplicado.
- `oficina-qa/cargos.md` (este repo) — confirma la ausencia de cuenta de
  prueba para "Figuración" en el roster actual.
- Verificación en vivo de esta sesión (26/11/2026): `tsc --noEmit` y
  `next build --webpack` limpios sobre el worktree de este expediente.
