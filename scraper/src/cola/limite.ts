// Límites de tiempo para que nada de "Procesar cola" se quede esperando para
// siempre. Sin red ni Docker: se prueban con reloj simulado (limite.test.ts).

export type ConLimite<T> = { tipo: 'ok'; valor: T } | { tipo: 'tiempo_agotado' };

/**
 * Espera "trabajo" como máximo "ms" milisegundos. Si se pasa, llama UNA vez a
 * alVencer (para cortar el proceso) y devuelve tiempo_agotado sin seguir
 * esperando. Si "trabajo" falla, el error se propaga igual que antes.
 */
export function conLimiteDeTiempo<T>(trabajo: Promise<T>, ms: number, alVencer: () => void): Promise<ConLimite<T>> {
  return new Promise<ConLimite<T>>((resolve, reject) => {
    let terminado = false;
    const reloj = setTimeout(() => {
      if (terminado) return;
      terminado = true;
      try {
        alVencer();
      } finally {
        resolve({ tipo: 'tiempo_agotado' });
      }
    }, ms);
    trabajo.then(
      (valor) => {
        if (terminado) return;
        terminado = true;
        clearTimeout(reloj);
        resolve({ tipo: 'ok', valor });
      },
      (error: unknown) => {
        if (terminado) return;
        terminado = true;
        clearTimeout(reloj);
        reject(error);
      },
    );
  });
}

/**
 * fetch con tope de tiempo por llamada (para el cliente de Supabase). Si la
 * llamada no termina en "ms" milisegundos (incluida la lectura del cuerpo),
 * se aborta con un TimeoutError: el cliente lo devuelve como error y la
 * búsqueda se trata como error aislado. El reloj no frena el cierre del
 * proceso (unref).
 */
export function fetchConLimite(ms: number, base: typeof fetch = fetch): typeof fetch {
  return async (entrada, opciones) => {
    const control = new AbortController();
    const reloj = setTimeout(() => control.abort(new DOMException('limite de tiempo por llamada', 'TimeoutError')), ms);
    (reloj as { unref?: () => void }).unref?.();
    const signal = opciones?.signal ? AbortSignal.any([opciones.signal, control.signal]) : control.signal;
    try {
      return await base(entrada, { ...opciones, signal });
    } catch (error) {
      clearTimeout(reloj);
      throw error;
    }
  };
}
