// Pruebas de los argumentos de gosom (no corre Docker).
import { describe, expect, it } from 'vitest';
import { archivosDeBusqueda, argumentosGosom, cortadaPorTiempo, PROFUNDIDAD_COLA, SEGUNDOS_GRACIA_KILL } from './gosom.js';

describe('gosom de la cola', () => {
  it('cada búsqueda tiene su propia carpeta (nunca se reimporta un CSV viejo)', () => {
    const a = archivosDeBusqueda('/tmp/ficticia', 1);
    const b = archivosDeBusqueda('/tmp/ficticia', 2);
    expect(a.carpeta).toBe('/tmp/ficticia/busqueda-0001');
    expect(a.csv).toBe('/tmp/ficticia/busqueda-0001/out/results.csv');
    expect(a.carpeta).not.toBe(b.carpeta);
  });

  it('mismas opciones que Buscar, con profundidad fija y tope de tiempo', () => {
    const args = argumentosGosom('gosom/google-maps-scraper:v1.19.0', archivosDeBusqueda('/tmp/ficticia', 1), 1200);
    // "timeout" corta a los 1200 s y, si gosom no termina, lo mata 30 s después.
    expect(args.slice(0, 3)).toEqual([`--kill-after=${SEGUNDOS_GRACIA_KILL}s`, '1200s', 'docker']);
    expect(SEGUNDOS_GRACIA_KILL).toBe(30);
    const texto = args.join(' ');
    expect(texto).toContain(`-depth ${PROFUNDIDAD_COLA}`);
    expect(texto).toContain('-lang es -c 1 -email -exit-on-inactivity 3m');
    expect(texto).toContain('-e DISABLE_TELEMETRY=1');
    expect(texto).toContain('/tmp/ficticia/busqueda-0001/queries.txt:/queries.txt:ro');
    // Docker no recibe ninguna variable de Supabase.
    expect(texto).not.toMatch(/SUPABASE/);
  });

  it('se cuenta como cortada por tiempo si actuó el vigilante o si duró el máximo', () => {
    expect(cortadaPorTiempo(619, 1200, false)).toBe(false);
    expect(cortadaPorTiempo(1200, 1200, false)).toBe(true);
    expect(cortadaPorTiempo(1230, 1200, false)).toBe(true);
    expect(cortadaPorTiempo(5, 1200, true)).toBe(true);
  });
});
