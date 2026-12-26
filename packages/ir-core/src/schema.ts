import { z } from 'zod';
import { MAX_NAME_LENGTH, NAME_PATTERN } from './names';

// ==========================================
// PART 1: THE CANONICAL IR (system state)
// ==========================================

const Name = z
  .string()
  .max(MAX_NAME_LENGTH)
  .regex(NAME_PATTERN, 'Names must start with a letter and use only letters, digits and underscores.');

export const FIELD_TYPES = ['string', 'integer', 'number', 'boolean', 'uuid', 'datetime', 'json'] as const;
export const FieldTypeSchema = z.enum(FIELD_TYPES);

export const REFERENTIAL_ACTIONS = ['CASCADE', 'RESTRICT', 'SET NULL', 'SET DEFAULT'] as const;
const ReferentialActionSchema = z.enum(REFERENTIAL_ACTIONS);

const DefaultValueSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);

/** Every settable property of a column, without defaults. Patches build on this directly. */
const fieldShape = {
  name: Name,
  /** `integer` is a 32-bit whole number; `number` is an exact decimal. */
  type: FieldTypeSchema,
  nullable: z.boolean(),
  unique: z.boolean(),
  isPrimaryKey: z.boolean(),
  /** A literal, `now()` for datetime columns, or `uuid()` for uuid columns. */
  defaultValue: DefaultValueSchema,
  /** Restricts a string column to the values of an enum. */
  enumName: Name.nullable(),
  /** Never returned by the generated API. Secrets are hidden unless this is false. */
  hidden: z.boolean(),
  /** Only admins may set it through the API. Privilege columns are protected unless this is false. */
  adminOnly: z.boolean(),
};

export const FieldSchema = z.object({
  id: z.string().optional(),
  ...fieldShape,
  nullable: fieldShape.nullable.default(false),
  unique: fieldShape.unique.default(false),
  isPrimaryKey: fieldShape.isPrimaryKey.optional(),
  defaultValue: fieldShape.defaultValue.optional(),
  enumName: fieldShape.enumName.optional(),
  hidden: fieldShape.hidden.optional(),
  adminOnly: fieldShape.adminOnly.optional(),
});

export const IndexConfigSchema = z.object({
  name: Name.optional(),
  fields: z.array(z.string()),
  unique: z.boolean().optional(),
  type: z.enum(['BTree', 'Hash', 'GiST', 'GIN']).optional(),
});

export const EntitySchema = z.object({
  id: z.string().optional(),
  name: Name,
  fields: z.array(FieldSchema).default([]),
  seedData: z.array(z.record(z.string(), z.any())).optional(),
  indexes: z.array(IndexConfigSchema).optional(),
  /** Legacy input only. The canonical form marks each key column with `isPrimaryKey`. */
  primaryKey: z.array(z.string()).optional(),
});

const RelationTypeSchema = z.enum(['ONE_TO_ONE', 'ONE_TO_MANY', 'MANY_TO_MANY']);

/**
 * A foreign key. The direction is fixed everywhere in Archeon:
 *
 *   source = the table being referenced (the "one" side)
 *   target = the table that holds the foreign key column
 *
 * So Customer -> Invoice means Invoice.customer_id references Customer.id.
 * A composite key is several relations that share the same `constraint`.
 * MANY_TO_MANY is accepted as input and always turned into a join table.
 */
export const RelationSchema = z.object({
  id: z.string().optional(),
  constraint: z.string().optional(),
  sourceEntity: Name,
  targetEntity: Name,
  sourceField: z.string().optional(),
  targetField: z.string().optional(),
  type: RelationTypeSchema,
  onDelete: ReferentialActionSchema.optional(),
  onUpdate: ReferentialActionSchema.optional(),
});

export const EnumSchema = z.object({ name: Name, values: z.array(Name).min(1) });

export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

export const EndpointSchema = z.object({
  path: z
    .string()
    .max(200)
    .regex(
      /^(\/(:[a-zA-Z][a-zA-Z0-9_]*|[a-zA-Z0-9._~-]+))+$/,
      'Paths look like /reports/daily or /orders/:id/pay.'
    ),
  method: z.enum(HTTP_METHODS),
  targetEntity: Name.optional(),
  /** `auth` (the default) requires a signed-in caller. `public` does not. */
  middlewares: z.array(z.enum(['auth', 'public'])).default([]),
});

/** What the generator supports. Anything else is refused rather than silently ignored. */
export const ProjectConfigSchema = z.object({
  framework: z.literal('express'),
  database: z.literal('postgresql'),
  authProviders: z.array(z.literal('jwt')),
});

export const CustomSqlSnippetSchema = z.object({
  id: z.string(),
  name: z.string(),
  targetEntity: Name.optional(),
  type: z.enum(['TRIGGER', 'FUNCTION', 'STORED_PROCEDURE', 'RAW_MIGRATION']),
  sql: z.string(),
  prompt: z.string(),
});

export const StickyNoteSchema = z.object({
  id: z.string(),
  x: z.number(),
  y: z.number(),
  text: z.string(),
  color: z.enum(['yellow', 'amber', 'rose', 'violet', 'cyan', 'lime']).optional(),
});

export const CanonicalIRSchema = z.object({
  config: ProjectConfigSchema,
  entities: z.array(EntitySchema),
  relations: z.array(RelationSchema),
  enums: z.array(EnumSchema),
  endpoints: z.array(EndpointSchema),
  customSql: z.array(CustomSqlSnippetSchema).optional(),
  notes: z.array(StickyNoteSchema).optional(),
});

