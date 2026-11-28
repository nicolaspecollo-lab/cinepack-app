# Backup y verificación de material (checksum) — DIT (Imagen Digital)

## 1. Resumen ejecutivo
"Backup y verificación de material (checksum)" pasa de ser un `checklist` vacío a un panel bespoke (`DitBackupBoard`) centrado en lo que un DIT real necesita ver de un vistazo: por cada soporte de cámara, chips visuales de match/mismatch/pendiente entre el checksum de origen y cada copia de respaldo, una barra de progreso real contra el mínimo 3-2-1, y un indicador explícito de "listo para formatear" vs. "no formatear todavía". El detalle completo (copias editables + log MHL) queda plegado detrás de un expandible por tarjeta — nunca una grilla de celdas genérica.

**Ronda 2 (28/11/2026)**: rebote real de Nico tras la primera entrega ("Lejos de lo esperado" — "el aspecto de tabla de celdas me genera rechazo a esta altura. Necesito que te esfuerces en hacer un diseño innovador y revolucionario, que conquiste funcionalmente y a nivel diseño"). El contenido/modelo de datos de la v1 (checksum de origen, copias repetibles, log MHL) ya estaba aprobado por comité — lo que se rediseñó de raíz fue exclusivamente la forma: de tabla de celdas del motor genérico a este componente propio.

## 2. Origen de la idea
Identificada en `oficina/inventario.md` como una de las herramientas "Vacía/placeholder" confirmadas (checklist sin `hint` ni contenido precargado) — el cargo de DIT no tenía ninguna forma real de registrar su trabajo de respaldo y verificación, pese a ser una responsabilidad crítica (pérdida de material de rodaje irrecuperable si se formatea una tarjeta sin backup verificado).

## 3. El cargo
El Digital Imaging Technician (DIT) es responsable, en cada jornada de rodaje, de descargar el material grabado de las tarjetas/soportes de cámara, generar al menos 2 copias de respaldo en destinos distintos (disco local, LTO, nube), verificar que el checksum de cada copia coincide con el del origen (para garantizar que no hubo corrupción en la transferencia), y solo entonces autorizar que la tarjeta se formatee para volver a usarse en la siguiente jornada. Genera además un reporte/log de verificación (formato MHL — Media Hash List, estándar de la industria) que queda como evidencia de la cadena de custodia del material.

## 4. Necesidades y dolores (con fuente)
- El cargo de QA de este cargo (`oficina-qa/cargos.md`, fila 28) exige explícitamente "checksum real verificable, no solo un check manual" — confirma que un checklist genérico de sí/no no representa el trabajo real.
- La práctica de verificación por checksum (MD5/xxHash) antes de formatear tarjetas es estándar documentado en la industria (ASC/MovieLabs y guías de postproducción de DIT citan el reporte MHL como entregable estándar de cadena de custodia de material de cámara) — se marca como práctica de industria ampliamente documentada, no una afirmación de una fuente única verificada en esta sesión (hipótesis razonable, no dato cerrado).

## 5. Estado del arte
Ninguno de los competidores analizados en expedientes anteriores de esta oficina (StudioBinard, Yamdu, Movie Magic, SetHero, Celtx) ofrece una herramienta dedicada de backup/checksum de material de cámara — son herramientas de gestión de producción (callsheets, planificación), no de flujo técnico de DIT. Esta es una carencia real del mercado, no solo de CINEPACK — ningún competidor cubre este flujo específico.

## 6. Propuesta
Panel bespoke `DitBackupBoard` — una tarjeta por soporte/tarjeta de cámara, con:
- **Cabecera**: ícono + nombre del soporte (editable), fecha de descarga, tamaño en GB, badge verde "Formateada" si corresponde.
- **Fila de checksum visual**: el checksum de origen en monoespaciado, y un chip por cada copia de respaldo con ícono y color según coincida (✓ verde), no coincida (✕ rojo/mismatch real) o esté pendiente (↑ ámbar) — de un vistazo, sin abrir nada.
- **Barra de progreso 3-2-1**: cuántas copias con match confirmado sobre el mínimo real (2), con mensaje explícito "Listo para formatear" (solo si ≥2 copias OK y ninguna en mismatch) o "No formatear todavía".
- **Detalle expandible** (clic en la tarjeta): escenas/tomas, checksum de origen editable, lista editable de copias (destino, checksum, estado Sí/No/Pendiente vía `EstadoSeg`), y el log MHL como adjunto (`ArchivoCell`).

