import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';

export interface Bilingual {
  en: string;
  ar?: string;
}

/** A column of a module report: counts, hours or percentages. */
export interface ReportColumn {
  key: string;
  label: Bilingual;
  unit: 'count' | 'hours' | 'percent';
}

export interface ReportRow {
  key: string;
  label: Bilingual;
  values: Record<string, number | null>;
}

/** A column of the request list that comes from the services' own forms. */
export interface ReportFormField {
  key: string;
  label: Bilingual;
  type: string;
  /** The service whose form has the field (fields of the same key in several services are merged). */
  services: string[];
  /** For choice fields: the labels of the stored values. */
  options?: { value: string; label: Bilingual }[];
}

/** One request in the exportable list: the common columns, and the form's answers. */
export interface ReportRequest {
  number: string;
  service: string;
  serviceName: Bilingual;
  requester: string;
  department: string | null;
  submittedAt: string;
  state: string;
  outcome: string | null;
  stage: string | null;
  closedAt: string | null;
  hoursToClose: number | null;
  overdue: boolean;
  values: Record<string, unknown>;
}

/** The reports page at a glance: headline figures and the series behind its four charts. */
export interface ReportOverview {
  submitted: number;
  submittedBefore: number;
  /** Median hours from submission to the final decision, this period and the one before. */
  medianHours: number | null;
  medianHoursBefore: number | null;
  /** Share of decided requests decided within their time limit (null when none had one). */
  onTimePct: number | null;
  overdue: number;
  /** The stage holding most of the overdue requests, and how many. */
  overdueStage: { label: Bilingual; count: number } | null;
  /** Requests per week, oldest first (12 weeks, week starting Monday). */
  weeks: { start: string; count: number; onTimePct: number | null }[];
  /** Median hours to the final decision by service, with the service's usual time limit. */
  services: { key: string; label: Bilingual; medianHours: number; limitHours: number | null; decided: number }[];
  /** Approvers with the most requests waiting on them now. */
  waiting: { userId: string; waiting: number; overdue: number; medianHours: number }[];
  outcomes: { approved: number; open: number; returned: number; rejected: number };
  /** The service sent back most often in the period. */
  mostReturned: { label: Bilingual; count: number } | null;
}

/**
 * A module's report for the Studio: one table, a row per service (or whatever the
 * module groups by), plus a totals row. Runs tenant-wide inside a read-only worker
 * transaction, reading only the module's own tables and the common ones.
 */
export interface ReportProvider {
  appCode: string;
  title: Bilingual;
  columns: ReportColumn[];
  run(tx: PoolClient, tenantId: string, since: Date): Promise<{ rows: ReportRow[]; totals: Record<string, number | null> }>;
  /** Optional: the requests behind the report, one row each with their form answers (for Excel and Word export). */
  requests?(tx: PoolClient, tenantId: string, since: Date, limit: number): Promise<{ fields: ReportFormField[]; rows: ReportRequest[]; truncated: boolean }>;
  /** Optional: the overview behind the reports page's figures and charts (before = the start of the period before). */
  overview?(tx: PoolClient, tenantId: string, since: Date, before: Date): Promise<ReportOverview>;
}

/** Where modules register their reports (one per app). */
@Injectable()
export class ReportRegistry {
  private readonly providers = new Map<string, ReportProvider>();

  register(p: ReportProvider): void {
    if (this.providers.has(p.appCode)) throw new Error(`Report already registered for app ${p.appCode}`);
    this.providers.set(p.appCode, p);
  }

  get(appCode: string): ReportProvider | undefined {
    return this.providers.get(appCode);
  }

  apps(): string[] {
    return [...this.providers.keys()];
  }
}
