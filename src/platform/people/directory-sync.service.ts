import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { APP_CONFIG, type AppConfig } from '../shared/config/config';
import { DatabaseService } from '../shared/database/database.service';
import { invalid, notFound } from '../shared/errors/domain-error';
import { type DirectoryPerson, type DirectoryPhoto, type DirectorySnapshot, GraphDirectoryClient } from './directory-client';

export type SyncTrigger = 'schedule' | 'manual' | 'person_added';

export interface SyncCounts {
  usersCreated: number;
  usersUpdated: number;
  usersDisabled: number;
  usersEnabled: number;
  units: number;
  groups: number;
  memberships: number;
}

interface Source {
  tenant_id: string;
  issuer: string;
  directory_url: string;
  company_id: string | null;
}

/** Stands in for Graph in tests: returns the snapshot for a tenant. */
export type DirectoryReader = (source: { issuer: string; directoryUrl: string }) => Promise<DirectorySnapshot>;
/** Stands in for Graph photos in tests. */
export type PhotoReader = (source: { issuer: string; directoryUrl: string }, externalIds: string[]) => Promise<Map<string, DirectoryPhoto>>;

/** Photos are asked for again after a week; at most this many per sync run. */
const PHOTO_REFRESH = '7 days';
const PHOTO_BATCH = 300;

const DISABLED_IN_DIRECTORY = 'Disabled in the directory';
const REMOVED_FROM_DIRECTORY = 'Removed from the directory';
const SNAPSHOT_TTL_MS = 60_000;

/**
 * Brings people, departments, managers and groups from the tenant's directory (Entra ID / AD)
 * into the portal. Runs as app_worker: on a schedule, after "Sync now" in the Studio, and for
 * one person when a people admin adds them. Values corrected by hand (source = manual) win.
 * Only people already in the portal (or being added) are written; departments come from everyone.
 */
@Injectable()
export class DirectorySyncService implements OnApplicationShutdown {
  private readonly logger = new Logger(DirectorySyncService.name);
  private reader?: DirectoryReader;
  private photoReader?: PhotoReader;
  private readonly cache = new Map<string, { at: number; snapshot: DirectorySnapshot }>();
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;

