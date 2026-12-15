import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CtsCorrespondenceHandler, CtsDeliveryHandler } from '../../src/modules/cts/cts.handler';
import { CtsService } from '../../src/modules/cts/cts.service';
import { blankMemo, CtsWordService } from '../../src/modules/cts/cts-word.service';
import { CtsMemoService } from '../../src/modules/cts/cts-memo.service';
import { CtsLifecycle, deliveryTakesPriorityDeadline } from '../../src/modules/cts/cts.lifecycle';
import { CTS_DELIVERY } from '../../src/modules/cts/constants';
import { SlaConsumer } from '../../src/platform/sla/sla.consumer';
import { allowDeadlinesByPriority, SlaService } from '../../src/platform/sla/sla.service';
import { EventPump } from '../support/pump';
import { CtsVerifyService } from '../../src/modules/cts/cts-verify';
import { qrPng, withMemoFooter } from '../../src/modules/cts/cts-qr';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { writeFileSync } from 'node:fs';
import { loadConfig } from '../../src/platform/shared/config/config';
import { pdfAvailable } from '../../src/platform/documents/pdf';
import { ApprovalService } from '../../src/platform/approval/approval.service';
import { CatalogService } from '../../src/platform/catalog/catalog.service';
import { FieldTypeRegistry } from '../../src/platform/renderer/field-types';
import { RendererService } from '../../src/platform/renderer/renderer.service';
import { currentTx } from '../../src/platform/shared/database/request-context';
import { BaseTaskService } from '../../src/platform/task/base-task.service';
import { TaskTypeRegistry } from '../../src/platform/task/task-type-registry';
import { closePools, createTenant, pool, type TenantFixture } from '../support/db';
import { addUsers, asUser, closeDatabase, database } from '../support/engine';

