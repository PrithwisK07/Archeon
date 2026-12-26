import { createHash } from 'node:crypto';
import { z } from 'zod';
import { generateProject, isEditableFile, migrateDatabaseSql } from '@zero-dollar/compiler';
import { CanonicalIRSchema, type CanonicalIR } from '@zero-dollar/ir-core';
import { exportedDesign } from '../../exportedDesign';
import { HttpError } from '../http';
import { describeChanges } from './changes';
import { GitHubError, orNull, type GitHub } from './client';

/** Written into every repository. It says which project owns it and what the last export looked like. */
const MANIFEST_PATH = '.archeon/manifest.json';
const MIGRATIONS = 'prisma/migrations/';

const ManifestSchema = z.object({
  version: z.literal(1),
  projectId: z.string(),
  design: CanonicalIRSchema,
  /** Every file of the last export and its Git hash. */
  files: z.record(z.string(), z.string()),
});
type Manifest = z.infer<typeof ManifestSchema>;

export interface ExportRequest {
  projectId: string;
  projectName: string;
  repoName: string;
  isPrivate: boolean;
  ir: CanonicalIR;
  customFiles: Record<string, string>;
  commitMessage?: string;
  /** The user agreed to replace what an unrelated repository holds. */
  replaceContents: boolean;
}

export interface ExportResult {
  url: string;
  /** Null when the repository was already up to date. */
  commitMessage: string | null;
  /** What to check before running the new migration. */
  migrationWarnings: string[];
  /** Files that were changed on GitHub, so GitHub's version stayed. */
  keptFiles: string[];
}

interface Repository {
  full_name: string;
  html_url: string;
  default_branch: string;
  archived: boolean;
  permissions?: { push?: boolean };
}
interface TreeEntry {
  path: string;
  sha: string;
  type: string;
}

/** The hash Git gives a file with this content. */
const gitHash = (content: string) =>
  createHash('sha1').update(`blob ${Buffer.byteLength(content)}\0`).update(content).digest('hex');

const timestamp = (now: Date) => now.toISOString().replace(/\D/g, '').slice(0, 14);

async function readManifest(github: GitHub, repo: Repository, files: Map<string, string>): Promise<Manifest | null> {
  const sha = files.get(MANIFEST_PATH);
  if (!sha) return null;
  const blob = await github<{ content: string }>('GET', `/repos/${repo.full_name}/git/blobs/${sha}`);
  try {
    return ManifestSchema.parse(JSON.parse(Buffer.from(blob.content, 'base64').toString('utf8')));
  } catch {
    return null;
  }
}

/** The branch's last commit. A repository without commits gets a first one, because Git's API needs it. */
async function readHead(
  github: GitHub,
  repo: Repository,
  isNew: boolean
): Promise<{ head: string; isEmpty: boolean }> {
  const path = `/repos/${repo.full_name}/git/ref/heads/${encodeURIComponent(repo.default_branch)}`;
  const read = () => orNull(github<{ object: { sha: string } }>('GET', path), [404, 409]);
  let ref = await read();
  // GitHub creates the first commit of a new repository a moment after answering.
  for (let attempt = 0; !ref && isNew && attempt < 5; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
    ref = await read();
  }
  if (ref) return { head: ref.object.sha, isEmpty: isNew };
  const first = await github<{ commit: { sha: string } }>('PUT', `/repos/${repo.full_name}/contents/README.md`, {
    message: 'chore: start repository',
    content: '',
  });
  return { head: first.commit.sha, isEmpty: true };
}

