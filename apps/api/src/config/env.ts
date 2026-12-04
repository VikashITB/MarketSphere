import path from 'node:path';
import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config({ path: path.resolve(__dirname, '../../../../.env') });

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  DATABASE_URL_TEST: z.string().min(1).optional(),
  SEED_PASSWORD: z.string().min(8).optional(),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development')
});

export const env = schema.parse(process.env);

export function requireSeedPassword(): string {
  return z.string().min(8, 'SEED_PASSWORD must be at least 8 characters').parse(env.SEED_PASSWORD);
}
