-- Herramienta "Storyboard": tablero visual de planos por acto, separado del
-- Guion Técnico. Cada toma lleva su imagen de referencia, datos técnicos,
-- acción, diálogo y nota de música.
create table if not exists public.storyboard_tomas (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.proyectos(id) on delete cascade,
  acto int not null default 1,
  escena text not null default '',
  plano int not null default 1,
  tipo text,
  lente text,
  mov_camara text,
  duracion_seg int,
  personajes text[] not null default '{}',
  accion text,
  dialogo text,
  tiene_musica boolean not null default false,
  musica_nota text,
  imagen_path text,
  orden int not null default 0,
  autor_id uuid,
  autor_nombre text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists storyboard_tomas_project_id_idx on public.storyboard_tomas(project_id);

alter table public.storyboard_tomas enable row level security;

create policy "storyboard_tomas_select" on public.storyboard_tomas
  for select using (
    exists (select 1 from public.project_members pm where pm.project_id = storyboard_tomas.project_id and pm.user_id = auth.uid())
  );

create policy "storyboard_tomas_insert" on public.storyboard_tomas
  for insert with check (
    exists (select 1 from public.project_members pm where pm.project_id = storyboard_tomas.project_id and pm.user_id = auth.uid())
  );

create policy "storyboard_tomas_update" on public.storyboard_tomas
  for update using (
    exists (select 1 from public.project_members pm where pm.project_id = storyboard_tomas.project_id and pm.user_id = auth.uid())
  );

create policy "storyboard_tomas_delete" on public.storyboard_tomas
  for delete using (
    exists (select 1 from public.project_members pm where pm.project_id = storyboard_tomas.project_id and pm.user_id = auth.uid())
  );
