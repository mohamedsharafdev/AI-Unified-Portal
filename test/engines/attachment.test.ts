import { createHash } from 'node:crypto';
import { CreateBucketCommand, HeadObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AttachmentConsumer } from '../../src/platform/attachment/attachment.consumer';
import { AttachmentService } from '../../src/platform/attachment/attachment.service';
import { S3ObjectStorage } from '../../src/platform/attachment/object-storage';
import { ClamdScanner } from '../../src/platform/attachment/virus-scanner';
import { loadConfig } from '../../src/platform/shared/config/config';
import { setTestEnv } from '../support/app';
import { closePools, createTenant, inTx, insertTask, pgCode, pool, type TenantFixture, userCtx } from '../support/db';
import { asUser, asWorker, closeDatabase, lastEvents } from '../support/engine';
import { EICAR, startFakeClamd } from '../support/fake-clamd';
import { EventPump } from '../support/pump';

// Object storage: any S3 API (MinIO in CI, moto locally) at TEST_S3_ENDPOINT.
const S3_ENDPOINT = process.env.TEST_S3_ENDPOINT ?? 'http://localhost:9000';

describe('attachment service (contract: test_dummy class)', () => {
  let t: TenantFixture;
  let taskId: string;
  let pump: EventPump;
  let clamd: Awaited<ReturnType<typeof startFakeClamd>>;
  let attachments: AttachmentService;
  let s3: S3Client;
  let bucket: string;
  let failScan = false;

  const sha = (s: string) => createHash('sha256').update(s).digest('hex');
  const put = async (url: string, body: string, contentType = 'application/pdf') => {
    const r = await fetch(url, { method: 'PUT', body, headers: { 'content-type': contentType } });
    expect(r.status).toBe(200);
  };
  const exists = (key: string) =>
    s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key })).then(
      () => true,
      () => false,
    );
  const storageKey = (id: string) =>
    pool('app_migrator').query(`SELECT storage_key FROM app.attachment WHERE id = $1`, [id]).then((r) => r.rows[0].storage_key as string);
  const upload = async (fileName: string, content: string, declared = { sha256: sha(content), sizeBytes: Buffer.byteLength(content) }) => {
    const req = await asUser(t, t.alice, () => attachments.requestUpload(taskId, { fileName, contentType: 'application/pdf', ...declared }));
    await put(req.uploadUrl, content);
    return req.attachment.id;
  };

  beforeAll(async () => {
    setTestEnv();
    clamd = await startFakeClamd({ failNext: () => failScan });
    bucket = `portal-test-${Date.now()}`;
    const config = {
      ...loadConfig(),
      S3_ENDPOINT,
      S3_BUCKET: bucket,
      S3_FORCE_PATH_STYLE: true,
      S3_ACCESS_KEY_ID: process.env.TEST_S3_ACCESS_KEY ?? 'test',
      S3_SECRET_ACCESS_KEY: process.env.TEST_S3_SECRET_KEY ?? 'testtesttest',
      CLAMD_HOST: '127.0.0.1',
      CLAMD_PORT: clamd.port,
    };
    s3 = new S3Client({
      region: config.S3_REGION,
      endpoint: S3_ENDPOINT,
      forcePathStyle: true,
      credentials: { accessKeyId: config.S3_ACCESS_KEY_ID, secretAccessKey: config.S3_SECRET_ACCESS_KEY },
    });
    await s3.send(new CreateBucketCommand({ Bucket: bucket }));
    attachments = new AttachmentService(new S3ObjectStorage(config), new ClamdScanner(config), config);
    t = await createTenant('att');
    taskId = await inTx(pool('app_rw'), userCtx(t, t.alice, { companyIds: [t.companyA] }), async (c) => (await insertTask(c, t.tenantId, { companyId: t.companyA, openedBy: t.alice })).id);
    pump = new EventPump();
    new AttachmentConsumer(pump.registry, attachments).onModuleInit();
  });
  afterAll(async () => {
    await clamd?.close();
    s3?.destroy();
    await closeDatabase();
    await closePools();
  });

  it('uploads through a signed URL, scans clean and serves a signed, read-audited download link', async () => {
    const id = await upload('contract.pdf', '%PDF-1.7 a clean document');
    const done = await asUser(t, t.alice, () => attachments.completeUpload(id));
    expect(done.status).toBe('scanning');
    await expect(asUser(t, t.alice, () => attachments.downloadLink(id))).rejects.toMatchObject({ response: { code: 'attachment_not_clean' } });

    await pump.drain(t.tenantId);
    const [listed] = await asUser(t, t.alice, () => attachments.list(taskId));
    expect(listed).toMatchObject({ id, status: 'clean', fileName: 'contract.pdf' });
    expect((await lastEvents(taskId, 'attachment.')).map((e) => e.event_type)).toEqual(['attachment.uploaded.v1', 'attachment.scanned.v1']);

    const link = await asUser(t, t.alice, () => attachments.downloadLink(id));
    const r = await fetch(link.url);
    expect(r.status).toBe(200);
    expect(await r.text()).toBe('%PDF-1.7 a clean document');
    expect(r.headers.get('content-disposition')).toContain("filename*=UTF-8''contract.pdf");
    const audit = await pool('app_migrator').query(`SELECT count(*)::int AS n FROM app.sys_audit WHERE table_name = 'app.attachment' AND action = 'read' AND row_pk->>'id' = $1`, [id]);
    expect(audit.rows[0].n).toBe(1);
  });

  it('moves infected files to quarantine and never serves them', async () => {
    const id = await upload('invoice.pdf', `prefix ${EICAR} suffix`);
    await asUser(t, t.alice, () => attachments.completeUpload(id));
    const key = await storageKey(id);
    await pump.drain(t.tenantId);
    const row = (await pool('app_migrator').query(`SELECT status, scan_detail FROM app.attachment WHERE id = $1`, [id])).rows[0];
    expect(row).toEqual({ status: 'infected', scan_detail: 'Eicar-Test-Signature' });
    expect(await exists(key)).toBe(false);
    expect(await exists(`quarantine/${key}`)).toBe(true);
    await expect(asUser(t, t.alice, () => attachments.downloadLink(id))).rejects.toMatchObject({ response: { code: 'attachment_not_clean' } });
  });

  it('flags a file whose bytes do not match the declared checksum', async () => {
    const id = await upload('swapped.pdf', 'real bytes!', { sha256: sha('other bytes'), sizeBytes: 11 });
    await asUser(t, t.alice, () => attachments.completeUpload(id));
    await pump.drain(t.tenantId);
    const row = (await pool('app_migrator').query(`SELECT status FROM app.attachment WHERE id = $1`, [id])).rows[0];
    expect(row.status).toBe('scan_error');
  });

  it('refuses to complete before upload, on size mismatch, or by another user', async () => {
    const req = await asUser(t, t.alice, () =>
      attachments.requestUpload(taskId, { fileName: 'late.pdf', contentType: 'application/pdf', sizeBytes: 5, sha256: sha('hello') }),
    );
    const id = req.attachment.id;
    await expect(asUser(t, t.alice, () => attachments.completeUpload(id))).rejects.toMatchObject({ response: { code: 'attachment_not_uploaded' } });
    await expect(asUser(t, t.bob, () => attachments.completeUpload(id))).rejects.toThrow('Attachment not found'); // not a participant: RLS hides it
    await put(req.uploadUrl, 'hello world');
    await expect(asUser(t, t.alice, () => attachments.completeUpload(id))).rejects.toMatchObject({ response: { code: 'attachment_size_mismatch' } });
  });

  it('blocks executable types and unsafe names before any upload URL is issued', async () => {
    const base = { contentType: 'application/pdf', sizeBytes: 5, sha256: sha('hello') };
    await expect(asUser(t, t.alice, () => attachments.requestUpload(taskId, { ...base, fileName: 'run.exe' }))).rejects.toMatchObject({ response: { code: 'attachment_type_blocked' } });
    await expect(asUser(t, t.alice, () => attachments.requestUpload(taskId, { ...base, fileName: 'a.pdf', contentType: 'application/x-msdownload' }))).rejects.toMatchObject({ response: { code: 'attachment_type_blocked' } });
    await expect(asUser(t, t.alice, () => attachments.requestUpload(taskId, { ...base, fileName: '../etc/passwd' }))).rejects.toMatchObject({ response: { code: 'attachment_invalid' } });
  });

  it('keeps the row scanning when the scanner is down, so the job retries', async () => {
    const id = await upload('retry.pdf', 'retry me');
    await asUser(t, t.alice, () => attachments.completeUpload(id));
    failScan = true;
    await expect(asWorker(t, () => attachments.scan(id))).rejects.toThrow();
    failScan = false;
    expect((await pool('app_migrator').query(`SELECT status FROM app.attachment WHERE id = $1`, [id])).rows[0].status).toBe('scanning');
    await expect(asWorker(t, () => attachments.scan(id))).resolves.toBe('clean');
    await expect(asWorker(t, () => attachments.scan(id))).resolves.toBe('skipped');
  });

  it('lets only the worker role set a scan verdict, and the verdict is final', async () => {
    const id = await upload('final.pdf', 'final');
    await asUser(t, t.alice, () => attachments.completeUpload(id));
    const err = await inTx(pool('app_rw'), userCtx(t, t.alice, { companyIds: [t.companyA] }), (c) =>
      c.query(`UPDATE app.attachment SET status = 'clean', scanned_at = now() WHERE id = $1`, [id]),
    ).catch((e) => e);
    expect(pgCode(err)).toBeDefined();
    await asWorker(t, () => attachments.scan(id));
    const again = await inTx(pool('app_worker'), { tenantId: t.tenantId }, (c) => c.query(`UPDATE app.attachment SET status = 'infected' WHERE id = $1`, [id])).catch((e) => e);
    expect(pgCode(again)).toBeDefined();
  });

  it('hides attachments of tasks outside the user company scope', async () => {
    const list = await asUser(t, t.carol, () => attachments.list(taskId));
    expect(list).toEqual([]);
  });
});
