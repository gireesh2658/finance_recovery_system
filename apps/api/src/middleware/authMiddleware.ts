import type { Request, Response, NextFunction } from 'express';
import type { AuthService } from '../services/AuthService';
import type { SafeOperatorDTO } from '../repositories/OperatorRepository';
import { config } from '../config';

declare global {
  namespace Express {
    interface Request {
      operator?: SafeOperatorDTO;
      sessionToken?: string;
    }
  }
}

export function extractSessionToken(req: Request): string | undefined {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }

  const cookieHeader = req.headers.cookie;
  if (!cookieHeader) return undefined;

  const targetName = config.auth.sessionCookieName;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === targetName) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return undefined;
}

export function requireAuth(authService: AuthService) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const token = extractSessionToken(req);
      if (!token) {
        res.status(401).json({ success: false, error: { message: 'Authentication required' } });
        return;
      }

      const operator = await authService.authenticate(token);
      if (!operator) {
        res.status(401).json({ success: false, error: { message: 'Invalid or expired session' } });
        return;
      }

      req.operator = operator;
      req.sessionToken = token;
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function requireRole(...allowedRoles: Array<'ADMIN' | 'REVIEWER'>) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.operator) {
      res.status(401).json({ success: false, error: { message: 'Authentication required' } });
      return;
    }

    if (!allowedRoles.includes(req.operator.role as 'ADMIN' | 'REVIEWER')) {
      res.status(403).json({ success: false, error: { message: 'Insufficient permissions for this action' } });
      return;
    }

    next();
  };
}
