import { legacyAdminPasswordHash } from './legacy-admin';
import {
  CanActivate,
  ExecutionContext,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { IS_PUBLIC_KEY, STORAGE_TICKET_KEY } from './auth.decorators';
import { UserService } from '../../users/user.service';
import { AuthUser } from '../../auth/auth.types';

interface TokenPayload {
  sub?: string;
  purpose?: string;
  key?: string;
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    private readonly users: UserService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest<{
      headers: { authorization?: string };
      query?: { ticket?: string; key?: string };
      user?: AuthUser;
    }>();
    const allowsTicket = this.reflector.get<boolean>(
      STORAGE_TICKET_KEY,
      context.getHandler(),
    );
    const ticket =
      allowsTicket && typeof request.query?.ticket === 'string'
        ? request.query.ticket
        : undefined;
    const token =
      ticket || request.headers.authorization?.replace(/^Bearer\s+/i, '');
    if (!token) throw new UnauthorizedException('authentication required');

    let payload: TokenPayload;
    try {
      payload = await this.jwt.verifyAsync<TokenPayload>(token);
    } catch {
      throw new UnauthorizedException('invalid or expired token');
    }
    if (!payload?.sub || typeof payload.sub !== 'string')
      throw new UnauthorizedException('invalid or expired token');
    if (
      ticket
        ? payload.purpose !== 'storage_object' ||
          payload.key !== request.query?.key
        : payload.purpose !== undefined
    )
      throw new UnauthorizedException('invalid token scope');

    const user = await this.findCurrentUser(payload.sub);
    if (
      !user ||
      (user.role === 'ADMIN' && user.passwordHash === legacyAdminPasswordHash)
    )
      throw new UnauthorizedException('user is inactive or not found');
    request.user = this.users.toAuthUser(user);
    return true;
  }

  private async findCurrentUser(id: string) {
    try {
      return await this.users.findById(id);
    } catch (cause) {
      throw new ServiceUnavailableException(
        'Unable to verify the account at this time',
        { cause },
      );
    }
  }
}
