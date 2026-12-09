// Client REST per NiFi. Usa la sessione già aperta dall'utente nella pagina:
// - 1.15+ e 2.x: cookie HttpOnly con il JWT + cookie leggibile "Request-Token" da rimandare come header (anti-CSRF)
// - 1.x precedenti: JWT salvato in localStorage ("jwt") da mandare come Authorization: Bearer

export class NiFiError extends Error {
  constructor(
    public status: number,
    public body: string,
    public method: string,
    public path: string,
  ) {
    super(`${method} ${path} -> ${status}: ${body.slice(0, 300)}`);
  }
}

/**
 * In Firefox il fetch di un content script parte dall'estensione (origine moz-extension://);
 * content.fetch invece parte dalla pagina, come in Chrome: stessa origine e stessi cookie di NiFi.
 */
export const pageFetch: typeof fetch = (input, init) => {
  const page = (globalThis as any).content;
  return typeof page?.fetch === 'function' ? page.fetch(input, init) : fetch(input, init);
};

export interface Revision {
  version: number;
  clientId?: string;
}

export class NiFiApi {
  readonly clientId = crypto.randomUUID();

  constructor(readonly base: string = `${location.origin}/nifi-api`) {}

  private requestToken(): string | undefined {
    const m = document.cookie.match(/(?:^|;\s*)__(?:Secure|Host)-Request-Token=([^;]+)/);
    return m ? decodeURIComponent(m[1]) : undefined;
  }

  private legacyJwt(): string | undefined {
    try {
      const raw = localStorage.getItem('jwt');
      if (!raw) return undefined;
      const parsed = JSON.parse(raw);
      return typeof parsed?.item === 'string' ? parsed.item : undefined;
    } catch {
      return undefined;
    }
  }

  private headers(accept: string, jsonBody: boolean): Record<string, string> {
    const headers: Record<string, string> = { Accept: accept };
    if (jsonBody) headers['Content-Type'] = 'application/json';
    const token = this.requestToken();
    if (token) headers['Request-Token'] = token;
    const jwt = this.legacyJwt();
    if (jwt) headers['Authorization'] = `Bearer ${jwt}`;
    return headers;
  }

  async request<T = any>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await pageFetch(this.base + path, {
      method,
      headers: this.headers('application/json', body !== undefined),
      credentials: 'include',
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) throw new NiFiError(res.status, text, method, path);
    return (text ? JSON.parse(text) : undefined) as T;
  }

  /** POST fuori da /nifi-api, sulla stessa origine (es. le interfacce "Advanced" dei processor). Ritorna il testo. */
  async postAt(path: string, body: unknown): Promise<string> {
    const res = await pageFetch(new URL(this.base).origin + path, {
      method: 'POST',
      headers: this.headers('application/json, text/plain, */*', true),
      credentials: 'include',
      body: JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) throw new NiFiError(res.status, text, 'POST', path);
    return text;
  }

  /** GET di testo fuori da /nifi-api, sulla stessa origine (es. la documentazione dei componenti in /nifi-docs). */
  async textAt(path: string): Promise<string> {
    const res = await pageFetch(new URL(this.base).origin + path, {
      headers: this.headers('text/html, */*', false),
      credentials: 'include',
    });
    const text = await res.text();
    if (!res.ok) throw new NiFiError(res.status, text, 'GET', path);
    return text;
  }

  /** GET di un contenuto binario (es. il contenuto di un flowfile). */
  async bytes(path: string): Promise<ArrayBuffer> {
    const res = await pageFetch(this.base + path, { headers: this.headers('*/*', false), credentials: 'include' });
    if (!res.ok) throw new NiFiError(res.status, await res.text(), 'GET', path);
    return res.arrayBuffer();
  }

  get<T = any>(path: string) {
    return this.request<T>('GET', path);
  }
  post<T = any>(path: string, body: unknown) {
    return this.request<T>('POST', path, body);
  }
  put<T = any>(path: string, body: unknown) {
    return this.request<T>('PUT', path, body);
  }
  /** DELETE semplice (risorse senza revisione, es. richieste asincrone). */
  delete<T = any>(path: string) {
    return this.request<T>('DELETE', path);
  }
  /** DELETE con la revisione corrente, letta al momento. */
  async deleteComponent(resourcePath: string): Promise<void> {
    const current = await this.get<{ revision: Revision }>(resourcePath);
    const v = current.revision.version;
    await this.request('DELETE', `${resourcePath}?version=${v}&clientId=${this.clientId}`);
  }

  revision(): Revision {
    return { version: 0, clientId: this.clientId };
  }
}
