-- Admin: 1) portada del Inicio web elegida desde Admin,
--        2) mapa de visitas (ubicacion aproximada, sin guardar IP),
--        3) salud de servidores (parte de base de datos).

-- ============ 1) PORTADA WEB ============
create table if not exists public.web_home_hero (
  id int primary key check (id = 1),
  item_type text not null check (item_type in ('movie','tv','anime','novel','wwe')),
  item_id bigint not null check (item_id > 0),
  title text not null,
  backdrop text,
  poster text,
  logo text,
  overview text,
  year int,
  rating numeric,
  genres jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by uuid
);
alter table public.web_home_hero enable row level security;
revoke all on public.web_home_hero from anon, authenticated;

-- Lectura publica: la web pregunta que portada puso Frailin (null = automatica).
create or replace function public.web_home_hero()
 returns jsonb language sql stable security definer set search_path to 'public'
as $function$
  select case when h.id is null then null else jsonb_build_object(
    'type', h.item_type, 'id', h.item_id, 'title', h.title,
    'backdrop', h.backdrop, 'poster', h.poster, 'logo', h.logo,
    'overview', h.overview, 'year', h.year, 'rating', h.rating,
    'genres', h.genres, 'updated_at', h.updated_at, 'pinned', true)
  end
  from (select 1 as k) k left join public.web_home_hero h on h.id = 1;
$function$;
revoke all on function public.web_home_hero() from public;
grant execute on function public.web_home_hero() to anon, authenticated;

-- Escritura solo Admin. p_item null = volver a la portada automatica.
create or replace function public.admin_set_home_hero(p_item jsonb default null)
 returns jsonb language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_type text := p_item->>'type';
  v_id bigint;
  v_title text := nullif(left(trim(coalesce(p_item->>'title','')), 200), '');
  v_url text;
begin
  if not public.is_vrek_admin() then raise exception 'no autorizado'; end if;
  if p_item is null then
    delete from public.web_home_hero where id = 1;
    return jsonb_build_object('pinned', false);
  end if;
  begin v_id := (p_item->>'id')::bigint; exception when others then v_id := null; end;
  if v_type not in ('movie','tv','anime','novel','wwe') or v_id is null or v_id <= 0
     or v_title is null then
    raise exception 'portada_invalida';
  end if;
  foreach v_url in array array[p_item->>'backdrop', p_item->>'poster', p_item->>'logo'] loop
    if v_url is not null and (char_length(v_url) > 600 or v_url !~ '^https://') then
      raise exception 'portada_url_invalida';
    end if;
  end loop;
  insert into public.web_home_hero
    (id, item_type, item_id, title, backdrop, poster, logo, overview, year, rating, genres, updated_at, updated_by)
  values (1, v_type, v_id, v_title,
    nullif(p_item->>'backdrop',''), nullif(p_item->>'poster',''), nullif(p_item->>'logo',''),
    nullif(left(coalesce(p_item->>'overview',''), 2000), ''),
    case when (p_item->>'year') ~ '^\d{4}$' then (p_item->>'year')::int end,
    case when (p_item->>'rating') ~ '^\d+(\.\d+)?$' then (p_item->>'rating')::numeric end,
    case when jsonb_typeof(p_item->'genres') = 'array'
         then (select coalesce(jsonb_agg(left(g, 60)), '[]'::jsonb)
                 from jsonb_array_elements_text(p_item->'genres') g limit 8)
         else '[]'::jsonb end,
    now(), auth.uid())
  on conflict (id) do update set
    item_type = excluded.item_type, item_id = excluded.item_id, title = excluded.title,
    backdrop = excluded.backdrop, poster = excluded.poster, logo = excluded.logo,
    overview = excluded.overview, year = excluded.year, rating = excluded.rating,
    genres = excluded.genres, updated_at = now(), updated_by = auth.uid();
  return public.web_home_hero();
end $function$;
revoke all on function public.admin_set_home_hero(jsonb) from public, anon;
grant execute on function public.admin_set_home_hero(jsonb) to authenticated;

-- ============ 2) MAPA DE VISITAS ============
-- Ubicacion aproximada (pais/ciudad, coordenadas redondeadas a ~11 km).
-- Nunca se guarda la IP del visitante.
alter table public.web_presence
  add column if not exists country_code text,
  add column if not exists country text,
  add column if not exists region text,
  add column if not exists city text,
  add column if not exists lat double precision,
  add column if not exists lon double precision,
  add column if not exists timezone text;
