export interface WebViewScraperPlugin {
  /**
   * Carga una URL en un WebView oculto (Chrome TLS real, pasa Cloudflare)
   * y devuelve el HTML renderizado. Espera a que el challenge anti-bot
   * se resuelva solo si aparece. Rechaza con 'busy' si hay otro scrape
   * en curso — el llamante debe serializar o reintentar.
   */
  fetchHtml(options: { url: string; timeoutMs?: number }): Promise<{ html: string; finalUrl: string; challenged: boolean; cookies?: string; userAgent?: string }>
  /**
   * Saca el WebView a pantalla completa sobre la app para que el usuario
   * haga un login manual (magic-link, OAuth). Se cierra solo cuando
   * `authExpr` (expresión JS evaluada en la página) devuelve truthy, o
   * cuando el usuario pulsa el botón nativo CERRAR, o al vencer timeoutMs.
   * Resuelve {authenticated} indicando si se detectó sesión iniciada.
   */
  openInteractive(options: { url: string; authExpr?: string; timeoutMs?: number; initScript?: string }): Promise<{ authenticated: boolean }>
  /** Cierra el modo interactivo si está abierto. */
  closeInteractive(): Promise<void>
}
