import { Body, Controller, Get, Post } from '@nestjs/common';
import { IsIn, Matches } from 'class-validator';
import { Roles } from '../../common/auth/auth.decorators';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { AuthUser } from '../../auth/auth.types';
import { UserRole } from '../../users/entities/user.entity';
import { VectorSwitchService } from './vector-switch.service';
import { VectorRouteStore } from '../../indexing/vector-route.store';
class SwitchVectorDto {
  @Matches(/^kb_vector_[a-f0-9]{32}$/) collection!: string;
  @IsIn(['milvus', 'elasticsearch']) backend!: 'milvus' | 'elasticsearch';
}
@Controller('vector-backend')
@Roles(UserRole.ADMIN)
export class VectorManagementController {
  constructor(
    private readonly switches: VectorSwitchService,
    private readonly routes: VectorRouteStore,
  ) {}
  @Get() current() {
    return this.routes.current();
  }
  @Post('prepare') prepare(@CurrentUser() user: AuthUser) {
    return this.switches.prepare(user.id);
  }
  @Post('switch') switch(
    @CurrentUser() user: AuthUser,
    @Body() body: SwitchVectorDto,
  ) {
    return this.switches.switch(user.id, body.collection, body.backend);
  }
}
