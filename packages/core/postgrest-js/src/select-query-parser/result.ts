import { Ast, ParseQuery } from './parser'
import {
  AggregateFunctions,
  ExtractFirstProperty,
  GenericSchema,
  IsNonEmptyArray,
  Prettify,
  TablesAndViews,
  TypeScriptTypes,
  ContainsNull,
  GenericRelationship,
  PostgreSQLTypes,
  GenericTable,
  ClientServerOptions,
} from './types'
import {
  CheckDuplicateEmbededReference,
  HasRelationNodes,
  GetComputedFields,
  GetFieldNodeResultName,
  IsAny,
  IsRelationNullable,
  JsonPathToType,
  ResolveRelationship,
  SelectQueryError,
} from './utils'
import type { SpreadOnManyEnabled } from '../types/feature-flags'

/**
 * Main entry point for constructing the result type of a PostgREST query.
 *
 * @param Schema - Database schema.
 * @param Row - The type of a row in the current table.
 * @param RelationName - The name of the current table or view.
 * @param Relationships - Relationships of the current table.
 * @param Query - The select query string literal to parse.
 */
export type GetResult<
  Schema extends GenericSchema,
  Row extends Record<string, unknown>,
  RelationName,
  Relationships,
  Query extends string,
  ClientOptions extends ClientServerOptions,
> =
  IsAny<Schema> extends true
    ? ParseQuery<Query> extends infer ParsedQuery
      ? ParsedQuery extends Ast.Node[]
        ? RelationName extends string
          ? ProcessNodesWithoutSchema<ParsedQuery>
          : any
        : ParsedQuery
      : any
    : Relationships extends null // For .rpc calls the passed relationships will be null in that case, the result will always be the function return type
      ? ParseQuery<Query> extends infer ParsedQuery
        ? ParsedQuery extends Ast.Node[]
          ? RPCCallNodes<ParsedQuery, RelationName extends string ? RelationName : 'rpc_call', Row>
          : ParsedQuery
        : Row
      : ParseQuery<Query> extends infer ParsedQuery
        ? ParsedQuery extends Ast.Node[]
          ? RelationName extends string
            ? Relationships extends GenericRelationship[]
              ? ProcessNodes<ClientOptions, Schema, Row, RelationName, Relationships, ParsedQuery>
              : SelectQueryError<'Invalid Relationships cannot infer result type'>
            : SelectQueryError<'Invalid RelationName cannot infer result type'>
          : ParsedQuery
        : never

// Every aggregate but count() returns NULL over no rows or only NULL inputs.
type AggregateResult<Fn, T> = Fn extends AggregateFunctions
  ? Fn extends 'count'
    ? T
    : T | null
  : T

type ProcessSimpleFieldWithoutSchema<Field extends Ast.FieldNode> =
  Field['aggregateFunction'] extends AggregateFunctions
    ? {
        // An aggregate function will always override the column name id.sum() will become sum
        // except if it has been aliased
        [K in GetFieldNodeResultName<Field>]: AggregateResult<
          Field['aggregateFunction'],
          Field['castType'] extends PostgreSQLTypes ? TypeScriptTypes<Field['castType']> : number
        >
      }
    : {
        // Aliases override the property name in the result
        [K in GetFieldNodeResultName<Field>]: Field['castType'] extends PostgreSQLTypes // We apply the detected casted as the result type
          ? TypeScriptTypes<Field['castType']>
          : any
      }

type ProcessFieldNodeWithoutSchema<Node extends Ast.FieldNode> =
  IsNonEmptyArray<Node['children']> extends true
    ? {
        [K in GetFieldNodeResultName<Node>]: Node['children'] extends Ast.Node[]
          ? ProcessNodesWithoutSchema<Node['children']>[]
          : ProcessSimpleFieldWithoutSchema<Node>
      }
    : ProcessSimpleFieldWithoutSchema<Node>

/**
 * Processes a single Node without schema and returns the resulting TypeScript type.
 */
