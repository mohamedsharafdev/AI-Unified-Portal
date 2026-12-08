import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AuthGuard } from './auth.guard';
import { KEY_SET_FACTORY, remoteKeySetFactory, TokenVerifierService } from './token-verifier.service';

@Global()
@Module({
  providers: [
    TokenVerifierService,
    { provide: KEY_SET_FACTORY, useValue: remoteKeySetFactory },
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
  exports: [TokenVerifierService],
})
export class AuthModule {}
