// Helper compartido: Promise.race contra un timeout. Vive en src/utils para
// que cualquier capa (plugins, youtube, player) lo use sin arrastrar la
// cadena httpClient/cloudProxy; plugins/utils.js lo re-exporta.
export function withTimeout(promise, ms, message = 'Operation timed out') {
  let timer
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms)
    }),
  ]).finally(() => clearTimeout(timer))
}
