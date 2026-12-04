// Reglas de la cola de búsquedas: funciones puras, sin red, sin base, sin
// Docker. Todo lo que decide la cola está acá (y probado en reglas.test.ts).

import { claseDeError } from '../importacion/decision.js';

export { claseDeError };

/** Fuente de la cola (columna cola_busquedas.fuente). */
export const FUENTE_COLA = 'gosom';

/** Intentos máximos por pendiente. Con 3 intentos fallidos queda en error y no se toca más. */
export const MAXIMO_INTENTOS = 3;

/** Si fallan tantas búsquedas seguidas, se corta la corrida (algo anda mal en general). */
export const MAXIMO_BUSQUEDAS_CON_ERROR_SEGUIDAS = 3;

/** Búsquedas seguidas con 0 resultados que se toman como bloqueo de Google. */
export const CEROS_SEGUIDOS_PARA_BLOQUEO = 2;

/** Pausa al azar entre búsquedas, en segundos. */
export const PAUSA_MINIMA_SEGUNDOS = 20;
export const PAUSA_MAXIMA_SEGUNDOS = 60;

/** Valor por defecto y máximo de "minutos_antes_de_relanzar". */
export const MINUTOS_RELANZAR_POR_DEFECTO = 315;
export const MINUTOS_RELANZAR_MAXIMO = 315;

/** Largo máximo de una consulta (igual que en "Buscar"). */
export const LARGO_MAXIMO_CONSULTA = 200;

/**
 * Tiempo máximo de gosom por búsqueda, en segundos. Si se pasa, se corta
 * gosom (y su contenedor), la búsqueda queda en error y la corrida sigue.
 * La más larga vista tardó 619 s; las grandes, de 4 a 10 minutos.
 * Tope 1500 (25 min) para que entre en el job: 315 min + 25 + 1 de margen
 * del vigilante + importar y cerrar < 350 (timeout-minutes del workflow).
 */
export const SEGUNDOS_POR_BUSQUEDA_POR_DEFECTO = 1200;
export const SEGUNDOS_POR_BUSQUEDA_MINIMO = 60;
export const SEGUNDOS_POR_BUSQUEDA_MAXIMO = 1500;

/** Tope de cada llamada a Supabase en Procesar cola (milisegundos). */
export const MS_POR_LLAMADA_A_LA_BASE = 60_000;

// ---------------------------------------------------------------------
// Tipos (filas de la base ya validadas)
// ---------------------------------------------------------------------

export interface Rubro {
  id: string;
  nombre: string;
  texto_busqueda: string | null;
  activo: boolean;
  creado_en: string;
}

export interface Zona {
  id: string;
  pais: string;
  provincia: string;
  localidad: string | null;
  barrio: string | null;
  prioridad: number;
  activo: boolean;
  creado_en: string;
}

export type EstadoPendiente = 'pendiente' | 'en_curso' | 'hecha' | 'error';

export interface Pendiente {
  id: string;
  rubro_id: string;
  zona_id: string;
  estado: EstadoPendiente;
  intentos: number;
}

export interface Par {
  rubro_id: string;
  zona_id: string;
}

// ---------------------------------------------------------------------
// Conversión de filas de la base (defensiva: lo raro se descarta)
// ---------------------------------------------------------------------

const texto = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const textoLleno = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);
const entero = (v: unknown): number | null => {
  if (typeof v === 'number' && Number.isInteger(v)) return v;
  if (typeof v === 'string' && /^-?\d+$/.test(v.trim())) return Number(v);
  return null;
};

export function filaARubro(f: Record<string, unknown>): Rubro | null {
  const id = textoLleno(f['id']);
  const nombre = textoLleno(f['nombre']);
  if (!id || !nombre) return null;
  return {
    id,
    nombre,
    texto_busqueda: texto(f['texto_busqueda']),
    activo: f['activo'] === true,
    creado_en: texto(f['creado_en']) ?? '',
  };
}

export function filaAZona(f: Record<string, unknown>): Zona | null {
  const id = textoLleno(f['id']);
  const provincia = textoLleno(f['provincia']);
  if (!id || !provincia) return null;
  return {
    id,
    pais: textoLleno(f['pais']) ?? 'Argentina',
    provincia,
    localidad: textoLleno(f['localidad']),
    barrio: textoLleno(f['barrio']),
    prioridad: entero(f['prioridad']) ?? 100,
    activo: f['activo'] === true,
    creado_en: texto(f['creado_en']) ?? '',
  };
}

