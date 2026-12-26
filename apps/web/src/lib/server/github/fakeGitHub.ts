import { createHash } from 'node:crypto';

type Files = Record<string, string>;
interface Repo {
  commits: Map<string, { files: Files; parents: string[]; message: string }>;
  trees: Map<string, Files>;
  head: string | null;
  branch: string;
  private: boolean;
  archived: boolean;
  canPush: boolean;
}

const hash = (content: string) =>
  createHash('sha1').update(`blob ${Buffer.byteLength(content)}\0`).update(content).digest('hex');

/** An in-memory GitHub for tests: just the calls the export makes, with GitHub's own status codes. */
export class FakeGitHub {
  readonly repos = new Map<string, Repo>();
  readonly requests: string[] = [];
  /** Runs before a request is answered. Return a response to make it fail. */
  intercept?: (request: string) => Response | void;
  private counter = 0;

  add(name: string, files: Files | null, options: Partial<Repo> = {}): Repo {
    const repo: Repo = { commits: new Map(), trees: new Map(), head: null, branch: 'main', private: true, archived: false, canPush: true, ...options };
    this.repos.set(name.toLowerCase(), repo);
    if (files) this.push(repo, files, 'start');
    return repo;
  }

  push(repo: Repo, files: Files, message: string, parents = repo.head ? [repo.head] : []): string {
    const sha = `c${++this.counter}`;
    repo.commits.set(sha, { files, parents, message });
    repo.trees.set(`t${sha}`, files);
    return (repo.head = sha);
  }

  files(name: string): Files {
    const repo = this.repos.get(name.toLowerCase())!;
    return repo.commits.get(repo.head!)!.files;
  }

  readonly fetch = (async (url: string, init: RequestInit) => {
    const path = decodeURIComponent(String(url).replace('https://api.github.com', '').split('?')[0]);
    const request = `${init.method} ${path}`;
    this.requests.push(request);
    return this.intercept?.(request) ?? this.answer(request, init.body ? JSON.parse(String(init.body)) : {});
  }) as unknown as typeof fetch;

  private answer(request: string, body: any): Response {
    const ok = (value: unknown, status = 200) => Response.json(value, { status });
    const fail = (status: number, message: string) => Response.json({ message }, { status });
    const describe = (name: string, repo: Repo) => ({
      full_name: `me/${name}`, html_url: `https://github.com/me/${name}`, default_branch: repo.branch, archived: repo.archived, permissions: { push: repo.canPush },
    });
    if (request === 'GET /user') return ok({ login: 'me' });
    if (request === 'POST /user/repos') {
      if (this.repos.has(body.name.toLowerCase())) return fail(422, 'Repository creation failed. name already exists on this account');
      return ok(describe(body.name, this.add(body.name, body.auto_init ? { 'README.md': `# ${body.name}` } : null, { private: body.private })), 201);
    }
    const match = /^(\w+) \/repos\/me\/([^/]+)(\/.*)?$/.exec(request);
    const repo = match && this.repos.get(match[2].toLowerCase());
    if (!match || !repo) return fail(404, 'Not Found');
    const route = `${match[1]} ${match[3] ?? ''}`;
    const last = route.split('/').at(-1)!;

    if (route === 'GET ') return ok(describe(match[2], repo));
    if (route === `GET /git/ref/heads/${repo.branch}`) {
      return repo.head ? ok({ object: { sha: repo.head } }) : fail(409, 'Git Repository is empty.');
    }
    if (route === 'PUT /contents/README.md') return ok({ commit: { sha: this.push(repo, { 'README.md': '' }, body.message) } }, 201);
    if (route.startsWith('GET /git/commits/')) return ok({ tree: { sha: `t${last}` } });
    if (route.startsWith('GET /git/trees/')) {
      return ok({ truncated: false, tree: Object.entries(repo.trees.get(last)!).map(([path, content]) => ({ path, type: 'blob', sha: hash(content) })) });
    }
    if (route.startsWith('GET /git/blobs/')) {
      const content = [...repo.trees.values()].flatMap((files) => Object.values(files)).find((c) => hash(c) === last);
      return content === undefined ? fail(404, 'Not Found') : ok({ content: Buffer.from(content).toString('base64') });
    }
    if (route === 'POST /git/trees') {
      const files = { ...(body.base_tree ? repo.trees.get(body.base_tree)! : {}) };
      for (const entry of body.tree) {
        if (entry.sha === null) {
          if (!(entry.path in files)) return fail(422, 'GitRPC::BadObjectState');
          delete files[entry.path];
        } else files[entry.path] = entry.content;
      }
      const sha = `tree${++this.counter}`;
      repo.trees.set(sha, files);
      return ok({ sha }, 201);
    }
    if (route === 'POST /git/commits') {
      const sha = `c${++this.counter}`;
      const files = repo.trees.get(body.tree)!;
      repo.commits.set(sha, { files, parents: body.parents, message: body.message });
      repo.trees.set(`t${sha}`, files);
      return ok({ sha }, 201);
    }
    if (route === `PATCH /git/refs/heads/${repo.branch}`) {
      if (body.force) return fail(400, 'The export must never force a push.');
      if (!repo.commits.get(body.sha)!.parents.includes(repo.head!)) return fail(422, 'Update is not a fast forward');
      repo.head = body.sha;
      return ok({});
    }
    return fail(404, 'Not Found');
  }
}
