import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePools, createTenant, inTx, insertTask, pool, type Ctx, type TenantFixture } from '../support/db';
import { closeDatabase } from '../support/engine';

/**
 * 0516 search: part of a number anywhere, the requester's name, close matches on the
 * title, form answers as text. Each mode keeps the visibility rules (a requester sees
 * only their own requests; task.read_all sees the company's).
 */
describe('search: numbers, names, close matches', () => {
  let t: TenantFixture;
  let mine: string;
  let carols: string;

  async function task(openedBy: string, shortDescription: string) {
    const c = await pool('app_migrator').connect();
    try {
      await c.query('BEGIN');
      const r = await insertTask(c, t.tenantId, { companyId: t.companyA, openedBy, shortDescription });
      await c.query('COMMIT');
      return r;
    } finally {
      c.release();
    }
  }

  beforeAll(async () => {
    t = await createTenant('srchplus');
    mine = (await task(t.alice, 'Quarterly marketing budget')).id;
    carols = (await task(t.carol, 'Quarterly marketing budget for Carol')).id;
  });
  afterAll(async () => {
    await closeDatabase();
    await closePools();
  });

  const search = (ctx: Ctx, q: string, byNumber: boolean, fuzzy: boolean) =>
    inTx(pool('app_rw'), ctx, async (c) =>
      (await c.query<{ task_id: string }>(`SELECT task_id FROM app.search_task_ids($1, $2, NULL, NULL, 50, $3)`, [q, byNumber, fuzzy])).rows.map((r) => r.task_id).sort(),
    );
  const alice = () => ({ tenantId: t.tenantId, userId: t.alice, companyIds: [t.companyA] });
  const agent = () => ({ tenantId: t.tenantId, userId: t.bob, companyIds: [t.companyA], roles: ['task.read_all'] });

  it('finds a request by any part of its number, within what the user may see', async () => {
    const { rows } = await pool('app_migrator').query<{ number: string }>(`SELECT number FROM app.task WHERE id = $1`, [mine]);
    const n = rows[0]!.number;
    const part = n.slice(-4).padStart(4, '0');
    expect(await search(alice(), part, true, false)).toContain(mine);
    expect(await search(alice(), part, true, false)).not.toContain(carols);
    expect(await search(agent(), n.toLowerCase(), true, false)).toContain(mine);
    // Fewer than 3 digits is too broad: nothing.
    expect(await search(alice(), 'Q1', true, false)).toEqual([]);
  });

  it("finds requests by the requester's name", async () => {
    const { rows } = await pool('app_migrator').query<{ display_name: string }>(`SELECT display_name FROM app.app_user WHERE id = $1`, [t.carol]);
    const first = rows[0]!.display_name.split(' ')[0]!;
    expect(await search(agent(), first, false, false)).toContain(carols);
  });

  it('finds close matches when a word is misspelt, never beyond visibility', async () => {
    expect(await search(alice(), 'quartely markting', false, false)).toEqual([]);
    expect(await search(alice(), 'quartely markting', false, true)).toEqual([mine]);
    expect((await search(agent(), 'quartely markting', false, true)).sort()).toEqual([mine, carols].sort());
  });

  it('turns form answers into searchable text, leaving out file ids and yes/no', async () => {
    const { rows } = await pool('app_migrator').query<{ s: string }>(`SELECT app.form_answers_text($1::jsonb) AS s`, [
      JSON.stringify({ supplier: 'Red Sea Fishing', po: 'PO-77012', files: '0198f1a2-3b4c-7d5e-8f60-123456789abc', urgent: 'true', qty: 100 }),
    ]);
    expect(rows[0]!.s).toContain('Red Sea Fishing');
    expect(rows[0]!.s).toContain('PO-77012');
    expect(rows[0]!.s).toContain('100');
    expect(rows[0]!.s).not.toContain('0198f1a2');
    expect(rows[0]!.s).not.toContain('true');
  });
});
