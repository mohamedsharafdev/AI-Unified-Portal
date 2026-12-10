import { Body, Controller, Get, Put, Query } from '@nestjs/common';
import { ProfileService } from './profile.service';

@Controller()
export class ProfileController {
  constructor(private readonly profile: ProfileService) {}

  @Get('me')
  me() {
    return this.profile.me();
  }

  @Put('me/preferences')
  preferences(@Body() body: unknown) {
    return this.profile.setPreferences(body);
  }

  /** ?ids=a,b,c */
  @Get('directory/users/by-ids')
  byIds(@Query('ids') ids?: string) {
    return this.profile.usersByIds((ids ?? '').split(',').map((s) => s.trim()).filter(Boolean));
  }

  /** Groups for pickers (approvers, audiences, assignment): id, name and member count. */
  @Get('directory/groups')
  groups() {
    return this.profile.groups();
  }

  @Get('directory/users')
  directory(@Query('q') q: string, @Query('limit') limit?: string) {
    return this.profile.directory(q, limit ? Number(limit) : 20);
  }
}
