// Pruebas de que una búsqueda que se cuelga o falla no frena la cola.
// Reloj simulado (vi.useFakeTimers): nada corre de verdad ni espera de verdad.
// Los errores tienen textos INVENTADOS que imitan lo que no se debe imprimir.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { conLimiteDeTiempo, fetchConLimite } from './limite.js';
import {
  cambioAlTerminar,
  cambioAlTomar,
  claseDeError,
  codigoNumerico,
  type DatosBusqueda,
  detalleDeExcepcion,
  esElegible,
  lineaErrorBusqueda,
  lineaInicioBusqueda,
  lineasResumenCola,
  type Pendiente,
  resultadoDeBusqueda,
  sumarBusqueda,
  sumarErrorAislado,
  totalesIniciales,
  trasError,
} from './reglas.js';

describe('corte por tiempo (reloj simulado)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('una búsqueda que nunca termina se corta al llegar al límite, y se avisa UNA vez', async () => {
    const alVencer = vi.fn();
    const colgada = new Promise<number>(() => {}); // nunca termina
    const espera = conLimiteDeTiempo(colgada, 1_200_000, alVencer);

    await vi.advanceTimersByTimeAsync(1_199_999);
    expect(alVencer).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(espera).resolves.toEqual({ tipo: 'tiempo_agotado' });
    expect(alVencer).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10_000_000);
    expect(alVencer).toHaveBeenCalledTimes(1);
  });

  it('una búsqueda que termina antes del límite devuelve su resultado y no corta nada', async () => {
    const alVencer = vi.fn();
    const rapida = new Promise<number>((resolve) => setTimeout(() => resolve(0), 619_000));
    const espera = conLimiteDeTiempo(rapida, 1_200_000, alVencer);
    await vi.advanceTimersByTimeAsync(619_000);
    await expect(espera).resolves.toEqual({ tipo: 'ok', valor: 0 });
    await vi.advanceTimersByTimeAsync(2_000_000);
    expect(alVencer).not.toHaveBeenCalled();
  });

  it('si la búsqueda falla antes del límite, el error sigue su camino', async () => {
    const falla = Promise.reject(new TypeError('inventado'));
    await expect(conLimiteDeTiempo(falla, 1000, vi.fn())).rejects.toBeInstanceOf(TypeError);
  });

  it('una llamada a la base que no responde se aborta al llegar a su tope', async () => {
    const fetchQueNuncaResponde = ((_: unknown, opciones?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        opciones?.signal?.addEventListener('abort', () => reject(opciones.signal?.reason));
      })) as typeof fetch;
    const llamada = fetchConLimite(60_000, fetchQueNuncaResponde)('https://ficticio.invalid/x');
    const resultado = llamada.then(
      () => 'respondio',
      (error: unknown) => claseDeError(error),
    );
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(resultado).resolves.toBe('TimeoutError');
  });

  it('una llamada a la base que responde a tiempo no se toca', async () => {
    const fetchRapido = (async () => new Response('[]', { status: 200 })) as typeof fetch;
    const respuesta = await fetchConLimite(60_000, fetchRapido)('https://ficticio.invalid/x');
    expect(respuesta.status).toBe(200);
  });
});

