import { SetMetadata } from '@nestjs/common';
import { PUBLIC_ROUTE } from './principal';

/** Marks a route that needs no authentication (health checks, portal login configuration). */
export const Public = (): MethodDecorator & ClassDecorator => SetMetadata(PUBLIC_ROUTE, true);
