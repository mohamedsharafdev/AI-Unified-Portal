import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { APP_CONFIG, type AppConfig } from '../shared/config/config';
import { currentDbContext, currentTx } from '../shared/database/request-context';
import { emitEvent } from '../shared/database/sql';
import { conflict, invalid, notFound } from '../shared/errors/domain-error';
import { OBJECT_STORAGE, type ObjectStorage } from './object-storage';
import { VIRUS_SCANNER, type VirusScanner } from './virus-scanner';

export const uploadRequestSchema = z.object({
  fileName: z.string().min(1).max(255).refine((n) => !/[\\/\p{Cc}]/u.test(n), 'file name contains forbidden characters'),
  contentType: z.string().regex(/^[a-z]+\/[a-z0-9.+-]+$/),
  sizeBytes: z.number().int().min(1).max(100 * 1024 * 1024),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});
export type UploadRequest = z.infer<typeof uploadRequestSchema>;

/** Executable and script types are refused outright, before any scan. */
const BLOCKED_TYPES = new Set(['application/x-msdownload', 'application/x-sh', 'application/x-msdos-program', 'application/java-archive']);
const BLOCKED_EXT = /\.(exe|dll|bat|cmd|com|scr|ps1|vbs|js|jar|msi|sh)$/i;

export interface AttachmentView {
  id: string;
  taskId: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  status: string;
  createdAt: string;
}

/**
 * Attachment service: metadata in PostgreSQL, bytes in object storage.
 * upload: request (signed PUT) -> complete (size check, status scanning) ->
 * scanner (ClamAV + checksum) -> clean | infected (moved to quarantine).
 * Download: signed GET valid for minutes, only for clean files, read-audited.
 */
@Injectable()
export class AttachmentService {
  private readonly logger = new Logger(AttachmentService.name);

