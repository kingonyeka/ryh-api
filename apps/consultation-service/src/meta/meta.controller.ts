import { Controller, Get, Inject } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentPrincipal, type Principal, Public } from '@ryh/auth';

import { SERVICE_INFO, type ServiceInfo } from './service-info';

@ApiTags('meta')
@Controller({ path: 'consultations/meta', version: '1' })
export class MetaController {
  constructor(@Inject(SERVICE_INFO) private readonly info: ServiceInfo) {}

  @Get()
  @Public()
  @ApiOperation({ summary: 'Service name, title and delivery phase (used by gateway smoke tests)' })
  @ApiOkResponse({ description: 'Service information' })
  meta(): ServiceInfo {
    return this.info;
  }

  @Get('whoami')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Echo the verified caller (proves the auth guard is wired)' })
  whoami(@CurrentPrincipal() principal: Principal): Pick<Principal, 'sub' | 'kind'> {
    return { sub: principal.sub, kind: principal.kind };
  }
}
