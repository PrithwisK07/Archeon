import { beforeEach, describe, expect, it } from 'vitest';
import { applyActions, type CanonicalIR, type SchemaAction } from '@zero-dollar/ir-core';
import { createDatabaseSql } from '@zero-dollar/compiler';
import { field, id, link, schema, table } from '../../../../../../packages/ir-core/test/build';
import { assertFilesParse } from '../checkCode';
import { createGitHub } from './client';
import { exportToGitHub, type ExportRequest } from './exportProject';
import { FakeGitHub } from './fakeGitHub';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const MANIFEST = '.archeon/manifest.json';
const MY_ROUTES = 'src/routes/post.routes.ts';

let hub: FakeGitHub;
let clock: number;
beforeEach(() => {
  hub = new FakeGitHub();
  clock = Date.UTC(2026, 11, 27);
});

const blog = () => {
  const ir = schema([table('User', id(), field('email')), table('Post', id(), field('user_id', 'uuid'))], [link('User.id', 'Post.user_id')]);
  ir.entities[0].seedData = [{ id: '1', email: 'private@example.com' }];
  return ir;
};
const change = (ir: CanonicalIR, ...actions: SchemaAction[]) => applyActions(ir, actions).ir;
const push = (request: Partial<ExportRequest> = {}) =>
  exportToGitHub(
    createGitHub('token', hub.fetch),
    { projectId: PROJECT, projectName: 'Blog', repoName: 'blog', isPrivate: true, ir: blog(), customFiles: {}, replaceContents: false, ...request },
    new Date((clock += 1000))
  );
const edit = (files: Record<string, string>) => {
  const repo = hub.repos.get('blog')!;
  hub.push(repo, { ...hub.files('blog'), ...files }, 'by hand');
};
const migrations = () => Object.keys(hub.files('blog')).filter((p) => p.endsWith('migration.sql'));

describe('a first export', () => {
  it('creates the repository with every file and no sample rows', async () => {
    const result = await push();
    expect(result).toEqual({ url: 'https://github.com/me/blog', commitMessage: 'feat: create the API', migrationWarnings: [], keptFiles: [] });
    const files = hub.files('blog');
    expect(files['prisma/migrations/0_init/migration.sql']).toBe(createDatabaseSql(blog()));
    expect(files['README.md']).toContain('# Blog');
    expect(Object.keys(files)).not.toContain('.env');
    expect(JSON.stringify(files)).not.toContain('private@example.com');
  });

  it('fills an empty repository', async () => {
    hub.add('blog', null, { branch: 'trunk' });
    await push();
    expect(hub.files('blog')).toHaveProperty(['src/server.ts']);
  });

  it('asks before touching a repository it did not create', async () => {
    hub.add('blog', { 'index.html': 'my site', 'src/services/old.ts': 'x' });
    await expect(push()).rejects.toMatchObject({ status: 409, code: 'REPO_EXISTS', details: { repository: 'me/blog' } });
    expect(hub.requests.filter((r) => !r.startsWith('GET'))).toEqual([]);

    await push({ replaceContents: true });
    expect(hub.files('blog')).not.toHaveProperty(['index.html']);
    expect(hub.files('blog')).not.toHaveProperty(['src/services/old.ts']);
    expect(hub.repos.get('blog')!.commits.get('c1')!.files).toHaveProperty(['index.html']);
  });

  it("asks before replacing another project's export", async () => {
    await push();
    await expect(push({ projectId: 'other' })).rejects.toMatchObject({ code: 'REPO_EXISTS' });
  });
});

