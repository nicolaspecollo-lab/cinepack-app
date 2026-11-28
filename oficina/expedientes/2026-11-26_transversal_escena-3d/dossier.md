# Escena 3D

## 1. Resumen ejecutivo
Escena 3D es una vista transversal por escena: cualquier integrante del proyecto elige un número de escena y navega, mediante un carrusel 3D (rotación con efecto de cubo), entre 10 aspectos de esa escena que hoy viven repartidos en 9 herramientas de 7 departamentos distintos (Guion, Fotografía, Dirección, Producción, Reparto, Arte, Sonido). No duplica ningún dato: lee en vivo lo que cada departamento ya cargó. Pedida directamente por Nico como la herramienta potencialmente más importante del producto. Esta primera entrega cubre las 10 caras con datos reales, pestañas de acceso directo por departamento con giro acelerado, y un bug de superposición visual encontrado y corregido en QA.

## 2. Origen de la idea
Pedido explícito y directo de Nico en conversación con esta oficina (26/11/2026): "cada departamento puede buscar una escena en esta herramienta y girarla ... podría visualizar cada herramienta en esa escena". El alcance final (10 caras, carrusel 3D real no solo un carrusel plano, pestañas de acceso directo con giro acelerado en vez de teletransporte) se definió en diálogo directo, no por inferencia del equipo.

## 3. El cargo (transversal — no es de un cargo único)
A diferencia de cualquier expediente anterior, Escena 3D no pertenece a un cargo: es una herramienta de scope General, visible para cualquier integrante del proyecto, pensada para el momento en que alguien necesita entender "todo lo que importa de esta escena" sin recorrer 9 pantallas distintas de 7 departamentos — el caso de uso típico es previo a una jornada de rodaje (1AD revisando horarios + vestuario + sonido de las escenas del día) o durante una reunión de producción.

## 4. Necesidades y dolores (con fuente)
- Hoy, sin esta herramienta, saber "qué necesita la escena 12" exige abrir Guion, Guion técnico, Plan de rodaje, Control de horarios, Vestuario, Maquillaje, Continuidad, Sonido y Plan de iluminación por separado — 9 pantallas, cada una con su propia navegación. Confirmado por inspección directa del código real (`app/herramientas.ts`, `app/hoy/*.tsx`), no es una hipótesis.
- Nico mismo lo marcó como brecha ("no tengo idea de cómo se verían" las herramientas de otra sesión, en un contexto distinto, pero la misma lógica aplica a nivel escena: sin consolidación visual, la coordinación entre departamentos depende de memoria o de documentos externos).