type ProcessNodeWithoutSchema<Node extends Ast.Node> = Node extends unknown
  ? Node['type'] extends 'star'
    ? any
    : Node['type'] extends 'spread'
      ? ProcessSpreadChildrenWithoutSchema<Extract<Node, Ast.SpreadNode>['target']['children']>
      : Node['type'] extends 'field'
        ? ProcessFieldNodeWithoutSchema<Extract<Node, Ast.FieldNode>>
        : any
  : never

type ProcessSpreadChildrenWithoutSchema<Children extends Ast.Node[]> =
  Children[number]['type'] extends 'star'
    ? any
    : Children[number]['type'] extends 'field'
      ? {
          [P in Extract<
            Children[number],
            Ast.FieldNode
          > as GetFieldNodeResultName<P>]: P['castType'] extends PostgreSQLTypes
            ? AggregateResult<P['aggregateFunction'], TypeScriptTypes<P['castType']>>
            : P['aggregateFunction'] extends 'count'
              ? number
              : any
        }
      : any

/**
 * Processes nodes when Schema is any, providing basic type inference
 */
type ProcessNodesWithoutSchema<
  Nodes extends Ast.Node[],
  Acc = {},
  Taken extends PropertyKey = never,
  Pass extends 'relation' | 'column' = 'relation',
  Level extends Ast.Node[] = Nodes,
> = Nodes extends [...infer RestNodes extends Ast.Node[], infer LastNode extends Ast.Node]
  ? IsRelationNode<LastNode> extends (Pass extends 'relation' ? true : false)
    ? ProcessNodeWithoutSchema<LastNode> extends infer FieldResult
      ? FieldResult extends Record<string, unknown>
        ? ProcessNodesWithoutSchema<
            RestNodes,
            AddUntaken<Acc, FieldResult, Taken>,
            Taken | keyof FieldResult,
            Pass,
            Level
          >
        : FieldResult
      : any
    : ProcessNodesWithoutSchema<RestNodes, Acc, Taken, Pass, Level>
  : Pass extends 'relation'
    ? ProcessNodesWithoutSchema<Level, Acc, Taken, 'column', Level>
    : Prettify<Acc>

/**
 * Processes a single Node from a select chained after a rpc call
 *
 * @param Row - The type of a row in the current table.
 * @param RelationName - The name of the current rpc function
 * @param NodeType - The Node to process.
 */
export type ProcessRPCNode<
  Row extends Record<string, unknown>,
  RelationName extends string,
  NodeType extends Ast.Node,
> = NodeType['type'] extends Ast.StarNode['type'] // If the selection is *
  ? Row
  : IsRelationNode<NodeType> extends true
    ? // Embedding needs the relation the function returns, which only `SetofOptions` names.
      SelectQueryError<`'${RelationName}' has no SetofOptions naming the relation it returns, so embeds cannot be resolved: regenerate the database types`>
    : NodeType['type'] extends Ast.FieldNode['type']
      ? ProcessSimpleField<Row, RelationName, Extract<NodeType, Ast.FieldNode>>
      : SelectQueryError<'RPC Unsupported node type.'>

/**
 * Process select call that can be chained after an rpc call
 */
export type RPCCallNodes<
  Nodes extends Ast.Node[],
  RelationName extends string,
  Row extends Record<string, unknown>,
  // Unconstrained: checking a deferred merge against Record costs instantiations at every step.
  Acc = {},
  Taken extends PropertyKey = never,
> = Nodes extends [...infer RestNodes extends Ast.Node[], infer LastNode extends Ast.Node]
  ? ProcessRPCNode<Row, RelationName, LastNode> extends infer FieldResult
    ? FieldResult extends Record<string, unknown>
      ? RPCCallNodes<
          RestNodes,
          RelationName,
          Row,
          AddUntaken<Acc, FieldResult, Taken>,
          Taken | keyof FieldResult
        >
      : FieldResult extends SelectQueryError<infer E>
        ? SelectQueryError<E>
        : SelectQueryError<'Could not retrieve a valid record or error value'>
    : SelectQueryError<'Processing node failed.'>
  : Prettify<Acc>

