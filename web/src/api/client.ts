/**
 * The only way the portal talks to the API. Adds the bearer token, the UI
 * language (so names come back in Arabic or English) and an Idempotency-Key on
 * POST, which the API requires so a double click or a retried request is
 * applied once. Errors carry the API's code and field errors for the form.
 */
export interface FieldError {
  field: string;
  code: string;
  message: string;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }

  get fieldErrors(): FieldError[] {
    return Array.isArray(this.details) ? (this.details as FieldError[]).filter((d) => d && typeof d.field === 'string') : [];
  }
}

export interface ApiClientOptions {
  getToken: () => Promise<string | null>;
  getLanguage: () => string;
  onUnauthorized: () => void;
  base?: string;
}

export class ApiClient {
  private readonly base: string;

  constructor(private readonly opts: ApiClientOptions) {
    this.base = opts.base ?? '/api/v1';
  }

  get<T>(path: string, query?: Record<string, string | number | undefined | null>): Promise<T> {
    return this.request<T>('GET', path + toQuery(query));
  }

  post<T>(path: string, body?: unknown, idempotencyKey: string = crypto.randomUUID()): Promise<T> {
    return this.request<T>('POST', path, body ?? {}, idempotencyKey);
  }

  put<T>(path: string, body: unknown): Promise<T> {
    return this.request<T>('PUT', path, body);
  }

  /** Sends a file as the request body, with its own content type (e.g. an image). */
  putFile<T>(path: string, file: Blob): Promise<T> {
    return this.request<T>('PUT', path, file);
  }

  /** POSTs a file as the request body (e.g. a document to read). */
  postFile<T>(path: string, file: Blob, idempotencyKey: string = crypto.randomUUID()): Promise<T> {
    return this.request<T>('POST', path, file, idempotencyKey);
  }

  /** Downloads a file (Word document, image) with the name the API gave it. */
  async file(path: string): Promise<{ blob: Blob; fileName: string }> {
    const headers: Record<string, string> = { 'Accept-Language': this.opts.getLanguage() };
    const token = await this.opts.getToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(this.base + path, { headers });
    if (res.status === 401) {
      this.opts.onUnauthorized();
      throw new ApiError(401, 'unauthorized', 'Your session has ended. Signing you in again.');
    }
    if (!res.ok) {
      const d = (safeJson(await res.text()) ?? {}) as { code?: string; message?: string };
      throw new ApiError(res.status, d.code ?? `http_${res.status}`, d.message ?? res.statusText);
    }
    const cd = res.headers.get('Content-Disposition') ?? '';
    const star = /filename\*=UTF-8''([^;]+)/i.exec(cd)?.[1];
    const plain = /filename="?([^";]+)"?/i.exec(cd)?.[1];
    return { blob: await res.blob(), fileName: star ? decodeURIComponent(star) : (plain ?? 'download') };
  }

  delete<T = void>(path: string): Promise<T> {
    return this.request<T>('DELETE', path);
  }

  private async request<T>(method: string, path: string, body?: unknown, idempotencyKey?: string): Promise<T> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'Accept-Language': this.opts.getLanguage(),
    };
    const token = await this.opts.getToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    const raw = body instanceof Blob;
    if (body !== undefined) headers['Content-Type'] = raw ? body.type || 'application/octet-stream' : 'application/json';
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    const res = await fetch(this.base + path, {
      method,
      headers,
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
    });
    if (res.status === 401) {
      this.opts.onUnauthorized();
      throw new ApiError(401, 'unauthorized', 'Your session has ended. Signing you in again.');
    }
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    const data: unknown = text ? safeJson(text) : undefined;
    if (!res.ok) {
      const d = (data ?? {}) as {
        code?: string;
        message?: string | string[];
        details?: unknown;
      };
      const msg = Array.isArray(d.message) ? d.message.join(', ') : (d.message ?? res.statusText);
      throw new ApiError(res.status, d.code ?? `http_${res.status}`, msg, d.details);
    }
    return data as T;
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function toQuery(q?: Record<string, string | number | undefined | null>): string {
  if (!q) return '';
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
}
