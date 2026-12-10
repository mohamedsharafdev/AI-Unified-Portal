import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AiService } from '../../src/platform/ai/ai.service';
import { AskService } from '../../src/platform/search/ask.service';
import { closePools, createTenant, insertTask, pool, type TenantFixture } from '../support/db';
import { asUser, closeDatabase } from '../support/engine';

/**
 * AI search: the model only proposes filters; requests come from the database under
 * the user's own visibility. The AI service is replaced by a stub that returns
 * fixed filters, so this needs no key and no network.
 */
describe('Ask AI search', () => {
  let t: TenantFixture;
  const admin = { roles: ['studio.admin'] };

  beforeAll(async () => {
    t = await createTenant('aiask');
    const c = await pool('app_migrator').connect();
    try {
      await c.query('BEGIN');
      await insertTask(c, t.tenantId, { companyId: t.companyA, openedBy: t.alice, shortDescription: 'Annual leave in March' });
      const closed = await insertTask(c, t.tenantId, { companyId: t.companyA, openedBy: t.alice, shortDescription: 'Annual leave in January' });
      await c.query(`UPDATE app.task SET state = 'closed', closed_at = now() WHERE id = $1`, [closed.id]);
      await insertTask(c, t.tenantId, { companyId: t.companyA, openedBy: t.bob, shortDescription: 'Annual leave for Bob' });
      // Bob is a tenant-wide Studio admin (Alice is not).
      await c.query(
        `INSERT INTO app.studio_role_assignment (tenant_id, role, user_id, valid, reason) VALUES ($1, 'admin', $2, tstzrange(now(), now() + interval '30 days'), 'test')`,
        [t.tenantId, t.bob],
      );
      await c.query('COMMIT');
    } finally {
      c.release();
    }
  });
  afterAll(async () => {
    await closeDatabase();
    await closePools();
  });

  const stub = (filters: object) => {
    const ai = new AiService();
    ai.json = (async () => filters) as AiService['json'];
    return new AskService(ai);
  };

  it('applies the filters the AI proposed, only over what the user may see', async () => {
    const r = await asUser(t, t.alice, () => stub({ words: 'leave', state: 'open', requester: null, from: null, to: null }).ask('my open leave requests'));
    expect(r.tasks.map((x) => x.shortDescription)).toEqual(['Annual leave in March']);
    const closed = await asUser(t, t.alice, () => stub({ words: 'leave', state: 'closed', requester: null, from: null, to: null }).ask('finished leave'));
    expect(closed.tasks.map((x) => x.shortDescription)).toEqual(['Annual leave in January']);
    // Bob's request is not Alice's to see, even if the AI asks for it by name.
    const { rows } = await pool('app_migrator').query<{ display_name: string }>(`SELECT display_name FROM app.app_user WHERE id = $1`, [t.bob]);
    const bobs = await asUser(t, t.alice, () => stub({ words: null, state: null, requester: rows[0]!.display_name, from: null, to: null }).ask('requests by bob'));
    expect(bobs.tasks).toEqual([]);
  });

  it('is off until an admin chooses a provider that has a key on the server', async () => {
    const ai = new AiService();
    const s = await asUser(t, t.alice, () => ai.status());
    expect(s).toMatchObject({ provider: 'off', ready: false });
    await expect(asUser(t, t.alice, () => new AskService(ai).ask('anything at all'))).rejects.toMatchObject({ response: { code: 'ai_off' } });
    await expect(asUser(t, t.alice, () => ai.setProvider({ provider: 'off', version: 0 }))).rejects.toMatchObject({ response: { code: 'settings_admin_required' } });
    const key = process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    try {
      await expect(asUser(t, t.bob, () => ai.setProvider({ provider: 'anthropic', version: 0 }), admin)).rejects.toMatchObject({ response: { code: 'ai_key_missing' } });
      process.env.ANTHROPIC_API_KEY = 'test-key-not-used';
      const on = await asUser(t, t.bob, () => ai.setProvider({ provider: 'anthropic', version: 0 }), admin);
      expect(on).toMatchObject({ provider: 'anthropic', ready: true, version: 1 });
      await expect(asUser(t, t.bob, () => ai.setProvider({ provider: 'off', version: 0 }), admin)).rejects.toMatchObject({ response: { code: 'stale_version' } });
    } finally {
      if (key) process.env.ANTHROPIC_API_KEY = key;
      else delete process.env.ANTHROPIC_API_KEY;
    }
  });
});