/**
 * Recursively processes an array of Nodes and accumulates the resulting TypeScript type.
 *
 * @param Schema - Database schema.
 * @param Row - The type of a row in the current table.
 * @param RelationName - The name of the current table or view.
 * @param Relationships - Relationships of the current table.
 * @param Nodes - An array of AST nodes to process.
 * @param Acc - Accumulator for the constructed type.
 */
export type ProcessNodes<
  ClientOptions extends ClientServerOptions,
  Schema extends GenericSchema,
  Row extends Record<string, unknown>,
  RelationName extends string,
  Relationships extends GenericRelationship[],
  Nodes extends Ast.Node[],
  Acc extends Record<string, unknown> = {}, // Acc is now an object
> = ProcessNodesLevel<
  // The duplicate check runs once per level, and only when the level holds an embed or spread: it
  // compares the level's relation nodes regardless of order, so a suffix cannot hold a duplicate
  // the full level does not.
  HasRelationNodes<Nodes>,
  ClientOptions,
  Schema,
  Row,
  RelationName,
  Relationships,
  Nodes,
  Acc
>

type ProcessNodesLevel<
  Checked extends boolean,
  ClientOptions extends ClientServerOptions,
  Schema extends GenericSchema,
  Row extends Record<string, unknown>,
  RelationName extends string,
  Relationships extends GenericRelationship[],
  Nodes extends Ast.Node[],
  // Unconstrained: checking a deferred merge against Record costs instantiations at every step.
  Acc,
> = (
  Checked extends true
    ? CheckDuplicateEmbededReference<Schema, RelationName, Relationships, Nodes>
    : false
) extends false
  ? // PostgREST emits a level's columns first, then its embeds and spreads, and JSON.parse keeps the
    // last of a repeated key. So the result is built right to left, embeds and spreads before columns,
    // and a node only adds the keys not taken yet. `Omit` only ever touches one node's own result.
    Checked extends true
    ? ProcessLevelPass<
        'relation',
        ClientOptions,
        Schema,
        Row,
        RelationName,
        Relationships,
        Nodes,
        Nodes,
        Acc,
        never
      >
    : ProcessLevelPass<
        'column',
        ClientOptions,
        Schema,
        Row,
        RelationName,
        Relationships,
        Nodes,
        Nodes,
        Acc,
        never
      >
  : Prettify<CheckDuplicateEmbededReference<Schema, RelationName, Relationships, Nodes>>

type ProcessLevelPass<
  Pass extends 'relation' | 'column',
  ClientOptions extends ClientServerOptions,
  Schema extends GenericSchema,
  Row extends Record<string, unknown>,
  RelationName extends string,
  Relationships extends GenericRelationship[],
  Level extends Ast.Node[],
  Nodes extends Ast.Node[],
  Acc,
  Taken extends PropertyKey,
> = Nodes extends [...infer RestNodes extends Ast.Node[], infer LastNode extends Ast.Node]
  ? IsRelationNode<LastNode> extends (Pass extends 'relation' ? true : false)
    ? ProcessNode<
        ClientOptions,
        Schema,
        Row,
        RelationName,
        Relationships,
        LastNode
      > extends infer FieldResult
      ? FieldResult extends Record<string, unknown>
        ? ProcessLevelPass<
            Pass,
            ClientOptions,
            Schema,
            Row,
            RelationName,
            Relationships,
            Level,
            RestNodes,
            [keyof FieldResult & Taken] extends [never]
              ? Acc & FieldResult
              : Acc & Omit<FieldResult, Taken>,
            Taken | keyof FieldResult
          >
        : FieldResult extends SelectQueryError<infer E>
          ? SelectQueryError<E>
          : SelectQueryError<'Could not retrieve a valid record or error value'>
      : SelectQueryError<'Processing node failed.'>
    : ProcessLevelPass<
        Pass,
        ClientOptions,
        Schema,
        Row,
        RelationName,
        Relationships,
        Level,
        RestNodes,
        Acc,
        Taken
      >
  : Pass extends 'relation'
    ? ProcessLevelPass<
        'column',
        ClientOptions,
        Schema,
        Row,
        RelationName,
        Relationships,
        Level,
        Level,
        Acc,
        Taken
      >
    : Prettify<Acc>

