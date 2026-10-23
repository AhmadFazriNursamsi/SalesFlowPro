import dotenv from 'dotenv';
import path from 'path';

// Force dotenv to load from root and backend to ensure no missing vars
dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../.env') });

const dbName = process.env.DB_NAME;
if (!dbName || dbName !== 'db_salesflow_pro' && dbName !== 'db_salesflow_pro_test') {
  console.error(`[Startup Error] DB_NAME is required and must be db_salesflow_pro. Current value: ${dbName}`);
  process.exit(1);
}

const rawTtl = Number(process.env.AUTH_SESSION_TTL_HOURS);
const parsedTtl = (!isNaN(rawTtl) && rawTtl > 0 && Number.isInteger(rawTtl)) ? rawTtl : 24;

export const env = {
  PORT: process.env.PORT || 5000,
  DB_HOST: process.env.DB_HOST || '127.0.0.1',
  DB_PORT: Number(process.env.DB_PORT) || 3306,
  DB_USER: process.env.DB_USER || 'root',
  DB_PASSWORD: process.env.DB_PASSWORD || '',
  DB_NAME: dbName,
  AUTH_SESSION_TTL_HOURS: parsedTtl,
  APP_URL: process.env.APP_URL || process.env.FRONTEND_URL || 'https://salesflow.aplikasi-big.com',
  CORS_ORIGIN: process.env.CORS_ORIGIN || '',
  // AI Provider Secrets (Server-side only, never sent to client or database)
  AI_SECRET_ENCRYPTION_KEY: process.env.AI_SECRET_ENCRYPTION_KEY || '',
  GEMINI_API_KEY: process.env.GEMINI_API_KEY || '',
  OPENAI_API_KEY: process.env.OPENAI_API_KEY || '',
  ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY || '',
};

export const getProviderApiKey = (providerCode: string): string | null => {
  const code = (providerCode || '').toUpperCase().trim();
  if (code === 'GEMINI') return process.env.GEMINI_API_KEY || env.GEMINI_API_KEY || null;
  if (code === 'OPENAI') return process.env.OPENAI_API_KEY || env.OPENAI_API_KEY || null;
  if (code === 'ANTHROPIC') return process.env.ANTHROPIC_API_KEY || env.ANTHROPIC_API_KEY || null;
  return null;
};

export const hasProviderApiKey = (providerCode: string): boolean => {
  const key = getProviderApiKey(providerCode);
  return Boolean(key && key.trim().length > 0 && !key.includes('your_') && !key.includes('_key_here'));
};
