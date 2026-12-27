export interface Config {
  port: number;
  jwtSecret: string;
  requestsPerMinute: number;
  /** How many proxies in front of the API to trust for the caller's address. */
  trustProxy: number;
}

function wholeNumber(name: string, text: string | undefined, fallback: number): number {
  if (text === undefined || text === '') return fallback;
  const value = Number(text);
  if (!Number.isInteger(value) || value < 0) throw new Error(`${name} must be a whole number.`);
  return value;
}

/** Fails at startup, with a clear message, instead of on the first request. */
export function readConfig(env: NodeJS.ProcessEnv): Config {
  if (!env.DATABASE_URL) throw new Error('DATABASE_URL is not set. See .env.example.');
  if (!env.JWT_SECRET || env.JWT_SECRET.length < 32) {
    throw new Error('JWT_SECRET must be at least 32 characters. Create one with: openssl rand -hex 32');
  }
  return {
    port: wholeNumber('PORT', env.PORT, 3000),
    jwtSecret: env.JWT_SECRET,
    requestsPerMinute: wholeNumber('REQUESTS_PER_MINUTE', env.REQUESTS_PER_MINUTE, 300),
    trustProxy: wholeNumber('TRUST_PROXY', env.TRUST_PROXY, 0),
  };
}