// Adds a node's keys that are not taken yet, for the RPC and schema-less paths walked right to left.
type AddUntaken<Acc, FieldResult, Taken extends PropertyKey> = [keyof FieldResult & Taken] extends [
  never,
]
  ? Acc & FieldResult
  : Acc & Omit<FieldResult, Taken>

type IsRelationNode<Node extends Ast.Node> = Node['type'] extends 'spread'
  ? true
  : Node['type'] extends 'field'
    ? IsNonEmptyArray<Extract<Node, Ast.FieldNode>['children']>
    : false

/**
 * Processes a single Node and returns the resulting TypeScript type.
 *
 * @param Schema - Database schema.
 * @param Row - The type of a row in the current table.
 * @param RelationName - The name of the current table or view.
 * @param Relationships - Relationships of the current table.
 * @param NodeType - The Node to process.
 */
export type ProcessNode<
  ClientOptions extends ClientServerOptions,
  Schema extends GenericSchema,
  Row extends Record<string, unknown>,
  RelationName extends string,
  Relationships extends GenericRelationship[],
  NodeType extends Ast.Node,
> =
  // TODO: figure out why comparing the `type` property is necessary vs. `NodeType extends Ast.StarNode`
  NodeType['type'] extends Ast.StarNode['type'] // If the selection is *
    ? // If the row has computed field, postgrest will omit them from star selection per default
      GetComputedFields<Schema, RelationName> extends never
      ? // If no computed fields are detected on the row, we can return it as is
        Row
      : // otherwise we omit all the computed field from the star result return
        Omit<Row, GetComputedFields<Schema, RelationName>>
    : NodeType['type'] extends Ast.SpreadNode['type'] // If the selection is a ...spread
      ? ProcessSpreadNode<
          ClientOptions,
          Schema,
          Row,
          RelationName,
          Relationships,
          Extract<NodeType, Ast.SpreadNode>
        >
      : NodeType['type'] extends Ast.FieldNode['type']
        ? ProcessFieldNode<
            ClientOptions,
            Schema,
            Row,
            RelationName,
            Relationships,
            Extract<NodeType, Ast.FieldNode>
          >
        : SelectQueryError<'Unsupported node type.'>

/**
 * Processes a FieldNode and returns the resulting TypeScript type.
 *
 * @param Schema - Database schema.
 * @param Row - The type of a row in the current table.
 * @param RelationName - The name of the current table or view.
 * @param Relationships - Relationships of the current table.
 * @param Field - The FieldNode to process.
 */
type ProcessFieldNode<
  ClientOptions extends ClientServerOptions,
  Schema extends GenericSchema,
  Row extends Record<string, unknown>,
  RelationName extends string,
  Relationships extends GenericRelationship[],
  Field extends Ast.FieldNode,
> = Field['children'] extends []
  ? // Empty `()` — could be a scalar computed column (e.g. `user_count()`).
    // Route through ProcessEmbeddedResource so the scalar path returns the correct
    // primitive type. For non-scalar embedded resources with empty selection,
    // ProcessEmbeddedResource returns {} (no contribution to result type).
    ProcessEmbeddedResource<ClientOptions, Schema, Relationships, Field, RelationName>
  : IsNonEmptyArray<Field['children']> extends true // Has embedded resource?
    ? ProcessEmbeddedResource<ClientOptions, Schema, Relationships, Field, RelationName>
    : ProcessSimpleField<Row, RelationName, Field>

// `unknown` and `any` already absorb null, so they get nothing added.
type NullIfNullable<T> = unknown extends T ? never : null extends T ? null : never

