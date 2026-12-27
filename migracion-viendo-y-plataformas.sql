-- Admin: ver usuarios viendo una peli en la web + plataformas completas.
-- 1) web_presence guarda si el reproductor web esta abierto y que titulo es
--    (lo reporta el heartbeat de presencia; sin tocar el reproductor).
-- 2) admin_web_visits devuelve viendo_ahora + marca en la lista de ahora.
-- 3) admin_users_list incluye la plataforma web (web_presence, 7 dias)
--    ademas de PC/Android (presence), y sube el limite a 1000 cuentas.

alter table public.web_presence
  add column if not exists watching boolean not null default false,
  add column if not exists watching_title text,
  add column if not exists watching_type text,
  add column if not exists watching_id bigint,
  add column if not exists watching_since timestamptz;

drop function if exists public.web_heartbeat(text, text, boolean);

create or replace function public.web_heartbeat(
  p_session text, p_path text, p_new_visit boolean default false,
  p_watching boolean default false, p_watching_title text default null,
  p_watching_type text default null, p_watching_id bigint default null)
 returns void language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_path text := coalesce(nullif(trim(p_path), ''), '/');
  v_prev timestamptz;
  v_watching boolean := coalesce(p_watching, false);
  v_title text := nullif(left(trim(coalesce(p_watching_title, '')), 200), '');
  v_type text := case when p_watching_type in ('movie','tv','anime','novel','wwe')
                      then p_watching_type else null end;
  v_id bigint := case when p_watching_id is not null and p_watching_id > 0
                      then p_watching_id else null end;
begin
  if p_session is null or p_session !~ '^[A-Za-z0-9_-]{16,64}$' then
    raise exception 'session_invalida';
  end if;
  if char_length(v_path) > 512 or v_path !~ '^/' or v_path ~ '^//'
     or v_path ~ '[[:space:][:cntrl:]\\?#]' then
    raise exception 'path_invalido';
  end if;
  if not v_watching or (v_title is null and v_id is null) then
    v_watching := false; v_title := null; v_type := null; v_id := null;
  end if;
  select last_seen into v_prev from public.web_presence where session_id = p_session;
  insert into public.web_presence
    (session_id, user_id, path, first_seen, last_seen, visits,
     watching, watching_title, watching_type, watching_id, watching_since)
  values
    (p_session, auth.uid(), v_path, now(), now(),
     case when coalesce(p_new_visit, false) then 1 else 0 end,
     v_watching, v_title, v_type, v_id,
     case when v_watching then now() else null end)
  on conflict (session_id) do update set
    user_id = excluded.user_id,
    path = excluded.path,
    last_seen = now(),
    visits = public.web_presence.visits
      + case when coalesce(p_new_visit, false)
              and public.web_presence.last_seen < now() - interval '5 seconds'
             then 1 else 0 end,
    watching = excluded.watching,
    watching_title = excluded.watching_title,
    watching_type = excluded.watching_type,
    watching_id = excluded.watching_id,
    watching_since = case
      when not excluded.watching then null
      when public.web_presence.watching
           and public.web_presence.watching_id is not distinct from excluded.watching_id
           and public.web_presence.watching_title is not distinct from excluded.watching_title
        then coalesce(public.web_presence.watching_since, now())
      else now() end;
  if coalesce(p_new_visit, false) and (v_prev is null or v_prev < now() - interval '5 seconds') then
    insert into public.web_visit_events (session_id, user_id, path)
    values (p_session, auth.uid(), v_path);
  end if;
end $function$;
revoke all on function public.web_heartbeat(text, text, boolean, boolean, text, text, bigint) from public;
grant execute on function public.web_heartbeat(text, text, boolean, boolean, text, text, bigint)
  to anon, authenticated;

create or replace function public.admin_web_visits()
 returns jsonb language plpgsql stable security definer set search_path to 'public'
