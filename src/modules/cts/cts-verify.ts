import { Controller, Get, Injectable, Param } from '@nestjs/common';
import { Public } from '../../platform/shared/auth/public.decorator';
import { DatabaseService } from '../../platform/shared/database/database.service';
import { notFound } from '../../platform/shared/errors/domain-error';

const NIL = '00000000-0000-0000-0000-000000000000';

export interface MemoVerification {
  referenceNo: string;
  from: { name: string | null; nameAr: string | null };
  documentDate: string;
  sentAt: string | null;
  /** Only for a memo that is neither confidential nor restricted. */
  subject: string | null;
  approvers: { name: string; at: string }[];
  state: string;
}

/**
 * The public answer behind a memo's QR code: is this memo genuine, and its outline. Anyone
 * holding a printed copy may ask, so it never shows the body, and the subject only when the
 * memo is not confidential or restricted. The code is 128 random bits, never guessable.
 */
@Injectable()
export class CtsVerifyService {
  constructor(private readonly db: DatabaseService) {}

  async verify(code: string): Promise<MemoVerification> {
    if (!/^[A-Za-z0-9_-]{22}$/.test(code)) throw notFound('Memo');
    const row = await this.db.transaction('rw', { tenantId: NIL }, async (tx) => {
      const { rows } = await tx.query<{
        reference_no: string;
        from_name: string | null;
        from_name_ar: string | null;
        document_date: string;
        sent_at: Date | null;
        subject: string | null;
        approvers: { name: string | null; at: string }[];
        state: string;
      }>(`SELECT reference_no, from_name, from_name_ar, document_date::text AS document_date, sent_at, subject, approvers, state FROM app.cts_verify($1)`, [
        code,
      ]);
      return rows[0];
    });
    if (!row) throw notFound('Memo');
    return {
      referenceNo: row.reference_no,
      from: { name: row.from_name, nameAr: row.from_name_ar },
      documentDate: row.document_date,
      sentAt: row.sent_at?.toISOString() ?? null,
      subject: row.subject,
      approvers: row.approvers.map((a) => ({ name: a.name ?? '', at: a.at })),
      state: row.state,
    };
  }
}

@Controller('cts/verify')
export class CtsVerifyController {
  constructor(private readonly verifier: CtsVerifyService) {}

  /** Public: the verification page behind a sent memo's QR code. */
  @Public()
  @Get(':code')
  verify(@Param('code') code: string) {
    return this.verifier.verify(code);
  }
}
