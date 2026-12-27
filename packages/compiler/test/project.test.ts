import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import jwt from 'jsonwebtoken';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { applyActions, handleApiRequest, primaryKeyOf, tableContract, type ApiRequest, type CanonicalIR, type Row } from '@zero-dollar/ir-core';
import { render } from '../scripts/embed-templates.mjs';
import { createDatabaseSql, generateProject, isEditableFile, moveCustomFiles } from '../src';
import { TEMPLATES } from '../src/templates';
import { field, id, link, random, randomSchema, samples, schema, table } from './schemas';

/**
 * Builds exported projects and runs them for real: TypeScript, Express, Prisma Client and
 * PostgreSQL (PGlite over a socket). Nothing is mocked.
 */
const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = join(root, 'node_modules/.archeon-test');
const SECRET = 'test-secret-test-secret-test-secret!';
const PORT = 45_871;
const DB_PORT = 45_872;

const bin = (pkg: string, path: string) => join(dirname(require.resolve(`${pkg}/package.json`)), path);
function runTool(name: string, script: string, args: string[]) {
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd: dir,
    encoding: 'utf8',
    // `prisma generate` insists on this binary but does not run it.
    env: { ...process.env, PRISMA_SCHEMA_ENGINE_BINARY: process.execPath, DATABASE_URL: 'postgresql://localhost/x' },
  });
  if (result.status !== 0) throw new Error(`${name} failed:\n${result.stdout}\n${result.stderr}`);
}

function writeProject(ir: CanonicalIR, customFiles = {}) {
  rmSync(dir, { recursive: true, force: true });
  for (const [path, content] of Object.entries(generateProject(ir, { name: 'Test shop', customFiles }))) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  runTool('prisma generate', bin('prisma', 'build/index.js'), ['generate']);
}
const build = () => runTool('tsc', bin('typescript', 'bin/tsc'), ['--noEmit']);

let db: PGlite | undefined;
let socket: PGLiteSocketServer | undefined;
let server: ChildProcess | undefined;
let log = '';

async function start(ir: CanonicalIR, customFiles = {}) {
  writeProject(ir, customFiles);
  db = new PGlite();
  await db.exec(createDatabaseSql(ir));
  socket = new PGLiteSocketServer({ db, port: DB_PORT, host: '127.0.0.1', maxConnections: 20 });
  await socket.start();
  log = '';
  server = spawn(process.execPath, ['--import', require.resolve('tsx'), 'src/server.ts'], {
    cwd: dir,
    env: { ...process.env, PORT: String(PORT), JWT_SECRET: SECRET, REQUESTS_PER_MINUTE: '100000', DATABASE_URL: `postgresql://postgres@127.0.0.1:${DB_PORT}/postgres` },
  });
  server.stdout!.on('data', (d) => (log += d));
  server.stderr!.on('data', (d) => (log += d));
  for (let i = 0; i < 200; i++) {
    if (await fetch(`http://127.0.0.1:${PORT}/health`).then((r) => r.ok, () => false)) return;
    if (server.exitCode !== null) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`The API did not start:\n${log}`);
}