const ESTADOS: readonly EstadoPendiente[] = ['pendiente', 'en_curso', 'hecha', 'error'];

export function filaAPendiente(f: Record<string, unknown>): Pendiente | null {
  const id = textoLleno(f['id']);
  const rubro_id = textoLleno(f['rubro_id']);
  const zona_id = textoLleno(f['zona_id']);
  const estado = ESTADOS.find((e) => e === f['estado']);
  if (!id || !rubro_id || !zona_id || !estado) return null;
  return { id, rubro_id, zona_id, estado, intentos: entero(f['intentos']) ?? 0 };
}

// ---------------------------------------------------------------------
// Armar cola
// ---------------------------------------------------------------------

const clavePar = (p: Par): string => `${p.rubro_id}|${p.zona_id}`;

export interface ResultadoArmado {
  zonasActivas: number;
  rubrosActivos: number;
  /** Combinaciones rubro × zona que hay que crear. */
  nuevos: Par[];
  /** Combinaciones activas que ya estaban en la cola (en cualquier estado). */
  yaExistian: number;
}

/**
 * Un pendiente por cada rubro activo × zona activa que todavía no esté en
 * la cola. Lo que ya existe (hecho, con error, lo que sea) no se repite.
 * El orden de "nuevos" sigue el orden de ejecución (zona por prioridad,
 * después rubro), solo para que sea predecible.
 */
export function armarPendientes(rubros: readonly Rubro[], zonas: readonly Zona[], existentes: readonly Par[]): ResultadoArmado {
  const rubrosActivos = ordenarRubros(rubros.filter((r) => r.activo));
  const zonasActivas = ordenarZonas(zonas.filter((z) => z.activo));
  const ya = new Set(existentes.map(clavePar));

  const nuevos: Par[] = [];
  let yaExistian = 0;
  for (const zona of zonasActivas) {
    for (const rubro of rubrosActivos) {
      const par = { rubro_id: rubro.id, zona_id: zona.id };
      const clave = clavePar(par);
      if (ya.has(clave)) {
        yaExistian++;
      } else {
        nuevos.push(par);
        ya.add(clave);
      }
    }
  }
  return { zonasActivas: zonasActivas.length, rubrosActivos: rubrosActivos.length, nuevos, yaExistian };
}

// ---------------------------------------------------------------------
// Orden de ejecución
// ---------------------------------------------------------------------

/**
 * Convierte un timestamp de Postgres (ej. "2026-11-16T10:00:00.123456+00:00")
 * en un número comparable, respetando los microsegundos. Si no se entiende,
 * va al final.
 */