alter table public.web_visit_events
  add column if not exists country_code text,
  add column if not exists country text,
  add column if not exists region text,
  add column if not exists city text,
  add column if not exists lat double precision,
  add column if not exists lon double precision,
  add column if not exists timezone text;

-- Heartbeat nuevo con ubicacion. El anterior (7 args) sigue vivo para
-- pestanas viejas ya abiertas; la web nueva usa este.
create or replace function public.web_heartbeat_geo(
  p_session text, p_path text, p_new_visit boolean default false,
  p_watching boolean default false, p_watching_title text default null,
  p_watching_type text default null, p_watching_id bigint default null,
  p_country_code text default null, p_country text default null,
  p_region text default null, p_city text default null,
  p_lat double precision default null, p_lon double precision default null,
  p_timezone text default null)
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
  v_cc text := case when upper(coalesce(p_country_code,'')) ~ '^[A-Z]{2}$'
                    then upper(p_country_code) end;
  v_country text := nullif(left(trim(coalesce(p_country,'')), 80), '');
  v_region text := nullif(left(trim(coalesce(p_region,'')), 80), '');
  v_city text := nullif(left(trim(coalesce(p_city,'')), 80), '');
  v_lat double precision := case when p_lat between -90 and 90 then round(p_lat::numeric, 1)::double precision end;
  v_lon double precision := case when p_lon between -180 and 180 then round(p_lon::numeric, 1)::double precision end;
  v_tz text := case when coalesce(p_timezone,'') ~ '^[A-Za-z_+-]+(/[A-Za-z_+-]+){0,2}$'
                     and char_length(p_timezone) <= 64 then p_timezone end;
begin
  if p_session is null or p_session !~ '^[A-Za-z0-9_-]{16,64}$' then
    raise exception 'session_invalida';
  end if;
  if char_length(v_path) > 512 or v_path !~ '^/' or v_path ~ '^//'
     or v_path ~ '[[:space:][:cntrl:]\\?#]' then
    raise exception 'path_invalido';
  end if;
  if v_country ~ '[[:cntrl:]]' or v_region ~ '[[:cntrl:]]' or v_city ~ '[[:cntrl:]]' then
    v_country := null; v_region := null; v_city := null;
  end if;
  if v_lat is null or v_lon is null then v_lat := null; v_lon := null; end if;
  if not v_watching or (v_title is null and v_id is null) then
    v_watching := false; v_title := null; v_type := null; v_id := null;
  end if;
  select last_seen into v_prev from public.web_presence where session_id = p_session;
  insert into public.web_presence
    (session_id, user_id, path, first_seen, last_seen, visits,
     watching, watching_title, watching_type, watching_id, watching_since,
     country_code, country, region, city, lat, lon, timezone)
  values
    (p_session, auth.uid(), v_path, now(), now(),
     case when coalesce(p_new_visit, false) then 1 else 0 end,
     v_watching, v_title, v_type, v_id,
     case when v_watching then now() else null end,
     v_cc, v_country, v_region, v_city, v_lat, v_lon, v_tz)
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
      else now() end,
    country_code = coalesce(excluded.country_code, public.web_presence.country_code),
    country = coalesce(excluded.country, public.web_presence.country),
    region = coalesce(excluded.region, public.web_presence.region),
    city = coalesce(excluded.city, public.web_presence.city),
    lat = coalesce(excluded.lat, public.web_presence.lat),
    lon = coalesce(excluded.lon, public.web_presence.lon),
    timezone = coalesce(excluded.timezone, public.web_presence.timezone);
  if coalesce(p_new_visit, false) and (v_prev is null or v_prev < now() - interval '5 seconds') then
    insert into public.web_visit_events
      (session_id, user_id, path, country_code, country, region, city, lat, lon, timezone)
    values (p_session, auth.uid(), v_path, v_cc, v_country, v_region, v_city, v_lat, v_lon, v_tz);
  end if;
end $function$;
revoke all on function public.web_heartbeat_geo(text, text, boolean, boolean, text, text, bigint, text, text, text, text, double precision, double precision, text) from public;
grant execute on function public.web_heartbeat_geo(text, text, boolean, boolean, text, text, bigint, text, text, text, text, double precision, double precision, text)
  to anon, authenticated;