  constructor(
    private readonly db: DatabaseService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {
    if (config.DIRECTORY_CLIENT_ID && config.DIRECTORY_CLIENT_SECRET) {
      const client = new GraphDirectoryClient(config.DIRECTORY_CLIENT_ID, config.DIRECTORY_CLIENT_SECRET);
      this.reader = (s) => client.snapshot(s);
      this.photoReader = (s, ids) => client.photos(s, ids);
    }
  }

  /** Tests replace Graph with a fixed snapshot (and, optionally, fixed photos). */
  useReader(reader: DirectoryReader, photos?: PhotoReader): void {
    this.reader = reader;
    this.photoReader = photos;
    this.cache.clear();
  }

  configured(): boolean {
    return this.reader !== undefined;
  }

  /** Scheduled sync of every tenant with a directory (worker process). */
  start(): void {
    const minutes = this.config.DIRECTORY_SYNC_INTERVAL_MINUTES;
    if (this.timer || minutes === 0 || !this.reader) return;
    const tick = () => {
      if (this.running) return;
      this.running = this.syncAll()
        .catch((e: Error) => this.logger.error(`directory sync failed: ${e.message}`))
        .finally(() => (this.running = undefined));
    };
    // Once shortly after start (a new deployment gets its departments), then on the interval.
    this.timer = setTimeout(() => {
      tick();
      this.timer = setInterval(tick, minutes * 60_000);
    }, 5_000);
  }

  async syncAll(): Promise<void> {
    const { rows } = await this.db.query<Source>('worker', 'SELECT * FROM app.directory_sources(NULL)');
    for (const s of rows) {
      await this.sync(s.tenant_id, 'schedule', null).catch(() => undefined);
    }
  }

  /** People in the directory who are not in the portal yet (for "Add person"), matching q. */
  async candidates(tenantId: string, q: string): Promise<DirectoryPerson[]> {
    const source = await this.source(tenantId);
    const snapshot = await this.snapshot(source, true);
    const known = await this.db.transaction('worker', { tenantId }, (tx) =>
      tx.query<{ external_id: string }>('SELECT external_id FROM app.app_user WHERE tenant_id = $1', [tenantId]),
    );
    const inPortal = new Set(known.rows.map((r) => r.external_id));
    const text = q.trim().toLowerCase();
    return snapshot.people
      .filter((p) => !inPortal.has(p.externalId) && p.enabled)
      .filter((p) => !text || `${p.displayName} ${p.email} ${p.department ?? ''}`.toLowerCase().includes(text))
      .sort((a, b) => a.displayName.localeCompare(b.displayName))
      .slice(0, 20);
  }

  /** What the directory says about one person (department name, manager's directory id); null if unknown. */
  async valuesFor(tenantId: string, externalId: string): Promise<{ department: string | null; managerExternalId: string | null } | null> {
    if (!this.reader) return null;
    const source = await this.source(tenantId);
    const p = (await this.snapshot(source, false)).people.find((x) => x.externalId === externalId);
    return p ? { department: p.department, managerExternalId: p.managerExternalId } : null;
  }

  /**
   * Runs one sync and records it in directory_sync_run. addExternalId: also bring this person
   * into the portal (person_added). Returns the run id and counts; a failure is recorded and rethrown.
   */
  async sync(tenantId: string, trigger: SyncTrigger, startedBy: string | null, addExternalId?: string): Promise<{ runId: string; counts: SyncCounts; userId?: string }> {
    const source = await this.source(tenantId);
    const run = await this.db.transaction('worker', { tenantId, userId: startedBy ?? undefined }, (tx) =>
      tx.query<{ id: string }>(`INSERT INTO app.directory_sync_run (tenant_id, trigger, started_by) VALUES ($1, $2, $3) RETURNING id`, [
        tenantId,
        trigger,
        startedBy,
      ]),
    );
    const runId = run.rows[0]!.id;
    try {
      const snapshot = await this.snapshot(source, trigger === 'person_added');
      if (addExternalId && !snapshot.people.some((p) => p.externalId === addExternalId)) throw notFound('Person in the directory');
      const result = await this.db.transaction('worker', { tenantId, userId: startedBy ?? undefined }, (tx) =>
        this.apply(tx, tenantId, source.company_id, snapshot, addExternalId),
      );
      await this.finish(tenantId, runId, 'succeeded', result.counts, null);
      // Photos are a nicety: a failure there never fails the sync.
      await this.syncPhotos(tenantId, source).catch((e: Error) => this.logger.warn(`directory photos failed: ${e.message}`));
      return { runId, ...result };
    } catch (e) {
      await this.finish(tenantId, runId, 'failed', null, (e as Error).message.slice(0, 2000)).catch(() => undefined);
      throw e;
    }
  }

  /** Fetches photos for active people who have none yet, or whose photo is a week old. */
  async syncPhotos(tenantId: string, s: { issuer: string; directory_url: string }): Promise<number> {
    if (!this.photoReader) return 0;
    const due = await this.db.transaction('worker', { tenantId }, (tx) =>
      tx.query<{ id: string; external_id: string }>(
        `SELECT u.id, u.external_id FROM app.app_user u
           LEFT JOIN app.user_photo p ON p.tenant_id = u.tenant_id AND p.user_id = u.id
          WHERE u.tenant_id = $1 AND u.active AND NOT u.is_system
            AND (p.user_id IS NULL OR p.fetched_at < now() - $2::interval)
          ORDER BY p.fetched_at NULLS FIRST
          LIMIT $3`,
        [tenantId, PHOTO_REFRESH, PHOTO_BATCH],
      ),
    );
    if (!due.rows.length) return 0;
    const photos = await this.photoReader({ issuer: s.issuer, directoryUrl: s.directory_url }, due.rows.map((r) => r.external_id));
    const rows = due.rows.filter((r) => photos.has(r.external_id));
    if (!rows.length) return 0;
    await this.db.transaction('worker', { tenantId }, async (tx) => {
      for (const r of rows) {
        const p = photos.get(r.external_id) ?? null;
        await tx.query(
          `INSERT INTO app.user_photo (tenant_id, user_id, content_type, bytes, fetched_at) VALUES ($1, $2, $3, $4, now())
           ON CONFLICT (tenant_id, user_id) DO UPDATE SET content_type = EXCLUDED.content_type, bytes = EXCLUDED.bytes, fetched_at = now()`,
          [tenantId, r.id, p?.contentType ?? null, p?.bytes ?? null],
        );
      }
    });
    return rows.length;
  }

  private async finish(tenantId: string, runId: string, status: 'succeeded' | 'failed', counts: SyncCounts | null, error: string | null) {
    await this.db.transaction('worker', { tenantId }, (tx) =>
      tx.query(
        `UPDATE app.directory_sync_run SET status = $3, finished_at = now(), counts = coalesce($4::jsonb, counts), error = $5
          WHERE tenant_id = $1 AND id = $2`,
        [tenantId, runId, status, counts ? JSON.stringify(counts) : null, error],
      ),
    );
  }

  private async source(tenantId: string): Promise<Source> {
    if (!this.reader) throw invalid('directory_not_configured', 'Directory sync is not set up for this deployment');
    const { rows } = await this.db.query<Source>('worker', 'SELECT * FROM app.directory_sources($1)', [tenantId]);
    if (!rows[0]) throw invalid('directory_not_configured', 'This organisation has no directory connected');
    return rows[0];
  }

  private async snapshot(s: Source, fresh: boolean): Promise<DirectorySnapshot> {
    const hit = this.cache.get(s.tenant_id);
    if (!fresh && hit && Date.now() - hit.at < SNAPSHOT_TTL_MS) return hit.snapshot;
    const snapshot = await this.reader!({ issuer: s.issuer, directoryUrl: s.directory_url });
    this.cache.set(s.tenant_id, { at: Date.now(), snapshot });
    return snapshot;
  }

  private async apply(tx: PoolClient, tenantId: string, companyId: string | null, snap: DirectorySnapshot, addExternalId?: string) {
    // One sync per tenant at a time (several workers, or "Sync now" during a scheduled run).
    await tx.query(`SELECT pg_advisory_xact_lock(hashtext('directory_sync:' || $1))`, [tenantId]);
    const counts: SyncCounts = { usersCreated: 0, usersUpdated: 0, usersDisabled: 0, usersEnabled: 0, units: 0, groups: 0, memberships: 0 };
    const byExt = new Map(snap.people.map((p) => [p.externalId, p]));

    // 1. Departments: one unit per directory department name.
    const units = await tx.query<{ id: string; name: string; directory_name: string | null }>(
      `SELECT id, name, directory_name FROM app.org_unit WHERE tenant_id = $1`,
      [tenantId],
    );
    const unitByDir = new Map(units.rows.filter((u) => u.directory_name).map((u) => [u.directory_name!, u.id]));
    const unitByName = new Map(units.rows.map((u) => [u.name.toLowerCase(), u]));
    const departments = [...new Set(snap.people.filter((p) => p.department).map((p) => p.department!))].sort();
    for (const d of departments) {
      if (unitByDir.has(d)) continue;
      const same = unitByName.get(d.toLowerCase());
      if (same && !same.directory_name) {
        // A unit made in the portal with the same name: link it rather than duplicate it.
        await tx.query(`UPDATE app.org_unit SET directory_name = $3 WHERE tenant_id = $1 AND id = $2`, [tenantId, same.id, d]);
        unitByDir.set(d, same.id);
        continue;
      }
      const name = same ? `${d} (directory)` : d;
      const r = await tx.query<{ id: string }>(`INSERT INTO app.org_unit (tenant_id, name, directory_name) VALUES ($1, $2, $3) RETURNING id`, [
        tenantId,
        name,
        d,
      ]);
      unitByDir.set(d, r.rows[0]!.id);
    }
    counts.units = departments.length;

    // 2. People already in the portal, plus the one being added.
    const existing = await tx.query<{
      id: string;
      external_id: string;
      active: boolean;
      is_system: boolean;
      disabled_reason: string;
      directory_synced_at: string | null;
    }>(`SELECT id, external_id, active, is_system, disabled_reason, directory_synced_at FROM app.app_user WHERE tenant_id = $1`, [tenantId]);
    const portal = new Map(existing.rows.filter((u) => !u.is_system).map((u) => [u.external_id, u]));
    const idByExt = new Map(existing.rows.map((u) => [u.external_id, u.id]));
    let addedId: string | undefined;
    if (addExternalId && !portal.has(addExternalId)) {
      const p = byExt.get(addExternalId)!;
      const r = await tx.query<{ id: string }>(
        `INSERT INTO app.app_user (tenant_id, external_id, email, display_name, profile, org_unit_id, directory_synced_at)
         VALUES ($1, $2, $3, $4, $5, $6, now()) RETURNING id`,
        [tenantId, p.externalId, p.email, p.displayName, JSON.stringify(profileOf(p)), p.department ? unitByDir.get(p.department) : null],
      );
      addedId = r.rows[0]!.id;
      idByExt.set(p.externalId, addedId);
      if (companyId) {
        await tx.query(`INSERT INTO app.app_user_company (tenant_id, user_id, company_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [
          tenantId,
          addedId,
          companyId,
        ]);
      }
      counts.usersCreated++;
    } else if (addExternalId) {
      addedId = portal.get(addExternalId)!.id;
    }

    for (const [ext, u] of portal) {
      const p = byExt.get(ext);
      if (!p) {
        // Gone from the directory: only people the sync has seen before are switched off.
        if (u.active && u.directory_synced_at) {
          await tx.query(
            `UPDATE app.app_user SET active = false, disabled_at = now(), disabled_by = NULL, disabled_reason = $3 WHERE tenant_id = $1 AND id = $2`,
            [tenantId, u.id, REMOVED_FROM_DIRECTORY],
          );
          counts.usersDisabled++;
        }
        continue;
      }
      const unit = p.department ? (unitByDir.get(p.department) ?? null) : null;
      const r = await tx.query(
        `UPDATE app.app_user SET
            email = $3, display_name = $4,
            profile = CASE WHEN org_unit_source = 'manual' THEN profile || ($5::jsonb - 'department') ELSE (profile - 'department') || $5::jsonb END,
            org_unit_id = CASE WHEN org_unit_source = 'manual' THEN org_unit_id ELSE $6::uuid END,
            directory_synced_at = coalesce(directory_synced_at, now())
          WHERE tenant_id = $1 AND id = $2
            AND (email, display_name, org_unit_id, profile) IS DISTINCT FROM
                ($3, $4, CASE WHEN org_unit_source = 'manual' THEN org_unit_id ELSE $6::uuid END,
                 CASE WHEN org_unit_source = 'manual' THEN profile || ($5::jsonb - 'department') ELSE (profile - 'department') || $5::jsonb END)`,
        [tenantId, u.id, p.email, p.displayName, JSON.stringify(profileOf(p)), unit],
      );
      // First time the directory confirmed this person (later runs are in directory_sync_run; no audit noise).
      await tx.query(`UPDATE app.app_user SET directory_synced_at = now() WHERE tenant_id = $1 AND id = $2 AND directory_synced_at IS NULL`, [tenantId, u.id]);
      if (r.rowCount) counts.usersUpdated++;
      if (!p.enabled && u.active) {
        await tx.query(
          `UPDATE app.app_user SET active = false, disabled_at = now(), disabled_by = NULL, disabled_reason = $3 WHERE tenant_id = $1 AND id = $2`,
          [tenantId, u.id, DISABLED_IN_DIRECTORY],
        );
        counts.usersDisabled++;
      } else if (p.enabled && !u.active && (u.disabled_reason === DISABLED_IN_DIRECTORY || u.disabled_reason === REMOVED_FROM_DIRECTORY)) {
        // Switched off by the directory and back on there; people disabled by an admin stay off.
        await tx.query(
          `UPDATE app.app_user SET active = true, disabled_at = NULL, disabled_by = NULL, disabled_reason = '' WHERE tenant_id = $1 AND id = $2`,
          [tenantId, u.id],
        );
        counts.usersEnabled++;
      }
    }

    // 3. Managers (after everyone exists), unless corrected by hand.
    const targets = [...portal.keys(), ...(addExternalId ? [addExternalId] : [])];
    for (const ext of new Set(targets)) {
      const p = byExt.get(ext);
      const id = idByExt.get(ext);
      if (!p || !id) continue;
      const managerId = p.managerExternalId ? (idByExt.get(p.managerExternalId) ?? null) : null;
      if (managerId === id) continue;
      await tx.query(
        `UPDATE app.app_user SET manager_id = $3 WHERE tenant_id = $1 AND id = $2 AND manager_source = 'directory' AND manager_id IS DISTINCT FROM $3`,
        [tenantId, id, managerId],
      );
    }

    // 4. Heads and the tree: the head of a department is the member whose manager is outside it
    //    (most direct reports wins); the unit sits under the department of the head's manager.
    for (const d of departments) {
      const members = snap.people.filter((p) => p.department === d && p.enabled);
      const inDept = new Set(members.map((m) => m.externalId));
      const reports = (ext: string) => members.filter((m) => m.managerExternalId === ext).length;
      const head = members
        .filter((m) => !m.managerExternalId || !inDept.has(m.managerExternalId))
        .sort((a, b) => reports(b.externalId) - reports(a.externalId) || a.displayName.localeCompare(b.displayName))[0];
      const headId = head ? (idByExt.get(head.externalId) ?? null) : null;
      const bossDept = head?.managerExternalId ? byExt.get(head.managerExternalId)?.department : undefined;
      const parent = bossDept && bossDept !== d ? (unitByDir.get(bossDept) ?? null) : null;
      const unitId = unitByDir.get(d)!;
      // A manual parent elsewhere could make a cycle: then the unit keeps its place and only the head changes.
      await tx.query('SAVEPOINT org_unit_tree');
      try {
        await tx.query(
          `UPDATE app.org_unit SET
              head_user_id = CASE WHEN head_source = 'manual' THEN head_user_id ELSE $3::uuid END,
              parent_id = CASE WHEN parent_source = 'manual' THEN parent_id ELSE $4::uuid END,
              active = true
            WHERE tenant_id = $1 AND id = $2
              AND (head_user_id IS DISTINCT FROM CASE WHEN head_source = 'manual' THEN head_user_id ELSE $3::uuid END
                   OR parent_id IS DISTINCT FROM CASE WHEN parent_source = 'manual' THEN parent_id ELSE $4::uuid END
                   OR NOT active)`,
          [tenantId, unitId, headId, parent],
        );
        await tx.query('RELEASE SAVEPOINT org_unit_tree');
      } catch (e) {
        if ((e as { constraint?: string }).constraint !== 'org_unit_cycle_ck') throw e;
        await tx.query('ROLLBACK TO SAVEPOINT org_unit_tree');
        await tx.query(
          `UPDATE app.org_unit SET head_user_id = CASE WHEN head_source = 'manual' THEN head_user_id ELSE $3::uuid END WHERE tenant_id = $1 AND id = $2`,
          [tenantId, unitId, headId],
        );
      }
    }

    // 5. Groups and their members (directory groups only; groups made in the portal are left alone).
    const groups = await tx.query<{ id: string; external_id: string | null; name: string }>(
      `SELECT id, external_id, name FROM app.app_group WHERE tenant_id = $1`,
      [tenantId],
    );
    const groupByExt = new Map(groups.rows.filter((g) => g.external_id).map((g) => [g.external_id!, g]));
    for (const g of snap.groups) {
      let gid = groupByExt.get(g.externalId)?.id;
      if (!gid) {
        const r = await tx.query<{ id: string }>(
          `INSERT INTO app.app_group (tenant_id, external_id, name) VALUES ($1, $2, $3) RETURNING id`,
          [tenantId, g.externalId, uniqueName(g.name, groups.rows)],
        );
        gid = r.rows[0]!.id;
      }
      counts.groups++;
      const members = g.memberExternalIds.map((m) => idByExt.get(m)).filter((x): x is string => !!x);
      await tx.query(
        `DELETE FROM app.app_group_member WHERE tenant_id = $1 AND group_id = $2 AND NOT (user_id = ANY ($3::uuid[]))`,
        [tenantId, gid, members],
      );
      const ins = await tx.query(
        `INSERT INTO app.app_group_member (tenant_id, group_id, user_id) SELECT $1, $2, unnest($3::uuid[])
         ON CONFLICT (tenant_id, group_id, user_id) DO UPDATE SET synced_at = now()`,
        [tenantId, gid, members],
      );
      counts.memberships += ins.rowCount ?? 0;
    }
    return { counts, userId: addedId };
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    await this.running;
  }
}

function profileOf(p: DirectoryPerson): Record<string, string> {
  const out: Record<string, string> = {};
  if (p.employeeId) out.employeeId = p.employeeId;
  if (p.department) out.department = p.department;
  if (p.officeLocation) out.branch = p.officeLocation;
  if (p.jobTitle) out.jobTitle = p.jobTitle;
  return out;
}

function uniqueName(name: string, taken: { name: string }[]): string {
  return taken.some((t) => t.name.toLowerCase() === name.toLowerCase()) ? `${name} (directory)` : name;
}
