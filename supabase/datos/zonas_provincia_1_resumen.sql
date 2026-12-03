-- =====================================================================
-- LeadHunter - Zonas de UNA provincia, paso 1: RESUMEN (vista previa)
-- ---------------------------------------------------------------------
-- SOLO LECTURA: no cambia nada. No muestra datos de negocios.
-- Cuenta cuántas zonas se cargarían a partir de la lista oficial
-- (public.localidades_oficiales, localidades censales de la provincia).
-- Antes hay que haber corrido "Cargar localidades oficiales" en modo
-- aplicar CON EL MISMO provincia_id.
--
-- Mismo criterio que los SQL de Córdoba (zonas_cordoba_*), que siguen
-- igual. La Ciudad Autónoma de Buenos Aires (02) queda fuera por ahora.
--
-- CÓMO USARLO: cambiá los DOS valores del bloque "parametros" (abajo):
--   provincia_id  código de dos dígitos (Georef / INDEC), ej. '06'
--   provincia     nombre oficial, EXACTO como en la lista, ej. 'Buenos Aires'
-- Si los dos valores no corresponden a la misma provincia de la lista,
-- todo da 0 (nombre_coincide_con_lista = false).
--
-- Devuelve UNA fila:
--   nombre_coincide_con_lista     true si provincia_id y nombre coinciden
--                                 con la lista oficial (si es false, revisar)
--   localidades_censales          total en la lista oficial
--   excluidas_por_nombre_repetido localidades con nombre repetido en dos
--                                 departamentos (no se cargan: ambiguas)
--   ya_existen_como_zona          ya están en zonas (no se duplican)
--   nuevas_a_cargar               zonas nuevas (entran DESACTIVADAS)
--   nuevas_sin_poblacion          de las nuevas, sin población de municipio
--                                 (quedan al final del orden)
-- =====================================================================

with parametros as (
  select
    '06'::text           as provincia_id,   -- <- CAMBIAR: código de provincia
    'Buenos Aires'::text as provincia       -- <- CAMBIAR: nombre oficial
),
censales as (
  select
    lo.provincia,
    lo.nombre,
    lo.poblacion_municipio,
    count(*) over (partition by lo.nombre_normalizado) as repeticiones
  from public.localidades_oficiales lo
  join parametros p
    on lo.provincia_id = p.provincia_id
   and lo.provincia = p.provincia
  where lo.tipo = 'localidad_censal'
),
unicas as (
  select c.*,
    exists (
      select 1 from public.zonas z
      where z.pais = 'Argentina'
        and z.provincia = c.provincia
        and z.localidad = c.nombre
        and z.barrio is null
    ) as ya_existe
  from censales c
  where c.repeticiones = 1
)
select
  exists (select 1 from censales)                                   as nombre_coincide_con_lista,
  (select count(*) from censales)                                   as localidades_censales,
  (select count(*) from censales where repeticiones > 1)            as excluidas_por_nombre_repetido,
  (select count(*) from unicas where ya_existe)                     as ya_existen_como_zona,
  (select count(*) from unicas where not ya_existe)                 as nuevas_a_cargar,
  (select count(*) from unicas where not ya_existe
                                 and poblacion_municipio is null)   as nuevas_sin_poblacion;
