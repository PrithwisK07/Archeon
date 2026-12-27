# Archeon

Design a PostgreSQL database on a canvas, with or without AI, and export a complete Express and
Prisma API for it.

## Run it

Needs Node 20 or later and pnpm 9.

1. `pnpm install`
2. Create a Supabase project. In its SQL editor, run every file in `supabase/migrations`, in order.
   They also upgrade an existing database, keeping every project.
3. `cp apps/web/.env.example apps/web/.env.local` and fill it in.
4. `cd apps/web && pnpm next dev`, then open http://localhost:3000.

| Variable | Needed for |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Everything |
| `GITHUB_TOKEN_SECRET` | "Connect GitHub". Without it, personal access tokens still work. |
| `GROQ_API_KEY` or `GEMINI_API_KEY` | AI features |
| `NEXT_PUBLIC_REALTIME_MESSAGES_PER_SECOND` | Optional. Your Supabase plan's limit, 100 by default. A higher one makes cursors smoother with many people. |

In Supabase, under Authentication > URL Configuration, allow `<your site>/auth/callback**`, so that
people who open a share link come back to it after signing in.

## How it is built

- `packages/ir-core`: the design format and its rules. `applyActions` is the only way a design
  changes, for people and AI alike: all actions apply or none do, and a broken result is refused.
- `packages/compiler`: turns a design into SQL, migrations, a Prisma schema and the API project.
- `apps/web`: the Next.js editor. The AI and GitHub code runs on the server, in `src/lib/server`.

`packages/ir-core/src/contract.ts` holds the API's request rules. It is copied into every exported
project, so the playground and the exported API give the same answers. After changing it or anything
in `packages/compiler/templates`, run `pnpm --filter @zero-dollar/compiler embed`.

## Working together

Owners share a project with a view link or an edit link. The rules are in
`supabase/migrations/20261228000000_collaboration.sql`, and apply whatever a browser sends.

- Shared state is one document (`store/projectDocument.ts`), and `change` in the store is the only
  way to edit it. An edit is a function of the document. It runs at once, and again on top of any
  edit that reached the database first, so it is always checked against what it lands on. Write
  edits that work from the document they are given, not from what was on screen.
- `commit_change` in the database puts edits in one order. `lib/collab/syncEngine.ts` keeps each
  browser in step with it, and works without the live connection too, only slower.
- Cursors, drags and presence (`lib/collab/liveChannel.ts`) go between browsers and are not stored.
- The database decides who may read and write. The schema rules run in the browsers, and again on
  the server before an export.

## Check it

`pnpm typecheck` and `pnpm test`. The tests run generated SQL on a real PostgreSQL (PGlite), start
exported APIs and compare their answers with the playground.
