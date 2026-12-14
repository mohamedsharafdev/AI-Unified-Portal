import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { parseBody } from '../shared/http/validation';
import { priorityDeadlinesInput, slaPolicyInput } from '../approval/public-api';
import { type ItemKind, StudioService } from './studio.service';

const kind = z.enum(['form', 'approval', 'service']);
const reviewBody = z.object({ comment: z.string().max(4000).default('') }).strict();
const activeBody = z.object({ active: z.boolean() }).strict();
const exportQuery = z.object({ services: z.string().max(4000).optional() });
const importBody = z.object({ title: z.string().trim().min(1).max(200).optional(), package: z.unknown() }).strict();

/** Development Studio API (/api/v1/studio). Authorisation is per action, by Studio role and scope. */
@Controller('studio')
export class StudioController {
  constructor(private readonly studio: StudioService) {}

  @Get('me')
  me() {
    return this.studio.me();
  }

  @Get('apps')
  apps() {
    return this.studio.apps();
  }

  @Get('designer-catalog')
  designerCatalog() {
    return this.studio.designerCatalog();
  }

  @Get('apps/:app/services')
  services(@Param('app') app: string) {
    return this.studio.services(app);
  }

  @Get('apps/:app/services/:code')
  service(@Param('app') app: string, @Param('code') code: string) {
    return this.studio.serviceDetail(app, code);
  }

  @Post('apps/:app/services/:code/rollback')
  @HttpCode(200)
  rollback(@Param('app') app: string, @Param('code') code: string) {
    return this.studio.rollback(app, code);
  }

  @Put('apps/:app/services/:code/active')
  async active(@Param('app') app: string, @Param('code') code: string, @Body() body: unknown) {
    await this.studio.setServiceActive(app, code, parseBody(activeBody, body).active);
    return { updated: true };
  }

  @Get('apps/:app/forms')
  forms(@Param('app') app: string) {
    return this.studio.forms(app);
  }

  @Get('scenarios')
  scenarios() {
    return this.studio.scenarios();
  }

  @Get('sla-policies')
  slaPolicies() {
    return this.studio.slaPolicies();
  }

  @Post('sla-policies')
  createSlaPolicy(@Body() body: unknown) {
    return this.studio.createSlaPolicy(parseBody(slaPolicyInput, body));
  }

  @Get('sla-policies/by-priority')
  priorityDeadlines() {
    return this.studio.priorityDeadlines();
  }

  @Put('sla-policies/by-priority')
  setPriorityDeadlines(@Body() body: unknown) {
    return this.studio.setPriorityDeadlines(parseBody(priorityDeadlinesInput, body));
  }

  @Put('sla-policies/:id')
  updateSlaPolicy(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.studio.updateSlaPolicy(id, parseBody(slaPolicyInput, body));
  }

  @Post('apps/:app/scenarios/:code/update-services')
  @HttpCode(200)
  updateScenarioServices(@Param('app') app: string, @Param('code') code: string) {
    return this.studio.updateScenarioServices(app, code);
  }

  @Get('apps/:app/workflows')
  workflows(@Param('app') app: string) {
    return this.studio.workflows(app);
  }

  @Get('forms/:id')
  formVersion(@Param('id', ParseUUIDPipe) id: string) {
    return this.studio.formVersion(id);
  }

  @Get('workflows/:id')
  workflowVersion(@Param('id', ParseUUIDPipe) id: string) {
    return this.studio.workflowVersion(id);
  }

  @Get('apps/:app/changes')
  changes(@Param('app') app: string) {
    return this.studio.listChanges(app);
  }

  @Post('apps/:app/changes')
  createChange(@Param('app') app: string, @Body() body: unknown) {
    return this.studio.createChange(app, body);
  }

  @Get('changes/:id')
  change(@Param('id', ParseUUIDPipe) id: string) {
    return this.studio.getChange(id);
  }

  @Post('changes/:id/forms')
  addForm(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.studio.addForm(id, body);
  }

  @Post('changes/:id/workflows')
  addWorkflow(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.studio.addWorkflow(id, body);
  }

  @Post('changes/:id/services')
  addService(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.studio.addService(id, body);
  }

  @Put('changes/:id/items/:kind/:versionId')
  updateItem(@Param('id', ParseUUIDPipe) id: string, @Param('kind') k: string, @Param('versionId', ParseUUIDPipe) versionId: string, @Body() body: unknown) {
    return this.studio.updateItem(id, parseBody(kind, k) as ItemKind, versionId, body);
  }

  @Delete('changes/:id/items/:kind/:versionId')
  removeItem(@Param('id', ParseUUIDPipe) id: string, @Param('kind') k: string, @Param('versionId', ParseUUIDPipe) versionId: string) {
    return this.studio.removeItem(id, parseBody(kind, k) as ItemKind, versionId);
  }

  @Post('changes/:id/validate')
  @HttpCode(200)
  validate(@Param('id', ParseUUIDPipe) id: string) {
    return this.studio.validate(id);
  }

  @Post('changes/:id/test-run')
  @HttpCode(200)
  testRun(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.studio.testRun(id, body);
  }

  @Post('test-run')
  @HttpCode(200)
  testRunPublished(@Body() body: unknown) {
    return this.studio.testRun(null, body);
  }

  @Post('changes/:id/submit')
  @HttpCode(200)
  submit(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.studio.submit(id, body);
  }

  @Get('changes/:id/reviewers')
  reviewers(@Param('id', ParseUUIDPipe) id: string) {
    return this.studio.reviewers(id);
  }

  @Post('changes/:id/reopen')
  @HttpCode(200)
  reopen(@Param('id', ParseUUIDPipe) id: string) {
    return this.studio.reopen(id);
  }

  @Post('changes/:id/withdraw')
  @HttpCode(200)
  withdraw(@Param('id', ParseUUIDPipe) id: string) {
    return this.studio.withdraw(id);
  }

  @Post('changes/:id/reject')
  @HttpCode(200)
  reject(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.studio.reject(id, parseBody(reviewBody, body).comment);
  }

  @Post('changes/:id/publish')
  @HttpCode(200)
  publish(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.studio.publish(id, parseBody(reviewBody, body ?? {}).comment);
  }

  @Get('apps/:app/export')
  export(@Param('app') app: string, @Query() q: unknown) {
    const services = parseBody(exportQuery, q).services;
    return this.studio.exportPackage(app, services ? services.split(',').filter(Boolean) : undefined);
  }

  @Post('apps/:app/import')
  import(@Param('app') app: string, @Body() body: unknown) {
    const b = parseBody(importBody, body);
    return this.studio.importPackage(app, b.package, b.title);
  }

  @Get('roles')
  roles() {
    return this.studio.assignments();
  }

  @Post('roles')
  grant(@Body() body: unknown) {
    return this.studio.grant(body);
  }

  @Post('roles/:id/revoke')
  @HttpCode(200)
  async revoke(@Param('id', ParseUUIDPipe) id: string) {
    await this.studio.revoke(id);
    return { revoked: true };
  }

  @Get('audit')
  audit(@Query('app') app?: string, @Query('change') change?: string, @Query('before') before?: string, @Query('limit') limit?: string) {
    return this.studio.auditLog({ appCode: app, changeId: change, before, limit: limit ? Number(limit) : undefined });
  }
}
