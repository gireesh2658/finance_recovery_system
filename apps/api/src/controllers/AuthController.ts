import type { Request, Response } from 'express';
import { BaseController } from './BaseController';
import { AuthError, AuthService } from '../services/AuthService';
import { LoginSchema } from '../validators/opsValidators';
import { config } from '../config';

export class AuthController extends BaseController {
  constructor(private readonly authService: AuthService) {
    super();
  }

  public async login(req: Request, res: Response): Promise<void> {
    try {
      const parsed = LoginSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AuthError(parsed.error.issues[0]?.message ?? 'Invalid login payload', 400);
      }

      const { rawToken, expiresAt, operator } = await this.authService.login(
        parsed.data.email,
        parsed.data.password
      );

      res.cookie(config.auth.sessionCookieName, rawToken, {
        httpOnly: true,
        sameSite: 'lax',
        secure: config.auth.cookieSecure,
        expires: expiresAt,
        path: '/',
      });

      this.handleSuccess(res, { operator, expiresAt });
    } catch (error) {
      this.handleError(error, res, 'login');
    }
  }

  public async logout(req: Request, res: Response): Promise<void> {
    try {
      if (req.sessionToken) {
        await this.authService.logout(req.sessionToken);
      }
      res.clearCookie(config.auth.sessionCookieName, { path: '/' });
      this.handleSuccess(res, { loggedOut: true });
    } catch (error) {
      this.handleError(error, res, 'logout');
    }
  }

  public async me(req: Request, res: Response): Promise<void> {
    try {
      this.handleSuccess(res, { operator: req.operator });
    } catch (error) {
      this.handleError(error, res, 'me');
    }
  }
}