export function instante(valor: string): number {
  const m = /^(.*T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(.*)$/.exec(valor.trim());
  if (!m) return Number.POSITIVE_INFINITY;
  const base = Date.parse(`${m[1]}${m[3] ?? ''}`);
  if (!Number.isFinite(base)) return Number.POSITIVE_INFINITY;
  const micros = Number((m[2] ?? '').padEnd(6, '0').slice(0, 6));
  return base * 1000 + micros;
}

const compararTexto = (a: string, b: string): number => a.localeCompare(b, 'es', { sensitivity: 'base' }) || (a < b ? -1 : a > b ? 1 : 0);
const compararNumero = (a: number, b: number): number => (a === b ? 0 : a < b ? -1 : 1);

/** Rubros en orden de creación; si empatan (se cargaron juntos), alfabético. */
export function compararRubros(a: Rubro, b: Rubro): number {
  return (
    compararNumero(instante(a.creado_en), instante(b.creado_en)) ||
    compararTexto(a.nombre, b.nombre) ||
    compararTexto(a.id, b.id)
  );
}

/** Zonas por prioridad (1 antes que 2); si empatan, por creación y después alfabético. */
export function compararZonas(a: Zona, b: Zona): number {
  return (
    compararNumero(a.prioridad, b.prioridad) ||
    compararNumero(instante(a.creado_en), instante(b.creado_en)) ||
    compararTexto(a.provincia, b.provincia) ||
    compararTexto(a.localidad ?? '', b.localidad ?? '') ||
    compararTexto(a.barrio ?? '', b.barrio ?? '') ||
    compararTexto(a.id, b.id)
  );
}

export const ordenarRubros = (rubros: readonly Rubro[]): Rubro[] => [...rubros].sort(compararRubros);
export const ordenarZonas = (zonas: readonly Zona[]): Zona[] => [...zonas].sort(compararZonas);

/**
 * ¿Se puede tomar este pendiente en una corrida nueva?
 * - "pendiente": sí.
 * - "error": sí, si todavía no llegó a 3 intentos.
 * - "hecha" / "en_curso": no.
 */
export function esElegible(p: Pendiente): boolean {
  if (p.estado === 'pendiente') return true;
  if (p.estado === 'error') return p.intentos < MAXIMO_INTENTOS;
  return false;
}

export interface Tarea {
  pendiente: Pendiente;
  rubro: Rubro;
  zona: Zona;
}

/**
 * Lista de tareas en orden de ejecución: zonas por prioridad y, dentro de
 * cada zona, rubros por orden de creación. Se saltean los pendientes no
 * elegibles y los de rubros o zonas inactivos (o borrados).
 */
export function ordenarCola(pendientes: readonly Pendiente[], rubros: readonly Rubro[], zonas: readonly Zona[]): Tarea[] {
  const rubroPorId = new Map(rubros.map((r) => [r.id, r]));
  const zonaPorId = new Map(zonas.map((z) => [z.id, z]));
  const tareas: Tarea[] = [];
  for (const pendiente of pendientes) {
    if (!esElegible(pendiente)) continue;
    const rubro = rubroPorId.get(pendiente.rubro_id);
    const zona = zonaPorId.get(pendiente.zona_id);
    if (!rubro?.activo || !zona?.activo) continue;
    tareas.push({ pendiente, rubro, zona });
  }
  return tareas.sort(
    (a, b) => compararZonas(a.zona, b.zona) || compararRubros(a.rubro, b.rubro) || compararTexto(a.pendiente.id, b.pendiente.id),
  );
}

// ---------------------------------------------------------------------
// Consulta
// ---------------------------------------------------------------------

const unaLinea = (s: string): string => s.replace(/\s+/g, ' ').trim();

/**
 * Consulta para Google Maps: "<texto del rubro> en <barrio>, <localidad>,
 * <provincia>, <país>". El texto del rubro es texto_busqueda o, si está
 * vacío, el nombre. Lo vacío se omite. Siempre una sola línea.
 */
export function construirConsulta(rubro: Rubro, zona: Zona): string {
  const textoRubro = unaLinea(rubro.texto_busqueda ?? '') || unaLinea(rubro.nombre);
  const lugar = [zona.barrio, zona.localidad, zona.provincia, zona.pais]
    .map((p) => unaLinea(p ?? ''))
    .filter((p) => p !== '')
    .join(', ');
  const consulta = lugar ? `${textoRubro} en ${lugar}` : textoRubro;
  return consulta.slice(0, LARGO_MAXIMO_CONSULTA).trim();
}

// ---------------------------------------------------------------------
// Bloqueo
// ---------------------------------------------------------------------

/**
 * Señales de bloqueo en el log de gosom. "consent" NO está a propósito: da
 * falsas alarmas (avisos de cookies, etc.).
 * - fuerte: palabras propias de Google. Siempre son bloqueo.
 * - debil: "blocked" y "429". Pueden venir de las webs de negocios que gosom
 *   visita con -email. Solo son bloqueo si la búsqueda trajo 0 filas.
 */
export type TipoSenal = 'fuerte' | 'debil';

export const SENALES: readonly { etiqueta: string; tipo: TipoSenal; patron: RegExp }[] = [
  { etiqueta: 'captcha', tipo: 'fuerte', patron: /captcha/gi },
  { etiqueta: 'blocked', tipo: 'debil', patron: /blocked/gi },
  { etiqueta: '429', tipo: 'debil', patron: /\b429\b/g },
  { etiqueta: 'unusual traffic', tipo: 'fuerte', patron: /unusual traffic/gi },
];

export interface ConteoSenal {
  etiqueta: string;
  tipo: TipoSenal;
  cantidad: number;
}

/** Cuenta las señales en el texto del log. Devuelve solo números. */
export function contarSenales(log: string): ConteoSenal[] {
  return SENALES.map(({ etiqueta, tipo, patron }) => ({
    etiqueta,
    tipo,
    cantidad: (log.match(new RegExp(patron.source, patron.flags)) ?? []).length,
  }));
}

/** Total de señales; si se indica el tipo, solo las de ese tipo. */
export const totalSenales = (conteo: readonly ConteoSenal[], tipo?: TipoSenal): number =>
  conteo.reduce((t, c) => t + (tipo === undefined || c.tipo === tipo ? c.cantidad : 0), 0);

// ---------------------------------------------------------------------
// Resultado de una búsqueda
// ---------------------------------------------------------------------

export interface DatosBusqueda {
  /** Señales fuertes en el log de gosom (captcha, unusual traffic). */
  senalesFuertes: number;
  /** Señales débiles en el log de gosom (blocked, 429). */
  senalesDebiles: number;
  /** Filas del CSV de gosom. */
  filas: number;
  /** Código de salida de gosom (null = no se pudo ejecutar o lo cortó una señal). */
  codigoGosom: number | null;
  /** Resultado del importador. */
  importacionFatal: boolean;
  erroresImportacion: number;
  codigoError: string | null;
  nuevos: number;
  unidos: number;
  /** Búsquedas seguidas con 0 resultados ANTES de esta (en esta corrida). */
  cerosSeguidosAntes: number;
  /** gosom se cortó por pasar el tiempo máximo por búsqueda. */
  tiempoAgotado?: boolean;
  /** Si la importación se cortó: por el CSV o por la base. */
  etapaImportacion?: 'csv' | 'base' | null;
  /** Clase del último error de la importación (ya segura para imprimir). */
  claseErrorImportacion?: string | null;
}

// ---------------------------------------------------------------------
// Errores: categoría, clase y código (nunca el mensaje)
// ---------------------------------------------------------------------

export type CategoriaError = 'tiempo_agotado' | 'gosom' | 'base_de_datos' | 'csv' | 'desconocido';

/** Lo único que se imprime de un error: categoría, clase y código numérico. */
export interface DetalleError {
  categoria: CategoriaError;
  clase: string;
  codigo: number | null;
}

/** Código numérico del error si lo hay (ej. código de Postgres 23505 o estado HTTP); si no, null. */
export function codigoNumerico(error: unknown): number | null {
  if (typeof error === 'string') return /^\d{1,6}$/.test(error) ? Number(error) : null;
  if (!error || typeof error !== 'object') return null;
  const codigo = (error as { code?: unknown }).code;
  if (typeof codigo === 'string' && /^\d{1,6}$/.test(codigo)) return Number(codigo);
  if (typeof codigo === 'number' && Number.isInteger(codigo) && codigo >= 0) return codigo;
  const estado = (error as { status?: unknown }).status;
  if (typeof estado === 'number' && Number.isInteger(estado) && estado >= 100 && estado <= 599) return estado;
  return null;
}

/** Detalle seguro de una excepción (ej. una llamada a la base que falló). */
export const detalleDeExcepcion = (categoria: CategoriaError, error: unknown): DetalleError => ({
  categoria,
  clase: claseDeError(error),
  codigo: codigoNumerico(error),
});

/** Línea del log para una búsqueda con error o cortada. Solo números y palabras fijas. */
export function lineaErrorBusqueda(numero: number, d: DetalleError): string {
  return `  Error en busqueda ${numero}: categoria ${d.categoria} | clase ${d.clase} | codigo ${d.codigo ?? 'ninguno'}`;
}

/** Línea del log cuando EMPIEZA una búsqueda (para ver cuál se colgó). */
export const lineaInicioBusqueda = (numero: number, alEmpezar: number): string =>
  `Busqueda ${numero} (de ${alEmpezar} al empezar): empieza`;

/**
 * Después de un error en una búsqueda: si ya van MAXIMO_BUSQUEDAS_CON_ERROR_SEGUIDAS
 * seguidas, se corta la corrida (algo falla en general, ej. la base no
 * responde). Si no, es un error aislado y la corrida sigue con la próxima.
 */
export function trasError(erroresSeguidosAntes: number): { erroresSeguidos: number; cortar: boolean } {
  const erroresSeguidos = erroresSeguidosAntes + 1;
  return { erroresSeguidos, cortar: erroresSeguidos >= MAXIMO_BUSQUEDAS_CON_ERROR_SEGUIDAS };
}

export type MotivoBloqueo = 'senales_fuertes' | 'senales_debiles_sin_resultados' | 'dos_sin_resultados';

/**
 * En "hecha" y "error", senalesDebilesConResultados indica que hubo
 * "blocked" o "429" en el log pero la búsqueda trajo filas: no es bloqueo,
 * se cuenta aparte.
 */
export type ResultadoBusqueda =
  | { tipo: 'hecha'; leadsEncontrados: number; cerosSeguidos: number; senalesDebilesConResultados: boolean }
  | { tipo: 'error'; errorMensaje: string; detalle: DetalleError; cerosSeguidos: number; senalesDebilesConResultados: boolean }
  | { tipo: 'bloqueo'; motivo: MotivoBloqueo; cerosSeguidos: number };

/**
 * Decide cómo terminó una búsqueda. Orden:
 * 1. bloqueo por señales fuertes en el log (captcha, unusual traffic),
 *    aunque haya filas;
 * 2. bloqueo por señales débiles (blocked, 429) SOLO si la búsqueda trajo
 *    0 filas; con filas no es bloqueo (se cuenta aparte);
 * 3. bloqueo por 2 búsquedas seguidas con 0 resultados (esta y la anterior);
 * 4. error: gosom cortado por tiempo (aunque haya dejado filas: lo que
 *    trajo se importa igual), importación cortada, filas que no se
 *    guardaron, o gosom terminó con error sin dejar resultados;
 * 5. hecha (aunque tenga 0 resultados, si es la primera con 0).
 * Los mensajes de error son cortos y solo llevan números/códigos.
 */
export function resultadoDeBusqueda(d: DatosBusqueda): ResultadoBusqueda {
  const cerosSeguidos = d.filas === 0 ? d.cerosSeguidosAntes + 1 : 0;

  if (d.senalesFuertes > 0) return { tipo: 'bloqueo', motivo: 'senales_fuertes', cerosSeguidos };
  if (d.senalesDebiles > 0 && d.filas === 0) return { tipo: 'bloqueo', motivo: 'senales_debiles_sin_resultados', cerosSeguidos };
  if (cerosSeguidos >= CEROS_SEGUIDOS_PARA_BLOQUEO) return { tipo: 'bloqueo', motivo: 'dos_sin_resultados', cerosSeguidos };

  const senalesDebilesConResultados = d.senalesDebiles > 0 && d.filas > 0;
  const codigo = d.codigoError ?? 'desconocido';
  const error = (errorMensaje: string, detalle: DetalleError): ResultadoBusqueda => ({
    tipo: 'error',
    errorMensaje,
    detalle,
    cerosSeguidos,
    senalesDebilesConResultados,
  });
  const deImportacion = (categoria: CategoriaError): DetalleError => ({
    categoria,
    clase: d.claseErrorImportacion ?? 'desconocida',
    codigo: codigoNumerico(d.codigoError),
  });
  if (d.tiempoAgotado) {
    return error('tiempo agotado (gosom cortado)', { categoria: 'tiempo_agotado', clase: 'LimiteDeTiempo', codigo: d.codigoGosom });
  }
  if (d.importacionFatal) {
    const categoria = d.etapaImportacion === 'csv' ? 'csv' : d.etapaImportacion === 'base' ? 'base_de_datos' : 'desconocido';
    return error(`importacion cortada (codigo ${codigo})`, deImportacion(categoria));
  }
  if (d.erroresImportacion > 0) return error(`${d.erroresImportacion} filas no se guardaron (codigo ${codigo})`, deImportacion('base_de_datos'));
  if (d.filas === 0 && d.codigoGosom !== 0) {
    return error(`gosom fallo sin resultados (codigo ${d.codigoGosom ?? 'desconocido'})`, {
      categoria: 'gosom',
      clase: 'CodigoDeSalida',
      codigo: d.codigoGosom,
    });
  }
  return { tipo: 'hecha', leadsEncontrados: d.nuevos + d.unidos, cerosSeguidos, senalesDebilesConResultados };
}

// ---------------------------------------------------------------------
// Cambios en la fila de cola_busquedas
// ---------------------------------------------------------------------

/** Al tomar un pendiente: en_curso y un intento más. */
export function cambioAlTomar(p: Pendiente, ahora: string): Record<string, unknown> {
  return { estado: 'en_curso', intentos: p.intentos + 1, iniciada_en: ahora, terminada_en: null };
}

/**
 * Al terminar una búsqueda:
 * - hecha: estado hecha, leads_encontrados, sin mensaje de error.
 * - error: estado error con mensaje corto (con 3 intentos ya no se retoma).
 * - bloqueo: vuelve a pendiente y se le devuelve el intento (el bloqueo
 *   no es culpa de la búsqueda).
 */
export function cambioAlTerminar(p: Pendiente, r: ResultadoBusqueda, ahora: string): Record<string, unknown> {
  switch (r.tipo) {
    case 'hecha':
      return { estado: 'hecha', leads_encontrados: r.leadsEncontrados, error_mensaje: null, terminada_en: ahora };
    case 'error':
      return { estado: 'error', error_mensaje: r.errorMensaje, terminada_en: ahora };
    case 'bloqueo':
      return { estado: 'pendiente', intentos: p.intentos, iniciada_en: null, terminada_en: null };
  }
}

/** Mensaje para pendientes que quedaron "en_curso" de una corrida que se cortó. */
export const MENSAJE_INTERRUMPIDA = 'corrida anterior interrumpida';

// ---------------------------------------------------------------------
// Tiempo y relanzamiento
// ---------------------------------------------------------------------

/** Pausa al azar entre 20 y 60 segundos (enteros). */
export function pausaAlAzar(aleatorio: () => number = Math.random): number {
  const r = Math.min(Math.max(aleatorio(), 0), 0.999999);
  return PAUSA_MINIMA_SEGUNDOS + Math.floor(r * (PAUSA_MAXIMA_SEGUNDOS - PAUSA_MINIMA_SEGUNDOS + 1));
}

/**
 * ¿Se puede empezar otra búsqueda? La primera búsqueda de cada corrida se
 * hace SIEMPRE (así cada corrida avanza al menos una y nunca se relanza en
 * vacío). Después, solo si no se llegó al límite de minutos.
 */
export function puedeEmpezarOtra(busquedasEnEstaCorrida: number, minutosTranscurridos: number, minutosLimite: number): boolean {
  return busquedasEnEstaCorrida === 0 || minutosTranscurridos < minutosLimite;
}

export interface DatosFinales {
  bloqueo: boolean;
  fatal: boolean;
  /** Se cortó porque se llegó al límite de minutos. */
  cortadaPorTiempo: boolean;
  /** Pendientes que se podrían tomar en una corrida nueva. */
  quedan: number;
  busquedasEnEstaCorrida: number;
}

/** Se relanza solo si se cortó por tiempo, quedan pendientes, no hubo bloqueo ni error grave, y se avanzó algo. */
export function debeRelanzar(d: DatosFinales): boolean {
  return d.cortadaPorTiempo && !d.bloqueo && !d.fatal && d.quedan > 0 && d.busquedasEnEstaCorrida > 0;
}

export type EstadoCorridaCola = 'ok' | 'error' | 'frenada_por_bloqueo';

export function estadoCorridaCola(d: { fatal: boolean; bloqueo: boolean }): EstadoCorridaCola {
  if (d.fatal) return 'error';
  if (d.bloqueo) return 'frenada_por_bloqueo';
  return 'ok';
}

// ---------------------------------------------------------------------
// Textos (solo números y estados)
// ---------------------------------------------------------------------

export interface Totales {
  busquedasHechas: number;
  busquedasConError: number;
  /** Búsquedas devueltas a pendiente por bloqueo (0 o 1). */
  busquedasDevueltas: number;
  /** Búsquedas con "blocked"/"429" en el log pero con filas (no es bloqueo). */
  busquedasConSenalesDebiles: number;
  /** Búsquedas en las que gosom se cortó por pasar el tiempo máximo. */
  busquedasCortadasPorTiempo: number;
  /** Errores de una búsqueda (sin contar los cortes por tiempo) después de los que la corrida siguió. */
  erroresAislados: number;
  leadsNuevos: number;
  leadsUnidos: number;
}

export const totalesIniciales = (): Totales => ({
  busquedasHechas: 0,
  busquedasConError: 0,
  busquedasDevueltas: 0,
  busquedasConSenalesDebiles: 0,
  busquedasCortadasPorTiempo: 0,
  erroresAislados: 0,
  leadsNuevos: 0,
  leadsUnidos: 0,
});

export function sumarBusqueda(t: Totales, r: ResultadoBusqueda, nuevos: number, unidos: number): Totales {
  return {
    busquedasHechas: t.busquedasHechas + (r.tipo === 'hecha' ? 1 : 0),
    busquedasConError: t.busquedasConError + (r.tipo === 'error' ? 1 : 0),
    busquedasDevueltas: t.busquedasDevueltas + (r.tipo === 'bloqueo' ? 1 : 0),
    busquedasConSenalesDebiles: t.busquedasConSenalesDebiles + (r.tipo !== 'bloqueo' && r.senalesDebilesConResultados ? 1 : 0),
    busquedasCortadasPorTiempo: t.busquedasCortadasPorTiempo + (r.tipo === 'error' && r.detalle.categoria === 'tiempo_agotado' ? 1 : 0),
    erroresAislados: t.erroresAislados,
    leadsNuevos: t.leadsNuevos + nuevos,
    leadsUnidos: t.leadsUnidos + unidos,
  };
}

/** Suma un error aislado (un error después del que la corrida siguió). */
export const sumarErrorAislado = (t: Totales): Totales => ({ ...t, erroresAislados: t.erroresAislados + 1 });

export interface DatosResumen {
  totales: Totales;
  quedan: number | null;
  estado: EstadoCorridaCola;
  bloqueo: MotivoBloqueo | null;
  relanzar: boolean;
}

const TEXTO_BLOQUEO: Record<MotivoBloqueo | 'no', string> = {
  no: 'no',
  senales_fuertes: 'si (captcha o unusual traffic en el log)',
  senales_debiles_sin_resultados: 'si (blocked o 429 en el log y 0 resultados)',
  dos_sin_resultados: 'si (2 busquedas seguidas sin resultados)',
};

export function lineasResumenCola(d: DatosResumen): string[] {
  return [
    '===== RESUMEN PROCESAR COLA =====',
    `Busquedas hechas: ${d.totales.busquedasHechas}`,
    `Busquedas con error: ${d.totales.busquedasConError}`,
    `Busquedas devueltas a pendiente por bloqueo: ${d.totales.busquedasDevueltas}`,
    `Busquedas con senales debiles pero con resultados (no es bloqueo): ${d.totales.busquedasConSenalesDebiles}`,
    `Busquedas cortadas por tiempo: ${d.totales.busquedasCortadasPorTiempo}`,
    `Busquedas con error aislado (la corrida siguio): ${d.totales.erroresAislados}`,
    `Leads nuevos: ${d.totales.leadsNuevos}`,
    `Leads unidos con existentes: ${d.totales.leadsUnidos}`,
    `Pendientes que quedan (incluye errores a reintentar): ${d.quedan ?? 'no se pudo contar'}`,
    `Bloqueo: ${TEXTO_BLOQUEO[d.bloqueo ?? 'no']}`,
    `Se relanza sola: ${d.relanzar ? 'si' : 'no'}`,
    `Estado de la corrida: ${d.estado}`,
    '=================================',
  ];
}

export function detalleCorridaCola(d: DatosResumen & { interrumpidas: number; codigoError: string | null; minutos: number }): string {
  const partes = [
    'cola=1',
    `hechas=${d.totales.busquedasHechas}`,
    `con_error=${d.totales.busquedasConError}`,
    `devueltas=${d.totales.busquedasDevueltas}`,
    `senales_debiles_con_resultados=${d.totales.busquedasConSenalesDebiles}`,
    `cortadas_por_tiempo=${d.totales.busquedasCortadasPorTiempo}`,
    `errores_aislados=${d.totales.erroresAislados}`,
    `nuevos=${d.totales.leadsNuevos}`,
    `unidos=${d.totales.leadsUnidos}`,
    `quedan=${d.quedan ?? 'desconocido'}`,
    `bloqueo=${d.bloqueo ?? 'no'}`,
    `relanzar=${d.relanzar ? 'si' : 'no'}`,
    `interrumpidas=${d.interrumpidas}`,
    `minutos=${d.minutos}`,
  ];
  if (d.codigoError) partes.push(`error=${d.codigoError}`);
  return partes.join(' ');
}
