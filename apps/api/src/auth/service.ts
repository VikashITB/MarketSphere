import bcrypt from 'bcrypt';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { pool, withTransaction } from '../db/client';
import { env } from '../config/env';
import { AppError } from '../http/errors';

export type Role = 'customer' | 'seller' | 'admin';
export type Account = { id: string; fullName: string; email: string; role: Role; isActive: boolean };

type TokenPair = { accessToken: string; refreshToken: string };

const hashRefreshToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex');
const newRefreshToken = () => crypto.randomBytes(48).toString('base64url');

function accessToken(user: Account): string {
  return jwt.sign({ sub: user.id }, env.JWT_ACCESS_SECRET, { expiresIn: env.JWT_ACCESS_TTL_SECONDS });
}

async function accountByEmail(email: string): Promise<Account | null> {
  const result = await pool.query<Account>(
    'SELECT id, full_name AS "fullName", email, role, is_active AS "isActive" FROM users WHERE email = $1',
    [email]
  );
  return result.rows[0] ?? null;
}

async function accountById(id: string): Promise<Account | null> {
  const result = await pool.query<Account>(
    'SELECT id, full_name AS "fullName", email, role, is_active AS "isActive" FROM users WHERE id = $1',
    [id]
  );
  return result.rows[0] ?? null;
}

async function createSession(userId: string, familyId: string = crypto.randomUUID()): Promise<string> {
  const refreshToken = newRefreshToken();
  await pool.query(
    `INSERT INTO refresh_sessions(id, user_id, family_id, token_hash, expires_at)
     VALUES ($1, $2, $3, $4, now() + ($5 * interval '1 second'))`,
    [crypto.randomUUID(), userId, familyId, hashRefreshToken(refreshToken), env.REFRESH_TOKEN_TTL_SECONDS]
  );
  return refreshToken;
}

async function pairFor(user: Account, familyId?: string): Promise<TokenPair> {
  return { accessToken: accessToken(user), refreshToken: await createSession(user.id, familyId) };
}

export async function register(fullName: string, email: string, password: string): Promise<{ user: Account; tokens: TokenPair }> {
  const passwordHash = await bcrypt.hash(password, 12);
  try {
    const result = await pool.query<{ id: string }>(
      `INSERT INTO users(full_name, email, password_hash, role)
       VALUES ($1, $2, $3, 'customer') RETURNING id`,
      [fullName, email, passwordHash]
    );
    const user = await accountById(result.rows[0].id);
    if (!user) throw new AppError(500, 'AUTH_ERROR', 'Authentication operation failed');
    return { user, tokens: await pairFor(user) };
  } catch (error) {
    if (error instanceof Error && 'code' in error && (error as { code?: string }).code === '23505') {
      throw new AppError(409, 'EMAIL_IN_USE', 'An account with that email already exists');
    }
    throw error;
  }
}

export async function login(email: string, password: string): Promise<{ user: Account; tokens: TokenPair }> {
  const result = await pool.query<{ id: string; fullName: string; email: string; role: Role; isActive: boolean; passwordHash: string }>(
    `SELECT id, full_name AS "fullName", email, role, is_active AS "isActive", password_hash AS "passwordHash"
     FROM users WHERE email = $1`, [email]
  );
  const row = result.rows[0];
  if (!row || !(await bcrypt.compare(password, row.passwordHash))) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
  }
  if (!row.isActive) throw new AppError(401, 'ACCOUNT_INACTIVE', 'Account is inactive');
  const user: Account = { id: row.id, fullName: row.fullName, email: row.email, role: row.role, isActive: row.isActive };
  return { user, tokens: await pairFor(user) };
}

export async function refresh(rawToken: string): Promise<{ user: Account; tokens: TokenPair }> {
  const tokenHash = hashRefreshToken(rawToken);
  const rotated = await withTransaction(async (db) => {
    const result = await db.query<{ id: string; userId: string; familyId: string; expiresAt: Date; revokedAt: Date | null; isActive: boolean; fullName: string; email: string; role: Role }>(
      `SELECT s.id, s.user_id AS "userId", s.family_id AS "familyId", s.expires_at AS "expiresAt", s.revoked_at AS "revokedAt",
              u.is_active AS "isActive", u.full_name AS "fullName", u.email, u.role
       FROM refresh_sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1 FOR UPDATE`, [tokenHash]
    );
    const row = result.rows[0];
    if (!row || row.revokedAt || row.expiresAt.getTime() <= Date.now()) {
      if (row?.revokedAt) await db.query('UPDATE refresh_sessions SET revoked_at = COALESCE(revoked_at, now()) WHERE family_id = $1', [row.familyId]);
      return null;
    }
    if (!row.isActive) throw new AppError(401, 'ACCOUNT_INACTIVE', 'Account is inactive');
    const user: Account = { id: row.userId, fullName: row.fullName, email: row.email, role: row.role, isActive: row.isActive };
    const replacement = newRefreshToken();
    const replacementId = crypto.randomUUID();
    await db.query(
      `INSERT INTO refresh_sessions(id, user_id, family_id, token_hash, expires_at)
       VALUES ($1, $2, $3, $4, now() + ($5 * interval '1 second'))`,
      [replacementId, row.userId, row.familyId, hashRefreshToken(replacement), env.REFRESH_TOKEN_TTL_SECONDS]
    );
    await db.query('UPDATE refresh_sessions SET revoked_at = now(), replaced_by = $1 WHERE id = $2', [replacementId, row.id]);
    return { user, tokens: { accessToken: accessToken(user), refreshToken: replacement } };
  });
  if (!rotated) throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Refresh token is invalid or expired');
  return rotated;
}

export async function logout(rawToken?: string): Promise<void> {
  if (!rawToken) return;
  await pool.query('UPDATE refresh_sessions SET revoked_at = COALESCE(revoked_at, now()) WHERE token_hash = $1', [hashRefreshToken(rawToken)]);
}

export async function currentAccount(id: string): Promise<Account> {
  const user = await accountById(id);
  if (!user || !user.isActive) throw new AppError(401, 'ACCOUNT_INACTIVE', 'Account is inactive');
  return user;
}
