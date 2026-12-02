import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/auth/current-user.decorator';
import { ResolveSourceDto } from './dto/resolve-source.dto';
import { SourceQueryService } from './source-query.service';

@Controller('documents/:id/source')
export class SourceController {
  constructor(private readonly sources: SourceQueryService) {}

  @Get()
  resolve(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ResolveSourceDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.sources.resolve(id, query, user);
  }
}
