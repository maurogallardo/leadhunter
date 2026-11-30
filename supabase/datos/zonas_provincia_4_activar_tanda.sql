-- =====================================================================
-- LeadHunter - Zonas de UNA provincia, paso 4: ACTIVAR UNA TANDA
-- ---------------------------------------------------------------------
-- Para correr a mano en el SQL Editor de Supabase, cuando decidas.
-- Activa las zonas de la provincia con prioridad entre DESDE y HASTA.
-- Activar NO busca nada: después hay que correr "Armar cola" y
-- "Procesar cola" a mano.
--
-- ANTES de activar pueblos chicos, ver docs/DEUDA.md (tema "dos
-- búsquedas seguidas sin resultados"): con la regla actual, la cola
-- se frena seguido en localidades con pocos negocios.
--
-- La prioridad empieza en 1 en cada provincia: si hay zonas activas de
-- otra provincia con la misma prioridad, la cola las alterna
-- (1 de una, 1 de la otra, 2 de una, 2 de la otra...).
--
-- CÓMO USARLO:
--   1. cambiá los DOS valores del bloque "parametros" (abajo), iguales a
--      los de los pasos 1 a 3;
--   2. cambiá los DOS números de la línea "between" (DESDE y HASTA).
--      Para ver qué prioridad tiene cada localidad: paso 2.
-- Si provincia_id y nombre no son de la misma provincia de la lista
-- oficial, no activa nada.
--
-- Al final devuelve UNA fila con cuántas quedaron activas.
-- =====================================================================

begin;

with parametros as (
  select
    '06'::text           as provincia_id,   -- <- CAMBIAR: código de provincia
    'Buenos Aires'::text as provincia       -- <- CAMBIAR: nombre oficial
),
-- Solo si los dos valores son de la misma provincia en la lista oficial.
provincia_ok as (
  select p.provincia
  from parametros p
  where exists (
    select 1 from public.localidades_oficiales lo
    where lo.provincia_id = p.provincia_id
      and lo.provincia = p.provincia
  )
),
activadas as (
  update public.zonas z
  set activo = true
  from provincia_ok p
  where z.pais = 'Argentina'
    and z.provincia = p.provincia
    and z.barrio is null
    and z.activo = false
    and z.prioridad between 1 and 10   -- <- CAMBIAR: DESDE y HASTA
  returning z.id
),
previas as (
  select z.id, z.activo
  from public.zonas z
  join provincia_ok p on z.provincia = p.provincia
  where z.pais = 'Argentina'
)
select
  (select count(*) from activadas)                                         as activadas_ahora,
  (select count(*) from previas where activo)
    + (select count(*) from activadas)                                     as activas,
  (select count(*) from previas where not activo)
    - (select count(*) from activadas)                                     as desactivadas;

commit;
