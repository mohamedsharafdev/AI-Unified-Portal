export { DOCUMENTS_CONSUMER } from './documents.consumer';
export { DocumentsModule, DocumentsWorkerModule } from './documents.module';
export { type GeneratedDocumentView, DocumentsService, type SignerSnapshot, type TemplateVersionView, type TemplateView } from './documents.service';
export { type SignatureTable, type SignerRow } from './docx';
// For modules that keep their own Word files (CTS memos): fill placeholders, add the approvals
// table, and make a PDF with the same engine as generated documents. Additive (contracts v1).
export { DocxError, detectLanguage, readPlaceholders, renderDocx } from './docx';
export { libreOfficePdf, type PdfConverter } from './pdf';
