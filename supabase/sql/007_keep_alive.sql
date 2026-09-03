-- Fast Hardware
-- 防止 Free 项目因 7 天无「用户侧数据库活动」被自动 pause。
-- 本脚本：心跳表 + keep_alive_ping RPC（多次轻量查询）+ pg_cron 每 8 小时调用。
-- 注意：仅靠库内 cron 不一定被算作 user activity；请同时启用 GitHub Actions 外部探测。

-- ---------------------------------------------------------------------------
-- 1. 心跳表（不对 anon/authenticated 开放直连，仅由 SECURITY DEFINER RPC 写入）
-- ---------------------------------------------------------------------------
create table if not exists public.keep_alive_heartbeats (
  id bigint generated always as identity primary key,
  source text not null default 'rpc',
  pinged_at timestamptz not null default timezone('utc', now()),
  profile_count bigint,
  marketplace_post_count bigint,
  user_role_count bigint
);

comment on table public.keep_alive_heartbeats is
  'Supabase keep-alive 心跳记录，仅保留最近约 30 条，用于确认探测是否在跑。';

alter table public.keep_alive_heartbeats enable row level security;

revoke all on table public.keep_alive_heartbeats from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. 探测 RPC：连续查几张业务表并写心跳（GRANT 给 anon，供外部 cron / Edge Function）
-- ---------------------------------------------------------------------------
create or replace function public.keep_alive_ping(p_source text default 'rpc')
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile_count bigint;
  v_post_count bigint;
  v_role_count bigint;
  v_now timestamptz;
  v_id bigint;
  v_source text;
begin
  v_source := left(coalesce(nullif(btrim(p_source), ''), 'rpc'), 64);
  v_now := timezone('utc', now());

  select count(*) into v_profile_count from public.profiles;
  select count(*) into v_post_count from public.marketplace_posts;
  select count(*) into v_role_count from public.user_roles;

  insert into public.keep_alive_heartbeats (
    source,
    pinged_at,
    profile_count,
    marketplace_post_count,
    user_role_count
  )
  values (
    v_source,
    v_now,
    v_profile_count,
    v_post_count,
    v_role_count
  )
  returning id into v_id;

  delete from public.keep_alive_heartbeats
  where id < (v_id - 30);

  return jsonb_build_object(
    'ok', true,
    'source', v_source,
    'pinged_at', v_now,
    'profile_count', v_profile_count,
    'marketplace_post_count', v_post_count,
    'user_role_count', v_role_count
  );
end;
$$;

comment on function public.keep_alive_ping(text) is
  'Keep-alive 探测：查询 profiles / marketplace_posts / user_roles 并写入心跳。';

revoke all on function public.keep_alive_ping(text) from public;
grant execute on function public.keep_alive_ping(text) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. pg_cron：每 8 小时调用一次（UTC 0/8/16 点）
-- ---------------------------------------------------------------------------
create extension if not exists pg_cron;

do $$
declare
  v_jobid bigint;
begin
  for v_jobid in
    select jobid from cron.job where jobname = 'keep-alive-every-8-hours'
  loop
    perform cron.unschedule(v_jobid);
  end loop;
exception
  when undefined_table then
    null;
  when undefined_function then
    null;
end;
$$;

select cron.schedule(
  'keep-alive-every-8-hours',
  '0 */8 * * *',
  $$select public.keep_alive_ping('pg_cron');$$
);