as $function$
declare result jsonb;
begin
  if not public.is_vrek_admin() then raise exception 'no autorizado'; end if;
  select jsonb_build_object(
    'en_linea', (select count(*)::int from public.web_presence where last_seen > now() - interval '2 minutes'),
    'en_linea_invitados', (select count(*)::int from public.web_presence where last_seen > now() - interval '2 minutes' and user_id is null),
    'en_linea_registrados', (select count(*)::int from public.web_presence where last_seen > now() - interval '2 minutes' and user_id is not null),
    'viendo_ahora', coalesce((select jsonb_agg(x order by x.desde nulls last, x.last_seen desc) from (
        select coalesce(u.email,'Invitado') as email, w.user_id is null as invitado,
               w.watching_title as title, w.watching_type as type, w.watching_id as id,
               (array_agg(w.path order by w.last_seen desc))[1] as path,
               min(w.watching_since) as desde, max(w.last_seen) as last_seen,
               count(*)::int as sessions
          from public.web_presence w left join auth.users u on u.id = w.user_id
         where w.last_seen > now() - interval '2 minutes' and w.watching
         group by w.user_id, u.email,
                  case when w.user_id is null then w.session_id else '' end,
                  w.watching_title, w.watching_type, w.watching_id
         order by desde nulls last, last_seen desc limit 50) x), '[]'::jsonb),
    'ahora', coalesce((select jsonb_agg(x order by x.last_seen desc) from (
        select coalesce(u.email,'Invitado') as email, w.user_id is null as invitado,
               (array_agg(w.path order by w.last_seen desc))[1] as path,
               bool_or(w.watching) as watching,
               (array_agg(w.watching_title order by w.watching desc, w.last_seen desc))[1] as watching_title,
               max(w.last_seen) as last_seen, count(*)::int as sessions
          from public.web_presence w left join auth.users u on u.id = w.user_id
         where w.last_seen > now() - interval '2 minutes'
         group by w.user_id, u.email, case when w.user_id is null then w.session_id else '' end
         order by last_seen desc limit 50) x), '[]'::jsonb),
    'visitas_hoy', (select count(*)::int from public.web_visit_events
        where (created_at at time zone 'America/Santo_Domingo')::date = (now() at time zone 'America/Santo_Domingo')::date),
    'visitas_hoy_invitados', (select count(*)::int from public.web_visit_events
        where user_id is null and (created_at at time zone 'America/Santo_Domingo')::date = (now() at time zone 'America/Santo_Domingo')::date),
    'visitas_7d', (select count(*)::int from public.web_visit_events where created_at > now() - interval '7 days'),
    'visitas_30d', (select count(*)::int from public.web_visit_events where created_at > now() - interval '30 days'),
    'visitas_total_eventos', (select count(*)::bigint from public.web_visit_events),
    'visitas_total_legacy', coalesce((select sum(visits)::bigint from public.web_presence),0),
    'sesiones_total', (select count(*)::bigint from public.web_presence),
    'sesiones_invitados', (select count(*)::bigint from public.web_presence where user_id is null),
    'personas_7d', (select count(distinct session_id)::int from public.web_visit_events where created_at > now() - interval '7 days'),
    'registros_7d', (select count(*)::int from auth.users where created_at > now() - interval '7 days'),
    'serie_14d', coalesce((select jsonb_agg(x order by x.dia) from (
        select d::date as dia,
          (select count(*)::int from public.web_visit_events e
            where (e.created_at at time zone 'America/Santo_Domingo')::date = d::date) as visitas,
          (select count(*)::int from public.web_visit_events e
            where e.user_id is null and (e.created_at at time zone 'America/Santo_Domingo')::date = d::date) as invitados,
          (select count(distinct e.session_id)::int from public.web_visit_events e
            where (e.created_at at time zone 'America/Santo_Domingo')::date = d::date) as personas
          from generate_series((now() at time zone 'America/Santo_Domingo')::date - 13,
                               (now() at time zone 'America/Santo_Domingo')::date, interval '1 day') d) x), '[]'::jsonb),
    'rutas_top', coalesce((select jsonb_agg(x) from (
        select path, count(*)::int as visitas from public.web_visit_events
         where created_at > now() - interval '30 days'
         group by path order by visitas desc limit 12) x), '[]'::jsonb),
    'recientes', coalesce((select jsonb_agg(x order by x.last_seen desc) from (
        select coalesce(u.email,'Invitado') as email, w.user_id is null as invitado,
               w.path, w.first_seen, w.last_seen, w.visits
          from public.web_presence w left join auth.users u on u.id = w.user_id
         order by w.last_seen desc limit 40) x), '[]'::jsonb)
  ) into result;
  return result;
end $function$;
revoke all on function public.admin_web_visits() from public, anon;
grant execute on function public.admin_web_visits() to authenticated;

create or replace function public.admin_users_list() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare result jsonb;
begin
  if not public.is_vrek_admin() then raise exception 'no autorizado'; end if;
  select coalesce(jsonb_agg(x order by x.ultima_actividad desc nulls last), '[]'::jsonb)
  into result
  from (
    select
      u.id,
      u.email,
      public.admin_profile_foto(u.id) as foto,
      u.created_at,
      u.last_sign_in_at,
      (select count(*)::int from public.presence pr where pr.user_id = u.id) as dispositivos,
      coalesce((select jsonb_agg(distinct p) from (
                  select case when pr.platform in ('movil','web')
                              then pr.platform else 'pc' end as p
                    from public.presence pr
                   where pr.user_id = u.id and pr.last_seen > now() - interval '7 days'
                  union
                  select 'web'
                    from public.web_presence wp
                   where wp.user_id = u.id and wp.last_seen > now() - interval '7 days'
                ) s), '[]'::jsonb) as plataformas,
      greatest(
        (select max(pr.last_seen) from public.presence pr where pr.user_id = u.id),
        (select max(wp.last_seen) from public.web_presence wp where wp.user_id = u.id)
      ) as ultima_actividad,
      (select pr.app_version from public.presence pr
        where pr.user_id = u.id order by pr.last_seen desc limit 1) as version,
      (select count(*)::int from public.support_messages sm
        where sm.user_id = u.id and sm.kind = 'direct'
          and sm.sender = 'user' and sm.read_at is null) as sin_leer_directo
    from auth.users u
    order by ultima_actividad desc nulls last
    limit 1000
  ) x;
  return result;
end $$;
revoke all on function public.admin_users_list() from public;
grant execute on function public.admin_users_list() to authenticated;