export type CanonicalIR = z.infer<typeof CanonicalIRSchema>;
export type Entity = z.infer<typeof EntitySchema>;
export type Field = z.infer<typeof FieldSchema>;
export type FieldType = z.infer<typeof FieldTypeSchema>;
export type IndexConfig = z.infer<typeof IndexConfigSchema>;
export type Relation = z.infer<typeof RelationSchema>;
export type ReferentialAction = z.infer<typeof ReferentialActionSchema>;
export type Enum = z.infer<typeof EnumSchema>;
export type Endpoint = z.infer<typeof EndpointSchema>;
export type CustomSqlSnippet = z.infer<typeof CustomSqlSnippetSchema>;
export type StickyNote = z.infer<typeof StickyNoteSchema>;
export type StickyNoteColor = NonNullable<StickyNote['color']>;

// ==========================================
// PART 2: THE 16-ACTION DICTIONARY
// ==========================================
// Strict objects: an unknown key is an error the AI can correct, not a setting that vanishes.
// Patches have no defaults, so changing one property can never reset another.

const NewField = z.strictObject({
  ...fieldShape,
  nullable: fieldShape.nullable.default(false),
  unique: fieldShape.unique.default(false),
  isPrimaryKey: fieldShape.isPrimaryKey.default(false),
  defaultValue: fieldShape.defaultValue.optional(),
  enumName: fieldShape.enumName.optional(),
  hidden: fieldShape.hidden.optional(),
  adminOnly: fieldShape.adminOnly.optional(),
});
const FieldPatch = z.strictObject(fieldShape).partial();

const NewIndex = z.strictObject(IndexConfigSchema.shape);

const relationTarget = {
  sourceEntity: Name,
  targetEntity: Name,
  sourceField: Name.optional(),
  targetField: Name.optional(),
};
const RelationPatch = z.strictObject({
  type: z.enum(['ONE_TO_ONE', 'ONE_TO_MANY', 'MANY_TO_MANY']).optional(),
  onDelete: ReferentialActionSchema.optional(),
  onUpdate: ReferentialActionSchema.optional(),
});

const endpointTarget = { targetPath: z.string(), targetMethod: z.enum(HTTP_METHODS) };

const action = <N extends string, S extends z.ZodRawShape>(name: N, shape: S) =>
  z.strictObject({ action: z.literal(name), ...shape });

export const MasterActionSchema = z.discriminatedUnion('action', [
  // Global
  action('UPDATE_PROJECT_CONFIG', {
    payload: z.strictObject(ProjectConfigSchema.shape).partial(),
  }),
  // Entities. Columns change through the field actions, so an update cannot drop unseen ones.
  action('ADD_ENTITY', {
    payload: z.strictObject({
      name: Name,
      fields: z.array(NewField).min(1),
      indexes: z.array(NewIndex).optional(),
    }),
  }),
  action('REMOVE_ENTITY', { targetEntity: Name }),
  action('UPDATE_ENTITY', {
    targetEntity: Name,
    payload: z.strictObject({ name: Name.optional(), indexes: z.array(NewIndex).optional() }),
  }),
  // Fields
  action('ADD_FIELD', { targetEntity: Name, payload: NewField }),
  action('REMOVE_FIELD', { targetEntity: Name, targetField: Name }),
  action('UPDATE_FIELD', { targetEntity: Name, targetField: Name, payload: FieldPatch }),
  // Enums
  action('ADD_ENUM', { payload: z.strictObject(EnumSchema.shape) }),
  action('REMOVE_ENUM', { targetEnum: Name }),
  action('UPDATE_ENUM', { targetEnum: Name, payload: z.strictObject(EnumSchema.shape).partial() }),
  // Relations
  action('ADD_RELATION', {
    payload: z.strictObject({
      ...relationTarget,
      type: RelationTypeSchema,
      onDelete: ReferentialActionSchema.optional(),
      onUpdate: ReferentialActionSchema.optional(),
    }),
  }),
  action('REMOVE_RELATION', relationTarget),
  action('UPDATE_RELATION', { ...relationTarget, payload: RelationPatch }),
  // Endpoints
  action('ADD_ENDPOINT', { payload: z.strictObject(EndpointSchema.shape) }),
  action('REMOVE_ENDPOINT', endpointTarget),
  action('UPDATE_ENDPOINT', {
    ...endpointTarget,
    payload: z.strictObject({
      path: EndpointSchema.shape.path.optional(),
      method: EndpointSchema.shape.method.optional(),
      targetEntity: Name.optional(),
      middlewares: z.array(z.enum(['auth', 'public'])).optional(),
    }),
  }),
]);

export const LLMResponseSchema = z.strictObject({
  reasoning: z.string(),
  actions: z.array(MasterActionSchema).max(200),
});

export type MasterAction = z.infer<typeof MasterActionSchema>;
export type LLMResponse = z.infer<typeof LLMResponseSchema>;

/** Actions only the editor can take. The AI never edits stored SQL this way. */
export type CustomSqlAction =
  | { action: 'ADD_CUSTOM_SQL'; payload: CustomSqlSnippet }
  | { action: 'REMOVE_CUSTOM_SQL'; id: string }
  | { action: 'UPDATE_CUSTOM_SQL'; id: string; payload: Partial<Omit<CustomSqlSnippet, 'id'>> };

export type SchemaAction = MasterAction | CustomSqlAction;