describe('búsqueda cortada por tiempo', () => {
  const base: DatosBusqueda = {
    senalesFuertes: 0,
    senalesDebiles: 0,
    filas: 0,
    codigoGosom: 124,
    importacionFatal: false,
    erroresImportacion: 0,
    codigoError: null,
    nuevos: 0,
    unidos: 0,
    cerosSeguidosAntes: 0,
    tiempoAgotado: true,
  };

  it('queda en error "tiempo_agotado" (no bloqueo), aunque haya traído filas', () => {
    const r = resultadoDeBusqueda(base);
    expect(r).toMatchObject({ tipo: 'error', detalle: { categoria: 'tiempo_agotado', clase: 'LimiteDeTiempo', codigo: 124 } });
    const conFilas = resultadoDeBusqueda({ ...base, filas: 15, nuevos: 10, unidos: 5 });
    expect(conFilas).toMatchObject({ tipo: 'error', detalle: { categoria: 'tiempo_agotado' } });
  });

  it('las reglas de bloqueo siguen mandando (no se cambian)', () => {
    expect(resultadoDeBusqueda({ ...base, senalesFuertes: 1 })).toMatchObject({ tipo: 'bloqueo', motivo: 'senales_fuertes' });
    expect(resultadoDeBusqueda({ ...base, cerosSeguidosAntes: 1 })).toMatchObject({ tipo: 'bloqueo', motivo: 'dos_sin_resultados' });
  });

  it('se cuenta en "cortadas por tiempo", no en errores aislados', () => {
    const t = sumarBusqueda(totalesIniciales(), resultadoDeBusqueda(base), 0, 0);
    expect(t.busquedasCortadasPorTiempo).toBe(1);
    expect(t.busquedasConError).toBe(1);
    expect(t.erroresAislados).toBe(0);
  });

  it('categorías de los demás errores', () => {
    const sinTiempo = { ...base, tiempoAgotado: false, codigoGosom: 0, filas: 10 };
    expect(resultadoDeBusqueda({ ...sinTiempo, importacionFatal: true, etapaImportacion: 'csv' })).toMatchObject({
      detalle: { categoria: 'csv' },
    });
    expect(
      resultadoDeBusqueda({ ...sinTiempo, importacionFatal: true, etapaImportacion: 'base', codigoError: '57014', claseErrorImportacion: 'TypeError' }),
    ).toMatchObject({ detalle: { categoria: 'base_de_datos', clase: 'TypeError', codigo: 57014 } });
    expect(resultadoDeBusqueda({ ...sinTiempo, erroresImportacion: 2, codigoError: 'desconocido' })).toMatchObject({
      detalle: { categoria: 'base_de_datos', codigo: null },
    });
    expect(resultadoDeBusqueda({ ...sinTiempo, importacionFatal: true })).toMatchObject({ detalle: { categoria: 'desconocido' } });
    expect(resultadoDeBusqueda({ ...sinTiempo, filas: 0, codigoGosom: 1 })).toMatchObject({
      detalle: { categoria: 'gosom', clase: 'CodigoDeSalida', codigo: 1 },
    });
  });
});

describe('un error aislado no corta la corrida', () => {
  /** Simula la corrida: devuelve en qué búsqueda se cortó (o null) y cuántos errores aislados hubo. */
  function correr(resultados: readonly ('ok' | 'error')[]): { cortadaEn: number | null; aislados: number; hechas: number } {
    let erroresSeguidos = 0;
    let totales = totalesIniciales();
    let hechas = 0;
    for (const [i, r] of resultados.entries()) {
      if (r === 'ok') {
        erroresSeguidos = 0;
        hechas++;
        continue;
      }
      const t = trasError(erroresSeguidos);
      erroresSeguidos = t.erroresSeguidos;
      if (t.cortar) return { cortadaEn: i + 1, aislados: totales.erroresAislados, hechas };
      totales = sumarErrorAislado(totales);
    }
    return { cortadaEn: null, aislados: totales.erroresAislados, hechas };
  }

  it('un error suelto: la corrida sigue con la próxima búsqueda', () => {
    expect(correr(['ok', 'error', 'ok', 'ok'])).toEqual({ cortadaEn: null, aislados: 1, hechas: 3 });
    expect(correr(['error', 'ok', 'error', 'ok', 'error', 'error', 'ok'])).toEqual({ cortadaEn: null, aislados: 4, hechas: 3 });
  });

  it('tres errores seguidos (ej. la base no responde) sí cortan, en la tercera', () => {
    expect(correr(['ok', 'error', 'error', 'error', 'ok'])).toEqual({ cortadaEn: 4, aislados: 2, hechas: 1 });
  });
});

describe('tope de reintentos de una búsqueda que siempre se cuelga', () => {
  it('después de 3 intentos cortados por tiempo ya no se vuelve a tomar', () => {
    const cortada = resultadoDeBusqueda({
      senalesFuertes: 0,
      senalesDebiles: 0,
      filas: 3,
      codigoGosom: 124,
      importacionFatal: false,
      erroresImportacion: 0,
      codigoError: null,
      nuevos: 3,
      unidos: 0,
      cerosSeguidosAntes: 0,
      tiempoAgotado: true,
    });
    let p: Pendiente = { id: 'p', rubro_id: 'r', zona_id: 'z', estado: 'pendiente', intentos: 0 };
    let corridas = 0;
    while (esElegible(p)) {
      corridas++;
      p = { ...p, ...(cambioAlTomar(p, 'T') as Partial<Pendiente>) };
      p = { ...p, ...(cambioAlTerminar(p, cortada, 'T') as Partial<Pendiente>) };
      expect(corridas).toBeLessThanOrEqual(3);
    }
    expect(corridas).toBe(3);
    expect(p).toMatchObject({ estado: 'error', intentos: 3 });
  });
});