// The cast a bare accessor implies, so an explicit cast can be told apart from none.
type IsImplicitAccessorCast<CastType, Accessor> = Accessor extends '->>'
  ? CastType extends 'text'
    ? true
    : false
  : Accessor extends '->'
    ? CastType extends 'json'
      ? true
      : false
    : false

type ResolveJsonPathType<
  Value,
  Path extends string,
  CastType extends PostgreSQLTypes,
  Accessor extends '->' | '->>' | undefined,
> =
  JsonPathToType<Value, Path, true> extends infer PathResult
    ? [PathResult] extends [never]
      ? // Always fallback if JsonPathToType returns never
        TypeScriptTypes<CastType>
      : IsImplicitAccessorCast<CastType, Accessor> extends true
        ? // Resolve the non-null part as a whole so `->>` keeps string unions, then re-add null.
            | ResolveJsonPathValue<Exclude<PathResult, null>, CastType, Accessor>
            | NullIfNullable<PathResult>
        : // An explicit cast of a missing (optional) key yields null. A path typed only as null
            // still casts a present JSON null under `->` (e.g. `->x::text` gives 'null').
            | ([Exclude<PathResult, null | undefined>] extends [never]
                ? Accessor extends '->'
                  ? CastType extends 'json' | 'jsonb'
                    ? never
                    : TypeScriptTypes<CastType>
                  : // `->>` turns a JSON null into SQL NULL
                    never
                : ResolveJsonPathValue<Exclude<PathResult, null | undefined>, CastType, Accessor>)
            | NullIfNullable<
                Exclude<PathResult, undefined> | (undefined extends PathResult ? null : never)
              >
    : never

type ResolveJsonPathValue<
  PathResult,
  CastType extends PostgreSQLTypes,
  Accessor extends '->' | '->>' | undefined,
> = [PathResult] extends [never]
  ? never
  : // `->>` yields text. Casting it to JSON parses any string member (or an unknown path) to
    // arbitrary Json, while a declared type with no string member round-trips unchanged.
    Accessor extends '->>'
    ? CastType extends 'json' | 'jsonb'
      ? [Extract<PathResult, string>] extends [never]
        ? unknown extends PathResult
          ? TypeScriptTypes<CastType>
          : PathResult
        : TypeScriptTypes<CastType>
      : ResolveCastedPathValue<PathResult, CastType>
    : // `->` yields JSON, so a string-typed cast (text, varchar, citext...) returns its
      // serialized (quoted) form.
      Accessor extends '->'
      ? [TypeScriptTypes<CastType>] extends [string]
        ? string
        : ResolveCastedPathValue<PathResult, CastType>
      : ResolveCastedPathValue<PathResult, CastType>

// Applies the cast to the declared type of the path, regardless of the accessor.
type ResolveCastedPathValue<PathResult, CastType extends PostgreSQLTypes> = [PathResult] extends [
  string,
]
  ? CastType extends 'json' | 'jsonb'
    ? PathResult
    : TypeScriptTypes<CastType> extends infer CastResult
      ? [unknown] extends [CastResult]
        ? // Unmapped targets such as a database enum keep the declared labels
          PathResult
        : // Text casts keep the declared string; others (date, uuid...) are reformatted by Postgres
          CastType extends 'text' | 'varchar' | 'bpchar' | 'citext'
          ? PathResult
          : CastResult
      : never
  : CastType extends 'json' | 'jsonb'
    ? // A JSON cast keeps the declared type of a non-string value. Plain `->` parses to an
      // implicit `json` cast and keeps `unknown`, while an explicit `jsonb` cast of an
      // unknown value resolves to Json.
      CastType extends 'jsonb'
      ? unknown extends PathResult
        ? TypeScriptTypes<CastType>
        : PathResult
      : PathResult
    : // Any other cast of a non-string value uses the TypeScriptTypes result
      TypeScriptTypes<CastType>

/**
 * Processes a simple field (without embedded resources).
 *
 * @param Row - The type of a row in the current table.
 * @param RelationName - The name of the current table or view.
 * @param Field - The FieldNode to process.
 */
