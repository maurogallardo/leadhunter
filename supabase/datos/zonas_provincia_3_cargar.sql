-- =====================================================================
-- LeadHunter - Zonas de UNA provincia, paso 3: CARGAR
-- ---------------------------------------------------------------------
-- Esto NO es una migración: son DATOS, para correr a mano en el SQL
-- Editor de Supabase, después de mirar los pasos 1 y 2.
--
-- CÓMO USARLO: cambiá los DOS valores del bloque "parametros" (abajo),
-- iguales a los de los pasos 1 y 2.
--
-- Carga una zona por cada localidad censal de la provincia de la lista
-- oficial (public.localidades_oficiales), con:
--   - pais 'Argentina', provincia y nombre de la localidad tal como están
--     en la lista oficial;
--   - lat y lng del centro oficial de la localidad;
--   - prioridad según el orden del paso 2 (población del municipio),
--     empezando en 1 dentro de la provincia;
--   - activo = FALSE: NINGUNA zona nueva se busca hasta activarla
--     (paso 4). Armar cola solo usa zonas activas.
--
-- No carga las localidades con nombre repetido en dos departamentos.
-- No duplica ni toca zonas que ya existen.
-- Correrlo dos veces no repite nada.
-- No borra ni modifica datos existentes.
-- Si provincia_id y nombre no son de la misma provincia, no carga nada.
--
-- Al final devuelve UNA fila con el resultado.
-- =====================================================================

begin;

with parametros as (
  select
    '06'::text           as provincia_id,   -- <- CAMBIAR: código de provincia
    'Buenos Aires'::text as provincia       -- <- CAMBIAR: nombre oficial
),
censales as (
  select
    lo.provincia,
    lo.nombre,
    lo.municipio,
    lo.lat,
    lo.lng,
    lo.poblacion_municipio,
    count(*) over (partition by lo.nombre_normalizado) as repeticiones
  from public.localidades_oficiales lo
  join parametros p
    on lo.provincia_id = p.provincia_id
   and lo.provincia = p.provincia
  where lo.tipo = 'localidad_censal'
),
ordenadas as (
  select
    c.*,
    row_number() over (
      order by c.poblacion_municipio desc nulls last,
               (c.nombre = c.municipio) desc,
               c.nombre
    ) as prioridad
  from censales c
  where c.repeticiones = 1
),
insertadas as (
  insert into public.zonas (pais, provincia, localidad, lat, lng, prioridad, activo)
  select 'Argentina', o.provincia, o.nombre, o.lat, o.lng, o.prioridad, false
  from ordenadas o
  order by o.prioridad
  on conflict do nothing
  returning 1
),
-- Zonas de la provincia que ya estaban antes de esta carga.
previas as (
  select z.activo
  from public.zonas z
  join parametros p on z.provincia = p.provincia
  where z.pais = 'Argentina'
)
select
  (select count(*) from insertadas)                                        as cargadas_ahora,
  (select count(*) from previas) + (select count(*) from insertadas)       as zonas_de_la_provincia,
  (select count(*) from previas where activo)                              as activas,
  (select count(*) from previas where not activo)
    + (select count(*) from insertadas)                                    as desactivadas;

commit;
