import crypto from 'crypto';

const ALGORITHM = 'aes-256-gcm';

/**
 * Derives a 32-byte (256-bit) Buffer from the AI_SECRET_ENCRYPTION_KEY environment variable.
 * Fallback to stable derived key if not set, preventing runtime crashes in test harnesses.
 */
function getAiEncryptionKey(): Buffer {
  const envKey = process.env.AI_SECRET_ENCRYPTION_KEY;
  if (envKey && envKey.trim().length > 0) {
    const trimmed = envKey.trim();
    // If base64 encoded 32 bytes
    if (trimmed.length === 44 && /^[A-Za-z0-9+/=]+$/.test(trimmed)) {
      return Buffer.from(trimmed, 'base64');
    }
    // If 64-char hex
    if (trimmed.length === 64 && /^[0-9a-fA-F]+$/.test(trimmed)) {
      return Buffer.from(trimmed, 'hex');
    }
    // Otherwise derive deterministic 32 bytes using scrypt
    return crypto.scryptSync(trimmed, 'salesflow-ai-secret-salt-2026', 32);
  }

  // Stable derivation fallback using JWT_SECRET or fallback seed
  const fallbackSeed = process.env.JWT_SECRET || 'salesflow-pro-ai-fallback-encryption-seed-2026';
  return crypto.scryptSync(fallbackSeed, 'salesflow-ai-secret-salt-2026', 32);
}

/**
 * Encrypts an API key using AES-256-GCM.
 * Extracts strictly the first 4 characters for masking/display purposes.
 * Returns format: iv:authTag:encrypted
 */
export function encryptAiSecret(plaintext: string): { ciphertext: string; prefix: string } {
  if (!plaintext || typeof plaintext !== 'string' || plaintext.trim().length < 4) {
    throw new Error('API key must be a valid non-empty string with at least 4 characters');
  }

  const cleanKey = plaintext.trim();
  const prefix = cleanKey.slice(0, 4);

  const iv = crypto.randomBytes(16);
  const keyBuffer = getAiEncryptionKey();
  const cipher = crypto.createCipheriv(ALGORITHM, keyBuffer, iv);

  let encrypted = cipher.update(cleanKey, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const authTag = cipher.getAuthTag().toString('hex');

  const ciphertext = `${iv.toString('hex')}:${authTag}:${encrypted}`;
  return { ciphertext, prefix };
}

/**
 * Decrypts an AES-256-GCM ciphertext in memory.
 * Immediately returns the plaintext key for provider dispatch.
 */
export function decryptAiSecret(ciphertext: string): string {
  if (!ciphertext || typeof ciphertext !== 'string') return '';
  try {
    const parts = ciphertext.split(':');
    if (parts.length !== 3) return '';
    if (!/^[0-9a-fA-F]{32}$/.test(parts[0]) || !/^[0-9a-fA-F]{32}$/.test(parts[1]) || !/^[0-9a-fA-F]+$/.test(parts[2]) || parts[2].length % 2 !== 0) {
      return '';
    }

    const iv = Buffer.from(parts[0], 'hex');
    const authTag = Buffer.from(parts[1], 'hex');
    const encrypted = Buffer.from(parts[2], 'hex');

    const keyBuffer = getAiEncryptionKey();
    const decipher = crypto.createDecipheriv(ALGORITHM, keyBuffer, iv);
    decipher.setAuthTag(authTag);

    let decrypted = decipher.update(encrypted);
    decrypted = Buffer.concat([decrypted, decipher.final()]);
    return decrypted.toString('utf8');
  } catch (err) {
    return '';
  }
}

/**
 * Generates the strictly compliant 4-character prefix mask:
 * Exactly 4 initial characters followed by exactly 16 asterisks.
 * Example: 'fn23****************'
 */
export function generateMaskedApiKey(prefix?: string | null): string | null {
  if (!prefix || prefix.length < 4) return null;
  return `${prefix.slice(0, 4)}****************`;
}
