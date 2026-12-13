-- SQLite functions the app's SQL uses, for Postgres. Kept in their own schema (on the search_path).
-- Dates are TEXT 'YYYY-MM-DD HH:MM:SS' (UTC) in both databases, so text comparisons keep working.
CREATE SCHEMA IF NOT EXISTS sqlite_compat;
CREATE EXTENSION IF NOT EXISTS citext SCHEMA sqlite_compat;

CREATE OR REPLACE FUNCTION sqlite_compat.sl_ts(t text, mods text[]) RETURNS timestamp LANGUAGE plpgsql STABLE AS $$
DECLARE
  ts timestamp;
  m text;
  k int;
BEGIN
  IF t IS NULL THEN RETURN NULL; END IF;
  BEGIN
    IF lower(t) = 'now' THEN ts := (now() AT TIME ZONE 'UTC')::timestamp(3);
    ELSIF t ~ '^-?[0-9]+(\.[0-9]+)?$' THEN ts := (TIMESTAMP '-4713-11-24 12:00:00' + (t::numeric * INTERVAL '1 day'));
    ELSE ts := replace(replace(t, 'T', ' '), 'Z', '')::timestamp;
    END IF;
  EXCEPTION WHEN others THEN RETURN NULL;
  END;
  IF mods IS NOT NULL THEN
    FOREACH m IN ARRAY mods LOOP
      IF m IS NULL THEN RETURN NULL; END IF;
      m := lower(trim(m));
      IF m = 'start of month' THEN ts := date_trunc('month', ts);
      ELSIF m = 'start of year' THEN ts := date_trunc('year', ts);
      ELSIF m = 'start of day' THEN ts := date_trunc('day', ts);
      ELSIF m LIKE 'weekday %' THEN
        k := substr(m, 9)::int;
        ts := ts + (((k - extract(dow FROM ts)::int) + 7) % 7) * INTERVAL '1 day';
      ELSIF m IN ('utc', 'localtime', 'unixepoch', 'auto', 'subsec', 'subsecond') THEN NULL;
      ELSE
        BEGIN ts := ts + m::interval;
        EXCEPTION WHEN others THEN RETURN NULL;
        END;
      END IF;
    END LOOP;
  END IF;
  RETURN ts;
END $$;

CREATE OR REPLACE FUNCTION sqlite_compat.sl_datetime(t text, VARIADIC mods text[] DEFAULT '{}') RETURNS text LANGUAGE sql STABLE AS $$
  SELECT to_char(sqlite_compat.sl_ts(t, mods), 'YYYY-MM-DD HH24:MI:SS') $$;
CREATE OR REPLACE FUNCTION sqlite_compat.sl_datetime(t bigint, VARIADIC mods text[] DEFAULT '{}') RETURNS text LANGUAGE sql STABLE AS $$
  SELECT sqlite_compat.sl_datetime(t::text, VARIADIC mods) $$;
CREATE OR REPLACE FUNCTION sqlite_compat.sl_date(t text, VARIADIC mods text[] DEFAULT '{}') RETURNS text LANGUAGE sql STABLE AS $$
  SELECT to_char(sqlite_compat.sl_ts(t, mods), 'YYYY-MM-DD') $$;
CREATE OR REPLACE FUNCTION sqlite_compat.sl_julianday(t text, VARIADIC mods text[] DEFAULT '{}') RETURNS double precision LANGUAGE sql STABLE AS $$
  SELECT extract(epoch FROM sqlite_compat.sl_ts(t, mods))::double precision / 86400.0 + 2440587.5 $$;

CREATE OR REPLACE FUNCTION sqlite_compat.sl_strftime(fmt text, t text, VARIADIC mods text[] DEFAULT '{}') RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE
  ts timestamp := sqlite_compat.sl_ts(t, mods);
  out text := '';
  i int := 1;
  c text;
