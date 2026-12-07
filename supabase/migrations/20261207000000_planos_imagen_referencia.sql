-- Agrega soporte de imagen de referencia (storyboard) a cada plano del guion técnico.
alter table public.planos
  add column if not exists imagen_path text;
