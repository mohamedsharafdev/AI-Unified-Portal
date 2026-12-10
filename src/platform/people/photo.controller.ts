import { Controller, Get, Query } from '@nestjs/common';
import { currentTx } from '../shared/database/request-context';
import { invalid } from '../shared/errors/domain-error';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Employee photos from the directory, for avatars. Several at once, as data URLs, so a
 * screen with many people makes one call. People without a photo are simply left out.
 */
@Controller('people')
export class PhotoController {
  @Get('photos')
  async photos(@Query('ids') ids?: string): Promise<{ photos: Record<string, string> }> {
    const list = [...new Set((ids ?? '').split(',').map((s) => s.trim()).filter(Boolean))];
    if (list.length > 50 || list.some((id) => !UUID.test(id))) throw invalid('bad_ids', 'Give up to 50 people ids, separated by commas');
    if (!list.length) return { photos: {} };
    const { rows } = await currentTx().query<{ user_id: string; content_type: string; bytes: Buffer }>(
      `SELECT user_id, content_type, bytes FROM app.user_photo
        WHERE tenant_id = (SELECT app.ctx_tenant()) AND user_id = ANY($1::uuid[]) AND bytes IS NOT NULL`,
      [list],
    );
    return { photos: Object.fromEntries(rows.map((r) => [r.user_id, `data:${r.content_type};base64,${r.bytes.toString('base64')}`])) };
  }
}