type ProcessSimpleField<
  Row extends Record<string, unknown>,
  RelationName extends string,
  Field extends Ast.FieldNode,
> = Field['name'] extends keyof Row | 'count'
  ? Field['aggregateFunction'] extends AggregateFunctions
    ? {
        // An aggregate function will always override the column name id.sum() will become sum
        // except if it has been aliased
        [K in GetFieldNodeResultName<Field>]: AggregateResult<
          Field['aggregateFunction'],
          Field['castType'] extends PostgreSQLTypes
            ? TypeScriptTypes<Field['castType']>
            : // min() and max() return a value of the column; sum() and avg() a number.
              Field['aggregateFunction'] extends 'min' | 'max'
              ? Field['name'] extends keyof Row
                ? Exclude<Row[Field['name']], null>
                : number
              : number
        >
      }
    : {
        // Aliases override the property name in the result
        [K in GetFieldNodeResultName<Field>]: Field['castType'] extends PostgreSQLTypes
          ? Field['jsonPath'] extends string
            ? ResolveJsonPathType<
                Row[Field['name']],
                Field['jsonPath'],
                Field['castType'],
                Field['jsonAccessor']
              >
            : // A cast keeps NULL as NULL.
                TypeScriptTypes<Field['castType']> | NullIfNullable<Row[Field['name']]>
          : Row[Field['name']]
      }
  : SelectQueryError<`column '${Field['name']}' does not exist on '${RelationName}'.`>

/**
 * Processes an embedded resource (relation).
 *
 * @param Schema - Database schema.
 * @param Row - The type of a row in the current table.
 * @param RelationName - The name of the current table or view.
 * @param Relationships - Relationships of the current table.
 * @param Field - The FieldNode to process.
 */
export type ProcessEmbeddedResource<
  ClientOptions extends ClientServerOptions,
  Schema extends GenericSchema,
  Relationships extends GenericRelationship[],
  Field extends Ast.FieldNode,
  CurrentTableOrView extends keyof TablesAndViews<Schema> & string,
> =
  ResolveRelationship<Schema, Relationships, Field, CurrentTableOrView> extends infer Resolved
    ? Resolved extends {
        scalarType: infer ScalarType
        relation: { isSetofReturn?: boolean; isNotNullable?: boolean }
      }
      ? // Scalar computed column: bypass ProcessNodes and return the primitive type directly.
        {
          [K in GetFieldNodeResultName<Field>]: Resolved['relation']['isSetofReturn'] extends true
            ? ScalarType
            : Resolved['relation']['isNotNullable'] extends true
              ? ScalarType
              : ScalarType | null
        }
      : Resolved extends {
            referencedTable: Pick<GenericTable, 'Row' | 'Relationships'>
            relationName: string
            relation: GenericRelationship & { match: 'refrel' | 'col' | 'fkname' | 'func' }
            direction: string
          }
        ? Field['children'] extends []
          ? // Empty `()` on a regular table embed — no fields selected, contribute nothing.
            // This preserves the prior behavior: `users()` does not add a `users` key to the result.
            {}
          : ProcessEmbeddedResourceResult<
              ClientOptions,
              Schema,
              Resolved,
              Field,
              CurrentTableOrView
            >
        : // Otherwise the Resolved is a SelectQueryError return it
          { [K in GetFieldNodeResultName<Field>]: Resolved }
    : {
        [K in GetFieldNodeResultName<Field>]: SelectQueryError<'Failed to resolve relationship.'> &
          string
      }

/**
 * Helper type to process the result of an embedded resource.
 */
type ProcessEmbeddedResourceResult<
  ClientOptions extends ClientServerOptions,
  Schema extends GenericSchema,
  Resolved extends {
    referencedTable: Pick<GenericTable, 'Row' | 'Relationships'>
    relationName: string
    relation: GenericRelationship & {
      match: 'refrel' | 'col' | 'fkname' | 'func'
      isNotNullable?: boolean
      referencedRelation: string
      isSetofReturn?: boolean
    }
    direction: string
  },
  Field extends Ast.FieldNode,
  CurrentTableOrView extends keyof TablesAndViews<Schema>,
