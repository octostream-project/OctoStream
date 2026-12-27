export interface CloudProxyStatus {
  connected: boolean;
  /** True while the Aether tunnel handshake is in progress. */
  connecting?: boolean;
  error: string;
  /** Active transport protocol for general traffic: gool | mim. */
  protocol?: string;
  socks?: string;
  http?: string;
  /** Foreground guard service running (anti phantom-kill, background only). */
  guard?: boolean;
  /** Tunnel death streak before protocol escalation. */
  tunnelFails?: number;
  /** Strict kill-switch: dead proxy kept on tunnel loss (fail-closed). */
  strict?: boolean;
  /** Reconnections during this app session. */
  reconnects?: number;
  /** Milliseconds the tunnel has been continuously up. */
  uptimeMs?: number;
  /** Requested exit location (auto/random/ISO) and observed exit metadata. */
  exitLoc?: string;
  exitIp?: string;
  exitCountry?: string;
  exitColo?: string;
}

export interface CloudProxyPlugin {
  /**
   * Start the Aether local proxy for Cloudflare WARP.
   * Routes app traffic through the WARP tunnel (MASQUE over QUIC).
   */
  connect(options?: { exitLoc?: string }): Promise<{ status: string }>;

  /**
   * Stop the Aether proxy and clear routing.
   * Allows direct traffic (no tunnel).
   */
  disconnect(): Promise<{ status: string }>;

  /**
   * Puente de logs JS→logcat (fire-and-forget, nunca rechaza).
   * Los mensajes salen con el tag unificado OctoStream, prefijados por
   * componente — misma narrativa que los eventos nativos.
   */
  log(options: CloudProxyLogOptions): Promise<void>;

  /** Volcado del ring buffer de logs nativos (visor de Ajustes). */
  getLogs(): Promise<{ logs: string }>;

  /**
   * Background disconnect: stops Aether but keeps proxy pointing to
   * dead port so requests fail instead of leaking the real IP.
   */
  disconnectBackground(): Promise<{ status: string }>;

  /**
   * Get the current proxy connection status.
   */
  getStatus(): Promise<CloudProxyStatus>;

  /**
   * Strict kill-switch: when enabled, a detected tunnel loss keeps the
   * proxy pointing at the dead port so every request FAILS instead of
   * leaking the real IP (same semantics as disconnectBackground).
   */
  setStrictMode(options: { enabled: boolean }): Promise<{ enabled: boolean }>;

  /**
   * Fetch a URL bound to the physical network (WiFi/cellular), bypassing
   * the local proxy. Restricted to geo-blocked hosts (TDT/RTVE/
   * Atresmedia/Mediaset?) so live TV keeps working while the VPN is on.
   * Returns a CapacitorHttp-shaped {status, headers, data} response.
   */
  directFetch(options: {
    url: string;
    method?: string;
    headers?: Record<string, string>;
    data?: unknown;
    responseType?: string;
    connectTimeout?: number;
    readTimeout?: number;
    /**
     * Skip the geo-bypass allowlist: URLs signed against the resolving IP
     * must egress on the physical network regardless of host.
     */
    bypassVpn?: boolean;
  }): Promise<{ status: number; headers: Record<string, string>; data: unknown; url?: string }>;
}

export interface CloudProxyLogOptions {
  /** Componente origen (APP, RESOLVER, PLAYER…) — prefijo del mensaje. */
  component?: string;
  /** Nivel: d/i/w/e. */
  level?: string;
  /** Mensaje legible en una línea. */
  msg: string;
}
