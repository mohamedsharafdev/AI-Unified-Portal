import { Controller, Get, Headers, Query } from '@nestjs/common';
import { localeOf } from '../shared/http/locale';
import { AskService } from './ask.service';
import { SearchService } from './search.service';

@Controller('search')
export class SearchController {
  constructor(
    private readonly searchService: SearchService,
    private readonly askService: AskService,
  ) {}

  @Get()
  search(@Query('q') q: string, @Headers('accept-language') lang?: string, @Query('limit') limit?: string, @Query('after') after?: string) {
    return this.searchService.search(q, localeOf(lang), limit ? Number(limit) : 20, after);
  }

  /** "Ask AI": a question in plain words, turned into filters by the tenant's AI service. */
  @Get('ask')
  ask(@Query('q') q: string) {
    return this.askService.ask(q);
  }
}
