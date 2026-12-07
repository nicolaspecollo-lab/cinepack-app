-- ============================================================================
-- Fijado y orden personal de herramientas por usuario ("A mano")
-- ============================================================================
-- Expediente: picker de herramientas (rediseño de las sub-pestañas de
-- Generales/Departamento/Exclusivas). Cada usuario puede fijar hasta N
-- herramientas arriba de todo, en el orden que prefiera, independiente del
-- resto del equipo. `contexto` separa Generales ("generales") de
-- Departamento ("departamento:<depto>") y Exclusivas
-- ("exclusivas:<depto>:<cargo>") para que el fijado de un lado no se mezcle
-- con el de otro.
-- ============================================================================

create table if not exists public.tool_pins (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.proyectos(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  contexto text not null,
  tool_id text not null,
  orden integer not null default 0,
  created_at timestamptz not null default now(),
  unique (project_id, user_id, contexto, tool_id)
);

create index if not exists tool_pins_lookup_idx on public.tool_pins (project_id, user_id, contexto);

alter table public.tool_pins enable row level security;

drop policy if exists "tool_pins_select_own" on public.tool_pins;
create policy "tool_pins_select_own" on public.tool_pins
  for select
  using (user_id = auth.uid());

drop policy if exists "tool_pins_write_own" on public.tool_pins;
create policy "tool_pins_write_own" on public.tool_pins
  for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid());
