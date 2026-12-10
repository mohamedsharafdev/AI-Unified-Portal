import Anthropic from '@anthropic-ai/sdk';
import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { currentDbContext, currentTx } from '../shared/database/request-context';
import { conflict, forbidden, invalid } from '../shared/errors/domain-error';
import { parseBody } from '../shared/http/validation';

export type AiProvider = 'off' | 'anthropic' | 'azure_openai';

export interface AiStatus {
  /** What the Studio admin chose. */
  provider: AiProvider;
  /** The chosen provider has its key on the server, so AI features can run. */
  ready: boolean;
  /** Which providers have keys on the server (for the Studio choice). */
  available: { anthropic: boolean; azure_openai: boolean };
  version: number;
}

/** A file the model reads: an image or a PDF, as base64. */
export interface AiFile {
  mediaType: string;
  data: string;
}

const settingsInput = z.object({ provider: z.enum(['off', 'anthropic', 'azure_openai']), version: z.number().int().min(0) }).strict();

const env = () => ({
  anthropic: !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN),
  azure_openai: !!(process.env.AZURE_OPENAI_ENDPOINT && process.env.AZURE_OPENAI_API_KEY && process.env.AZURE_OPENAI_DEPLOYMENT),
});

/**
 * One way to ask an AI model for structured data, whichever provider the tenant
 * chose in the Studio: Claude (Anthropic API) or Azure OpenAI in the customer's own
 * Azure. Keys come from the server's environment only. Every answer is JSON checked
 * against the caller's schema; nothing the model says is trusted beyond that.
 */
@Injectable()
export class AiService {
  private readonly log = new Logger(AiService.name);
  private anthropic?: Anthropic;

  async status(): Promise<AiStatus> {
    const { rows } = await currentTx().query<{ provider: AiProvider; version: number }>(
      `SELECT provider, version FROM app.ai_settings WHERE tenant_id = (SELECT app.ctx_tenant())`,
    );
    const provider = rows[0]?.provider ?? 'off';
    const available = env();
    return { provider, ready: provider !== 'off' && available[provider], available, version: rows[0]?.version ?? 0 };
  }

  async setProvider(body: unknown): Promise<AiStatus> {
    const { provider, version } = parseBody(settingsInput, body);
    const { rows: ok } = await currentTx().query<{ ok: boolean }>('SELECT app.ctx_is_people_admin() AS ok');
    if (!ok[0]?.ok) throw forbidden('settings_admin_required', 'Only tenant-wide Studio admins change organisation settings');
    if (provider !== 'off' && !env()[provider]) throw invalid('ai_key_missing', 'This AI service has no key on the server yet; ask IT to add it');
    const { userId, tenantId } = currentDbContext();
    const { rowCount } = await currentTx().query(
      `INSERT INTO app.ai_settings (tenant_id, provider, updated_by) VALUES ($1, $2, $3)
       ON CONFLICT (tenant_id) DO UPDATE SET provider = EXCLUDED.provider, updated_by = EXCLUDED.updated_by,
              updated_at = now(), version = app.ai_settings.version + 1
        WHERE app.ai_settings.version = $4`,
      [tenantId, provider, userId ?? null, version],
    );
    if (!rowCount) throw conflict('stale_version', 'The AI setting was changed by someone else; reload and try again');
    return this.status();
  }

  /**
   * Asks the tenant's model for JSON matching `schema` (a JSON Schema object), then
   * validates it with `check`. `files` are images or PDFs the model reads first.
   */
  async json<T>(opts: { system: string; prompt: string; schema: Record<string, unknown>; check: z.ZodType<T>; files?: AiFile[]; effort?: 'low' | 'medium' }): Promise<T> {
    const s = await this.status();
    if (!s.ready) throw conflict('ai_off', 'AI is not turned on for this organisation');
    const raw = s.provider === 'anthropic' ? await this.viaAnthropic(opts) : await this.viaAzure(opts);
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw conflict('ai_bad_answer', 'The AI answer could not be read; try again');
    }
    const r = opts.check.safeParse(parsed);
    if (!r.success) throw conflict('ai_bad_answer', 'The AI answer could not be read; try again');
    return r.data;
  }

  private async viaAnthropic(opts: { system: string; prompt: string; schema: Record<string, unknown>; files?: AiFile[]; effort?: 'low' | 'medium' }): Promise<string> {
    this.anthropic ??= new Anthropic();
    const content: Anthropic.Beta.BetaContentBlockParam[] = [];
    for (const f of opts.files ?? []) {
      if (f.mediaType === 'application/pdf') content.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: f.data } });
      else content.push({ type: 'image', source: { type: 'base64', media_type: f.mediaType as 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif', data: f.data } });
    }
    content.push({ type: 'text', text: opts.prompt });
    try {
      const msg = await this.anthropic.beta.messages.create({
        model: process.env.AI_ANTHROPIC_MODEL || 'claude-opus-5-5',
        max_tokens: 16000,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        system: opts.system,
        output_config: { effort: opts.effort ?? 'low', format: { type: 'json_schema', schema: opts.schema } },
        messages: [{ role: 'user', content }],
      });
      if (msg.stop_reason === 'refusal') throw conflict('ai_declined', 'The AI service declined this request');
      const text = msg.content.find((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text');
      if (!text) throw conflict('ai_bad_answer', 'The AI answer could not be read; try again');
      return text.text;
    } catch (e) {
      if (e instanceof Anthropic.APIError) {
        this.log.warn(`Anthropic API error ${e.status}: ${e.message}`);
        throw conflict('ai_unavailable', 'The AI service is not available right now; try again later');
      }
      throw e;
    }
  }

  /** Azure OpenAI chat completions with a strict JSON schema. Images only (no PDF input). */
  private async viaAzure(opts: { system: string; prompt: string; schema: Record<string, unknown>; files?: AiFile[] }): Promise<string> {
    const endpoint = process.env.AZURE_OPENAI_ENDPOINT!.replace(/\/+$/, '');
    const deployment = encodeURIComponent(process.env.AZURE_OPENAI_DEPLOYMENT!);
    const version = process.env.AZURE_OPENAI_API_VERSION || '2024-10-21';
    if (opts.files?.some((f) => f.mediaType === 'application/pdf')) throw invalid('ai_pdf_unsupported', 'Azure OpenAI reads images, not PDF files; upload a photo or scan');
    const user = [
      ...(opts.files ?? []).map((f) => ({ type: 'image_url', image_url: { url: `data:${f.mediaType};base64,${f.data}` } })),
      { type: 'text', text: opts.prompt },
    ];
    const res = await fetch(`${endpoint}/openai/deployments/${deployment}/chat/completions?api-version=${version}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'api-key': process.env.AZURE_OPENAI_API_KEY! },
      body: JSON.stringify({
        messages: [
          { role: 'system', content: opts.system },
          { role: 'user', content: user },
        ],
        response_format: { type: 'json_schema', json_schema: { name: 'answer', strict: true, schema: opts.schema } },
      }),
      signal: AbortSignal.timeout(90_000),
    }).catch(() => null);
    if (!res?.ok) {
      this.log.warn(`Azure OpenAI error ${res?.status ?? 'network'}`);
      throw conflict('ai_unavailable', 'The AI service is not available right now; try again later');
    }
    const body = (await res.json()) as { choices?: { message?: { content?: string; refusal?: string } }[] };
    const m = body.choices?.[0]?.message;
    if (m?.refusal) throw conflict('ai_declined', 'The AI service declined this request');
    if (!m?.content) throw conflict('ai_bad_answer', 'The AI answer could not be read; try again');
    return m.content;
  }
}
