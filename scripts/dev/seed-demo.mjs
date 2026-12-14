#!/usr/bin/env node
/**
 * Demo tenant for local development and the browser gate test (never run in
 * production). Creates tenant "demo" signing in through the local test IdP,
 * groups mapped to its groups claim, people matching e2e/support/users.json,
 * and three published bilingual services. Catalog content goes through the
 * real services (maker-checker included), so it is valid by construction.
 *
 *   npm run build && DATABASE_URL_RW=... DATABASE_URL_WORKER=... REDIS_URL=... \
 *   MIGRATOR_URL=postgres://app_migrator:...@localhost/portal_dev node scripts/dev/seed-demo.mjs
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import caseSettingsMod from '../../dist/modules/case-workflow/case-workflow.settings.js';
import approvalMod from '../../dist/platform/approval/approval.service.js';
import catalogMod from '../../dist/platform/catalog/catalog.service.js';
import fieldTypesMod from '../../dist/platform/renderer/field-types.js';
import rendererMod from '../../dist/platform/renderer/renderer.service.js';
import slaMod from '../../dist/platform/sla/sla.service.js';
import configMod from '../../dist/platform/shared/config/config.js';
import dbMod from '../../dist/platform/shared/database/database.service.js';
import studioMod from '../../dist/platform/studio/studio.service.js';
import typeSettingsMod from '../../dist/platform/catalog/type-settings.js';
import notificationAdminMod from '../../dist/platform/notification/notification-admin.service.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
// Everyone in the mock directory except people marked portal: false (they are added in the Studio).
const directory = JSON.parse(readFileSync(path.join(root, 'web/e2e/support/users.json'), 'utf8'));
const people = directory.filter((p) => p.portal !== false);
const IDP_ISSUER = process.env.DEMO_IDP_ISSUER ?? 'https://localhost:8443';
const migrator = new pg.Client({ connectionString: process.env.MIGRATOR_URL });
await migrator.connect();

const existing = await migrator.query(`SELECT id FROM app.tenant WHERE slug = 'demo'`);
if (existing.rowCount) {
  console.log('demo tenant already exists; nothing to do');
  await migrator.end();
  process.exit(0);
}

const one = async (sql, params) => (await migrator.query(sql, params)).rows[0];
await migrator.query('BEGIN');
const tenant = await one(`INSERT INTO app.tenant (slug, name) VALUES ('demo', 'Demo Organisation') RETURNING id`);
const T = tenant.id;
const hq = await one(`INSERT INTO app.company (tenant_id, code, name) VALUES ($1, 'HQ', 'Head Office') RETURNING id`, [T]);
const group = async (name, ext) => (await one(`INSERT INTO app.app_group (tenant_id, name, external_id) VALUES ($1, $2, $3) RETURNING id`, [T, name, ext])).id;
const groups = {
  'entra-staff': await group('All staff', 'entra-staff'),
  'entra-it-approvers': await group('IT approvers', 'entra-it-approvers'),
  'entra-finance': await group('Finance', 'entra-finance'),
  'entra-it-desk': await group('IT service desk', 'entra-it-desk'),
  // Groups the Case Workflow definitions in definitions/case-workflow refer to (by name).
  'entra-hr-bp': await group('HR business partners', 'entra-hr-bp'),
  'entra-exec': await group('Executive committee', 'entra-exec'),
  'entra-hr-ops': await group('HR operations', 'entra-hr-ops'),
  'entra-procurement': await group('Procurement', 'entra-procurement'),
  'entra-logistics': await group('Logistics', 'entra-logistics'),
};
const user = async (ext, email, name, isSystem = false) =>
  (await one(`INSERT INTO app.app_user (tenant_id, external_id, email, display_name, is_system) VALUES ($1, $2, $3, $4, $5) RETURNING id`, [T, ext, email, name, isSystem])).id;
const ids = {};
for (const p of people) {
  ids[p.oid] = await user(p.oid, p.email, p.name);
  await migrator.query(`INSERT INTO app.app_user_company (tenant_id, user_id, company_id) VALUES ($1, $2, $3)`, [T, ids[p.oid], hq.id]);
  for (const g of p.groups) await migrator.query(`INSERT INTO app.app_group_member (tenant_id, group_id, user_id) VALUES ($1, $2, $3)`, [T, groups[g], ids[p.oid]]);
}
const [, omar, sara, , huda] = people.map((p) => ids[p.oid]);
// Org chart from the directory's manager links (the directory sync keeps it current afterwards).
for (const p of people) {
  if (p.manager && ids[p.manager]) await migrator.query(`UPDATE app.app_user SET manager_id = $2, directory_synced_at = now() WHERE tenant_id = $1 AND id = $3`, [T, ids[p.manager], ids[p.oid]]);
}
for (const p of people) {
  const c = p.claims ?? {};
  const profile = Object.fromEntries(Object.entries({ employeeId: c.employeeid, department: c.department, branch: c.office_location, jobTitle: c.jobtitle }).filter(([, v]) => v));
  await migrator.query(`UPDATE app.app_user SET profile = $3 WHERE tenant_id = $1 AND id = $2`, [T, ids[p.oid], JSON.stringify(profile)]);
}
await migrator.query(`INSERT INTO app.app_role_grant (tenant_id, role, user_id) VALUES ($1, 'hr.compensation', $2)`, [T, huda]);
// Omar keeps the external parties and registers incoming mail.
for (const role of ['cts.admin', 'cts.registrar']) {
  await migrator.query(`INSERT INTO app.app_role_grant (tenant_id, role, user_id) VALUES ($1, $2, $3)`, [T, role, omar]);
}
for (const [name, nameAr, kind, code] of [
  ['Ministry of Finance', 'وزارة المالية', 'ministry', 'MOF'],
  ['Ministry of Human Resources', 'وزارة الموارد البشرية', 'ministry', 'MOHRE'],
  ['Emirates NBD', 'بنك الإمارات دبي الوطني', 'bank', 'ENBD'],
  ['Dubai Courts', 'محاكم دبي', 'court', 'DC'],
  ['Gulf Logistics LLC', 'الخليج للخدمات اللوجستية', 'company', 'GLL'],
]) {
  await migrator.query(`INSERT INTO app.cts_party (tenant_id, name, name_ar, kind, short_code) VALUES ($1, $2, $3, $4, $5)`, [T, name, nameAr, kind, code]);
}
// Studio: Omar administers it (granted by operations at set-up); Huda designs and Sara publishes Case Workflow services.
await migrator.query(
  `INSERT INTO app.studio_role_assignment (tenant_id, role, user_id, app_code, valid, reason) VALUES
     ($1, 'admin', $2, NULL, tstzrange(now(), now() + interval '365 days'), 'Demo set-up'),
     ($1, 'designer', $3, 'cw', tstzrange(now(), now() + interval '365 days'), 'Demo set-up'),
     ($1, 'publisher', $4, 'cw', tstzrange(now(), now() + interval '365 days'), 'Demo set-up')`,
  [T, omar, huda, sara],
);
// Arabic names of the directory's departments (the directory has English only; the sync keeps these).
// Each department also has its code and the short code used in correspondence numbers (SHORT/YEAR/COUNTER).
for (const [en, ar, code, shortCode] of [
  ['Sales', 'المبيعات', '110', 'SAL'],
  ['Human resources', 'الموارد البشرية', '120', 'HR'],
  ['Procurement', 'المشتريات', '130', 'PRC'],
  ['Finance', 'المالية', '140', 'FIN'],
  ['Shared services', 'الخدمات المشتركة', '150', 'SS'],
]) {
  await migrator.query(
    `INSERT INTO app.org_unit (tenant_id, name, name_ar, directory_name, code, short_code) VALUES ($1, $2, $3, $2, $4, $5)
     ON CONFLICT (tenant_id, directory_name) DO UPDATE SET name_ar = EXCLUDED.name_ar, code = EXCLUDED.code, short_code = EXCLUDED.short_code`,
    [T, en, ar, code, shortCode],
  );
}
// Two catalog administrators (maker and checker); seed-only accounts that never sign in.
const adminA = await user('seed-catalog-maker', 'catalog.maker@demo.example', 'Catalog maker', true);
const adminB = await user('seed-catalog-checker', 'catalog.checker@demo.example', 'Catalog checker', true);
for (const a of [adminA, adminB]) {
  await migrator.query(`INSERT INTO app.app_user_company (tenant_id, user_id, company_id) VALUES ($1, $2, $3)`, [T, a, hq.id]);
  await migrator.query(`INSERT INTO app.app_role_grant (tenant_id, role, user_id) VALUES ($1, 'platform.catalog_admin', $2)`, [T, a]);
}
await migrator.query(
  `INSERT INTO app.tenant_idp (tenant_id, issuer, audience, jwks_uri, portal_client_id, portal_scope, jit_company_id, directory_url)
   VALUES ($1, $2, 'api://unified-portal', $3, 'portal-local', 'api://unified-portal/access_as_user', $4, $5)`,
  [T, IDP_ISSUER, `${IDP_ISSUER}/keys`, hq.id, `${IDP_ISSUER}/v1.0`],
);
await migrator.query('COMMIT');
await migrator.end();

const db = new dbMod.DatabaseService(configMod.loadConfig());
const renderer = new rendererMod.RendererService(new fieldTypesMod.FieldTypeRegistry());
const approvals = new approvalMod.ApprovalService();
const typeSettings = new typeSettingsMod.TypeSettingsRegistry();
typeSettings.register(caseSettingsMod.caseSettingsValidator);
const catalog = new catalogMod.CatalogService(renderer, approvals, typeSettings);
const studio = new studioMod.StudioService(catalog, approvals, renderer, typeSettings, { APP_ENVIRONMENT: 'dev' });
const as = (userId, fn) => db.transaction('rw', { tenantId: T, userId, companyIds: [hq.id], roles: ['platform.catalog_admin'] }, fn);
const L = (en, ar) => ({ en, ar });

async function flow(code, name, spec) {
  const v = await as(adminA, () => approvals.createDefinitionVersion(code, name, spec));
  await as(adminB, () => approvals.publishDefinitionVersion(v.versionId));
  return v.versionId;
}

async function service({ code, name, nameAr, category, description, fields, approval, sysClassName = 'workflow_case', ...meta }) {
  const f = await as(adminA, () => catalog.createFormVersion({ code: `${code}-form`, name, schema: { fields } }));
  await as(adminB, () => catalog.publishFormVersion(f.versionId));
  const s = await as(adminA, () =>
    catalog.createServiceVersion({ code, sysClassName, name, nameAr, category, description, ...meta, formVersionId: f.versionId, approvalDefinitionVersionId: approval }),
  );
  await as(adminB, () => catalog.publishServiceVersion(s.versionId));
  await as(adminA, () => catalog.setAudience(code, [{ kind: 'everyone' }]));
}

const itFlow = await flow('it-equipment', 'IT equipment approval', {
  stages: [
    { key: 'it_review', name: 'IT review', nameAr: 'مراجعة تقنية المعلومات', approvers: [{ type: 'group', groupId: groups['entra-it-approvers'] }], slaMinutes: 960 },
    { key: 'finance', name: 'Finance approval', nameAr: 'اعتماد المالية', condition: 'estimatedCost > 5000', approvers: [{ type: 'group', groupId: groups['entra-finance'] }], slaMinutes: 960 },
  ],
});
const leaveFlow = await flow('leave', 'Leave approval', {
  stages: [{ key: 'manager', name: 'Line manager', nameAr: 'المدير المباشر', approvers: [{ type: 'manager_of_requester' }], slaMinutes: 480 }],
});
const accessFlow = await flow('system-access', 'System access approval', {
  stages: [
    { key: 'manager', name: 'Line manager', nameAr: 'المدير المباشر', approvers: [{ type: 'manager_of_requester' }] },
    { key: 'it_desk', name: 'IT service desk', nameAr: 'مكتب خدمة تقنية المعلومات', approvers: [{ type: 'group', groupId: groups['entra-it-desk'] }] },
  ],
});

await service({
  code: 'it-equipment',
  name: 'IT equipment request',
  nameAr: 'طلب أجهزة تقنية',
  category: 'IT',
  categoryAr: 'تقنية المعلومات',
  description: 'Laptops, monitors, headsets and other equipment for your work.',
  descriptionAr: 'أجهزة حاسوب محمول وشاشات وسماعات ومعدات أخرى لعملك.',
  keywords: { en: ['laptop', 'computer', 'monitor', 'headset', 'hardware'], ar: ['لابتوب', 'حاسوب', 'كمبيوتر', 'شاشة', 'سماعة', 'جهاز'] },
  approval: itFlow,
  fields: [
    {
      key: 'item', type: 'select', label: L('Equipment', 'الجهاز'), required: true,
      options: [
        { value: 'laptop', label: L('Laptop', 'حاسوب محمول') },
        { value: 'monitor', label: L('Monitor', 'شاشة') },
        { value: 'headset', label: L('Headset', 'سماعة رأس') },
        { value: 'other', label: L('Something else', 'جهاز آخر') },
      ],
    },
    { key: 'otherItem', type: 'text', label: L('Describe the equipment', 'صف الجهاز'), visibleWhen: "item == 'other'", requiredWhen: "item == 'other'", maxLength: 200 },
    { key: 'estimatedCost', type: 'number', label: L('Estimated cost (AED)', 'التكلفة التقديرية (درهم)'), required: true, min: 0, max: 1000000, help: L('Above 5,000 AED, Finance also approves.', 'إذا تجاوزت 5,000 درهم تعتمدها المالية أيضًا.') },
    { key: 'neededBy', type: 'date', label: L('Needed by', 'مطلوب بتاريخ') },
    { key: 'justification', type: 'textarea', label: L('Why do you need it?', 'سبب الطلب'), required: true, maxLength: 2000 },
  ],
});

await service({
  code: 'leave',
  name: 'Leave request',
  nameAr: 'طلب إجازة',
  category: 'HR',
  categoryAr: 'الموارد البشرية',
  description: 'Annual, sick or unpaid leave, approved by your line manager.',
  descriptionAr: 'إجازة سنوية أو مرضية أو بدون راتب، يعتمدها مديرك المباشر.',
  keywords: { en: ['vacation', 'holiday', 'time off', 'sick leave'], ar: ['إجازة', 'اجازة', 'عطلة', 'إجازة مرضية', 'إجازة سنوية'] },
  approval: leaveFlow,
  fields: [
    {
      key: 'leaveType', type: 'select', label: L('Type of leave', 'نوع الإجازة'), required: true,
      options: [
        { value: 'annual', label: L('Annual', 'سنوية') },
        { value: 'sick', label: L('Sick', 'مرضية') },
        { value: 'unpaid', label: L('Unpaid', 'بدون راتب') },
      ],
    },
    { key: 'startDate', type: 'date', label: L('First day', 'اليوم الأول'), required: true },
    { key: 'endDate', type: 'date', label: L('Last day', 'اليوم الأخير'), required: true },
    { key: 'hasCertificate', type: 'boolean', label: L('I have a medical certificate', 'لدي شهادة طبية'), visibleWhen: "leaveType == 'sick'" },
    { key: 'notes', type: 'textarea', label: L('Notes for your manager', 'ملاحظات للمدير'), maxLength: 1000 },
  ],
});

await service({
  code: 'system-access',
  name: 'Access to a system',
  nameAr: 'صلاحية دخول إلى نظام',
  category: 'IT',
  categoryAr: 'تقنية المعلومات',
  description: 'Ask for access to a business system, approved by your manager and the IT service desk.',
  descriptionAr: 'اطلب صلاحية دخول إلى نظام عمل، يعتمدها مديرك ومكتب خدمة تقنية المعلومات.',
  keywords: { en: ['access', 'permission', 'account', 'login', 'system'], ar: ['صلاحية', 'صلاحيات', 'حساب', 'دخول', 'نظام'] },
  approval: accessFlow,
  fields: [
    {
      key: 'system', type: 'select', label: L('System', 'النظام'), required: true,
      options: [
        { value: 'erp', label: L('ERP (finance and procurement)', 'نظام تخطيط الموارد') },
        { value: 'hr', label: L('HR self-service', 'الخدمة الذاتية للموارد البشرية') },
        { value: 'crm', label: L('CRM', 'إدارة علاقات العملاء') },
      ],
    },
    {
      key: 'level', type: 'select', label: L('Access level', 'مستوى الصلاحية'), required: true,
      options: [
        { value: 'read', label: L('Read only', 'قراءة فقط') },
        { value: 'edit', label: L('Read and edit', 'قراءة وتعديل') },
      ],
    },
    { key: 'reason', type: 'textarea', label: L('Reason', 'السبب'), required: true, maxLength: 1000 },
  ],
});

// Correspondence: an internal memo, approved by the author's line manager before it is numbered and sent.
const memoFlow = await flow('memo', 'Memo approval', {
  stages: [
    { key: 'manager', name: 'Line manager', nameAr: 'المدير المباشر', approvers: [{ type: 'manager_of_requester' }], slaMinutes: 480 },
    { key: 'head', name: 'Head of department', nameAr: 'مدير الإدارة', approvers: [{ type: 'department_head' }], slaMinutes: 480 },
  ],
});
await service({
  code: 'internal-memo',
  sysClassName: 'cts_correspondence',
  name: 'Internal memo',
  nameAr: 'مذكرة داخلية',
  category: 'Memos',
  categoryAr: 'المراسلات',
  description: 'Write a memo to another department in Word; your manager and your head of department approve it before it is numbered and sent.',
  descriptionAr: 'اكتب مذكرة لإدارة أخرى في Word، ويعتمدها مديرك ومدير إدارتك قبل ترقيمها وإرسالها.',
  keywords: { en: ['memo', 'letter', 'correspondence'], ar: ['مذكرة', 'مراسلة', 'خطاب'] },
  approval: memoFlow,
  fields: [{ key: 'subject', type: 'text', label: L('Subject', 'الموضوع'), maxLength: 160 }],
});

// Working calendar (UAE week, Monday to Friday) so request and stage SLAs run; Case Workflow requests: 5 working days.
await db.transaction('rw', { tenantId: T, userId: adminA, companyIds: [hq.id], roles: ['platform.sla_admin'] }, async () => {
  const sla = new slaMod.SlaService();
  const day = [['08:00', '16:00']];
  const cal = await sla.createCalendar({ code: 'uae', name: 'UAE working week', timezone: 'Asia/Dubai', isDefault: true, workingHours: { mon: day, tue: day, wed: day, thu: day, fri: day } });
  const def = await sla.createDefinition({ code: 'cw-5d', name: 'Requests: 5 working days', targetMinutes: 5 * 8 * 60, calendarId: cal });
  await sla.addMatrixRule({ sysClassName: 'workflow_case', slaDefinitionId: def });
});

// Case Workflow services from their JSON definitions in Git, through the Studio (maker-checker).
const asStudio = (userId, role, fn) => db.transaction('rw', { tenantId: T, userId, companyIds: [hq.id], roles: [`studio.${role}`] }, fn);
for (const file of ['job-change-request.json', 'fish-quotation.json', 'annual-leave.json', 'supplier-invoice.json']) {
  const pkg = JSON.parse(readFileSync(path.join(root, 'definitions/case-workflow', file), 'utf8'));
  const change = await asStudio(huda, 'designer', () => studio.importPackage('cw', pkg, `Load ${file} from Git`));
  await asStudio(huda, 'designer', () => studio.submit(change.id));
  await asStudio(sara, 'publisher', () => studio.publish(change.id, 'Loaded from Git'));
}

// Every module's default notifications (EN/AR: Case Workflow, Correspondence), edited afterwards in the Studio.
const notifications = new notificationAdminMod.NotificationAdminService();
await asStudio(omar, 'admin', () => notifications.installDefaults());

await db.onApplicationShutdown();
console.log(`demo tenant ready: open the portal with ?tenant=demo (IdP ${IDP_ISSUER})`);
