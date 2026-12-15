import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { FormSchema } from '../renderer/public-api';

/** What a request created from the catalog carries into its type's extension row. */
export interface RequestData {
  serviceVersionId: string;
  formVersionId: string;
  formData: Record<string, unknown>;
}

export interface TaskKey {
  tenantId: string;
  taskId: string;
}

/**
 * The extension point of BaseTask. Each task type registers one handler; the
 * platform calls it inside the same transaction as the task row, so the task
 * and its extension row commit together (the deferred task_extension_required
 * trigger enforces this in the database as well).
 */
export interface TaskTypeHandler {
  readonly sysClassName: string;
  /** Writes the extension row for a new task (isNew) or updates its request data (draft edits). */
  saveRequest(tx: PoolClient, key: TaskKey, request: RequestData, isNew: boolean): Promise<void>;
  /** Request data of an existing task, or null when the task was not created from the catalog. */
  loadRequest(tx: PoolClient, key: TaskKey): Promise<RequestData | null>;
  /** Type-specific fields for the task detail view. */
  detail(tx: PoolClient, key: TaskKey): Promise<Record<string, unknown>>;
  /**
   * Optional checks on submit that need the stored task (e.g. attached files belong to
   * the request and passed the virus scan). Returns field errors; empty means fine.
   */
  validateSubmit?(tx: PoolClient, key: TaskKey, request: RequestData, form: FormSchema): Promise<{ field: string; code: string; message: string }[]>;
  /**
   * Optional: the approval definition version to start for this task instead of the service's own
   * (a memo's author picks one of the published flows). NULL: the service's own.
   */
  approvalDefinitionFor?(tx: PoolClient, key: TaskKey): Promise<string | null>;
  /**
   * Optional: called in the submit transaction, before the approval starts, so whatever the type
   * sets then (a memo's official reference) is already there for the first notifications.
   */
  beforeWorkflow?(tx: PoolClient, key: TaskKey): Promise<void>;
}

@Injectable()
export class TaskTypeRegistry {
  private readonly handlers = new Map<string, TaskTypeHandler>();

  register(handler: TaskTypeHandler): void {
    if (this.handlers.has(handler.sysClassName)) throw new Error(`Task type handler already registered: ${handler.sysClassName}`);
    this.handlers.set(handler.sysClassName, handler);
  }

  get(sysClassName: string): TaskTypeHandler | undefined {
    return this.handlers.get(sysClassName);
  }

  registered(): string[] {
    return [...this.handlers.keys()].sort();
  }
}