/** CTS phase A: the letter and delivery task types, their visibility and the inbox direction lookup. */
describe('CTS: correspondence tables and visibility', () => {
  let t: TenantFixture;
  let u: Record<string, string>;
  let unit: string;
  let svcVersion: string;
  const renderer = new RendererService(new FieldTypeRegistry());
  const approvals = new ApprovalService();
  const catalog = new CatalogService(renderer, approvals);
  const types = new TaskTypeRegistry();
  types.register(new CtsCorrespondenceHandler());
  types.register(new CtsDeliveryHandler());
  const tasks = new BaseTaskService(types, catalog, renderer, approvals);
  const cts = new CtsService();
  const admin = { roles: ['platform.catalog_admin'] };
  const m = () => pool('app_migrator');

  const letterRow = async (id: string) => (await m().query(`SELECT * FROM app.cts_correspondence WHERE tenant_id = $1 AND id = $2`, [t.tenantId, id])).rows[0];
  const write = (subject: string) =>
    asUser(t, t.alice, () =>
      tasks.createRequest('memo', {
        formData: { subject },
        companyId: t.companyA,
      }),
    );

  /** What the delivery step of phase B will do: a child task for the recipient. */
  const deliver = async (letterId: string, to: string, purpose: 'action' | 'info') => {
    const c = await m().connect();
    try {
      await c.query('BEGIN');
      const r = await c.query<{ id: string }>(
        `INSERT INTO app.task (tenant_id, company_id, sys_class_name, opened_by, state, short_description, parent_id, assigned_to)
         VALUES ($1, $2, 'cts_delivery', $3, 'open', 'Memo', $4, $5) RETURNING id`,
        [t.tenantId, t.companyA, t.alice, letterId, to],
      );
      await c.query(`INSERT INTO app.cts_delivery (tenant_id, id, correspondence_id, purpose) VALUES ($1, $2, $3, $4)`, [
        t.tenantId,
        r.rows[0]!.id,
        letterId,
        purpose,
      ]);
      await c.query(`INSERT INTO app.cts_recipient (tenant_id, correspondence_id, kind, user_id, position, delivery_id) VALUES ($1, $2, $3, $4, 1, $5)`, [
        t.tenantId,
        letterId,
        purpose === 'action' ? 'to' : 'cc',
        to,
        r.rows[0]!.id,
      ]);
      await c.query('COMMIT');
      return r.rows[0]!.id;
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally {
      c.release();
    }
  };

  beforeAll(async () => {
    t = await createTenant('cts');
    u = await addUsers(t, ['admin2', 'manager', 'reader', 'outsider', 'ctsadmin', 'stranger']);
    unit = (await m().query<{ id: string }>(`INSERT INTO app.org_unit (tenant_id, name, name_ar) VALUES ($1, 'Finance', 'المالية') RETURNING id`, [t.tenantId]))
      .rows[0]!.id;
    await m().query(`UPDATE app.app_user SET org_unit_id = $3, org_unit_source = 'manual' WHERE tenant_id = $1 AND id = $2`, [t.tenantId, t.alice, unit]);
    const spec = {
      stages: [
        {
          key: 'manager',
          name: 'Manager',
          approvers: [{ type: 'user', userId: u.manager }],
        },
      ],
    };
    const a = await asUser(t, t.bob, () => approvals.createDefinitionVersion('memo-flow', 'Memo', spec), admin);
    await asUser(t, u.admin2!, () => approvals.publishDefinitionVersion(a.versionId), admin);
    const f = await asUser(
      t,
      t.bob,
      () =>
        catalog.createFormVersion({
          code: 'memo-form',
          name: 'Memo',
          schema: {
            fields: [
              {
                key: 'subject',
                type: 'text',
                label: { en: 'Subject' },
                required: true,
              },
            ],
          },
        }),
      admin,
    );
    await asUser(t, u.admin2!, () => catalog.publishFormVersion(f.versionId), admin);
    const s = await asUser(
      t,
      t.bob,
      () =>
        catalog.createServiceVersion({
          code: 'memo',
          sysClassName: 'cts_correspondence',
          name: 'Internal memo',
          category: 'Correspondence',
          formVersionId: f.versionId,
          approvalDefinitionVersionId: a.versionId,
        }),
      admin,
    );
    await asUser(t, u.admin2!, () => catalog.publishServiceVersion(s.versionId), admin);
    await asUser(t, t.bob, () => catalog.setAudience('memo', [{ kind: 'everyone' }]), admin);
    svcVersion = s.versionId;
  });
  afterAll(async () => {
    await closeDatabase();
    await closePools();
  });

  it("stores a memo from a template as an internal letter from the author's department, numbered CTS", async () => {
    const r = await write('Budget 2027');
    expect(r.number).toMatch(/^CTS\d+$/);
    expect(r.request).toMatchObject({
      serviceVersionId: svcVersion,
      formData: { subject: 'Budget 2027' },
    });
    const row = await letterRow(r.id);
    expect(row).toMatchObject({
      direction: 'internal',
      from_unit_id: unit,
      cts_state: 'awaiting_approval',
      classification: 'normal',
      service_version_id: svcVersion,
    });
    expect(row.form_version_id).toEqual(expect.any(String));
    const detail = await asUser(t, t.alice, () => tasks.get(r.id));
    expect(detail.extension).toMatchObject({
      direction: 'internal',
      ctsState: 'awaiting_approval',
      tags: [],
    });
  });

  it('freezes the direction and template, and checks tags', async () => {
    const r = await write('Frozen');
    await expect(m().query(`UPDATE app.cts_correspondence SET direction = 'outgoing' WHERE tenant_id = $1 AND id = $2`, [t.tenantId, r.id])).rejects.toThrow();
    await expect(m().query(`UPDATE app.cts_correspondence SET tags = '{" Bad"}' WHERE tenant_id = $1 AND id = $2`, [t.tenantId, r.id])).rejects.toThrow(
      /tags_format/,
    );
    await m().query(`UPDATE app.cts_correspondence SET tags = '{budget,2027}' WHERE tenant_id = $1 AND id = $2`, [t.tenantId, r.id]);
    expect((await letterRow(r.id)).tags).toEqual(['budget', '2027']);
  });

  it('shows a letter to its author and approver and to the holder of a delivery task, not to others', async () => {
    const r = await write('Who sees me');
    const sees = (who: string) => asUser(t, who, async () => (await currentTx().query(`SELECT 1 FROM app.cts_correspondence WHERE id = $1`, [r.id])).rowCount);
    const recipients = (who: string) =>
      asUser(t, who, async () => (await currentTx().query(`SELECT 1 FROM app.cts_recipient WHERE correspondence_id = $1`, [r.id])).rowCount);
    expect(await sees(t.alice)).toBe(1);
    expect(await sees(u.reader!)).toBe(0);

    const delivery = await deliver(r.id, u.reader!, 'info');
    expect(await sees(u.reader!)).toBe(1);
    expect(await recipients(u.reader!)).toBe(1);
    expect(await sees(u.outsider!)).toBe(0);
    expect(await recipients(u.outsider!)).toBe(0);

    // The recipient finds the delivery task in their To-Do.
    const todo = await asUser(t, u.reader!, () => tasks.todo());
    expect(JSON.stringify(todo)).toContain(delivery);
  });

  it('gives the inbox the direction of letters and delivery tasks the caller can see, and nothing else', async () => {
    const r = await write('Directions');
    const d = await deliver(r.id, u.reader!, 'action');
    const other = await write('Not for reader');
    const forReader = await asUser(t, u.reader!, () => cts.directions([r.id, d, other.id]));
    expect(forReader).toEqual({ [r.id]: 'internal', [d]: 'internal' });
    expect(await asUser(t, u.outsider!, () => cts.directions([r.id, d]))).toEqual({});
    await expect(asUser(t, u.reader!, () => cts.directions(['not-a-uuid']))).rejects.toThrow();
  });

  it('lets everyone pick an external party but only the CTS admin maintain them', async () => {
    const add = (who: string, roles: string[]) =>
      asUser(
        t,
        who,
        () => currentTx().query(`INSERT INTO app.cts_party (tenant_id, name, kind) VALUES ($1, $2, 'ministry')`, [t.tenantId, `Ministry ${who.slice(0, 6)}`]),
        { roles },
      );
    await expect(add(t.alice, [])).rejects.toThrow(/row-level security/);
    await add(u.ctsadmin!, ['cts.admin']);
    const list = await asUser(t, t.alice, () => cts.parties());
    expect(list).toEqual([expect.objectContaining({ kind: 'ministry', nameAr: null })]);
  });
  it('gives the official reference on send: short code / year / counter, once, per department and year', async () => {
    const ref = (id: string, at = '2026-06-01T08:00:00Z') =>
      asUser(
        t,
        t.alice,
        async () => (await currentTx().query<{ r: string }>(`SELECT app.cts_assign_reference($1, $2, $3) AS r`, [t.tenantId, id, at])).rows[0]!.r,
      );
    const a = await write('No code yet');
    await expect(ref(a.id)).rejects.toThrow(/no code/);

    // A sub-department without a code borrows its parent's.
    const parent = (
      await m().query<{ id: string }>(
        `INSERT INTO app.org_unit (tenant_id, name, code, short_code) VALUES ($1, 'Information Technology', '1020', 'IT') RETURNING id`,
        [t.tenantId],
      )
    ).rows[0]!.id;
    await m().query(`UPDATE app.org_unit SET parent_id = $3, parent_source = 'manual' WHERE tenant_id = $1 AND id = $2`, [t.tenantId, unit, parent]);
    expect(await ref(a.id)).toBe('IT/2026/0001');
    expect(await ref(a.id)).toBe('IT/2026/0001');
    const b = await write('Second');
    expect(await ref(b.id)).toBe('IT/2026/0002');
    // A new year starts again at 1 (Dubai time: 31 Dec 21:00 UTC is already 1 Jan).
    // (A draft: a memo sent takes its reference at once, on the day it is sent.)
    const c = await asUser(t, t.alice, () => tasks.createRequest('memo', { formData: { subject: 'New year' }, companyId: t.companyA, submit: false }));
    expect(await ref(c.id, '2026-12-31T21:00:00Z')).toBe('IT/2027/0001');

    // Its own code wins once set; the reference never changes after it is given.
    await m().query(`UPDATE app.org_unit SET code = '3010', short_code = 'FIN' WHERE tenant_id = $1 AND id = $2`, [t.tenantId, unit]);
    const d = await write('Finance');
    expect(await ref(d.id)).toBe('FIN/2026/0001');
    await expect(m().query(`UPDATE app.cts_correspondence SET reference_no = 'X/1' WHERE tenant_id = $1 AND id = $2`, [t.tenantId, a.id])).rejects.toThrow(
      /frozen/,
    );
    await expect(m().query(`INSERT INTO app.org_unit (tenant_id, name, short_code) VALUES ($1, 'Other', 'FIN')`, [t.tenantId])).rejects.toThrow(
      /org_unit_short_code_uk/,
    );
    await expect(m().query(`UPDATE app.org_unit SET short_code = 'it' WHERE tenant_id = $1 AND id = $2`, [t.tenantId, unit])).rejects.toThrow(
      /org_unit_short_code_ck/,
    );

    // Someone who cannot read the letter cannot number it.
    await expect(asUser(t, u.outsider!, () => currentTx().query(`SELECT app.cts_assign_reference($1, $2)`, [t.tenantId, b.id]))).rejects.toThrow(/not found/);
  });

  describe('the Word file', () => {
    const word = () => new CtsWordService(database(), loadConfig());
    const token = (url: string) => url.split('/cts/dav/')[1]!.split('/')[0]!;
    /** A memo still being written (the author edits in Word before sending it for approval). */
    const draft = async (subject: string) => {
      const r = await write(subject);
      await m().query(`UPDATE app.cts_correspondence SET cts_state = 'draft' WHERE tenant_id = $1 AND id = $2`, [t.tenantId, r.id]);
      return r;
    };
    /** The memo as Word saves it with `text` written in its body. */
    const docx = (text: string) => {
      const files = unzipSync(blankMemo());
      const xml = strFromU8(files['word/document.xml']!);
      const end = xml.indexOf('<w:permEnd');
      files['word/document.xml'] = strToU8(`${xml.slice(0, end)}<w:p><w:r><w:t>${text}</w:t></w:r></w:p>${xml.slice(end)}`);
      return Buffer.from(zipSync(files));
    };

    it('opens in Word through a WebDAV address with a secret, saves each change as a version, and closes', async () => {
      const r = await draft('Word round trip');
      const s = await asUser(t, t.alice, () => word().startEdit(r.id));
      expect(s.wordUrl).toBe(`ms-word:ofe|u|${s.url}`);
      expect(s.url).toMatch(new RegExp(`/api/v1/cts/dav/[A-Za-z0-9_-]{43}/${r.number}\\.docx$`));
      const tk = token(s.url);

      // Word reads the first version (from the template), then saves twice; the same bytes add nothing.
      const first = await word().asSession(tk, (x) => word().file(x.correspondenceId));
      expect(first!.data.subarray(0, 2).toString()).toBe('PK');
      await word().asSession(tk, (x) => word().saveFromWord(x, docx('one')));
      await word().asSession(tk, (x) => word().saveFromWord(x, docx('one')));
      await word().asSession(tk, (x) => word().saveFromWord(x, docx('two')));
      const versions = await asUser(t, t.alice, () => word().versions(r.id));
      expect(versions.map((v) => [v.versionNo, v.source])).toEqual([
        [3, 'word'],
        [2, 'word'],
        [1, 'template'],
      ]);
      expect((await asUser(t, t.alice, () => word().lock(r.id)))?.mine).toBe(true);

      // Closing in Word ends the session: the address stops working and the lock is gone.
      await word().asSession(tk, (x) => word().closeFromWord(x));
      expect(await word().asSession(tk, async () => 'still open')).toBeNull();
      expect(await asUser(t, t.alice, () => word().lock(r.id))).toBeNull();
      expect(await word().asSession('x'.repeat(43), async () => 'guess')).toBeNull();
    });

    it('lets only the author edit, only while a draft or returned, and keeps the secret hashed', async () => {
      const r = await draft('Only the author');
      await expect(asUser(t, u.reader!, () => word().startEdit(r.id))).rejects.toThrow(/not found/);
      await deliver(r.id, u.reader!, 'info');
      await expect(asUser(t, u.reader!, () => word().startEdit(r.id))).rejects.toMatchObject({ response: { code: 'cts_not_author' } });
      await m().query(`UPDATE app.cts_correspondence SET cts_state = 'sent' WHERE tenant_id = $1 AND id = $2`, [t.tenantId, r.id]);
      await expect(asUser(t, t.alice, () => word().startEdit(r.id))).rejects.toMatchObject({ response: { code: 'cts_not_editable' } });

      const r2 = await draft('Hashed');
      const s = await asUser(t, t.alice, () => word().startEdit(r2.id));
      const stored = (await m().query(`SELECT token_hash FROM app.cts_edit_session WHERE tenant_id = $1 AND correspondence_id = $2`, [t.tenantId, r2.id]))
        .rows[0];
      expect(stored.token_hash.toString('base64url')).not.toBe(token(s.url));
      // Someone else sees the lock but cannot read the letter's versions without access.
      await expect(asUser(t, u.outsider!, () => word().versions(r2.id))).rejects.toThrow(/not found/);
    });

    it('gives the memo its official reference at the first signature, and keeps it on the next', async () => {
      const r = await draft('Signed directly');
      await expect(asUser(t, t.bob, () => word().sign(r.id))).rejects.toThrow();
      const first = await asUser(t, t.alice, () => word().sign(r.id));
      expect(first.referenceNo).toMatch(/^[A-Z]{2,5}(-[A-Z]{2,5})?\/\d{4}\/\d{4}$/);
      expect(await asUser(t, t.alice, () => word().sign(r.id))).toEqual(first);
    });

    it('takes an uploaded Word file as the next version and refuses anything else', async () => {
      const r = await draft('Upload');
      await asUser(t, t.alice, () => word().startEdit(r.id));
      const v = await asUser(t, t.alice, () => word().upload(r.id, docx('uploaded')));
      expect(v).toMatchObject({ versionNo: 2, source: 'upload' });
      await expect(asUser(t, t.alice, () => word().upload(r.id, Buffer.from('not a word file')))).rejects.toMatchObject({ response: { code: 'not_docx' } });
      const back = await asUser(t, t.alice, () => word().restore(r.id, 1));
      expect(back).toMatchObject({ versionNo: 3, source: 'restore' });
      expect((await asUser(t, t.alice, () => word().file(r.id))).data.equals((await asUser(t, t.alice, () => word().file(r.id, 1))).data)).toBe(true);
    });
  });

  describe('the memo details and preview', () => {
    const word = () => new CtsWordService(database(), loadConfig());
    const memos = () => new CtsMemoService(word(), approvals, catalog, loadConfig());

    it('keeps the details the author sets, refuses the same person in To and CC, and previews them filled into the Word file', async () => {
      const r = await write('Preview me');
      await m().query(`UPDATE app.cts_correspondence SET cts_state = 'draft' WHERE tenant_id = $1 AND id = $2`, [t.tenantId, r.id]);
      const hr = (
        await m().query<{ id: string }>(`INSERT INTO app.org_unit (tenant_id, name, name_ar) VALUES ($1, 'Human Resources', 'الموارد البشرية') RETURNING id`, [
          t.tenantId,
        ])
      ).rows[0]!.id;
      const v = await asUser(t, t.alice, () =>
        memos().update(r.id, {
          subject: 'زيادة ميزانية التدريب للربع الأول',
          to: [{ unitId: hr }],
          designatedUserId: u.reader,
          cc: [{ userId: u.manager }],
          priority: 2,
          classification: 'confidential',
          documentDate: '2026-12-13',
          tags: ['#Training', 'budget-2027'],
        }),
      );
      expect(v).toMatchObject({
        subject: 'زيادة ميزانية التدريب للربع الأول',
        priority: 2,
        classification: 'confidential',
        tags: ['training', 'budget-2027'],
        editable: true,
      });
      expect(v.recipients.map((x) => [x.kind, x.name])).toEqual([
        ['to', 'Human Resources'],
        ['cc', 'manager'],
        ['designated', 'reader'],
      ]);
      await expect(asUser(t, t.alice, () => memos().update(r.id, { cc: [{ unitId: hr }] }))).rejects.toMatchObject({ response: { code: 'cts_cc_duplicate' } });
      await expect(asUser(t, u.manager!, () => memos().view(r.id))).resolves.toMatchObject({ editable: false });

      await asUser(t, t.alice, () => word().startEdit(r.id));
      const pdf = await asUser(t, t.alice, () => memos().preview(r.id));
      // The preview needs LibreOffice (the worker image, the local stack); without it there is none.
      if (!(await pdfAvailable(loadConfig().DOCUMENTS_PDF_CONVERTER))) return expect(pdf).toBeNull();
      expect(pdf?.subarray(0, 5).toString()).toBe('%PDF-');
      if (process.env.CTS_PREVIEW_OUT) writeFileSync(process.env.CTS_PREVIEW_OUT, pdf!);
    }, 60_000);

    it("offers the flows published for Correspondence, and starts the one the author picked instead of the service's own", async () => {
      const spec = { stages: [{ key: 'finance', name: 'Finance review', approvers: [{ type: 'user', userId: u.reader }] }] };
      const flow = await asUser(t, t.bob, () => approvals.createDefinitionVersion('memo-purchase', 'Purchase memo approval', spec, 'cts'), admin);
      // A flow still in draft is not offered.
      const d = await asUser(t, t.alice, () => tasks.createRequest('memo', { formData: { subject: 'Pick a flow' }, companyId: t.companyA, submit: false }));
      expect((await asUser(t, t.alice, () => memos().workflows(d.id))).map((w) => w.name)).toEqual(['Memo']);
      await asUser(t, u.admin2!, () => approvals.publishDefinitionVersion(flow.versionId), admin);
      const offered = await asUser(t, t.alice, () => memos().workflows(d.id));
      expect(offered.map((w) => [w.name, w.own])).toEqual([
        ['Memo', true],
        ['Purchase memo approval', false],
      ]);
      expect(offered[1]!.stages.map((x) => x.key)).toEqual(['finance']);
      await expect(asUser(t, t.alice, () => memos().update(d.id, { workflowVersionId: '0198a000-0000-7000-8000-000000000000' }))).rejects.toMatchObject({
        response: { code: 'cts_workflow_unknown' },
      });
      // The route shown before sending follows the pick.
      const planned = await asUser(t, t.alice, () => memos().route(d.id, flow.versionId));
      expect(planned.map((x) => x.key)).toEqual(['finance']);
      const v = await asUser(t, t.alice, () => memos().update(d.id, { workflowVersionId: flow.versionId }));
      expect(v.workflowVersionId).toBe(flow.versionId);
      await asUser(t, t.alice, () => tasks.submitDraft(d.id, { subject: 'Pick a flow' }));
      const run = await asUser(t, t.alice, () => approvals.forTask(d.id));
      expect(run!.instance.stages.map((x) => x.key)).toEqual(['finance']);
      // Picking the service's own flow stores no choice.
      const o = await asUser(t, t.alice, () => tasks.createRequest('memo', { formData: { subject: 'Own flow' }, companyId: t.companyA, submit: false }));
      const own = (await asUser(t, t.alice, () => memos().workflows(o.id))).find((w) => w.own)!;
      await expect(asUser(t, t.alice, () => memos().update(o.id, { workflowVersionId: own.versionId }))).resolves.toMatchObject({ workflowVersionId: null });
    }, 60_000);
  });
  describe('lifecycle', () => {
    const pump = new EventPump();
    new CtsLifecycle(pump.registry, approvals).onModuleInit();
    const recipient = (letter: string, kind: string, col: 'unit_id' | 'user_id', id: string, position: number) =>
      m().query(`INSERT INTO app.cts_recipient (tenant_id, correspondence_id, kind, ${col}, position) VALUES ($1, $2, $3, $4, $5)`, [
        t.tenantId,
        letter,
        kind,
        id,
        position,
      ]);
    const deliveries = async (letter: string) =>
      (
        await m().query<{ id: string; assigned_to: string; purpose: string; state: string; parent_id: string }>(
          `SELECT d.id, t.assigned_to, d.purpose, t.state, t.parent_id FROM app.cts_delivery d JOIN app.task t ON t.tenant_id = d.tenant_id AND t.id = d.id
            WHERE d.tenant_id = $1 AND d.correspondence_id = $2 ORDER BY d.purpose`,
          [t.tenantId, letter],
        )
      ).rows;

    it('numbers the memo when approved, sends it, delivers it to each recipient once, and closes it when all are done', async () => {
      await pump.drain(t.tenantId);
      const legal = (
        await m().query<{ id: string }>(`INSERT INTO app.org_unit (tenant_id, name, short_code, head_user_id) VALUES ($1, 'Legal', 'LEG', $2) RETURNING id`, [
          t.tenantId,
          u.reader,
        ])
      ).rows[0]!.id;
      const headless = (await m().query<{ id: string }>(`INSERT INTO app.org_unit (tenant_id, name) VALUES ($1, 'Archive') RETURNING id`, [t.tenantId]))
        .rows[0]!.id;
      const r = await write('Contract renewal');
      await recipient(r.id, 'to', 'unit_id', legal, 1);
      await recipient(r.id, 'to', 'unit_id', headless, 2);
      await recipient(r.id, 'designated', 'user_id', u.reader!, 1);
      await recipient(r.id, 'cc', 'user_id', u.outsider!, 1);
      await pump.drain(t.tenantId);
      // Sent: it has its official reference from the first approver on.
      const sentRow = await letterRow(r.id);
      expect(sentRow).toMatchObject({ cts_state: 'awaiting_approval' });
      expect(sentRow.reference_no).toMatch(/^[A-Z]+\/\d{4}\/\d{4}$/);
      expect(await deliveries(r.id)).toEqual([]);

      const a = await asUser(t, u.manager!, () => approvals.forTask(r.id));
      await asUser(t, u.manager!, () => approvals.decide({ taskId: r.id, stepId: a!.steps[0]!.id, decision: 'approve' }));
      await pump.drain(t.tenantId);
      const row = await letterRow(r.id);
      expect(row.cts_state).toBe('sent');
      expect(row.reference_no).toMatch(/^FIN\/\d{4}\/\d{4}$/);
      const task = (await m().query(`SELECT state FROM app.task WHERE tenant_id = $1 AND id = $2`, [t.tenantId, r.id])).rows[0];
      expect(task.state).toBe('in_progress');
      // Legal's head is also the designated person: one task for action; the CC gets one for information.
      const d = await deliveries(r.id);
      expect(d.map((x) => [x.assigned_to, x.purpose, x.state, x.parent_id])).toEqual([
        [u.reader, 'action', 'open', r.id],
        [u.outsider, 'info', 'open', r.id],
      ]);
      const linked = await m().query(
        `SELECT kind, delivery_id FROM app.cts_recipient WHERE tenant_id = $1 AND correspondence_id = $2 ORDER BY kind, position`,
        [t.tenantId, r.id],
      );
      expect(linked.rows.map((x) => [x.kind, x.delivery_id])).toEqual([
        ['cc', d[1]!.id],
        ['designated', d[0]!.id],
        ['to', d[0]!.id],
        ['to', null],
      ]);
      // The inbox shows the official reference and why it came, for the letter and each delivery.
      const seen = await asUser(t, u.outsider!, () => cts.summaries([d[1]!.id, d[0]!.id, r.id]));
      expect(seen[d[1]!.id]).toEqual({ letterId: r.id, direction: 'internal', referenceNo: row.reference_no, ctsState: 'sent', purpose: 'info' });
      expect(seen[d[0]!.id]).toBeUndefined();
      expect((await asUser(t, t.alice, () => cts.summaries([r.id])))[r.id]).toMatchObject({ referenceNo: row.reference_no, purpose: null });
      // Recipients now read the memo.
      const memo = new CtsMemoService(new CtsWordService(database(), loadConfig()), approvals, catalog, loadConfig());
      expect(await asUser(t, u.outsider!, () => memo.view(r.id))).toMatchObject({
        id: r.id,
        referenceNo: row.reference_no,
        ctsState: 'sent',
        subject: 'Contract renewal',
        author: { userId: t.alice },
        editable: false,
      });
      // Search finds the memo and each delivered copy by its official reference, whole or in part,
      // and by the departments it went to, within what each person may see (0537).
      const find = (who: string, q: string, byNumber: boolean) =>
        asUser(t, who, async () =>
          (await currentTx().query<{ task_id: string }>(`SELECT task_id FROM app.search_task_ids($1, $2, NULL, NULL, 50, false)`, [q, byNumber])).rows.map(
            (x) => x.task_id,
          ),
        );
      const ref = row.reference_no as string;
      expect(await find(u.outsider!, ref, true)).toEqual([d[1]!.id]);
      expect(await find(u.outsider!, ref.slice(4).toLowerCase(), true)).toEqual([d[1]!.id]);
      expect(await find(t.alice, ref, true)).toContain(r.id);
      expect(await find(t.alice, 'Legal', false)).toContain(r.id);
      expect(await find(u.reader!, 'Archive', false)).toEqual([d[0]!.id]);
      // A redelivered event changes nothing.
      await m().query(`DELETE FROM app.processed_event WHERE tenant_id = $1 AND consumer = 'cts.lifecycle'`, [t.tenantId]);
      await pump.drain(t.tenantId);
      expect((await deliveries(r.id)).length).toBe(2);
      expect((await letterRow(r.id)).reference_no).toBe(row.reference_no);

      // The approvals table is frozen on the sent memo, so recipients see it too.
      const sig = (who: string) =>
        asUser(t, who, () =>
          (memo as unknown as { signatures: (id: string, l: string) => Promise<{ rows: { name: string }[] } | undefined> }).signatures(r.id, 'en'),
        );
      expect((await sig(u.outsider!))?.rows.map((x) => x.name)).toEqual(['manager']);
      expect((await letterRow(r.id)).approvals).toEqual([{ userId: u.manager, decidedAt: expect.any(String) }]);
      // The QR code printed on the sent memo opens a public check of its outline (no body).
      const verifier = new CtsVerifyService(database());
      const sent = await letterRow(r.id);
      expect(sent.verify_code).toMatch(/^[A-Za-z0-9_-]{22}$/);
      expect(sent.sent_at).toEqual(expect.any(Date));
      expect(await verifier.verify(sent.verify_code)).toEqual({
        referenceNo: row.reference_no,
        from: { name: 'Finance', nameAr: 'المالية' },
        documentDate: expect.any(String),
        sentAt: expect.any(String),
        subject: 'Contract renewal',
        approvers: [{ name: 'manager', at: expect.any(String) }],
        state: 'sent',
      });
      await expect(verifier.verify('A'.repeat(22))).rejects.toThrow(/not found/);
      await expect(verifier.verify("x' OR 1=1 --")).rejects.toThrow(/not found/);
      await m().query(`UPDATE app.cts_correspondence SET classification = 'confidential' WHERE tenant_id = $1 AND id = $2`, [t.tenantId, r.id]);
      expect((await verifier.verify(sent.verify_code)).subject).toBeNull();
      // At the foot of the page, under the approvals table: the preparer in small grey type and a small QR code,
      // in a footer of the memo's own copy of the Word file.
      const png = await qrPng('https://portal.example/verify/x');
      const parts = unzipSync(withMemoFooter(blankMemo(), { preparedBy: 'إعداد: Layla · Sales', qr: { png, caption: 'Verify' } }, true));
      expect(Object.keys(parts)).toContain('word/media/cts-verify-qr.png');
      const footer = strFromU8(parts['word/cts-footer.xml']!);
      expect(footer).toMatch(/<w:color w:val="8A94A6"\/>.*إعداد: Layla · Sales.*r:embed="rIdCtsVerifyQr"/);
      expect(strFromU8(parts['word/_rels/cts-footer.xml.rels']!)).toContain('media/cts-verify-qr.png');
      expect(strFromU8(parts['word/document.xml']!)).toMatch(/<w:sectPr><w:footerReference [^>]*r:id="rIdCtsFooter"\/>/);
      // A memo with a footer of its own keeps it, with the line added at its end.
      const again = unzipSync(withMemoFooter(zipSync(parts), { preparedBy: 'Again' }, true));
      expect(strFromU8(again['word/cts-footer.xml']!)).toMatch(/Layla.*Again/);
      expect(strFromU8(again['word/document.xml']!).match(/footerReference/g)).toHaveLength(1);
      expect(strFromU8(unzipSync(blankMemo())['word/document.xml']!)).not.toContain('{{author}}');
      // The CC copy ends when read; the copy for action when its holder marks it done.
      const read = await asUser(t, u.outsider!, () => memo.markRead(r.id));
      expect(read.myDelivery).toMatchObject({ purpose: 'info', readAt: expect.any(String), doneAt: null });
      await expect(asUser(t, u.manager!, () => memo.markDone(r.id))).rejects.toMatchObject({ response: { code: 'cts_not_recipient' } });
      await pump.drain(t.tenantId);
      expect((await letterRow(r.id)).cts_state).toBe('sent');
      expect((await asUser(t, u.reader!, () => memo.markRead(r.id))).myDelivery).toMatchObject({ purpose: 'action', doneAt: null });
      const done = await asUser(t, u.reader!, () => memo.markDone(r.id));
      expect(done.myDelivery).toMatchObject({ doneAt: expect.any(String) });
      expect(done.recipients.find((x) => x.kind === 'designated')).toMatchObject({ readAt: expect.any(String), doneAt: expect.any(String) });
      await pump.drain(t.tenantId);
      expect((await letterRow(r.id)).cts_state).toBe('closed');
    }, 30_000);

    it('gives a copy sent for action the deadline of the memo priority, unless the author set a due date', async () => {
      const sla = new SlaService();
      new SlaConsumer(pump.registry, sla).onModuleInit();
      allowDeadlinesByPriority(CTS_DELIVERY, deliveryTakesPriorityDeadline);
      const all = [['00:00', '24:00']];
      await m().query(
        `INSERT INTO app.business_calendar (tenant_id, code, name, timezone, working_hours, is_default)
         VALUES ($1, 'always', '24x7', 'UTC', $2, true) ON CONFLICT DO NOTHING`,
        [t.tenantId, JSON.stringify({ mon: all, tue: all, wed: all, thu: all, fri: all, sat: all, sun: all })],
      );
      const pol = (
        await m().query<{ id: string }>(`INSERT INTO app.sla_policy (tenant_id, name, target_minutes) VALUES ($1, 'Memo 3h', 180) RETURNING id`, [t.tenantId])
      ).rows[0]!.id;
      const send = async (subject: string, dueAt: string | null) => {
        const r = await write(subject);
        const prio = (await m().query<{ priority: number }>(`SELECT priority FROM app.task WHERE id = $1`, [r.id])).rows[0]!.priority;
        await m().query(
          `INSERT INTO app.priority_deadline (tenant_id, priority, sla_policy_id) VALUES ($1, $2, $3) ON CONFLICT (tenant_id, priority) DO NOTHING`,
          [t.tenantId, prio, pol],
        );
        if (dueAt) await m().query(`UPDATE app.cts_correspondence SET due_at = $2 WHERE id = $1`, [r.id, dueAt]);
        await recipient(r.id, 'designated', 'user_id', u.reader!, 1);
        await recipient(r.id, 'to', 'user_id', u.reader!, 1);
        await recipient(r.id, 'cc', 'user_id', u.outsider!, 1);
        await pump.drain(t.tenantId);
        const a = await asUser(t, u.manager!, () => approvals.forTask(r.id));
        await asUser(t, u.manager!, () => approvals.decide({ taskId: r.id, stepId: a!.steps.find((x) => x.state === 'open')!.id, decision: 'approve' }));
        await pump.drain(t.tenantId);
        await pump.drain(t.tenantId);
        const d = await deliveries(r.id);
        const timer = async (id: string) =>
          (await m().query<{ target_minutes: number }>(`SELECT target_minutes FROM app.task_sla WHERE task_id = $1 AND scope = 'task'`, [id])).rows[0];
        return { action: await timer(d.find((x) => x.purpose === 'action')!.id), info: await timer(d.find((x) => x.purpose === 'info')!.id) };
      };
      expect(await send('Deadline from priority', null)).toEqual({ action: { target_minutes: 180 }, info: undefined });
      expect(await send('Author set a due date', new Date(Date.now() + 86_400_000).toISOString())).toEqual({ action: undefined, info: undefined });
    }, 30_000);

    it('sends an outgoing memo to external parties as OUT/YEAR/N, records each dispatch, and closes when all have it', async () => {
      const memo = new CtsMemoService(new CtsWordService(database(), loadConfig()), approvals, catalog, loadConfig());
      const asAdmin = <T,>(fn: () => Promise<T>) => asUser(t, u.ctsadmin!, fn, { roles: ['cts.admin'] });
      // The correspondence admin keeps the parties; others cannot.
      await expect(asUser(t, t.alice, () => cts.saveParty(null, { name: 'Ministry of Finance' }))).rejects.toMatchObject({
        response: { code: 'cts_admin_required' },
      });
      const mof = await asAdmin(() => cts.saveParty(null, { name: 'Ministry of Finance', nameAr: 'وزارة المالية', kind: 'ministry', shortCode: 'mof', email: '' }));
      expect(mof).toMatchObject({ shortCode: 'MOF', email: null, active: true, letters: 0 });
      await expect(asAdmin(() => cts.saveParty(null, { name: 'Other', shortCode: 'MOF' }))).rejects.toMatchObject({ response: { code: 'party_short_code_taken' } });
      const bank = await asAdmin(() => cts.saveParty(null, { name: 'Gulf Bank', kind: 'bank' }));
      const off = await asAdmin(() => cts.saveParty(null, { name: 'Old supplier', kind: 'company' }));
      await asAdmin(() => cts.saveParty(off.id, { active: false }));
      expect((await asUser(t, t.alice, () => cts.parties())).map((x) => x.name)).not.toContain('Old supplier');

      // A draft becomes external; parties may then be To and CC; back to internal drops them.
      const d = await asUser(t, t.alice, () => tasks.createRequest('memo', { formData: { subject: 'Budget letter' }, companyId: t.companyA, submit: false }));
      await expect(asUser(t, t.alice, () => memo.update(d.id, { to: [{ partyId: mof.id }] }))).rejects.toMatchObject({ response: { code: 'cts_party_internal' } });
      let v = await asUser(t, t.alice, () => memo.update(d.id, { external: true, to: [{ partyId: mof.id }], cc: [{ partyId: bank.id }, { userId: u.outsider! }] }));
      expect(v.direction).toBe('outgoing');
      expect(v.recipients.map((x) => [x.kind, x.name])).toEqual([
        ['to', 'Ministry of Finance'],
        ['cc', 'Gulf Bank'],
        ['cc', 'outsider'],
      ]);
      v = await asUser(t, t.alice, () => memo.update(d.id, { external: false }));
      expect(v.direction).toBe('internal');
      expect(v.recipients.map((x) => x.name)).toEqual(['outsider']);
      await asUser(t, t.alice, () => memo.update(d.id, { external: true, to: [{ partyId: mof.id }], cc: [{ partyId: bank.id }, { userId: u.outsider! }] }));
      await asUser(t, t.alice, () => tasks.submitDraft(d.id, { subject: 'Budget letter' }));
      await pump.drain(t.tenantId);
      // Submitted: the direction is fixed.
      await expect(m().query(`UPDATE app.cts_correspondence SET direction = 'internal' WHERE tenant_id = $1 AND id = $2`, [t.tenantId, d.id])).rejects.toThrow(
        /cts_direction_frozen|direction/,
      );
      const a = await asUser(t, u.manager!, () => approvals.forTask(d.id));
      await asUser(t, u.manager!, () => approvals.decide({ taskId: d.id, stepId: a!.steps[0]!.id, decision: 'approve' }));
      await pump.drain(t.tenantId);
      const row = await letterRow(d.id);
      expect(row.cts_state).toBe('sent');
      expect(row.reference_no).toMatch(/^OUT\/\d{4}\/0001$/);
      // Parties get no task; the internal copy does.
      expect((await deliveries(d.id)).map((x) => x.assigned_to)).toEqual([u.outsider]);
      v = await asUser(t, t.alice, () => memo.view(d.id));
      expect(v.canDispatch).toBe(true);
      await expect(asUser(t, u.outsider!, () => memo.dispatch(d.id, { partyId: mof.id, method: 'email' }))).rejects.toMatchObject({
        response: { code: 'cts_not_dispatcher' },
      });
      v = await asUser(t, t.alice, () => memo.dispatch(d.id, { partyId: mof.id, method: 'email', note: 'Sent to the minister office' }));
      expect(v.recipients[0]!.dispatch).toMatchObject({ method: 'email', note: 'Sent to the minister office', byName: 'alice' });
      // A clerk records the bank's copy; the memo stays sent while the internal copy is unread.
      await asUser(t, u.ctsadmin!, () => memo.dispatch(d.id, { partyId: bank.id, method: 'hand' }), { roles: ['cts.registrar'] });
      expect((await letterRow(d.id)).cts_state).toBe('sent');
      await asUser(t, u.outsider!, () => memo.markRead(d.id));
      await pump.drain(t.tenantId);
      expect((await letterRow(d.id)).cts_state).toBe('closed');
      expect((await asAdmin(() => cts.partyList())).find((x) => x.id === mof.id)?.letters).toBe(1);
    }, 30_000);

    it('registers an incoming letter from a party as IN/YEAR/N and sends it on to its recipients at once', async () => {
      const memo = new CtsMemoService(new CtsWordService(database(), loadConfig()), approvals, catalog, loadConfig());
      const party = (await asUser(t, t.alice, () => cts.parties())).find((x) => x.name === 'Ministry of Finance')!;
      const input = {
        partyId: party.id,
        externalRef: 'MOF/OUT/7781',
        externalDate: '2026-12-01',
        subject: 'Budget ceiling for 2027',
        to: [{ userId: u.reader! }],
        cc: [{ userId: u.outsider! }],
        priority: 2,
      };
      await expect(asUser(t, t.alice, () => memo.registerIncoming(input))).rejects.toMatchObject({ response: { code: 'cts_registrar_required' } });
      const v = await asUser(t, u.ctsadmin!, () => memo.registerIncoming(input), { roles: ['cts.registrar'] });
      expect(v).toMatchObject({ direction: 'incoming', external: { partyId: party.id, ref: 'MOF/OUT/7781', date: '2026-12-01' }, subject: 'Budget ceiling for 2027' });
      await pump.drain(t.tenantId);
      const row = await letterRow(v.id);
      expect(row).toMatchObject({ cts_state: 'sent', direction: 'incoming' });
      expect(row.reference_no).toMatch(/^IN\/\d{4}\/0001$/);
      expect((await deliveries(v.id)).map((x) => [x.assigned_to, x.purpose])).toEqual([
        [u.reader, 'action'],
        [u.outsider, 'info'],
      ]);
      const seen = await asUser(t, u.reader!, () => memo.view(v.id));
      expect(seen).toMatchObject({ referenceNo: row.reference_no, external: { name: 'Ministry of Finance', nameAr: 'وزارة المالية' }, canDispatch: false });
      // The party's own reference finds it in search.
      const d = await deliveries(v.id);
      const found = (q: string) =>
        asUser(t, u.reader!, async () =>
          (await currentTx().query<{ task_id: string }>(`SELECT task_id FROM app.search_task_ids($1, $2, NULL, NULL, 50, false)`, [q, true])).rows.map(
            (x) => x.task_id,
          ),
        );
      expect(await found('MOF/OUT/7781')).toEqual([d[0]!.id]);
      expect(await found('7781')).toEqual([d[0]!.id]);
    }, 30_000);

    it('keeps every action on the record, lets CC follow the memo while it is approved, and marks unread work', async () => {
      const memos = () => new CtsMemoService(new CtsWordService(database(), loadConfig()), approvals, catalog, loadConfig());
      const r = await write('Budget transfer');
      await recipient(r.id, 'cc', 'user_id', u.outsider!, 1);
      await pump.drain(t.tenantId);

      // The approver has it unread until they open it; the Self portal number counts it.
      expect((await asUser(t, u.manager!, () => tasks.counters())).unread).toBeGreaterThan(0);
      expect((await asUser(t, u.manager!, () => approvals.inbox())).find((i) => i.taskId === r.id)?.unread).toBe(true);
      await asUser(t, u.manager!, () => tasks.markSeen(r.id));
      expect((await asUser(t, u.manager!, () => approvals.inbox())).find((i) => i.taskId === r.id)?.unread).toBe(false);

      // CC reads the memo and its record from the moment it is sent, before any approval.
      const seenByCc = await asUser(t, u.outsider!, () => memos().view(r.id));
      expect(seenByCc).toMatchObject({ id: r.id, subject: 'Budget transfer' });
      await asUser(t, u.outsider!, () => tasks.markSeen(r.id));
      // ...and follows it in notifications (watchers).
      const watchers = await m().query<{ w: string }>(`SELECT app.task_watchers($1, $2) AS w`, [t.tenantId, r.id]);
      expect(watchers.rows.map((x) => x.w)).toEqual([u.outsider]);

      // Actions beside a decision are kept: a copy (its people can read the memo), a question, a part completed.
      await asUser(t, u.manager!, () => memos().act(r.id, { kind: 'copy', people: [u.reader!], note: 'For your file' }));
      await asUser(t, u.manager!, () => memos().act(r.id, { kind: 'consult', people: [t.alice], note: 'Which budget line?' }));
      await expect(asUser(t, u.manager!, () => memos().act(r.id, { kind: 'consult', people: [u.reader!] }))).rejects.toMatchObject({
        response: { code: 'cts_question_required' },
      });
      await expect(asUser(t, u.manager!, () => memos().act(r.id, { kind: 'copy', people: [] }))).rejects.toMatchObject({ response: { code: 'cts_people_required' } });
      expect((await asUser(t, u.reader!, () => memos().view(r.id))).id).toBe(r.id);

      // Only the author links other memos or cases.
      const other = await write('Older memo');
      await expect(asUser(t, u.manager!, () => memos().addLink(r.id, { taskId: other.id }))).rejects.toMatchObject({ response: { code: 'cts_link_author_only' } });

      // A return, then a second round: both rounds stay on the record, with the comment.
      let a = await asUser(t, u.manager!, () => approvals.forTask(r.id));
      await asUser(t, u.manager!, () => approvals.decide({ taskId: r.id, stepId: a!.steps[0]!.id, decision: 'return', comment: 'Add the figures' }));
      await pump.drain(t.tenantId);
      await asUser(t, t.alice, () => approvals.resubmit(r.id));
      await pump.drain(t.tenantId);
      a = await asUser(t, u.manager!, () => approvals.forTask(r.id));
      await asUser(t, u.manager!, () => approvals.decide({ taskId: r.id, stepId: a!.steps.find((x) => x.state === 'open')!.id, decision: 'approve' }));
      await pump.drain(t.tenantId);

      const h = await asUser(t, u.outsider!, () => memos().history(r.id));
      expect(h.steps.map((x) => [x.round, x.state])).toEqual([
        [1, 'returned'],
        [2, 'approved'],
      ]);
      expect(h.decisions.map((d) => [d.decision, d.comment])).toEqual([
        ['return', 'Add the figures'],
        ['approve', ''],
      ]);
      expect(h.events.map((e) => [e.kind, e.people, e.note])).toEqual([
        ['copy', [u.reader], 'For your file'],
        ['consult', [t.alice], 'Which budget line?'],
      ]);
      expect(h.opened.map((o) => o.userId).sort()).toEqual([u.manager, u.outsider].sort());
      expect(h.deliveries.length).toBeGreaterThan(0);
      // Someone who has nothing to do with the memo reads none of it.
      await expect(asUser(t, u.stranger!, () => memos().history(r.id))).rejects.toMatchObject({ response: { code: 'not_found' } });
    }, 30_000);

    it('marks a returned memo and closes a rejected one, which keeps the reference it was sent with', async () => {
      const r = await write('Returned then rejected');
      await pump.drain(t.tenantId);
      let a = await asUser(t, u.manager!, () => approvals.forTask(r.id));
      await asUser(t, u.manager!, () => approvals.decide({ taskId: r.id, stepId: a!.steps[0]!.id, decision: 'return', comment: 'Add the figures' }));
      await pump.drain(t.tenantId);
      expect((await letterRow(r.id)).cts_state).toBe('returned');
      await asUser(t, t.alice, () => approvals.resubmit(r.id));
      await pump.drain(t.tenantId);
      expect((await letterRow(r.id)).cts_state).toBe('awaiting_approval');
      a = await asUser(t, u.manager!, () => approvals.forTask(r.id));
      const open = a!.steps.find((s) => s.state === 'open')!;
      await asUser(t, u.manager!, () => approvals.decide({ taskId: r.id, stepId: open.id, decision: 'reject', comment: 'Not needed' }));
      await pump.drain(t.tenantId);
      const closed = await letterRow(r.id);
      expect(closed.cts_state).toBe('closed');
      expect(closed.reference_no).toMatch(/^[A-Z]+\/\d{4}\/\d{4}$/);
    }, 30_000);
  });
});