describe('a later export', () => {
  it('commits nothing when nothing changed', async () => {
    await push();
    const { head } = hub.repos.get('blog')!;
    const moved = blog();
    moved.entities[0].seedData = [];
    expect(await push({ ir: moved })).toMatchObject({ commitMessage: null });
    expect(hub.repos.get('blog')!.head).toBe(head);
  });

  it('adds a migration, keeps the old ones and removes files of deleted tables', async () => {
    await push();
    const ir = change(blog(), { action: 'REMOVE_ENTITY', targetEntity: 'Post' }, { action: 'ADD_FIELD', targetEntity: 'User', payload: field('age', 'integer', { nullable: true, isPrimaryKey: false }) as never });
    const result = await push({ ir });
    expect(result.commitMessage).toBe('feat: remove Post; change User');
    expect(result.migrationWarnings.join()).toContain('Deletes table "Post"');
    expect(migrations()).toEqual(['prisma/migrations/0_init/migration.sql', 'prisma/migrations/20261227000002_update/migration.sql']);
    expect(hub.files('blog')[migrations()[1]]).toMatch(/DROP TABLE "Post"[\s\S]*ADD COLUMN "age"/);
    expect(hub.files('blog')).not.toHaveProperty([MY_ROUTES]);

    await push({ ir: change(ir, { action: 'REMOVE_FIELD', targetEntity: 'User', targetField: 'age' }) });
    expect(migrations()).toHaveLength(3);
    expect(hub.files('blog')[migrations()[0]]).toBe(createDatabaseSql(blog()));
  });

  it('keeps files the user added and work done on GitHub', async () => {
    await push();
    edit({ 'docs/notes.md': 'mine', [MY_ROUTES]: '// edited on GitHub', 'src/server.ts': 'broken' });
    expect((await push()).keptFiles).toEqual([]);
    expect(hub.files('blog')).toMatchObject({ 'docs/notes.md': 'mine', [MY_ROUTES]: '// edited on GitHub' });
    expect(hub.files('blog')['src/server.ts']).toContain('listen');

    // Changed in both places: say so, every time, rather than pick silently.
    const customFiles = { [MY_ROUTES]: '// edited in Archeon' };
    expect((await push({ customFiles })).keptFiles).toEqual([MY_ROUTES]);
    expect((await push({ customFiles })).keptFiles).toEqual([MY_ROUTES]);
    expect(hub.files('blog')[MY_ROUTES]).toBe('// edited on GitHub');

    const ir = change(blog(), { action: 'REMOVE_ENTITY', targetEntity: 'Post' });
    expect((await push({ ir })).keptFiles).toEqual([MY_ROUTES]);
  });

  it("sends the user's code and takes later versions of it", async () => {
    await push({ customFiles: { [MY_ROUTES]: '// one' } });
    await push({ customFiles: { [MY_ROUTES]: '// two' } });
    expect(hub.files('blog')[MY_ROUTES]).toBe('// two');
  });
});

describe('when GitHub refuses', () => {
  it.each([
    ['GET /user', 401, 'GITHUB_TOKEN'],
    ['POST /user/repos', 403, 'GITHUB_ERROR'],
    ['POST /repos/me/blog/git/trees', 500, 'GITHUB_ERROR'],
    ['POST /repos/me/blog/git/commits', 422, 'GITHUB_ERROR'],
    ['PATCH /repos/me/blog/git/refs/heads/main', 403, 'GITHUB_ERROR'],
  ])('%s with %i, it fails instead of claiming success', async (failing, status, code) => {
    hub.intercept = (request) => (request === failing ? Response.json({ message: 'No' }, { status }) : undefined);
    await expect(push()).rejects.toMatchObject({ code });
  });

  it('never overwrites a push that lands at the same moment', async () => {
    await push();
    hub.intercept = (request) => {
      if (request.startsWith('PATCH')) edit({ 'theirs.txt': 'x' });
    };
    await expect(push({ projectName: 'Renamed' })).rejects.toMatchObject({ status: 409, code: 'REPO_MOVED' });
    expect(hub.files('blog')).toHaveProperty(['theirs.txt']);
  });

  it('explains archived and read-only repositories', async () => {
    hub.add('blog', { a: '' }, { archived: true });
    await expect(push()).rejects.toMatchObject({ code: 'REPO_ARCHIVED' });
    hub.add('blog', { a: '' }, { canPush: false });
    await expect(push()).rejects.toMatchObject({ code: 'GITHUB_PERMISSION' });
  });
});

it('reports broken code with its place', () => {
  assertFilesParse({ [MY_ROUTES]: 'export const a: number = 1;' });
  expect(() => assertFilesParse({ [MY_ROUTES]: 'const a = 1;\nconst b = {;' })).toThrow(/post\.routes\.ts, line 2/);
});
