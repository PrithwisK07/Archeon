import { Prisma } from '@prisma/client';
import { Router, type Request } from 'express';
import { canAccess, type Action } from '../access';
import {
  RequestError,
  parseBody,
  parseKey,
  parseListQuery,
  toResponse,
  type TableContract,
} from './contract';
import { prisma } from './prisma';

type Row = Record<string, unknown>;

/** The part of a Prisma model that the generated routes use. */
interface Model {
  findMany(args: object): Prisma.PrismaPromise<Row[]>;
  count(args: object): Prisma.PrismaPromise<number>;
  findUnique(args: object): Promise<Row | null>;
  create(args: object): Promise<Row>;
  update(args: object): Promise<Row>;
  delete(args: object): Promise<Row>;
}

/** Prisma passes `%` and `_` to LIKE unescaped, where they would match anything. */
const escapeLike = (text: string) => text.replace(/[\\%_]/g, '\\$&');

/** List, read, create, update and delete routes for one table. */
export function crudRouter(contract: TableContract, accessor: string): Router {
  const router = Router();
  const model = (prisma as unknown as Record<string, Model>)[accessor];

  const authorize = (req: Request, action: Action) => {
    if (!req.caller) throw new RequestError(401, 'UNAUTHENTICATED', 'Sign in to use this endpoint.');
    if (!canAccess(req.caller, action, contract.table)) {
      throw new RequestError(403, 'FORBIDDEN', 'You are not allowed to do this.');
    }
    return req.caller;
  };

  /** Prisma names a composite key after its columns joined with underscores. */
  const whereKey = (req: Request): object => {
    const key = parseKey(contract, String(req.params.id));
    return contract.key.length === 1 ? key : { [contract.key.join('_')]: key };
  };

  /** Prisma tells a JSON null and a database null apart, and needs to be told which. */
  const toStored = (values: Row): Row => {
    const stored = { ...values };
    for (const { name, type } of contract.columns) {
      if (type === 'json' && stored[name] === null) stored[name] = Prisma.DbNull;
    }
    return stored;
  };

  router.get('/', async (req, res) => {
    authorize(req, 'list');
    const { filters, limit, offset } = parseListQuery(contract, req.query);
    const where = {
      AND: filters.map(({ column, match, value }) => ({
        [column]: match === 'contains' ? { contains: escapeLike(String(value)), mode: 'insensitive' } : value,
      })),
    };
    const [rows, total] = await prisma.$transaction([
      model.findMany({ where, orderBy: contract.key.map((k) => ({ [k]: 'asc' })), take: limit, skip: offset }),
      model.count({ where }),
    ]);
    res.json({ data: rows.map((row) => toResponse(contract, row)), total, limit, offset });
  });

  router.get('/:id', async (req, res) => {
    authorize(req, 'read');
    const row = await model.findUnique({ where: whereKey(req) });
    if (!row) throw new RequestError(404, 'NOT_FOUND', `No ${contract.table} row has this key.`);
    res.json({ data: toResponse(contract, row) });
  });

  router.post('/', async (req, res) => {
    const caller = authorize(req, 'create');
    const row = await model.create({ data: toStored(parseBody(contract, req.body, 'create', caller)) });
    res.status(201).json({ data: toResponse(contract, row) });
  });

  router.put('/:id', async (req, res) => {
    const caller = authorize(req, 'update');
    const where = whereKey(req);
    const row = await model.update({ where, data: toStored(parseBody(contract, req.body, 'update', caller)) });
    res.json({ data: toResponse(contract, row) });
  });

  router.delete('/:id', async (req, res) => {
    authorize(req, 'delete');
    const row = await model.delete({ where: whereKey(req) });
    res.json({ data: toResponse(contract, row) });
  });

  return router;
}
