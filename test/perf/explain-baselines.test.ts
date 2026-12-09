import { mkdirSync, writeFileSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { ApprovalService } from '../../src/platform/approval/approval.service';
import { CatalogService } from '../../src/platform/catalog/catalog.service';
import { FieldTypeRegistry } from '../../src/platform/renderer/field-types';
import { RendererService } from '../../src/platform/renderer/renderer.service';
import { SearchService } from '../../src/platform/search/search.service';
import { BaseTaskService } from '../../src/platform/task/base-task.service';
import { TaskTypeRegistry } from '../../src/platform/task/task-type-registry';
import { caseWorkflowReport } from '../../src/modules/case-workflow/case-workflow.report';
import { notificationHealth } from '../../src/platform/notification/notification-health';
import { directoryHealth } from '../../src/platform/people/directory-health';
import { overdueTasks } from '../../src/platform/sla/sla-overdue';
import { currentTx } from '../../src/platform/shared/database/request-context';
import type { DbContext } from '../../src/platform/shared/database/request-context';
import pg from 'pg';
import { closePools, pool } from '../support/db';
import { adminUrlFor, TEST_DB_NAME } from '../support/env';
import { closeDatabase, database } from '../support/engine';

/**
 * Runs the real service methods and captures EXPLAIN (ANALYZE, BUFFERS) of
 * their main query, under RLS as app_rw. Output: docs/db/explain-baselines.md.
 */
const TENANT = '00000000-0000-7000-8000-000000000001';
const COMPANIES = [11, 12, 13].map((n) => `00000000-0000-7000-8001-${String(n).padStart(12, '0')}`);
const user = (n: number) => `00000000-0000-7000-8002-${String(100000 + n).padStart(12, '0')}`;

const renderer = new RendererService(new FieldTypeRegistry());
const approvals = new ApprovalService();
const catalog = new CatalogService(renderer, approvals);
const tasks = new BaseTaskService(new TaskTypeRegistry(), catalog, renderer, approvals);
const search = new SearchService(catalog);

interface Captured {
  name: string;
  plan: string;
  ms: number;
  /** The same statement as a superuser (RLS bypassed), for the RLS overhead check. */
  msNoRls?: number;
}
const results: Captured[] = [];

/** Runs fn as the user; the first query whose SQL contains marker is EXPLAINed first (and again without RLS). */
async function capture<T>(name: string, ctx: Partial<DbContext>, marker: string, fn: () => Promise<T>, poolName: 'rw' | 'worker' = 'rw'): Promise<T> {
  const full = { tenantId: TENANT, companyIds: COMPANIES, ...ctx };
  return database().transaction(poolName, full, async () => {
    const tx = currentTx();
    const original = tx.query.bind(tx) as (...a: unknown[]) => Promise<unknown>;
    let done = false;
    (tx as unknown as { query: unknown }).query = async (sql: unknown, params?: unknown) => {
      if (!done && typeof sql === 'string' && sql.includes(marker)) {
        done = true;
        const r = (await original(`EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT) ${sql}`, params)) as { rows: { 'QUERY PLAN': string }[] };
        const plan = r.rows.map((x) => x['QUERY PLAN']).join('\n');
        const ms = Number(/Execution Time: ([\d.]+) ms/.exec(plan)?.[1] ?? NaN);
        results.push({ name, plan, ms, msNoRls: await withoutRls(full, sql, params as unknown[] | undefined) });
      }
      return original(sql, params);
    };
    try {
      return await fn();
    } finally {
      (tx as unknown as { query: unknown }).query = original;
    }
  });
}

/** Execution time of the same statement for a superuser (no RLS), with the same request context. */
async function withoutRls(ctx: Partial<DbContext>, sql: string, params?: unknown[]): Promise<number> {
  const c = new pg.Client({ connectionString: adminUrlFor(TEST_DB_NAME) });
  await c.connect();
  try {
    await c.query('BEGIN');
    const arr = (v?: readonly string[]) => `{${(v ?? []).join(',')}}`;
    await c.query(
      `SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true), set_config('app.company_ids', $3, true),
              set_config('app.group_ids', $4, true), set_config('app.roles', $5, true)`,
      [ctx.tenantId, ctx.userId ?? '', arr(ctx.companyIds), arr(ctx.groupIds), arr(ctx.roles)],
    );
    const r = await c.query(`EXPLAIN (ANALYZE, FORMAT TEXT) ${sql}`, params);
    await c.query('ROLLBACK');
    const plan = r.rows.map((x: { 'QUERY PLAN': string }) => x['QUERY PLAN']).join('\n');
    return Number(/Execution Time: ([\d.]+) ms/.exec(plan)?.[1] ?? NaN);
  } finally {
    await c.end();
  }
}

/**
 * Search runs inside app.search_task_ids (dynamic SQL), so its plans are
 * captured with auto_explain (nested statements) in a superuser session that
 * switches to app_rw, sets the same request context and calls the function.
 */
async function captureSearch(name: string, ctx: Partial<DbContext> & { userId: string }, q: string, byNumber: boolean): Promise<number> {
  const c = new pg.Client({ connectionString: adminUrlFor(TEST_DB_NAME) });
  await c.connect();
  const logs: string[] = [];
  c.on('notice', (m) => logs.push(m.message ?? ''));
  try {
    await c.query(`LOAD 'auto_explain'`);
    for (const set of ['auto_explain.log_min_duration = 0', 'auto_explain.log_analyze = on', 'auto_explain.log_buffers = on',
      'auto_explain.log_nested_statements = on', 'auto_explain.log_timing = on', 'client_min_messages = log']) {
      await c.query(`SET ${set}`);
    }
    await c.query('BEGIN');
    await c.query('SET LOCAL ROLE app_rw');
    const arr = (v?: readonly string[]) => `{${(v ?? []).join(',')}}`;
    await c.query(
      `SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true), set_config('app.company_ids', $3, true),
              set_config('app.group_ids', $4, true), set_config('app.roles', $5, true)`,
      [TENANT, ctx.userId, arr(ctx.companyIds ?? COMPANIES), arr(ctx.groupIds), arr(ctx.roles)],
    );
    logs.length = 0;
    const { rows } = await c.query(`SELECT count(*)::int AS n FROM app.search_task_ids($1, $2, NULL, NULL, 21)`, [q, byNumber]);
    await c.query('ROLLBACK');
    // The inner (dynamic) statement's plan; the outer one is the function call.
    const inner = logs.find((l) => l.includes('app.task_search s')) ?? logs[0] ?? '';
    const outer = logs.find((l) => l.includes('search_task_ids(')) ?? '';
    const ms = Number(/duration: ([\d.]+) ms/.exec(outer)?.[1] ?? NaN);
    results.push({ name, plan: inner.replace(/^duration: [\d.]+ ms\s+plan:\s*/, ''), ms });
    return rows[0].n;
  } finally {
    await c.end();
  }
}

describe('EXPLAIN baselines (1M-task tenant)', () => {
  afterAll(async () => {
    const { rows } = await pool('app_migrator').query(
      `SELECT (SELECT count(*) FROM app.task) AS tasks, (SELECT count(*) FROM app.task WHERE tenant_id = $1) AS tenant_tasks,
              (SELECT count(*) FROM app.approval_step_approver WHERE pending) AS pending, version() AS pg`,
      [TENANT],
    );
    const v = rows[0];
    const md = [
      '# EXPLAIN baselines',
      '',
      `Generated by \`test/perf/explain-baselines.test.ts\` on data from \`scripts/perf/seed.sql\`: ${v.tasks} tasks in total, ${v.tenant_tasks} in the measured tenant, ${v.pending} pending approval rows. ${String(v.pg).split(',')[0]}, default settings, warm cache, as \`app_rw\` under RLS.`,
      '',
      'The last column runs the same statement as a superuser, so row-level security is skipped: the difference is what RLS costs.',
      '',
      '| Query | Execution time | Without RLS |',
      '| --- | --- | --- |',
      ...results.map((r) => `| ${r.name} | ${r.ms.toFixed(2)} ms | ${r.msNoRls === undefined ? '' : `${r.msNoRls.toFixed(2)} ms`} |`),
      '',
      ...results.flatMap((r) => [`## ${r.name}`, '', '```', r.plan, '```', '']),
    ].join('\n');
    mkdirSync('docs/db', { recursive: true });
    writeFileSync('docs/db/explain-baselines.md', md);
    await closeDatabase();
    await closePools();
  });

  it('Inbox: heaviest approver, first page and a deep page', async () => {
    const { rows } = await pool('app_migrator').query(
      `SELECT user_id FROM app.approval_step_approver WHERE tenant_id = $1 AND pending GROUP BY user_id ORDER BY count(*) DESC LIMIT 1`,
      [TENANT],
    );
    const approver = rows[0].user_id as string;
    const first = await capture('Inbox, first page (50)', { userId: approver }, 'FROM app.approval_step_approver a', () => approvals.inbox(50));
    expect(first).toHaveLength(50);
    const last = first[first.length - 1]!;
    await capture('Inbox, next page (keyset)', { userId: approver }, 'FROM app.approval_step_approver a', () =>
      approvals.inbox(50, { openedAt: last.openedAt, stepId: last.stepId }),
    );
  });

  it('My requests: open, completed, deep page', async () => {
    const u = user(42);
    const open = await capture('My requests, open (50)', { userId: u }, 'FROM app.task t', () => tasks.myRequests('open', 50));
    expect(open.items.length).toBeGreaterThan(0);
    const done = await capture('My requests, completed (50)', { userId: u }, 'FROM app.task t', () => tasks.myRequests('completed', 50));
    await capture('My requests, completed, page 2 (keyset)', { userId: u }, 'FROM app.task t', () => tasks.myRequests('completed', 50, done.nextCursor!));
  });

  it('Global search: full text, Arabic, number prefix, for a requester, a group agent and an agent with read_all', async () => {
    const requester = { userId: user(42) };
    await captureSearch('Search "printer access", requester', requester, 'printer access', false);
    await captureSearch('Search "printer" (broad), requester', requester, 'printer', false);
    await captureSearch('Search "طابعة", requester', requester, 'طابعة', false);
    await captureSearch('Search number prefix "TST0050", requester', requester, 'TST0050', true);
    const agent = { userId: user(7), roles: ['task.read_all'] };
    expect(await captureSearch('Search "printer" (broad), agent (task.read_all)', agent, 'printer', false)).toBe(21);
    await captureSearch('Search "printer access", agent (task.read_all)', agent, 'printer access', false);
    expect(await captureSearch('Search exact number, agent (task.read_all)', agent, 'TST00500001', true)).toBe(1);
    await captureSearch('Search number prefix "TST0050", agent (task.read_all)', agent, 'TST0050', true);
    // End to end through the service (both phases), as the API runs it.
    const r = await capture('Search service, page of tasks for the agent', agent, 'FROM app.task t', () => search.search('printer', 'en'));
    expect(r.tasks.items).toHaveLength(20);
  });

  it('Phase 5: dashboard, module report, activity log, department head', async () => {
    const admin = user(1);
    await pool('app_migrator').query(
      `INSERT INTO app.studio_role_assignment (tenant_id, role, user_id, valid, reason)
       SELECT $1, 'admin', $2, tstzrange(now(), now() + interval '1 day'), 'perf' WHERE NOT EXISTS
         (SELECT 1 FROM app.studio_role_assignment WHERE tenant_id = $1 AND user_id = $2 AND role = 'admin')`,
      [TENANT, admin],
    );
    const o = await capture('Dashboard: overdue requests (worker)', {}, 'FROM app.task_sla s', () => overdueTasks(currentTx(), TENANT, 10), 'worker');
    expect(o.count).toBeGreaterThan(1000);
    await capture('Dashboard: delivery health (worker)', {}, 'FROM app.notification_message', () => notificationHealth(currentTx(), TENANT, 7), 'worker');
    await capture('Dashboard: directory sync (worker)', {}, 'FROM app.directory_sync_run', () => directoryHealth(currentTx(), TENANT), 'worker');
    await capture('Dashboard: open requests and people (worker)', {}, 'AS open', () =>
      currentTx().query(
        `SELECT (SELECT count(*) FROM app.task WHERE tenant_id = $1 AND parent_id IS NULL AND state <> 'draft' AND closed_at IS NULL AND deleted_at IS NULL) AS open,
                (SELECT count(*) FROM app.task WHERE tenant_id = $1 AND parent_id IS NULL AND deleted_at IS NULL AND state <> 'draft' AND created_at > now() - interval '7 days') AS opened_7d,
                (SELECT count(*) FROM app.task WHERE tenant_id = $1 AND parent_id IS NULL AND deleted_at IS NULL AND closed_at > now() - interval '7 days') AS closed_7d`,
        [TENANT],
      ), 'worker');
    for (const days of [30, 365]) {
      const r = await capture(`Case Workflow report, ${days} days (worker)`, {}, 'WITH r AS', () => caseWorkflowReport.run(currentTx(), TENANT, new Date(Date.now() - days * 86_400_000)), 'worker');
      expect(r.rows.length).toBe(12);
    }
    const heavy = user(42);
    await capture('Activity log of a requester (first 50)', { userId: admin, roles: ['studio.admin'] }, 'app.user_activity', () =>
      currentTx().query(`SELECT * FROM app.user_activity($1, now(), 50)`, [heavy]),
    );
    await capture('Department head of a requester', { userId: heavy }, 'department_head_of', () =>
      currentTx().query(`SELECT app.department_head_of($1, $2) AS head`, [TENANT, heavy]),
    );
  });

  it('every baseline query finishes within the budget', () => {
    // Budget from the brief's index plan: interactive lists under 100 ms on this volume.
    // Admin aggregates are looser: the dashboard under 200 ms, a module report (a year of requests) under 2 s.
    const budget = (name: string) => (name.startsWith('Case Workflow report') ? 2000 : name.startsWith('Dashboard') ? 200 : 100);
    const slow = results.filter((r) => !(r.ms < budget(r.name))).map((r) => `${r.name}: ${r.ms} ms (budget ${budget(r.name)} ms)`);
    expect(slow).toEqual([]);
  });
});
