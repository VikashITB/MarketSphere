import path from 'node:path';
import fs from 'node:fs';
import dotenv from 'dotenv';
import { z } from 'zod';

const envFile = [
  path.resolve(process.cwd(), '.env'),
  path.resolve(__dirname, '../../../../.env'),
  path.resolve(__dirname, '../../../../../.env')
].find((candidate) => fs.existsSync(candidate));
dotenv.config({ path: envFile });

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  DATABASE_URL_TEST: z.string().min(1).optional(),
  SEED_PASSWORD: z.string().min(8).optional(),
  JWT_ACCESS_SECRET: z.string().min(32),
  JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().positive().default(900),
  REFRESH_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(604800),
  RESERVATION_TTL_SECONDS: z.coerce.number().int().positive().default(900),
  RESERVATION_WORKER_INTERVAL_MS: z.coerce.number().int().positive().default(60000),
  RESERVATION_WORKER_BATCH_SIZE: z.coerce.number().int().positive().max(500).default(100),
  MOCK_PAYMENT_WEBHOOK_SECRET: z.string().min(16),
  PAYMENT_MOCK_API_KEY: z.string().min(16).default('local-payment-mock-api-key-change-me'),
  COMMISSION_SERVICE_URL: z.string().url().default('http://127.0.0.1:8000'),
  COMMISSION_SERVICE_TIMEOUT_MS: z.coerce.number().int().positive().max(5000).default(300),
  RECOMMENDATION_SERVICE_URL: z.string().url().default('http://127.0.0.1:8000'),
  RECOMMENDATION_SERVICE_TIMEOUT_MS: z.coerce.number().int().positive().max(5000).default(300),
  ANALYTICS_API_KEY: z.string().min(16).optional(),
  MOCK_PAYMENT_API_URL: z.string().url().default('http://127.0.0.1:3000'),
  PAYMENT_MOCK_SERVICE_URL: z.string().url().default('http://127.0.0.1:3002'),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development')
});

export const env = schema.parse(process.env);

export function requireSeedPassword(): string {
  return z.string().min(8, 'SEED_PASSWORD must be at least 8 characters').parse(env.SEED_PASSWORD);
}
