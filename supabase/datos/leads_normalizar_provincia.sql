-- =====================================================================
-- LeadHunter - Leads: unificar el nombre de la provincia
-- ---------------------------------------------------------------------
-- Esto NO es una migración: son DATOS, para correr a mano en el SQL
-- Editor de Supabase (en una pestaña nueva), UNA vez.
-- ANTES de correrlo: tener la exportación completa de la tabla leads
-- (la del 2026-12-03). Esa copia es la red de seguridad real.
--
-- QUÉ HACE, EN CRIOLLO:
--   Google guarda la provincia como "Provincia de Buenos Aires", y la
--   lista oficial la llama "Buenos Aires". En el panel aparecen como dos
--   provincias distintas. Este SQL le saca el "Provincia de " de adelante
--   SOLO cuando lo que queda es EXACTAMENTE el nombre oficial de una
--   provincia que está en public.localidades_oficiales (hoy: Córdoba y
--   Buenos Aires). Ejemplo: "Provincia de Buenos Aires" -> "Buenos Aires".
--
-- QUÉ NO HACE:
--   - NO borra nada.
--   - NO toca la Ciudad de Buenos Aires ("Cdad. Autónoma de Buenos
--     Aires", "Ciudad Autónoma de Buenos Aires", "capital federal"),
--     ni "Gran Buenos Aires", ni provincias sin lista oficial, ni otros
--     países: quedan como están.
--   - NO cambia ninguna otra columna ni otra tabla. Ojo: la base pone
--     sola la hora del cambio en "actualizado_en" (es su regla de
--     siempre, la misma que con "Reparar localidades"). Esa hora sirve
--     para deshacer (ver abajo).
--   - Correrlo dos veces no cambia nada la segunda vez.
--
-- Devuelve UNA fila:
--   filas_corregidas          cuántos leads cambió ahora
--   quedan_con_provincia_de   cuántos leads siguen con "Provincia de ..."
--                             (los de provincias SIN lista oficial)
--   leads_buenos_aires        cuántos leads tienen provincia "Buenos Aires"
--
-- CÓMO DESHACERLO (solo las filas corregidas):
--   Todas las filas corregidas quedan con la MISMA hora en
--   actualizado_en (la de la corrida). Si después nadie las tocó:
--     1. Ver la hora (la de la corrida es la que tiene muchas filas):
--          select actualizado_en, count(*)
--          from public.leads where provincia = 'Buenos Aires'
--          group by 1 order by 2 desc limit 5;
--     2. Volver a poner el nombre de antes, con esa hora exacta:
--          update public.leads
--          set provincia = 'Provincia de Buenos Aires'
--          where provincia = 'Buenos Aires'
--            and actualizado_en = '<hora del paso 1>';
--   Si alguna fila se tocó después (por ejemplo, otra búsqueda la
--   encontró de nuevo), ya no tiene esa hora: para esos casos, la red
--   de seguridad es la exportación del 2026-12-03.
-- =====================================================================

begin;

with oficiales as (
  -- Nombres oficiales de provincia de la lista (hoy: Córdoba, Buenos Aires).
  select distinct lo.provincia
  from public.localidades_oficiales lo
),
corregidas as (
  update public.leads l
  set provincia = o.provincia
  from oficiales o
  where l.provincia = 'Provincia de ' || o.provincia
  returning l.provincia
)
-- Los conteos de public.leads de abajo ven la tabla de ANTES del cambio
-- (misma sentencia), por eso se les suma o resta lo corregido.
select
  (select count(*) from corregidas)                                      as filas_corregidas,
  (select count(*) from public.leads where provincia like 'Provincia de %')
    - (select count(*) from corregidas)                                  as quedan_con_provincia_de,
  (select count(*) from public.leads where provincia = 'Buenos Aires')
    + (select count(*) from corregidas where provincia = 'Buenos Aires') as leads_buenos_aires;

commit;
