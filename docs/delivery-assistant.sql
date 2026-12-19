-- Delivery assistant: command log + live dashboard
-- Run once in Supabase → SQL Editor. Safe to run again.

-- 1. Command log: every delivery change, how to undo it, and the dashboard just before it
create table if not exists public.assistant_commands (
  id          bigint generated always as identity primary key,
  created_at  timestamptz not null default now(),
  date        date not null,                 -- the delivery day the command was about
  source      text not null check (source in ('dashboard', 'voice')),
  input       text,                          -- what was said (voice), or null
  reply       text,                          -- what the assistant answered
  ops         jsonb not null default '[]',   -- what was done
  undo        jsonb not null default '[]',   -- how to reverse it
  undone_at   timestamptz,                   -- set when this command was undone
  undo_of     bigint references public.assistant_commands(id), -- set on the undo entry itself
  snapshot    jsonb,                         -- dashboard state just before the change
  error       text
);

create index if not exists assistant_commands_recent on public.assistant_commands (id desc) where undone_at is null;
create index if not exists assistant_commands_date on public.assistant_commands (date);

-- Same access as the other delivery tables while there is no login (tighten when login is added)
alter table public.assistant_commands enable row level security;
drop policy if exists "open access until login" on public.assistant_commands;
create policy "open access until login" on public.assistant_commands for all to anon, authenticated using (true) with check (true);

-- 2. Live dashboard: send changes on the delivery tables to open dashboards
do $$
declare t text;
begin
  foreach t in array array['deliveries','delivery_items','warehouse_drops','orders','order_items',
                           'daily_inventory','truck_availability','warehouse_daily']
  loop
    if not exists (select 1 from pg_publication_tables
                   where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;
