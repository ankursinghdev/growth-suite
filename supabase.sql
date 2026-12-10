-- Run once in Supabase → SQL Editor. One JSON document per signed-in user.
create table if not exists public.gs_state (
  user_id uuid primary key references auth.users(id) on delete cascade,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.gs_state enable row level security;
create policy "own row select" on public.gs_state for select to authenticated using (auth.uid() = user_id);
create policy "own row insert" on public.gs_state for insert to authenticated with check (auth.uid() = user_id);
create policy "own row update" on public.gs_state for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own row delete" on public.gs_state for delete to authenticated using (auth.uid() = user_id);