> =
  ProcessNodes<
    ClientOptions,
    Schema,
    Resolved['referencedTable']['Row'],
    // The embedded relation's own name, which differs from the field name when the embed
    // goes through a column or foreign key name (`username(*)`) or an embedded function
    Resolved['relationName'],
    Resolved['referencedTable']['Relationships'],
    Field['children'] extends undefined
      ? []
      : Exclude<Field['children'], undefined> extends Ast.Node[]
        ? Exclude<Field['children'], undefined>
        : []
  > extends infer ProcessedChildren
    ? {
        [K in GetFieldNodeResultName<Field>]: ToOneEmbedNull<
          Schema,
          Field,
          Resolved['relationName'],
          EmbedValue<Schema, Resolved, Field, CurrentTableOrView, ProcessedChildren>
        >
      }
    : {
        [K in GetFieldNodeResultName<Field>]: SelectQueryError<'Failed to process embedded resource nodes.'> &
          string
      }

// A left (non-`!inner`) to-one embed is null when its row is filtered out: by an `!inner` embed among
// its own children, or because the target is a view, which can filter rows a foreign key points to.
type ToOneEmbedNull<
  Schema extends GenericSchema,
  Field extends Ast.FieldNode,
  RelationName,
  Value,
> = Field extends { innerJoin: true }
  ? Value
  : Value extends unknown[]
    ? Value
    : null extends Value
      ? Value
      : // `Views: Record<string, never>` (no views) would otherwise match every name.
        (
            string extends keyof Schema['Views']
              ? false
              : RelationName extends keyof Schema['Views']
                ? true
                : false
          ) extends true
        ? Value | null
        : HasInnerChild<Field['children']> extends true
          ? Value | null
          : Value

type HasInnerChild<Children> = Children extends Ast.Node[]
  ? true extends IsInnerEmbed<Children[number]>
    ? true
    : false
  : false

type IsInnerEmbed<Node extends Ast.Node> = Node extends unknown
  ? Node['type'] extends 'spread'
    ? Extract<Node, Ast.SpreadNode>['target'] extends { innerJoin: true }
      ? true
      : false
    : Node extends { innerJoin: true }
      ? true
      : false
  : never

// `RETURNS <table>` (not SETOF) answers an object whose fields are all null when nothing matches.
// See https://github.com/PostgREST/postgrest/issues/4234
type AllFieldsNullable<T> = { [P in keyof T]: T[P] | null }

type EmbedValue<
  Schema extends GenericSchema,
  Resolved extends {
    relation: GenericRelationship & {
      match: 'refrel' | 'col' | 'fkname' | 'func'
      isNotNullable?: boolean
      referencedRelation: string
      isSetofReturn?: boolean
    }
    direction: string
  },
  Field extends Ast.FieldNode,
  CurrentTableOrView extends keyof TablesAndViews<Schema>,
  ProcessedChildren,
