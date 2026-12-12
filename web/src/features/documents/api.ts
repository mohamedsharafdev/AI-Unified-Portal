/** Documents API shapes (Word templates, a request's documents). */
export type DocLocale = 'ar' | 'en';

export interface SignerSnapshot {
  userId: string;
  name: string;
  department: string;
  stage: string;
  onBehalfOf: string | null;
  signedAt: string;
}

export interface GeneratedDocument {
  id: string;
  taskId: string;
  status: 'ready' | 'failed';
  fileName: string;
  locale: DocLocale;
  sizeBytes: number | null;
  /** A PDF copy exists too. */
  hasPdf: boolean;
  signers: SignerSnapshot[];
  error: string;
  createdAt: string;
}

export interface TemplateVersion {
  id: string;
  versionNo: number;
  status: 'draft' | 'published' | 'retired';
  locale: DocLocale;
  fileName: string;
  placeholders: string[];
  mapping: Record<string, string>;
  signatureTable: boolean;
  createdBy: string;
  createdAt: string;
  publishedBy: string | null;
  publishedAt: string | null;
}

export interface DocTemplate {
  id: string;
  serviceId: string;
  name: string;
  nameAr: string | null;
  locale: DocLocale;
  active: boolean;
  createdAt: string;
  published: TemplateVersion | null;
  draft: TemplateVersion | null;
}

export interface FieldInfo {
  key: string;
  type: string;
  label: { en: string; ar?: string };
}

export interface TemplateDetail extends DocTemplate {
  appCode: string;
  serviceCode: string;
  fields: FieldInfo[];
  sources: string[];
  history: TemplateVersion[];
}

export interface ServiceTemplates {
  service: { id: string; code: string };
  fields: FieldInfo[];
  sources: string[];
  templates: DocTemplate[];
}
