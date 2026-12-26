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

## How it is built

- `packages/ir-core`: the design format and its rules. `applyActions` is the only way a design
  changes, for people and AI alike: all actions apply or none do, and a broken result is refused.
- `packages/compiler`: turns a design into SQL, migrations, a Prisma schema and the API project.
- `apps/web`: the Next.js editor. The AI and GitHub code runs on the server, in `src/lib/server`.

`packages/ir-core/src/contract.ts` holds the API's request rules. It is copied into every exported
project, so the playground and the exported API give the same answers. After changing it or anything
in `packages/compiler/templates`, run `pnpm --filter @zero-dollar/compiler embed`.

## Check it

`pnpm typecheck` and `pnpm test`. The tests run generated SQL on a real PostgreSQL (PGlite), start
exported APIs and compare their answers with the playground.
