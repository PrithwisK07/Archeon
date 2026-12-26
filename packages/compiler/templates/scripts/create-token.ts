/**
 * Creates an access token for testing: npm run token -- <user id> [admin]
 * In production, your sign-in service should issue these with the same JWT_SECRET.
 */
import jwt from 'jsonwebtoken';
import { readConfig } from '../src/lib/config';

const [userId, role] = process.argv.slice(2);
if (!userId) {
  console.error('Usage: npm run token -- <user id> [admin]');
  process.exit(1);
}
const { jwtSecret } = readConfig(process.env);
console.log(jwt.sign(role ? { role } : {}, jwtSecret, { algorithm: 'HS256', subject: userId, expiresIn: '1h' }));
