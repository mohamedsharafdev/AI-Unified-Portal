import { Controller, Get, Headers, Query } from '@nestjs/common';
import { localeOf } from '../shared/http/locale';
import { SearchService } from './search.service';

@Controller('search')
export class SearchController {
  constructor(private readonly searchService: SearchService) {}

  @Get()
  search(@Query('q') q: string, @Headers('accept-language') lang?: string, @Query('limit') limit?: string, @Query('after') after?: string) {
    return this.searchService.search(q, localeOf(lang), limit ? Number(limit) : 20, after);
  }
}