-- admin_web_visits: igual que antes + mapa (30 dias y ahora) + ubicacion.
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
               (array_agg(w.country order by w.last_seen desc))[1] as country,
               (array_agg(w.country_code order by w.last_seen desc))[1] as country_code,
               (array_agg(w.city order by w.last_seen desc))[1] as city,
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
               w.path, w.first_seen, w.last_seen, w.visits,
               w.country, w.country_code, w.city, w.timezone
          from public.web_presence w left join auth.users u on u.id = w.user_id
         order by w.last_seen desc limit 40) x), '[]'::jsonb),
    'mapa', coalesce((select jsonb_agg(x order by x.visitas desc) from (
        select country_code, coalesce(country, country_code, 'Desconocido') as country,
               city, lat, lon,
               count(*)::int as visitas,
               count(distinct session_id)::int as personas,
               count(*) filter (where user_id is null)::int as invitados,
               max(created_at) as ultima
          from public.web_visit_events
         where created_at > now() - interval '30 days'
           and lat is not null and lon is not null
         group by country_code, country, city, lat, lon
         order by visitas desc limit 100) x), '[]'::jsonb),
    'mapa_ahora', coalesce((select jsonb_agg(x order by x.personas desc) from (
        select country_code, coalesce(country, country_code, 'Desconocido') as country,
               city, lat, lon, count(*)::int as personas,
               count(*) filter (where user_id is null)::int as invitados
          from public.web_presence
         where last_seen > now() - interval '2 minutes'
           and lat is not null and lon is not null
         group by country_code, country, city, lat, lon
         order by personas desc limit 100) x), '[]'::jsonb),
    'paises', coalesce((select jsonb_agg(x order by x.visitas desc) from (
        select country_code, coalesce(country, country_code, 'Desconocido') as country,
               count(*)::int as visitas,
               count(distinct session_id)::int as personas,
               count(*) filter (where user_id is null)::int as invitados
          from public.web_visit_events
         where created_at > now() - interval '30 days' and country_code is not null
         group by country_code, country
         order by visitas desc limit 30) x), '[]'::jsonb),
    'con_ubicacion_30d', (select count(*)::int from public.web_visit_events
        where created_at > now() - interval '30 days' and lat is not null),
    'sin_ubicacion_30d', (select count(*)::int from public.web_visit_events
        where created_at > now() - interval '30 days' and lat is null)
  ) into result;
  return result;
end $function$;
revoke all on function public.admin_web_visits() from public, anon;
grant execute on function public.admin_web_visits() to authenticated;

-- ============ 3) SALUD DE SERVIDORES (base de datos) ============
create or replace function public.admin_server_health()
 returns jsonb language plpgsql stable security definer set search_path to 'public'
as $function$
declare result jsonb;
begin
  if not public.is_vrek_admin() then raise exception 'no autorizado'; end if;
  select jsonb_build_object(
    'ahora', now(),
    'db_tamano_bytes', pg_database_size(current_database()),
    'db_conexiones', (select count(*)::int from pg_stat_activity),
    'db_conexiones_activas', (select count(*)::int from pg_stat_activity where state = 'active'),
    'db_max_conexiones', current_setting('max_connections')::int,
    'db_cache_hit', (select case when blks_hit + blks_read > 0
        then round(100.0 * blks_hit / (blks_hit + blks_read), 1) end
        from pg_stat_database where datname = current_database()),
    'usuarios_total', (select count(*)::int from auth.users),
    'web_en_linea', (select count(*)::int from public.web_presence where last_seen > now() - interval '2 minutes'),
    'ultimo_latido_web', (select max(last_seen) from public.web_presence),
    'ultima_visita_web', (select max(created_at) from public.web_visit_events),
    'visitas_24h', (select count(*)::int from public.web_visit_events where created_at > now() - interval '24 hours'),
    'chats_sin_leer', (select count(*)::int from public.support_messages
        where sender = 'user' and read_at is null),
    'actualizaciones_archivos', (select count(*)::int from storage.objects where bucket_id = 'vrek-updates'),
    'actualizaciones_bytes', coalesce((select sum((metadata->>'size')::bigint)
        from storage.objects where bucket_id = 'vrek-updates'), 0),
    'portada_fijada', (select title from public.web_home_hero where id = 1)
  ) into result;
  return result;
end $function$;
revoke all on function public.admin_server_health() from public, anon;
grant execute on function public.admin_server_health() to authenticated;
