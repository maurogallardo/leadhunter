// Corre UNA búsqueda de gosom en Docker. La salida de gosom va a un archivo
// de log que NUNCA se imprime (puede traer datos de negocios).

import { spawn, spawnSync } from 'node:child_process';
import { closeSync, mkdirSync, openSync, writeFileSync } from 'node:fs';
import { posix } from 'node:path';
import { conLimiteDeTiempo } from './limite.js';

// Rutas siempre con "/": se usan en Linux (GitHub Actions) y dentro de Docker.
const { join } = posix;

/**
 * Profundidad de scroll de gosom (-depth). Cada nivel es un "scroll" más en
 * la lista de resultados de Google Maps; gosom deja de scrollear solo si la
 * lista no crece. Con 1 trae ~20. 10 es el valor por defecto de gosom y
 * apunta a ~100 resultados (Google Maps no suele mostrar más de ~120 por
 * búsqueda). Para cambiarlo, cambiá solo este número.
 */
export const PROFUNDIDAD_COLA = 10;

/**
 * Cómo se corta una búsqueda que se pasa del tiempo máximo (ver
 * SEGUNDOS_POR_BUSQUEDA_* en reglas.ts):
 * 1. "timeout" manda SIGTERM a docker (que se lo pasa a gosom);
 * 2. si en SEGUNDOS_GRACIA_KILL no terminó, "timeout" manda SIGKILL;
 * 3. si igual no terminó (ej. docker trabado), el vigilante de Node, a los
 *    SEGUNDOS_GRACIA_VIGILANTE del límite, mata el proceso y deja de esperar;
 * 4. siempre, al final, "docker rm -f" borra el contenedor (con su propio
 *    tope, MS_MAXIMO_DOCKER_RM, para no colgarse tampoco ahí).
 */
export const SEGUNDOS_GRACIA_KILL = 30;
export const SEGUNDOS_GRACIA_VIGILANTE = 60;
export const MS_MAXIMO_DOCKER_RM = 60_000;

export const NOMBRE_CONTENEDOR = 'gosom-cola';

export interface ArchivosBusqueda {
  carpeta: string;
  consultas: string;
  salida: string;
  csv: string;
  log: string;
}

export function archivosDeBusqueda(carpetaTrabajo: string, numero: number): ArchivosBusqueda {
  const carpeta = join(carpetaTrabajo, `busqueda-${String(numero).padStart(4, '0')}`);
  const salida = join(carpeta, 'out');
  return { carpeta, consultas: join(carpeta, 'queries.txt'), salida, csv: join(salida, 'results.csv'), log: join(carpeta, 'gosom.log') };
}

/** Argumentos de "timeout ... docker run ..." (mismas opciones que "Buscar", salvo profundidad y tiempo). */
export function argumentosGosom(imagen: string, a: ArchivosBusqueda, segundosMaximos: number): string[] {
  return [
    `--kill-after=${SEGUNDOS_GRACIA_KILL}s`,
    `${segundosMaximos}s`,
    'docker', 'run', '--rm', '--name', NOMBRE_CONTENEDOR,
    '-e', 'DISABLE_TELEMETRY=1',
    '-v', `${a.consultas}:/queries.txt:ro`,
    '-v', `${a.salida}:/out`,
    imagen,
    '-input', '/queries.txt',
    '-results', '/out/results.csv',
    '-depth', String(PROFUNDIDAD_COLA),
    '-lang', 'es',
    '-c', '1',
    '-email',
    '-exit-on-inactivity', '3m',
  ];
}

export interface EjecucionGosom {
  /** Código de salida (null si no se pudo ejecutar, terminó por una señal o lo cortó el vigilante). */
  codigo: number | null;
  /** Se cortó por pasar el tiempo máximo. */
  tiempoAgotado: boolean;
}

/** ¿Se cortó por tiempo? Si actuó el vigilante, o si duró al menos el máximo (lo cortó "timeout"). */
export const cortadaPorTiempo = (segundosQueDuro: number, segundosMaximos: number, vencioElVigilante: boolean): boolean =>
  vencioElVigilante || segundosQueDuro >= segundosMaximos;

/**
 * Prepara la carpeta, escribe queries.txt y corre gosom con tiempo máximo.
 * Cada búsqueda usa su propia carpeta: nunca se reimporta un CSV viejo.
 */
export async function correrGosom(imagen: string, a: ArchivosBusqueda, consulta: string, segundosMaximos: number): Promise<EjecucionGosom> {
  mkdirSync(a.salida, { recursive: true });
  writeFileSync(a.consultas, `${consulta}\n`, 'utf8');
  const fd = openSync(a.log, 'w');
  const inicio = Date.now();
  try {
    const proceso = spawn('timeout', argumentosGosom(imagen, a, segundosMaximos), { stdio: ['ignore', fd, fd] });
    const termina = new Promise<number | null>((resolve) => {
      proceso.on('error', () => resolve(null));
      proceso.on('close', (codigo) => resolve(codigo));
    });
    const r = await conLimiteDeTiempo(termina, (segundosMaximos + SEGUNDOS_GRACIA_VIGILANTE) * 1000, () => {
      proceso.kill('SIGKILL');
    });
    const segundos = (Date.now() - inicio) / 1000;
    return {
      codigo: r.tipo === 'ok' ? r.valor : null,
      tiempoAgotado: cortadaPorTiempo(segundos, segundosMaximos, r.tipo === 'tiempo_agotado'),
    };
  } finally {
    closeSync(fd);
    // Sin dejar el contenedor huérfano, y con tope para no colgarse acá.
    spawnSync('docker', ['rm', '-f', NOMBRE_CONTENEDOR], { stdio: 'ignore', timeout: MS_MAXIMO_DOCKER_RM });
  }
}