async function stop() {
  if (server && server.exitCode === null) {
    const gone = new Promise((r) => server!.once('exit', r));
    server.kill('SIGKILL');
    await gone;
  }
  await socket?.stop();
  await db?.close();
  server = socket = db = undefined;
}
afterEach(stop);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const token = (claims: object = {}, options: jwt.SignOptions = {}) => jwt.sign(claims, SECRET, { subject: 'user-1', expiresIn: '5m', ...options });
async function call(method: string, path: string, { body, auth = token() }: { body?: unknown; auth?: string | null } = {}) {
  const response = await fetch(`http://127.0.0.1:${PORT}${path}`, {
    method,
    headers: { ...(auth ? { Authorization: `Bearer ${auth}` } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as any };
}

it('has templates that match their source files', () => {
  expect(render()).toContain(JSON.stringify(TEMPLATES, null, 2));
});

describe('every sample project', () => {
  it.each(Object.entries(samples))('%s compiles in strict mode', (_name, make) => {
    writeProject(make());
    build();
  });
});

describe('a running API', () => {
  const shop = () =>
    applyActions(
      schema(
        [
          table('User', id(), field('email', 'string', { unique: true }), field('passwordHash'), field('is_admin', 'boolean', { defaultValue: false })),
          table('OrderItem', id(), field('user_id', 'uuid'), field('price', 'number'), field('note', 'string', { nullable: true })),
        ],
        [link('User.id', 'OrderItem.user_id')]
      ),
      [{ action: 'ADD_ENDPOINT', payload: { path: '/orders/:id/pay', method: 'POST', middlewares: [] } }, { action: 'ADD_ENDPOINT', payload: { path: '/status', method: 'GET', middlewares: ['public'] } }]
    ).ir;

  it('survives bad requests, needs sign-in and protects sensitive columns', async () => {
    await start(shop());
    const user = { email: 'a@x.com', passwordHash: 'h' };

    // Signed out, forged and expired tokens.
    expect((await call('GET', '/v1/user', { auth: null })).status).toBe(401);
    expect((await call('GET', '/v1/user', { auth: jwt.sign({}, 'x'.repeat(40), { subject: 'u' }) })).status).toBe(401);
    expect((await call('GET', '/v1/user', { auth: jwt.sign({ sub: 'u', role: 'admin' }, null as never, { algorithm: 'none' }) })).status).toBe(401);
    expect((await call('GET', '/v1/user', { auth: token({}, { expiresIn: -5 }) })).status).toBe(401);

    const created = await call('POST', '/v1/user', { body: user });
    expect(created).toMatchObject({ status: 201, body: { data: { email: 'a@x.com', is_admin: false } } });
    expect(created.body.data).not.toHaveProperty('passwordHash');

    // Regression: a duplicate used to stop the whole server.
    expect(await call('POST', '/v1/user', { body: user })).toMatchObject({ status: 409, body: { error: { code: 'CONFLICT' } } });
    expect((await call('PUT', `/v1/user/${created.body.data.id}`, { body: { is_admin: true } })).status).toBe(403);
    expect((await call('PUT', `/v1/user/${created.body.data.id}`, { body: { is_admin: true }, auth: token({ role: 'admin' }) })).body.data.is_admin).toBe(true);
    expect((await call('DELETE', '/v1/user/00000000-0000-4000-8000-000000000000')).status).toBe(404);
    expect((await call('GET', '/v1/user/not-a-uuid')).status).toBe(400);
    expect((await call('POST', '/v1/user', { body: '{broken' })).status).toBe(400);
    expect((await call('GET', '/nope')).status).toBe(404);

    // Regression: `prisma.orderitem` did not exist.
    const item = { user_id: created.body.data.id, price: 129.99, note: '50% off' };
    expect((await call('POST', '/v1/orderitem', { body: item })).body.data).toMatchObject({ price: 129.99, note: '50% off' });
    await call('POST', '/v1/orderitem', { body: { ...item, note: '5000 off' } });
    expect((await call('GET', '/v1/orderitem?note=50%25%20OFF')).body).toMatchObject({ total: 1 });
    expect((await call('DELETE', `/v1/user/${created.body.data.id}`)).body.error.code).toBe('FOREIGN_KEY');

    expect((await call('POST', '/orders/1/pay', { auth: null })).status).toBe(401);
    expect((await call('POST', '/orders/1/pay')).status).toBe(501);
    expect((await call('GET', '/status', { auth: null })).status).toBe(501);
    expect((await call('GET', '/health', { auth: null })).status).toBe(200);
    expect(log).not.toMatch(/failed:/);
  });

  it('uses the files the user edited, and only those', async () => {
    await start(shop(), {
      'src/access.ts': `import type { Caller } from './lib/auth';\nexport type Action = 'list' | 'read' | 'create' | 'update' | 'delete';\nexport const canAccess = (c: Caller, action: Action, _t: string) => action !== 'delete' || c.isAdmin;\n`,
      'src/routes/orderitem.routes.ts': `import { Router } from 'express';\nimport { greet } from '../custom/greet';\nexport const router = Router();\nrouter.get('/latest', (_req, res) => { res.json({ data: greet() }); });\n`,
      'src/custom/greet.ts': `export const greet = () => 'hello';\n`,
      'src/lib/auth.ts': 'broken on purpose',
      'src/custom/../../escape.ts': 'broken on purpose',
    });
    expect((await call('GET', '/v1/orderitem/latest')).body).toEqual({ data: 'hello' });
    expect((await call('DELETE', '/v1/user/00000000-0000-4000-8000-000000000000')).status).toBe(403);
    expect((await call('DELETE', '/v1/user/00000000-0000-4000-8000-000000000000', { auth: token({ role: 'admin' }) })).status).toBe(404);
  });

  it('refuses to start without a strong secret', () => {
    writeProject(shop());
    const result = spawnSync(process.execPath, ['--import', require.resolve('tsx'), 'src/server.ts'], { cwd: dir, encoding: 'utf8', env: { ...process.env, DATABASE_URL: 'x', JWT_SECRET: 'short' } });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('at least 32 characters');
  });
});

describe('the playground and the exported API', () => {
  /** Sends the same requests to both and expects the same answers and the same rows. */
  async function compare(seed: number, make: () => CanonicalIR, requests: number) {
    let ir = make();
    await start(ir);
    const r = random(seed);
    const statuses: Record<number, number> = {};
    const uuid = (n: number) => `0000000${n}-0000-4000-8000-000000000000`;

    for (let step = 0; step < requests; step++) {
      const entity = r.pick(ir.entities);
      const contract = tableContract(ir, entity.name);
      const value = (type: string, values?: string[]): unknown => {
        const n = r.int(4);
        if (r.chance(0.06)) return r.pick([null, 'x', -1, 1.5, true, {}, [], '', 'banana', 2 ** 40]);
        return { string: values ? r.pick(values) : `v${n}%`, integer: n, number: n + 0.25, boolean: n > 1, uuid: uuid(n), datetime: `2026-01-0${n + 1}`, json: { n } }[type];
      };
      const body = () => Object.fromEntries([
        ...contract.columns.filter((c) => r.chance(c.assigned ? 0.05 : 0.9)).map((c) => [c.name, value(c.type, c.values)]),
        ...(r.chance(0.04) ? [['unknown_column', 1]] : []),
      ]);
      const rows = entity.seedData ?? [];
      const existing = rows.length > 0 && r.chance(0.85) ? r.pick(rows) : null;
      const key = primaryKeyOf(entity).map((k) => String(existing?.[k] ?? value(contract.columns.find((c) => c.name === k)!.type))).join('::');
      const c = r.pick(contract.columns);
      const query = r.chance(0.5) ? {} : { [c.name]: String(value(c.type, c.values)), ...(r.chance(0.3) ? { limit: String(r.int(4)), offset: String(r.int(3)) } : {}) };
      const isAdmin = r.chance(0.5);
      const request = r.pick<() => ApiRequest>([
        () => ({ method: 'GET', table: entity.name, query }),
        () => ({ method: 'GET', table: entity.name, key }),
        () => ({ method: 'POST', table: entity.name, body: body() }),
        () => ({ method: 'POST', table: entity.name, body: body() }),
        () => { const patch = body(); if (r.chance(0.8)) contract.key.forEach((k) => delete patch[k]); return { method: 'PUT', table: entity.name, key, body: patch }; },
        () => ({ method: 'DELETE', table: entity.name, key }),
      ])();
      // An empty path segment is the list route, so it is not a key.
      if (request.key === '') continue;

      const path = `/v1/${entity.name.toLowerCase()}${request.key === undefined ? '' : `/${encodeURIComponent(request.key)}`}${request.query ? `?${new URLSearchParams(request.query as Record<string, string>)}` : ''}`;
      const actual = await call(request.method, path, { body: request.body, auth: token(isAdmin ? { role: 'admin' } : {}) });

      // Generated IDs and times differ, so the playground is given the ones the database chose.
      const chosen = actual.status === 201 ? (actual.body.data as Row) : {};
      const generated = contract.columns.filter((col) => col.hasDefault && request.method === 'POST' && !(col.name in (request.body as Row)));
      if (request.method === 'POST' && actual.status === 201 && generated.some((g) => g.hidden)) break;
      const predicted = handleApiRequest(ir, { ...request, isAdmin });
      const label = `seed ${seed}, step ${step}: ${request.method} ${path} ${JSON.stringify(request.body)} admin=${isAdmin}\nAPI: ${JSON.stringify(actual.body)}\nplayground: ${JSON.stringify(predicted.body)}`;
      // PostgreSQL skips numbers after a failed insert, so a row that points at its own new number can't be predicted.
      const made = ir !== predicted.ir ? predicted.ir.entities.find((e) => e.name === entity.name)!.seedData!.at(-1) : undefined;
      const pointsAtItself = ir.relations.some((rel) =>
        rel.sourceEntity === entity.name && rel.targetEntity === entity.name &&
        generated.some((g) => g.name === rel.sourceField) && made?.[rel.targetField] === made?.[rel.sourceField]);
      if (request.method === 'POST' && actual.status === 409 && predicted.status === 201 && pointsAtItself) continue;
      expect(predicted.status, label).toBe(actual.status);
      statuses[actual.status] = (statuses[actual.status] ?? 0) + 1;

      if (actual.status >= 400) {
        expect((predicted.body as any).error.code, label).toBe(actual.body.error.code);
        continue;
      }
      ir = predicted.ir;
      if (request.method === 'POST' && generated.length > 0) {
        const target = ir.entities.find((e) => e.name === entity.name)!;
        generated.forEach((g) => (target.seedData!.at(-1)![g.name] = chosen[g.name]));
      } else {
        expect(predicted.body, label).toEqual(actual.body);
      }
    }
    expect(server!.exitCode).toBeNull();
    expect(log, 'unexpected server errors').not.toMatch(/failed:/);
    return statuses;
  }

  it.each(['SQL keywords as names', 'every referential action', 'one-to-one, many-to-many and self links', 'composite keys', 'every type, default and index'])(
    'agree on random requests: %s',
    async (name) => {
      const statuses = await compare(name.length, samples[name], 250);
      expect(statuses[201]).toBeGreaterThan(5);
      expect((statuses[400] ?? 0) + (statuses[409] ?? 0)).toBeGreaterThan(5);
    }
  );

  it('agree on random designs', async () => {
    for (let seed = 1; seed <= 12; seed++) {
      const make = () => randomSchema(seed);
      if (make().entities.length === 0) continue;
      await compare(seed, make, 120);
      await stop();
    }
  });
});

describe('user files', () => {
  it('can only be the editable ones', () => {
    expect(['src/access.ts', 'src/extensions.ts', 'src/routes/a.routes.ts', 'src/handlers/x.ts', 'src/custom/a/b.ts'].every(isEditableFile)).toBe(true);
    expect(['src/server.ts', 'package.json', '.env', 'src/lib/auth.ts', 'src/custom/../lib/auth.ts', 'src/custom/.env.ts', '/src/access.ts', '.github/workflows/x.yml'].some(isEditableFile)).toBe(false);
  });

  it('follow a renamed table', () => {
    const before = schema([table('Post', id())]);
    const after = applyActions(before, [{ action: 'UPDATE_ENTITY', targetEntity: 'Post', payload: { name: 'Article' } }]).ir;
    const files = { 'src/routes/post.routes.ts': '// mine', 'src/access.ts': '// a' };
    expect(moveCustomFiles(files, before, after)).toEqual({ 'src/routes/article.routes.ts': '// mine', 'src/access.ts': '// a' });
    expect(moveCustomFiles(files, before, before)).toBe(files);
    expect(moveCustomFiles(moveCustomFiles(files, before, after), after, before)).toEqual(files);
  });

  it('stay with their endpoint when two would share a file name', () => {
    const endpoint = (path: string) => ({ method: 'GET' as const, path, middlewares: [] });
    const before = { ...schema([table('Post', id())]), endpoints: [endpoint('/a/b'), endpoint('/a-b')] };
    const after = { ...before, endpoints: [endpoint('/a-b')] };
    const files = { 'src/handlers/get-a-b.ts': '// first', 'src/handlers/get-a-b2.ts': '// second' };
    expect(Object.keys(generateProject(before, { name: 'x' })).filter((p) => p.includes('handlers'))).toEqual(Object.keys(files));
    expect(moveCustomFiles(files, before, after)).toEqual({ 'src/handlers/get-a-b.ts': '// second' });
  });
});