El acento de color de todo el borde izquierdo de la tarjeta cambia según el tono (verde/ámbar/rojo) — la tarjeta "avisa" antes de que alguien tenga que leer ningún campo.

## 7. Integración (departamento / proyecto / otros departamentos)
- **Departamento (Fotografía)**: comparte el espacio de Fotografía con Plan técnico de cámara, Look book, Paleta de color, Inventario de equipo.
- **Proyecto completo**: el campo "Escenas / Tomas" permite, a futuro, cruzar contra el plan de rodaje para saber qué material de qué jornada ya tiene backup confirmado.
- **Otros departamentos**: Postproducción necesita saber que el material de una escena ya tiene backup verificado antes de empezar a trabajar sobre archivos que podrían no estar respaldados — integración de solo lectura candidata a futuro, no construida en esta v1.

## 8. Diseño visual
Capturas reales, cuenta de prueba `qa.foto-dit3@mailinator.com`, con 3 tarjetas reales en 3 estados distintos (OK/listo para formatear, mismatch real, pendiente de verificar) y datos específicos del proyecto de prueba (escenas de la secuencia de riesgo junto a la presa, escena de asamblea de 25+ figurantes):

![captura 390px](capturas/390px.png)
![captura 820px](capturas/820px.png)
![captura 1440px](capturas/1440px.png)

Mobile-first, componente propio: sin scroll horizontal de página en ninguno de los 3 anchos (`scrollWidth === clientWidth` verificado programáticamente), chips de checksum envueltos en línea en 390px, detalle expandible con los mismos campos editables en los 3 tamaños.

## 9. Especificación técnica
- **Componente**: `DitBackupBoard`/`DitCard` (bespoke, nuevo), `app/hoy/HerramientaPanel.tsx`. Reusa `EstadoSeg` (estado de coincidencia por copia) y `ArchivoCell` (log MHL) ya Consolidados en el resto de la oficina — no reinventa esas dos piezas.
- **Modelo de datos**: sin cambios respecto a la v1 — `app/herramientas.ts`, entrada `foto-dit-backup`, columnas incluyendo el campo `repetible` (`copias`). El rediseño fue solo de capa de presentación.
- **Persistencia**: tabla genérica `herramienta_filas` ya existente — sin migración nueva.
- **Librerías**: ninguna nueva.

## 10. Riesgos y preguntas abiertas
- El campo "Tarjeta formateada" sigue siendo un control de proceso (el usuario lo marca), no un bloqueo automático — el badge "Listo para formatear"/"No formatear todavía" es una señal visual fuerte, pero no impide técnicamente marcarlo antes de tiempo. Candidato a bloqueo duro en una iteración futura si Nico lo pide.
- La integración de solo lectura con Postproducción (ver sección 7) no se construyó en esta v1 — queda como mejora futura, no bloqueante para esta entrega.
- Bug transversal de plataforma (documentado desde el 27/11, no de esta herramienta en particular): `MODULOS_BETA_ACTIVOS` no incluye "Fotografía" en `main` real — esta herramienta, aunque bien construida, no será visible para usuarios reales no-admin hasta que ese bug se corrija con un Corte aparte. Documentado en `oficina/backlog.md`.

## 11. Fuentes
- `oficina-qa/cargos.md` (fila 28, exigencia del cargo DIT).
- `oficina/inventario.md` (clasificación "Vacía/placeholder" original).
- MHL (Media Hash List) como estándar de reporte de verificación de checksum en flujos DIT — práctica de industria ampliamente documentada, marcada aquí como hipótesis razonable (no se verificó una fuente primaria única en esta sesión).
