-- Repairs jsonb values stored as JSON strings (e.g. '"[]"' instead of '[]') by an early deployment whose
-- driver serialized already-serialized JSON a second time. No column of the schema holds a bare JSON string
-- by design, so every top-level string that itself parses as an array or object is unwrapped.
do $$
declare
  c record;
begin
  for c in
    select table_name, column_name
    from information_schema.columns
    where table_schema = 'public' and data_type = 'jsonb'
  loop
    execute format(
      'update public.%I set %I = (%I #>> ''{}'')::jsonb where jsonb_typeof(%I) = ''string'' and left(%I #>> ''{}'', 1) in (''['', ''{'')',
      c.table_name, c.column_name, c.column_name, c.column_name, c.column_name
    );
  end loop;
end $$;
