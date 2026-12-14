import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { PeopleService } from './people.service';

/** People administration in the Studio (/api/v1/studio/people, /departments, /groups, /run-roles, /directory). */
@Controller('studio')
export class PeopleController {
  constructor(private readonly people: PeopleService) {}

  @Get('people')
  list(@Query('q') q?: string, @Query('unit') unit?: string, @Query('status') status?: string) {
    return this.people.list({ q, unitId: unit, status });
  }

  /** People in the directory who are not in the portal yet. */
  @Get('people/candidates')
  candidates(@Query('q') q?: string) {
    return this.people.candidates(q ?? '');
  }

  @Get('people/review-queue')
  reviewQueue(@Query('days') days?: string) {
    return this.people.reviewQueue(days ? Number(days) : 90);
  }

  @Post('people')
  add(@Body() body: unknown) {
    return this.people.addFromDirectory(body);
  }

  @Get('people/:id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.people.get(id);
  }

  @Put('people/:id/placement')
  placement(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.people.setPlacement(id, body);
  }

  @Post('people/:id/disable')
  @HttpCode(200)
  disable(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.people.disable(id, body);
  }

  @Post('people/:id/enable')
  @HttpCode(200)
  enable(@Param('id', ParseUUIDPipe) id: string) {
    return this.people.enable(id);
  }

  @Post('people/:id/reviews')
  review(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.people.review(id, body);
  }

  @Get('directory')
  directory() {
    return this.people.directoryStatus();
  }

  @Post('directory/sync')
  @HttpCode(200)
  sync() {
    return this.people.syncNow();
  }

  @Get('departments')
  units() {
    return this.people.units();
  }

  @Post('departments')
  createUnit(@Body() body: unknown) {
    return this.people.createUnit(body);
  }

  @Put('departments/:id')
  updateUnit(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.people.updateUnit(id, body);
  }

  @Get('groups')
  groups() {
    return this.people.groups();
  }

  @Post('groups')
  createGroup(@Body() body: unknown) {
    return this.people.createGroup(body);
  }

  @Put('groups/:id')
  updateGroup(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.people.updateGroup(id, body);
  }

  @Get('groups/:id/members')
  members(@Param('id', ParseUUIDPipe) id: string) {
    return this.people.members(id);
  }

  @Post('groups/:id/members')
  addMember(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.people.addMember(id, body);
  }

  @Delete('groups/:id/members/:userId')
  removeMember(@Param('id', ParseUUIDPipe) id: string, @Param('userId', ParseUUIDPipe) userId: string) {
    return this.people.removeMember(id, userId);
  }

  /** Run-time roles (approver roles such as finance.approver), granted to people or groups. */
  @Get('profile-fields')
  profileFields() {
    return this.people.profileFields();
  }

  @Post('profile-fields')
  createProfileField(@Body() body: unknown) {
    return this.people.saveProfileField(null, body);
  }

  @Put('profile-fields/:id')
  updateProfileField(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.people.saveProfileField(id, body);
  }

  /** Reads the directory now for one person: { userId, sources[] } -> the value under each. */
  @Post('profile-fields/try')
  @HttpCode(200)
  tryProfileField(@Body() body: unknown) {
    return this.people.tryProfileField(body);
  }

  @Put('people/:id/profile')
  setProfileExtra(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.people.setProfileExtra(id, body);
  }

  @Get('run-roles/catalog')
  roleCatalog() {
    return this.people.roleCatalog();
  }

  @Get('run-roles')
  roleGrants() {
    return this.people.roleGrants();
  }

  @Post('run-roles')
  grantRole(@Body() body: unknown) {
    return this.people.grantRole(body);
  }

  @Delete('run-roles/:id')
  @HttpCode(200)
  async revokeRole(@Param('id', ParseUUIDPipe) id: string) {
    await this.people.revokeRole(id);
    return { revoked: true };
  }
}