describe('el log nunca muestra mensajes crudos', () => {
  const PROHIBIDOS = ['https://', 'ficticio', 'clave', 'Kiosco', 'Calle', 'eyJ', 'fetch failed', 'duplicate'];

  const errores: unknown[] = [
    // Error de red de Supabase tal como lo devuelve el cliente (objeto plano).
    {
      message: 'TypeError: fetch failed https://proyecto-ficticio.supabase.co/rest/v1/leads?apikey=clave-eyJ',
      details: 'Caused by: Error: connect ECONNRESET',
      hint: '',
      code: '',
    },
    // Error de Postgres con datos de un negocio en el mensaje.
    { message: 'duplicate key value: Kiosco Inventado, Calle Falsa 123', details: 'clave', hint: '', code: '23505' },
    new TypeError('fetch failed para https://ficticio.invalid con clave-eyJ'),
    { name: 'nombre con espacios https://ficticio', message: 'Kiosco Inventado' },
    'Kiosco Inventado en Calle Falsa 123',
    null,
  ];

  it('solo número de búsqueda, categoría, clase y código', () => {
    const lineas = errores.map((e, i) => lineaErrorBusqueda(i + 1, detalleDeExcepcion('base_de_datos', e)));
    expect(lineas[0]).toBe('  Error en busqueda 1: categoria base_de_datos | clase TypeError | codigo ninguno');
    expect(lineas[1]).toBe('  Error en busqueda 2: categoria base_de_datos | clase desconocida | codigo 23505');
    expect(lineas[2]).toBe('  Error en busqueda 3: categoria base_de_datos | clase TypeError | codigo ninguno');
    for (const linea of lineas) {
      for (const prohibido of PROHIBIDOS) expect(linea).not.toContain(prohibido);
      expect(linea).toMatch(/^ {2}Error en busqueda \d+: categoria [a-z_]+ \| clase [A-Za-z0-9]+ \| codigo (\d+|ninguno)$/);
    }
  });

  it('la línea de inicio y el resumen solo tienen números', () => {
    expect(lineaInicioBusqueda(26, 525)).toBe('Busqueda 26 (de 525 al empezar): empieza');
    let t = totalesIniciales();
    t = sumarErrorAislado(t);
    const lineas = lineasResumenCola({ totales: { ...t, busquedasCortadasPorTiempo: 2 }, quedan: 3, estado: 'ok', bloqueo: null, relanzar: true });
    expect(lineas).toContain('Busquedas cortadas por tiempo: 2');
    expect(lineas).toContain('Busquedas con error aislado (la corrida siguio): 1');
  });

  it('código numérico: Postgres, estado HTTP o ninguno', () => {
    expect(codigoNumerico({ code: '57014' })).toBe(57014);
    expect(codigoNumerico({ code: 'PGRST116' })).toBeNull();
    expect(codigoNumerico({ status: 503 })).toBe(503);
    expect(codigoNumerico('desconocido')).toBeNull();
    expect(codigoNumerico(undefined)).toBeNull();
  });
});

describe('la importación dice si se cortó por el CSV', () => {
  it('un CSV que no se puede leer -> fatal, etapa csv, sin tocar la base', async () => {
    const { importarCsv } = await import('../importacion/importar-csv.js');
    const { tmpdir } = await import('node:os');
    // Una carpeta en lugar de un archivo: leerla falla (EISDIR). La base no se usa.
    const r = await importarCsv({} as never, tmpdir(), 'rubro-ficticio');
    expect(r).toMatchObject({ fatal: true, etapaFatal: 'csv', claseError: 'Error', codigoError: 'EISDIR' });
    expect(r.contadores.filasLeidas).toBe(0);
  });
});