export async function exportToGitHub(github: GitHub, request: ExportRequest, now = new Date()): Promise<ExportResult> {
  const { login } = await github<{ login: string }>('GET', '/user');

  let repo = await orNull(github<Repository>('GET', `/repos/${login}/${request.repoName}`));
  const isNew = repo === null;
  repo ??= await github<Repository>('POST', '/user/repos', {
    name: request.repoName,
    description: 'API designed in Archeon',
    private: request.isPrivate,
    auto_init: true,
  });
  if (repo.archived) throw new HttpError(409, `${repo.full_name} is archived on GitHub.`, 'REPO_ARCHIVED');
  if (repo.permissions?.push === false) {
    throw new HttpError(403, `This token can't write to ${repo.full_name}.`, 'GITHUB_PERMISSION');
  }

  const { head, isEmpty } = await readHead(github, repo, isNew);
  const commit = await github<{ tree: { sha: string } }>('GET', `/repos/${repo.full_name}/git/commits/${head}`);
  const tree = await github<{ tree: TreeEntry[]; truncated: boolean }>(
    'GET',
    `/repos/${repo.full_name}/git/trees/${commit.tree.sha}?recursive=1`
  );
  if (tree.truncated) {
    throw new HttpError(409, `${repo.full_name} has too many files to update safely.`, 'REPO_TOO_LARGE');
  }
  const current = new Map(tree.tree.filter((e) => e.type !== 'tree').map((e) => [e.path, e.sha]));

  const manifest = await readManifest(github, repo, current);
  const isOurs = manifest?.projectId === request.projectId;
  if (!isEmpty && !isOurs && current.size > 0 && !request.replaceContents) {
    throw new HttpError(
      409,
      `${repo.full_name} already exists and holds ${current.size} file(s) that this project did not create.`,
      'REPO_EXISTS',
      { repository: repo.full_name }
    );
  }

  const design = exportedDesign(request.ir);
  const previous = isOurs ? manifest : null;
  const migration = previous ? migrateDatabaseSql(previous.design, design) : null;
  const files = generateProject(design, {
    name: request.projectName,
    customFiles: request.customFiles,
    migrations: migration ? { [`${timestamp(now)}_update`]: migration.sql } : undefined,
  });

  // The user may work on their own files on GitHub too. Those edits win over ours.
  const keptFiles: string[] = [];
  const hashes: Record<string, string> = {};
  const changes: { path: string; mode: '100644'; type: 'blob'; content?: string; sha?: null }[] = [];
  for (const [path, content] of Object.entries(files)) {
    const hash = gitHash(content);
    const onGitHub = current.get(path);
    const exported = previous?.files[path];
    const changedThere = onGitHub !== undefined && onGitHub !== exported && onGitHub !== hash;
    if (previous && isEditableFile(path) && changedThere) {
      if (exported !== hash) keptFiles.push(path);
      if (exported !== undefined) hashes[path] = exported;
      continue;
    }
    hashes[path] = hash;
    if (onGitHub !== hash) changes.push({ path, mode: '100644', type: 'blob', content });
  }

  // Old migrations stay: databases remember which ones they have run.
  const stale = previous
    ? Object.keys(previous.files).filter((path) => !(path in files) && !path.startsWith(MIGRATIONS))
    : [...current.keys()].filter((path) => !(path in files) && path !== MANIFEST_PATH);
  for (const path of stale) {
    if (!current.has(path)) continue;
    if (previous && isEditableFile(path) && current.get(path) !== previous.files[path]) keptFiles.push(path);
    else changes.push({ path, mode: '100644', type: 'blob', sha: null });
  }
  for (const [path, hash] of Object.entries(previous?.files ?? {})) {
    if (path.startsWith(MIGRATIONS)) hashes[path] ??= hash;
  }

  const result = { url: repo.html_url, migrationWarnings: migration?.warnings ?? [], keptFiles };
  if (changes.length === 0) return { ...result, commitMessage: null };

  const newManifest: Manifest = { version: 1, projectId: request.projectId, design, files: hashes };
  changes.push({ path: MANIFEST_PATH, mode: '100644', type: 'blob', content: `${JSON.stringify(newManifest, null, 2)}\n` });

  const message = request.commitMessage || describeChanges(previous?.design ?? null, design);
  const newTree = await github<{ sha: string }>('POST', `/repos/${repo.full_name}/git/trees`, {
    base_tree: commit.tree.sha,
    tree: changes,
  });
  const newCommit = await github<{ sha: string }>('POST', `/repos/${repo.full_name}/git/commits`, {
    message,
    tree: newTree.sha,
    parents: [head],
  });
  try {
    await github('PATCH', `/repos/${repo.full_name}/git/refs/heads/${encodeURIComponent(repo.default_branch)}`, {
      sha: newCommit.sha,
      force: false,
    });
  } catch (error) {
    if (error instanceof GitHubError && /fast.forward/i.test(error.message)) {
      throw new HttpError(409, `Someone pushed to ${repo.full_name} at the same time. Try again.`, 'REPO_MOVED');
    }
    throw error;
  }
  return { ...result, commitMessage: message };
}
