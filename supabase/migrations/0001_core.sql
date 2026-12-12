-- Pairbound Isle core schema (Milestones B-D). Apply with Supabase CLI: supabase db push
create extension if not exists pgcrypto;
create table public.profiles (id uuid primary key, display_name text not null check (char_length(display_name) between 1 and 20), avatar jsonb not null default '{}', age_confirmed_at timestamptz, created_at timestamptz not null default now());
create table public.pairs (id uuid primary key default gen_random_uuid(), name text, created_at timestamptz not null default now(), ended_at timestamptz);
create table public.pair_members (pair_id uuid references public.pairs(id) on delete cascade, user_id uuid references public.profiles(id) on delete cascade, joined_at timestamptz not null default now(), left_at timestamptz, primary key (pair_id, user_id));
-- one active pair per player
create unique index one_active_pair_per_player on public.pair_members(user_id) where left_at is null;
create table public.home_layouts (pair_id uuid primary key references public.pairs(id) on delete cascade, layout jsonb not null default '[]', revision bigint not null default 1, updated_at timestamptz not null default now());
create table public.daily_completions (pair_id uuid references public.pairs(id) on delete cascade, utc_date date not null, quest_id text not null, completed_at timestamptz not null default now(), primary key (pair_id, utc_date));
create table public.streaks (pair_id uuid primary key references public.pairs(id) on delete cascade, current_streak int not null default 0, last_completed_date date);
create table public.photo_metadata (id uuid primary key default gen_random_uuid(), pair_id uuid references public.pairs(id) on delete cascade, storage_path text not null, caption text, created_at timestamptz not null default now());
create table public.blocks (blocker_id uuid references public.profiles(id) on delete cascade, blocked_id uuid references public.profiles(id) on delete cascade, created_at timestamptz not null default now(), primary key (blocker_id, blocked_id), check (blocker_id <> blocked_id));
create table public.reports (id uuid primary key default gen_random_uuid(), reporter_id uuid references public.profiles(id) on delete set null, reported_id uuid, reason text not null, status text not null default 'open', created_at timestamptz not null default now());
alter table public.profiles enable row level security;
alter table public.pairs enable row level security;
alter table public.pair_members enable row level security;
alter table public.home_layouts enable row level security;
alter table public.daily_completions enable row level security;
alter table public.streaks enable row level security;
alter table public.photo_metadata enable row level security;
alter table public.blocks enable row level security;
alter table public.reports enable row level security;
-- Policies are added with Milestone D auth wiring; until then no anon/authenticated access is granted (deny by default).
-- Private storage bucket 'pair-album' must be created private; access via signed URLs after pair-membership check.
