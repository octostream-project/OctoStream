export interface WebViewScraperPlugin {
  /**
   * Carga una URL en un WebView oculto (Chrome TLS real, pasa Cloudflare)
   * y devuelve el HTML renderizado. Espera a que el challenge anti-bot
   * se resuelva solo si aparece. Rechaza con 'busy' si hay otro scrape
   * en curso — el llamante debe serializar o reintentar.
   */
  fetchHtml(options: { url: string; timeoutMs?: number }): Promise<{ html: string; finalUrl: string; challenged: boolean; cookies?: string; userAgent?: string }>
}