  constructor(
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    @Inject(VIRUS_SCANNER) private readonly scanner: VirusScanner,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async requestUpload(taskId: string, input: unknown): Promise<{ attachment: AttachmentView; uploadUrl: string; expiresInSeconds: number }> {
    const parsed = uploadRequestSchema.safeParse(input);
    if (!parsed.success) throw invalid('attachment_invalid', 'Attachment metadata is not valid', parsed.error.issues);
    const a = parsed.data;
    if (BLOCKED_TYPES.has(a.contentType) || BLOCKED_EXT.test(a.fileName)) throw invalid('attachment_type_blocked', 'This file type is not allowed');
    const tx = currentTx();
    const { tenantId, userId } = currentDbContext();
    const task = await tx.query(`SELECT 1 FROM app.task WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL`, [tenantId, taskId]);
    if (task.rowCount === 0) throw notFound('Task');
    const { rows } = await tx.query(
      `INSERT INTO app.attachment (tenant_id, task_id, file_name, content_type, size_bytes, sha256, storage_key, uploaded_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      // Opaque key: never contains the user-supplied file name.
      [tenantId, taskId, a.fileName, a.contentType, a.sizeBytes, a.sha256, `${tenantId}/${taskId}/${randomUUID()}`, userId],
    );
    const row = rows[0];
    const ttl = this.config.ATTACHMENT_LINK_TTL_SECONDS;
    return { attachment: view(row), uploadUrl: await this.storage.presignPut(row.storage_key, a.contentType, ttl), expiresInSeconds: ttl };
  }

  async completeUpload(id: string): Promise<AttachmentView> {
    const tx = currentTx();
    const { tenantId, userId } = currentDbContext();
    const { rows } = await tx.query(`SELECT * FROM app.attachment WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [tenantId, id]);
    const row = rows[0];
    if (!row) throw notFound('Attachment');
    if (row.uploaded_by !== userId) throw conflict('attachment_not_owner', 'Only the uploader can complete the upload');
    if (row.status !== 'awaiting_upload') return view(row);
    const head = await this.storage.head(row.storage_key);
    if (!head) throw conflict('attachment_not_uploaded', 'The file has not been uploaded yet');
    if (head.size !== Number(row.size_bytes)) throw invalid('attachment_size_mismatch', 'Uploaded size does not match the declared size');
    const upd = await tx.query(`UPDATE app.attachment SET status = 'scanning' WHERE tenant_id = $1 AND id = $2 RETURNING *`, [tenantId, id]);
    await emitEvent(tx, 'attachment.uploaded.v1', 'task', row.task_id, tenantId, { attachment_id: id, task_id: row.task_id });
    return view(upd.rows[0]);
  }

  /** Worker: scan one uploaded file. Idempotent: does nothing unless the file is still 'scanning'. */
  async scan(id: string): Promise<'clean' | 'infected' | 'scan_error' | 'skipped'> {
    const tx = currentTx();
    const { tenantId } = currentDbContext();
    const { rows } = await tx.query(`SELECT * FROM app.attachment WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [tenantId, id]);
    const row = rows[0];
    if (!row || row.status !== 'scanning') return 'skipped';
    let status: 'clean' | 'infected' | 'scan_error';
    let detail: string | null = null;
    try {
      const result = await this.scanner.scan(await this.storage.read(row.storage_key));
      if (result.sha256 !== row.sha256 || result.size !== Number(row.size_bytes)) {
        status = 'scan_error';
        detail = 'checksum or size does not match the declared file';
      } else if (result.verdict === 'infected') {
        status = 'infected';
        detail = result.signature ?? 'infected';
      } else {
        status = 'clean';
      }
    } catch (e) {
      // Infrastructure failure: rethrow so the job retries; the row stays 'scanning'.
      this.logger.warn(`scan of ${id} failed: ${(e as Error).message}`);
      throw e;
    }
    if (status !== 'clean') await this.storage.move(row.storage_key, `quarantine/${row.storage_key}`);
    await tx.query(`UPDATE app.attachment SET status = $3, scanned_at = now(), scan_detail = $4 WHERE tenant_id = $1 AND id = $2`, [
      tenantId,
      id,
      status,
      detail,
    ]);
    await emitEvent(tx, 'attachment.scanned.v1', 'task', row.task_id, tenantId, { attachment_id: id, task_id: row.task_id, verdict: status });
    return status;
  }

  async downloadLink(id: string): Promise<{ url: string; expiresInSeconds: number }> {
    const tx = currentTx();
    const { tenantId } = currentDbContext();
    const { rows } = await tx.query(`SELECT * FROM app.attachment WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL`, [tenantId, id]);
    const row = rows[0];
    if (!row) throw notFound('Attachment');
    if (row.status !== 'clean') throw conflict('attachment_not_clean', `The file is ${row.status.replace('_', ' ')} and cannot be downloaded`);
    await tx.query(`SELECT app.audit_read('app.attachment', jsonb_build_object('tenant_id', $1::uuid, 'id', $2::uuid))`, [tenantId, id]);
    const ttl = this.config.ATTACHMENT_LINK_TTL_SECONDS;
    return { url: await this.storage.presignGet(row.storage_key, row.file_name, ttl), expiresInSeconds: ttl };
  }

  async list(taskId: string): Promise<AttachmentView[]> {
    const tx = currentTx();
    const { tenantId } = currentDbContext();
    const { rows } = await tx.query(
      `SELECT * FROM app.attachment WHERE tenant_id = $1 AND task_id = $2 AND deleted_at IS NULL ORDER BY created_at, id`,
      [tenantId, taskId],
    );
    return rows.map(view);
  }
}

function view(r: Record<string, unknown>): AttachmentView {
  return {
    id: r.id as string,
    taskId: r.task_id as string,
    fileName: r.file_name as string,
    contentType: r.content_type as string,
    sizeBytes: Number(r.size_bytes),
    status: r.status as string,
    createdAt: (r.created_at as Date).toISOString(),
  };
}