> = Resolved['direction'] extends 'forward'
  ? Field extends { innerJoin: true }
    ? Resolved['relation']['isOneToOne'] extends true
      ? Resolved['relation']['match'] extends 'func'
        ? // Older generated types omit isSetofReturn: only `false` marks RETURNS <table>.
          Resolved['relation']['isSetofReturn'] extends false
          ? AllFieldsNullable<ProcessedChildren>
          : ProcessedChildren
        : ProcessedChildren
      : ProcessedChildren[]
    : Resolved['relation']['isOneToOne'] extends true
      ? Resolved['relation']['match'] extends 'func'
        ? Resolved['relation']['isNotNullable'] extends true
          ? Resolved['relation']['isSetofReturn'] extends false
            ? AllFieldsNullable<ProcessedChildren>
            : ProcessedChildren
          : ProcessedChildren | null
        : ProcessedChildren | null
      : ProcessedChildren[]
  : // If the relation is a self-reference it'll always be considered as a reverse relationship.
    // PostgREST returns arrays for a self-reference when using the table name
    // (collections(*)) or any hint (collections!parent_id(*)), and a single object
    // only when using the column name directly (parent_id(*)).
    // See https://github.com/PostgREST/postgrest/blob/8776ece7d5fd612fad44151f9be4dffd855b28f0/src/PostgREST/Plan.hs#L633-L644
    Resolved['relation']['referencedRelation'] extends CurrentTableOrView
    ? // An explicit hint must be checked before `match: 'col'`, since a hinted
      // self-reference is always an array (eg: collections!parent_id(*)).
      Resolved['relation'] extends { hint: string }
      ? ProcessedChildren[]
      : // Without a hint, a column inclusion (eg: parent_id(*)) is a single object.
        Resolved['relation']['match'] extends 'col'
        ? IsRelationNullable<
            TablesAndViews<Schema>[CurrentTableOrView],
            Resolved['relation']
          > extends true
          ? ProcessedChildren | null
          : ProcessedChildren
        : // The table name (eg: collections(*)) is an array of children.
          ProcessedChildren[]
    : // Otherwise if it's a non self-reference reverse relationship it's a single object
      IsRelationNullable<
          TablesAndViews<Schema>[CurrentTableOrView],
          Resolved['relation']
        > extends true
      ? Field extends { innerJoin: true }
        ? ProcessedChildren
        : ProcessedChildren | null
      : ProcessedChildren

/**
 * Processes a SpreadNode by processing its target node.
 *
 * @param Schema - Database schema.
 * @param Row - The type of a row in the current table.
 * @param RelationName - The name of the current table or view.
 * @param Relationships - Relationships of the current table.
 * @param Spread - The SpreadNode to process.
 */
type ProcessSpreadNode<
  ClientOptions extends ClientServerOptions,
  Schema extends GenericSchema,
  Row extends Record<string, unknown>,
  RelationName extends string,
  Relationships extends GenericRelationship[],
  Spread extends Ast.SpreadNode,
> =
  ProcessNode<
    ClientOptions,
    Schema,
    Row,
    RelationName,
    Relationships,
    Spread['target']
  > extends infer Result
    ? Result extends SelectQueryError<infer E>
      ? SelectQueryError<E>
      : ExtractFirstProperty<Result> extends unknown[]
        ? SpreadOnManyEnabled<ClientOptions['PostgrestVersion']> extends true // Spread over an many-to-many relationship, turn all the result fields into correlated arrays
          ? ProcessManyToManySpreadNodeResult<Result>
          : {
              [K in Spread['target']['name']]: SelectQueryError<`"${RelationName}" and "${Spread['target']['name']}" do not form a many-to-one or one-to-one relationship spread not possible`>
            }
        : ProcessSpreadNodeResult<Result>
    : never

/**
 * Helper type to process the result of a many-to-many spread node.
 * Converts all fields in the spread object into arrays.
 */
type ProcessManyToManySpreadNodeResult<Result> =
  Result extends Record<string, SelectQueryError<string> | null>
    ? Result
    : ExtractFirstProperty<Result> extends infer SpreadedObject
      ? SpreadedObject extends Array<Record<string, unknown>>
        ? { [K in keyof SpreadedObject[number]]: Array<SpreadedObject[number][K]> }
        : SelectQueryError<'An error occurred spreading the many-to-many object'>
      : SelectQueryError<'An error occurred spreading the many-to-many object'>

/**
 * Helper type to process the result of a spread node.
 */
type ProcessSpreadNodeResult<Result> =
  Result extends Record<string, SelectQueryError<string> | null>
    ? Result
    : ExtractFirstProperty<Result> extends infer SpreadedObject
      ? ContainsNull<SpreadedObject> extends true
        ? Exclude<{ [K in keyof SpreadedObject]: SpreadedObject[K] | null }, null>
        : Exclude<{ [K in keyof SpreadedObject]: SpreadedObject[K] }, null>
      : SelectQueryError<'An error occurred spreading the object'>