## 5. Estado del arte (hoy sin software + competencia)
- **Hoy sin software**: coordinación por escena se hace típicamente con el guion técnico impreso, el plan de rodaje y conversaciones directas entre jefes de departamento — no hay fuente única.
- **Competencia**: búsqueda dirigida sobre StudioBinder, SetHero y Movie Magic Scheduling no encontró documentación de una vista agregada por escena que cruce departamentos — lo más cercano es que StudioBinder agrupa el crew por departamento en sus callsheets, y permite etiquetar elementos de escena (props, vestuario, VFX) como inventario, pero no una vista única por escena con los 9+ aspectos cruzados. SetHero y Movie Magic Scheduling no muestran evidencia pública de esto. **Esto se reporta como hallazgo de búsqueda no concluyente** (ningún resultado lo confirma ni lo niega explícitamente), no como "ningún competidor lo tiene" categórico. Fuentes: [StudioBinder — tutoriales de posiciones y departamentos](https://www.studiobinder.com/tutorials-positions-and-departments/), [StudioBinder — producción de video](https://studiobinder.com/), [SetHero vs StudioBinder](https://sethero.com/?p=11823).

## 6. Propuesta (funcionalidades, flujos, contenido precargado)
- Selector de escena arriba (número + encabezado).
- Carrusel 3D de 10 caras: Guion, Fotografía (fusiona guion técnico + fotografía, con encuadre/movimiento de cámara), Storyboard, Plan de rodaje, Horarios del día (1AD), Reparto, Vestuario/Maquillaje/Peluquería, Continuidad/raccord, Sonido, Planta de luces.
- Pestañas de acceso directo por cara, arriba del cubo — tocarlas gira el cubo rápido pasando por las caras intermedias (nunca teletransporta) hasta frenar en la elegida, con duración proporcional a la distancia angular.
- Solo lectura en esta primera versión: cada cara muestra lo que el departamento ya cargó, nunca permite editar desde acá (editar sigue siendo en la herramienta de origen).
- Si una cara no tiene datos para la escena elegida, muestra un estado vacío explícito y breve ("Sin X cargado todavía para esta escena"), nunca un cuadro genérico sin contexto.
- Contenido precargado: escena de ejemplo real (Escena 12, "Almendral — ladera sur") sembrada en `cinepack-dev` con datos reales en las 9 caras verificables (Guion, Fotografía, Storyboard, Plan de rodaje, Horarios 1AD, Reparto, Vestuario, Maquillaje, Continuidad, Sonido, Planta de luces — ver sección 9).

## 7. Integración (departamento / proyecto / otros departamentos)
- **Departamento**: ninguno es dueño — scope General, dentro de la pestaña "Generales" junto a Guion, Guion técnico, Plan de rodaje (mismo nivel que el resto de herramientas transversales).
- **Proyecto completo**: lee directamente de las tablas reales ya en producción (`escenas`, `planos`) y de `herramienta_filas` de 7 departamentos distintos — ningún dato nuevo, ninguna tabla paralela.
- **Otros departamentos**: es, por diseño, 100% integración cruzada — cada cara es la ventana de un departamento distinto sobre el mismo identificador de escena (`escenas.numero`, ya usado por ~40 herramientas del repo real).

## 8. Diseño visual (capturas móvil 390px, tablet 820px, escritorio 1440px)
**Ronda 2 (corrección tras comité independiente):** la ronda 1 afirmaba que las caras inactivas quedaban "tenues, nunca legibles", pero el comité verificó con capturas reales que a 1440/820px la cara vecina (a 36° de distancia angular) se leía perfectamente superpuesta a la activa — `opacity:0.08` en reposo no alcanzaba. Fix de raíz: en reposo la opacidad de toda cara no activa es ahora `0` (invisible de verdad, no solo "tenue"); la transición de opacity durante el giro (misma duración que la rotación) es lo único que deja ver el destello de las caras intermedias mientras el cubo gira — nunca un valor legible una vez que frena.

**Ronda 3 (rebote "Lejos de lo esperado" de Nico — herramienta insignia, 4 ejes):** Nico rechazó la ronda 2 pese a que el comité la había aprobado, exigiendo que supere en funcionalidad/diseño/dinamismo/estructura, no solo cumpla. Cambios reales de esta ronda, verificados por un comité independiente con Playwright en vivo en los 3 anchos:
- **Funcionalidad**: cara "Resumen" nueva (primera al entrar) con conteo real de departamentos con contenido ("10 de 10 departamentos tienen contenido cargado para esta escena"); buscador real de escena por número/encabezado/lugar (verificado: filtra de verdad); navegación por teclado (flechas, verificado que avanza entre caras).
- **Diseño**: escenario con `perspective:1500px`, glow radial por cara con el acento de color real del departamento, sombra de profundidad (`box-shadow`), tira de tarjetas de escena en vez de un selector plano.
- **Dinamismo**: pulso de brillo (`@keyframes e3d-pulso`, `filter:brightness`) al cambiar de escena; estados hover/active reales en los controles nuevos.
- **Estructura**: la cara Resumen resuelve "ver todo de un vistazo" antes de entrar cara por cara, en vez de obligar a girar las 10 una por una.
- **Bug real encontrado y corregido en esta ronda**: el texto de elementos activos (pestañas, chip de escena) usaba tokens de color que no existen en el tema real de la app — el texto era literalmente invisible. Corregido a los tokens reales, verificado con `getComputedStyle` en los 3 anchos: fondo ámbar real (`rgb(232,163,48)`) con texto legible, ningún comité anterior lo había detectado porque solo midió opacidad de capas, nunca el color renderizado.

Verificado sin scroll horizontal ni errores de consola en los 3 anchos.

![captura 390px](capturas/390px.png)
![captura 820px](capturas/820px.png)
![captura 1440px](capturas/1440px.png)

**Ronda 3bis (pedido de Nico, "quiero ver una visualización de cómo se vería cada previsualización, cada cara del cubo, en el informe"):** las 11 caras (Resumen + las 10 de departamento) capturadas individualmente con contenido real de la Escena 12 ("EXT. Almendral — ladera sur"), entrando a cada una por su pestaña de acceso directo.

#### Resumen
![Resumen](capturas/caras/01-resumen.png)

#### Guion
![Guion](capturas/caras/02-guion.png)

#### Fotografía
![Fotografía](capturas/caras/03-fotograf-a.png)

#### Storyboard
![Storyboard](capturas/caras/04-storyboard.png)

#### Plan de rodaje
![Plan de rodaje](capturas/caras/05-plan-de-rodaje.png)

#### Horarios del día
![Horarios del día](capturas/caras/06-horarios-del-d-a.png)

#### Reparto
![Reparto](capturas/caras/07-reparto.png)

#### Vestuario / Maquillaje
![Vestuario / Maquillaje](capturas/caras/08-vestuario-maquillaje.png)

#### Continuidad
![Continuidad](capturas/caras/09-continuidad.png)

#### Sonido
![Sonido](capturas/caras/10-sonido.png)

#### Planta de luces
![Planta de luces](capturas/caras/11-planta-de-luces.png)

## 9. Especificación técnica (componentes, modelo de datos, librerías y licencias)
- **Componente**: `app/hoy/Escena3DPanel.tsx` (nuevo), montado en `app/hoy/GeneralesPanel.tsx` (sub-pestaña "Escena 3D", reemplaza el placeholder `EscenasPanel` en esa ruta).
- **Librerías**: ninguna nueva. Carrusel en CSS 3D puro (`transform-style: preserve-3d`, `rotateY`, `translateZ`), sin WebGL ni three.js — mismo criterio de "no sobre-ingeniería" que propuso el arquitecto.
- **Modelo de datos**: sin tablas nuevas. Fuentes reales:
  - Guion: tabla `escenas` (encabezado, descripción, personajes[], diálogo jsonb).
  - Fotografía/Storyboard: tabla bespoke `planos` (escena, tipo, mov_camara, lente) para Fotografía; herramienta `foto-guion-tecnico` (`herramienta_filas`, con columna `escena`) para Storyboard — son dos fuentes reales distintas del mismo dominio, no inventadas.
  - Plan de rodaje: `gen-plan-rodaje` (`herramienta_filas`, columna `escenas`).
  - Horarios 1AD: `dir-control-horarios-1ad` (`herramienta_filas`, estructura bespoke `datos.departamentos[].setups[].escena_setup` — **hallazgo real**: esta herramienta fue rediseñada el 25/11 a un panel de 3 niveles y perdió el campo plano `escena` que el inventario asumía; se agregó un extractor dedicado (`setupsDeEscena`) que parsea la estructura real en vez de inventar un campo).
  - Reparto: `escenas.personajes[]` (ya en la tabla `escenas`).
  - Vestuario/Maquillaje: `vest-desglose-escenas`, `maq-desglose-escenas` (`herramienta_filas`, columna `escena`).
  - Continuidad: `dir-continuidad-foto` (`herramienta_filas`, columna `escena`).
  - Sonido: `son-plan-directo` (`herramienta_filas`, columna `escena`).
  - Planta de luces: `luz-plan-iluminacion` (`herramienta_filas`, columna `escena`).
- **Matching de escena**: por token numérico en texto libre (mismo mecanismo que `EscenasPanel.tsx` ya en producción), salvo Horarios 1AD que usa un extractor propio por la estructura anidada.
- **Licencias**: sin dependencias nuevas, sin costo de licencia adicional.

## 10. Riesgos y preguntas abiertas
- **Matching por texto, no por FK real** (riesgo ya documentado por el arquitecto, heredado de `EscenasPanel`): un campo de escena mal escrito en otro departamento (ej. "Toma 12" en un contexto no relacionado) podría generar un falso positivo. No se tocó el modelo de datos existente para resolver esto — se documenta para una futura migración a `escena_id` real si el uso en producción muestra falsos positivos/negativos.
- **Fusión Fotografía/Storyboard**: son dos herramientas reales distintas (`planos` y `foto-guion-tecnico`) que en el inventario histórico se describían como la misma idea ("storyboard en tabla"). Quedan como dos caras separadas con dos fuentes reales — no se inventó una fuente nueva para diferenciarlas, se usó lo que ya existía.
- **Rendimiento**: esta versión carga las 10 caras de una sola vez al abrir una escena (sin lazy-loading por cara). Con proyectos reales de muchas escenas y muchas filas por herramienta, esto podría volverse lento — recomendación para una futura ronda: cargar solo la cara activa + vecinas inmediatas.
- **Resuelto en ronda 4 (28/11/2026)**: la limitación de "solo se verificó con la Escena 12" quedó corregida — ver sección 12.

## 12. Ronda 4 — contraste real entre escenas (rebote de Nico: "quiero ejemplos inventados", 28/11/2026)
Nico rebotó la ronda 3 pidiendo explícitamente ver "el trabajo real" en la previsualización, no una sola escena de muestra. Se sembraron 3 escenas nuevas contra `cinepack-dev` (proyecto `[PROYECTO TEST] La sed de los almendros`), coherentes con el guion real (`oficina-qa/proyecto-test/desglose-guion.md`), elegidas a propósito por su contraste de tono/departamento con la Escena 12 ya existente:

- **Escena 5** — INT. Casa del padre, DÍA (velatorio, hallazgo de las actas arrancadas): datos reales en 8 de 10 departamentos (Guion con diálogo propio, Fotografía con primer plano de manos en contraluz de vela, Arte con look de luto, Sonido con estrategia de boom+lavalier en silencio de sala, Reparto, Plan de rodaje).
- **Escena 28** — EXT. Embalse/presa, DÍA (sequía, testimonios parciales): Fotografía con plano aéreo de dron, Sonido con parabrisas reforzado contra viento, Plan de rodaje con ventana horaria de viento bajo.
- **Escena 52** — EXT. Pasarela sobre canal de desagüe, NOCHE (secuencia de riesgo, confesión del tío): **9 de 10 departamentos con datos** — Fotografía con Steadicam+HMI simulando luna, Vestuario con mono técnico y arnés oculto del doble, Sonido con lavalier impermeabilizada, y Horarios 1AD con overtime real del coordinador de especialistas y equipo de rescate acuático en standby.

Verificado en vivo con Playwright, cuenta `qa.general-callsheet4@mailinator.com`, en 390/820/1440px: 4 escenas navegables en el buscador, contador real de "departamentos con contenido" distinto por escena (Escena 5: 8/10, Escena 52: 9/10 — antes solo existía 1 escena cargada), sin scroll horizontal ni errores de consola en ningún ancho.

![Escena 5 — Resumen (1440px)](capturas/ronda4/escena5-resumen-1440.png)
![Escena 52 — Resumen (1440px)](capturas/ronda4/escena52-resumen-1440.png)
![Escena 52 — Resumen (390px)](capturas/ronda4/escena52-resumen-390.png)

## 13. Ronda 5 — ruleta horizontal de escenas (rebote de Nico, 28/11/2026)
Nico rebotó la ronda 4 pidiendo específicamente cómo se **elige** la escena al entrar a la herramienta: *"Quizás podría tener un scroll horizontal al iniciar para ir pasando por las escenas como si fuera una ruleta. Dale con todo."*

El selector plano de chips (fila con click para elegir) se rediseñó como ruleta real:
- Tarjetas más grandes (220px desktop, 170px mobile), con scroll-snap mandatory y `scroll-snap-align:center` — la tarjeta del medio siempre es la escena activa, con escala/sombra/acento de color (ámbar = día, azul = noche) marcándola frente a las vecinas, que quedan reducidas y atenuadas.
- **El scroll/arrastre cambia la escena de verdad, no es decorativo**: un listener de scroll detecta qué tarjeta quedó centrada una vez que el gesto se asienta y actualiza el estado real de la herramienta (verificado con cambio real de escena, no solo visual).
- Funciona con drag táctil (mobile), trackpad y scroll horizontal de mouse — verificado en los 3 anchos.
- El buscador se mantiene para saltar directo a una escena por número/encabezado/lugar; al usarlo, la ruleta se recentra sola en el resultado.

**Verificación en vivo** (Playwright, cuenta `qa.general-callsheet4@mailinator.com`, 390/820/1440px):
- 390px (contexto táctil): escena activa cambió de 5 a 52 arrastrando/deslizando la ruleta.
- 820px y 1440px (trackpad/mouse): escena activa cambió de 5 a 28 con scroll horizontal.
- Sin scroll horizontal de página en ningún ancho, sin errores de consola.

![Ruleta de escenas — 390px](capturas/ronda5/ruleta-390.png)
![Ruleta de escenas — 820px](capturas/ronda5/ruleta-820.png)
![Ruleta de escenas — 1440px](capturas/ronda5/ruleta-1440.png)

## 11. Fuentes
- [StudioBinder — tutoriales de posiciones y departamentos](https://www.studiobinder.com/tutorials-positions-and-departments/)
- [StudioBinder — producción de video](https://studiobinder.com/)
- [SetHero vs StudioBinder](https://sethero.com/?p=11823)
- Código real del repo (`app/herramientas.ts`, `app/hoy/*.tsx`, Supabase `cinepack-dev`) — inspección directa, no hipótesis.
