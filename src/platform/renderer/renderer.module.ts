import { Global, Module } from '@nestjs/common';
import { FieldTypeRegistry } from './field-types';
import { RendererService } from './renderer.service';

/** Global so type modules can register field types into the one registry. */
@Global()
@Module({ providers: [FieldTypeRegistry, RendererService], exports: [FieldTypeRegistry, RendererService] })
export class RendererModule {}
