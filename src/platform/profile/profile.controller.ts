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

  @Get('directory/users')
  directory(@Query('q') q: string, @Query('limit') limit?: string) {
    return this.profile.directory(q, limit ? Number(limit) : 20);
  }
}