BEGIN
  IF ts IS NULL OR fmt IS NULL THEN RETURN NULL; END IF;
  WHILE i <= length(fmt) LOOP
    c := substr(fmt, i, 1);
    IF c = '%' AND i < length(fmt) THEN
      i := i + 1;
      c := substr(fmt, i, 1);
      out := out || CASE c
        WHEN 'Y' THEN to_char(ts, 'YYYY') WHEN 'm' THEN to_char(ts, 'MM') WHEN 'd' THEN to_char(ts, 'DD')
        WHEN 'H' THEN to_char(ts, 'HH24') WHEN 'M' THEN to_char(ts, 'MI') WHEN 'S' THEN to_char(ts, 'SS')
        WHEN 'f' THEN to_char(ts, 'SS.MS') WHEN 'w' THEN extract(dow FROM ts)::int::text
        WHEN 'j' THEN to_char(ts, 'DDD') WHEN 's' THEN floor(extract(epoch FROM ts))::bigint::text
        WHEN 'W' THEN lpad(((extract(doy FROM ts)::int + 6 - ((extract(dow FROM ts)::int + 6) % 7)) / 7)::text, 2, '0')
        WHEN '%' THEN '%' ELSE '%' || c END;
    ELSE
      out := out || c;
    END IF;
    i := i + 1;
  END LOOP;
  RETURN out;
END $$;

-- max(a, b) / min(a, b) with two or three arguments are scalar functions in SQLite.
CREATE OR REPLACE FUNCTION sqlite_compat.max(a anycompatible, b anycompatible) RETURNS anycompatible LANGUAGE sql IMMUTABLE AS $$ SELECT CASE WHEN a IS NULL OR b IS NULL THEN NULL ELSE GREATEST(a, b) END $$;
CREATE OR REPLACE FUNCTION sqlite_compat.min(a anycompatible, b anycompatible) RETURNS anycompatible LANGUAGE sql IMMUTABLE AS $$ SELECT CASE WHEN a IS NULL OR b IS NULL THEN NULL ELSE LEAST(a, b) END $$;
CREATE OR REPLACE FUNCTION sqlite_compat.max(a anycompatible, b anycompatible, c anycompatible) RETURNS anycompatible LANGUAGE sql IMMUTABLE AS $$ SELECT CASE WHEN a IS NULL OR b IS NULL OR c IS NULL THEN NULL ELSE GREATEST(a, b, c) END $$;
CREATE OR REPLACE FUNCTION sqlite_compat.min(a anycompatible, b anycompatible, c anycompatible) RETURNS anycompatible LANGUAGE sql IMMUTABLE AS $$ SELECT CASE WHEN a IS NULL OR b IS NULL OR c IS NULL THEN NULL ELSE LEAST(a, b, c) END $$;
-- round(real, digits): Postgres only has it for numeric.
CREATE OR REPLACE FUNCTION sqlite_compat.round(x double precision, d integer) RETURNS double precision LANGUAGE sql IMMUTABLE AS $$ SELECT round(x::numeric, d)::double precision $$;
CREATE OR REPLACE FUNCTION sqlite_compat.round(x double precision, d bigint) RETURNS double precision LANGUAGE sql IMMUTABLE AS $$ SELECT round(x::numeric, d::int)::double precision $$;
-- SUM(a > b) / AVG(a > b): SQLite treats a comparison as 0 or 1.
CREATE OR REPLACE FUNCTION sqlite_compat.sl_bool_add(s bigint, v boolean) RETURNS bigint LANGUAGE sql IMMUTABLE AS $$ SELECT CASE WHEN v IS NULL THEN s ELSE COALESCE(s, 0) + v::int END $$;
CREATE OR REPLACE AGGREGATE sqlite_compat.sum(boolean) (SFUNC = sqlite_compat.sl_bool_add, STYPE = bigint);
CREATE OR REPLACE FUNCTION sqlite_compat.sl_bool_avg_add(s double precision[], v boolean) RETURNS double precision[] LANGUAGE sql IMMUTABLE AS $$ SELECT CASE WHEN v IS NULL THEN s ELSE ARRAY[s[1] + v::int, s[2] + 1] END $$;
CREATE OR REPLACE FUNCTION sqlite_compat.sl_bool_avg_end(s double precision[]) RETURNS double precision LANGUAGE sql IMMUTABLE AS $$ SELECT CASE WHEN s[2] = 0 THEN NULL ELSE s[1] / s[2] END $$;
CREATE OR REPLACE AGGREGATE sqlite_compat.avg(boolean) (SFUNC = sqlite_compat.sl_bool_avg_add, STYPE = double precision[], FINALFUNC = sqlite_compat.sl_bool_avg_end, INITCOND = '{0,0}');
