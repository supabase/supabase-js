// Credits to @bnjmnt4n (https://www.npmjs.com/package/postgrest-query)
// See https://github.com/PostgREST/postgrest/blob/2f91853cb1de18944a4556df09e52450b881cfb3/src/PostgREST/ApiRequest/QueryParams.hs#L282-L284

import { SimplifyDeep } from '../types/types'

/**
 * Parses a query.
 * A query is a sequence of nodes, separated by `,`, ensuring that there is
 * no remaining input after all nodes have been parsed.
 *
 * Returns an array of parsed nodes, or an error.
 */
export type ParseQuery<Query extends string> = string extends Query
  ? GenericStringError
  : // PostgREST treats an empty select as `*`.
    EatWhitespace<Query> extends ''
    ? SimplifyDeep<[Ast.StarNode]>
    : ParseNodes<EatWhitespace<Query>, true> extends [infer Nodes, `${infer Remainder}`]
      ? Nodes extends Ast.Node[]
        ? EatWhitespace<Remainder> extends ''
          ? SimplifyDeep<Nodes>
          : ParserError<`Unexpected input: ${Remainder}`>
        : ParserError<'Invalid nodes array structure'>
      : ParseNodes<EatWhitespace<Query>, true>

/**
 * Notes: all `Parse*` types assume that their input strings have their whitespace
 * removed. They return tuples of ["Return Value", "Remainder of text"] or
 * a `ParserError`.
 */

/**
 * Parses a sequence of nodes, separated by `,`.
 *
 * Returns a tuple of ["Parsed fields", "Remainder of text"] or an error.
 */
type ParseNodes<Input extends string, TopLevel extends boolean = false> = string extends Input
  ? GenericStringError
  : ParseNodesHelper<Input, [], TopLevel>

type ParseNodesHelper<Input extends string, Nodes extends Ast.Node[], TopLevel extends boolean> =
  ParseNode<Input, TopLevel> extends [infer Node, `${infer Remainder}`]
    ? Node extends Ast.Node
      ? EatWhitespace<Remainder> extends `,${infer Remainder}`
        ? ParseNodesHelper<EatWhitespace<Remainder>, [...Nodes, Node], TopLevel>
        : [[...Nodes, Node], EatWhitespace<Remainder>]
      : ParserError<'Invalid node type in nodes helper'>
    : ParseNode<Input, TopLevel>
/**
 * Parses a node.
 * A node is one of the following:
 * - `*`
 * - a field, as defined above
 * - a renamed field, `renamed_field:field`
 * - a spread field, `...field`
 */
type ParseNode<Input extends string, TopLevel extends boolean> = Input extends ''
  ? ParserError<'Empty string'>
  : // `*`
    Input extends `*${infer Remainder}`
    ? [Ast.StarNode, EatWhitespace<Remainder>]
    : // `...field`
      Input extends `...${infer Remainder}`
      ? ParseField<EatWhitespace<Remainder>> extends [infer TargetField, `${infer Remainder}`]
        ? TargetField extends Ast.FieldNode
          ? [{ type: 'spread'; target: TargetField }, EatWhitespace<Remainder>]
          : ParserError<'Invalid target field type in spread'>
        : ParserError<`Unable to parse spread resource at \`${Input}\``>
      : ParseIdentifier<Input> extends [infer NameOrAlias, `${infer Remainder}`]
        ? EatWhitespace<Remainder> extends `::${infer _}`
          ? // It's a type cast and not an alias, so treat it as part of the field.
            ParseField<Input, TopLevel>
          : EatWhitespace<Remainder> extends `:${infer Remainder}`
            ? // `alias:`
              ParseField<EatWhitespace<Remainder>, TopLevel> extends [
                infer Field,
                `${infer Remainder}`,
              ]
              ? Field extends Ast.FieldNode
                ? [Omit<Field, 'alias'> & { alias: NameOrAlias }, EatWhitespace<Remainder>]
                : ParserError<'Invalid field type in alias parsing'>
              : ParserError<`Unable to parse renamed field at \`${Input}\``>
            : // Otherwise, just parse it as a field without alias.
              ParseField<Input, TopLevel>
        : ParserError<`Expected identifier at \`${Input}\``>

/**
 * Parses a field without preceding alias.
 * A field is one of the following:
 * - a top-level `count` field: https://docs.postgrest.org/en/v12/references/api/aggregate_functions.html#the-case-of-count
 * - a field with an embedded resource
 *   - `field(nodes)`
 *   - `field!hint(nodes)`
 *   - `field!inner(nodes)`
 *   - `field!left(nodes)`
 *   - `field!hint!inner(nodes)`
 *   - `field!hint!left(nodes)`
 * - a field without an embedded resource (see {@link ParseNonEmbeddedResourceField})
 */
type ParseField<Input extends string, TopLevel extends boolean = false> = Input extends ''
  ? ParserError<'Empty string'>
  : ParseIdentifier<Input> extends [infer Name, `${infer Remainder}`]
    ? Name extends 'count'
      ? ParseCountField<Input>
      : // Up to two `!` modifiers: a hint and/or `inner`/`left`, in either order. Each is read as a
        // whole identifier, so a hint such as `inner_fk` is not taken for `!inner`.
        Remainder extends `!${string}`
        ? ParseEmbedModifiers<Remainder> extends [infer Hint, infer InnerJoin, `${infer Remainder}`]
          ? ParseEmbeddedResource<Remainder> extends [infer Children, `${infer Remainder}`]
            ? Children extends Ast.Node[]
              ? [
                  Hint extends string
                    ? InnerJoin extends true
                      ? // `field!hint!inner(nodes)`
                        {
                          type: 'field'
                          name: Name
                          hint: Hint
                          innerJoin: true
                          children: Children
                        }
                      : // `field!hint(nodes)`, `field!hint!left(nodes)`
                        { type: 'field'; name: Name; hint: Hint; children: Children }
                    : InnerJoin extends true
                      ? // `field!inner(nodes)`
                        { type: 'field'; name: Name; innerJoin: true; children: Children }
                      : // `field!left(nodes)`: !left is a noise word
                        { type: 'field'; name: Name; children: Children },
                  Remainder,
                ]
              : ParserError<'Invalid children array in embedded resource'>
            : CreateParserErrorIfRequired<
                ParseEmbeddedResource<Remainder>,
                `Expected embedded resource at \`${Remainder}\``
              >
          : ParseEmbedModifiers<Remainder>
        : Remainder extends `(${infer _}`
          ? ParseEmbeddedResource<EatWhitespace<Remainder>> extends [
              infer Children,
              `${infer Remainder}`,
            ]
            ? Children extends Ast.Node[]
              ? // `field(nodes)`
                [{ type: 'field'; name: Name; children: Children }, EatWhitespace<Remainder>]
              : ParserError<'Invalid children array in field'>
            : // Return error if start of embedded resource was detected but not found.
              ParseEmbeddedResource<EatWhitespace<Remainder>>
          : // Otherwise it's a non-embedded resource field.
            ParseNonEmbeddedResourceField<Input, TopLevel>
    : ParserError<`Expected identifier at \`${Input}\``>

type JoinModifier = 'inner' | 'left'

/**
 * Reads one `!identifier`, returning [Identifier, Remainder], or `false` when there is no `!`.
 */
type ParseBang<Input extends string> = Input extends `!${infer Remainder}`
  ? ParseIdentifier<EatWhitespace<Remainder>> extends [infer Word, `${infer Remainder}`]
    ? [Word, Remainder]
    : ParserError<`Expected identifier after "!" at \`${EatWhitespace<Remainder>}\``>
  : false

/**
 * Parses the `!` modifiers of an embed, returning [Hint or null, IsInnerJoin, Remainder].
 */
type ParseEmbedModifiers<Input extends string> =
  ParseBang<Input> extends [infer First, `${infer Remainder}`]
    ? ParseBang<Remainder> extends [infer Second, `${infer Rest}`]
      ? First extends JoinModifier
        ? Second extends JoinModifier
          ? ParserError<`Expected a hint with "!${First & string}!${Second & string}"`>
          : [Second, First extends 'inner' ? true : false, Rest]
        : Second extends JoinModifier
          ? [First, Second extends 'inner' ? true : false, Rest]
          : ParserError<`Expected "inner" or "left" after hint, got \`${Second & string}\``>
      : ParseBang<Remainder> extends false
        ? First extends JoinModifier
          ? [null, First extends 'inner' ? true : false, Remainder]
          : [First, false, Remainder]
        : ParseBang<Remainder>
    : ParseBang<Input>

/**
 * Parses empty parentheses, which may hold whitespace, returning the remainder after `)`.
 */
type ParseEmptyParens<Input extends string> = Input extends `(${infer Remainder}`
  ? EatWhitespace<Remainder> extends `)${infer Remainder}`
    ? EatWhitespace<Remainder>
    : false
  : false

type ParseCountField<Input extends string> =
  ParseIdentifier<Input> extends ['count', `${infer Remainder}`]
    ? (
        ParseEmptyParens<Remainder> extends `${infer Remainder_}`
          ? Remainder_
          : EatWhitespace<Remainder>
      ) extends `${infer Remainder}`
      ? Remainder extends `::${infer _}`
        ? ParseFieldTypeCast<Remainder> extends [infer CastType, `${infer Remainder}`]
          ? [CastCountField<CastType, Remainder>, Remainder]
          : ParseFieldTypeCast<Remainder>
        : [CountField<Remainder>, Remainder]
      : never
    : ParserError<`Expected "count" at \`${Input}\``>

/**
 * Parses an embedded resource, which is an opening `(`, followed by a sequence of
 * 0 or more nodes separated by `,`, then a closing `)`.
 *
 * Returns a tuple of ["Parsed fields", "Remainder of text"], an error,
 * or the original string input indicating that no opening `(` was found.
 */
type ParseEmbeddedResource<Input extends string> = Input extends `(${infer Remainder}`
  ? EatWhitespace<Remainder> extends `)${infer Remainder}`
    ? [[], EatWhitespace<Remainder>]
    : ParseNodes<EatWhitespace<Remainder>> extends [infer Nodes, `${infer Remainder}`]
      ? Nodes extends Ast.Node[]
        ? EatWhitespace<Remainder> extends `)${infer Remainder}`
          ? [Nodes, EatWhitespace<Remainder>]
          : ParserError<`Expected ")" at \`${EatWhitespace<Remainder>}\``>
        : ParserError<'Invalid nodes array in embedded resource'>
      : ParseNodes<EatWhitespace<Remainder>>
  : ParserError<`Expected "(" at \`${Input}\``>

/**
 * Parses a field excluding embedded resources, without preceding field renaming.
 * This is one of the following:
 * - `field`
 * - `field.aggregate()`
 * - `field.aggregate()::type`
 * - `field::type`
 * - `field::type.aggregate()`
 * - `field::type.aggregate()::type`
 * - `field->json...`
 * - `field->json.aggregate()`
 * - `field->json.aggregate()::type`
 * - `field->json::type`
 * - `field->json::type.aggregate()`
 * - `field->json::type.aggregate()::type`
 */
type ParseNonEmbeddedResourceField<Input extends string, TopLevel extends boolean> =
  ParseIdentifier<Input> extends [infer Name, `${infer Remainder}`]
    ? // Parse optional JSON path.
      (
        Remainder extends `->${string}`
          ? ParseJsonAccessor<Remainder> extends [
              infer PropertyName,
              infer PropertyType,
              infer Path,
              `${infer Remainder}`,
              infer LastIsIndex,
              infer LastKey,
            ]
            ? TopLevel extends false
              ? // PostgREST 16.5 fails to parse a negative index that ends an embed's last field
                // (`users(data->-1)` is PGRST100); followed by `,`, `::` or `->` it is accepted.
                [LastIsIndex, PropertyName, Remainder] extends [true, `-${string}`, `)${string}`]
                ? ParserError<`A negative JSON array index cannot end the last field of an embed at \`${Input}\``>
                : JsonPathField<
                    Name,
                    PropertyName,
                    PropertyType,
                    Path,
                    Remainder,
                    TopLevel,
                    LastIsIndex,
                    LastKey
                  >
              : JsonPathField<
                  Name,
                  PropertyName,
                  PropertyType,
                  Path,
                  Remainder,
                  TopLevel,
                  LastIsIndex,
                  LastKey
                >
            : ParseJsonAccessor<Remainder>
          : [BareField<Name, Remainder>, Remainder]
      ) extends infer Parsed
      ? Parsed extends [infer Field, `${infer Remainder}`]
        ? // Parse optional typecast or aggregate function input typecast.
          (
            Remainder extends `::${infer _}`
              ? ParseFieldTypeCast<Remainder> extends [infer CastType, `${infer Remainder}`]
                ? [Omit<Field, 'castType'> & { castType: CastType }, Remainder]
                : ParseFieldTypeCast<Remainder>
              : [Field, Remainder]
          ) extends infer Parsed
          ? Parsed extends [infer Field, `${infer Remainder}`]
            ? // Parse optional aggregate function.
              Remainder extends `.${infer _}`
              ? ParseFieldAggregation<Remainder> extends [
                  infer AggregateFunction,
                  `${infer Remainder}`,
                ]
                ? // Parse optional aggregate function output typecast.
                  Remainder extends `::${infer _}`
                  ? ParseFieldTypeCast<Remainder> extends [infer CastType, `${infer Remainder}`]
                    ? [
                        Omit<Field, 'castType' | JsonAlias<Field>> & {
                          aggregateFunction: AggregateFunction
                          castType: CastType
                        },
                        Remainder,
                      ]
                    : ParseFieldTypeCast<Remainder>
                  : // count() returns a number whatever it reads, so an input cast is dropped.
                    // For min/max/sum/avg the input cast still determines the result type.
                    AggregateFunction extends 'count'
                    ? [
                        Omit<Field, 'castType' | JsonAlias<Field>> & {
                          aggregateFunction: AggregateFunction
                        },
                        Remainder,
                      ]
                    : JsonAlias<Field> extends never
                      ? [Field & { aggregateFunction: AggregateFunction }, Remainder]
                      : [Omit<Field, 'alias'> & { aggregateFunction: AggregateFunction }, Remainder]
                : ParseFieldAggregation<Remainder>
              : [Field, Remainder]
            : Parsed
          : never
        : Parsed
      : never
    : ParserError<`Expected identifier at \`${Input}\``>

type JsonPathField<
  Name,
  PropertyName,
  PropertyType,
  Path,
  Remainder,
  TopLevel,
  LastIsIndex,
  LastKey,
> = [
  {
    type: 'field'
    name: Name
    // At the top level PostgREST names a path ending in an array index after its last
    // key, or after the column when there is none (`data->a->1` is `a`, `tags->0` is
    // `tags`).
    alias: LastIsIndex extends true
      ? TopLevel extends true
        ? LastKey extends string
          ? LastKey
          : Name
        : // Inside an embed PostgREST 16.5 reads an index that ends the embed (`users(data->0)`)
          // as the key "0", and any other index like at the top level (`users(data->0, id)`).
          Remainder extends `)${string}`
          ? PropertyName
          : LastKey extends string
            ? LastKey
            : Name
      : PropertyName
    castType: PropertyType
    jsonAccessor: PropertyType extends 'text' ? '->>' : '->'
    // Inside an embed an index that ends it is read as an object key (see the alias above).
    jsonPath: [TopLevel, LastIsIndex, Remainder] extends [false, true, `)${string}`]
      ? QuoteLastSegment<Path>
      : Path
  },
  Remainder,
]

/**
 * Parses a JSON property accessor of the shape `->a->b->c`. The last accessor in
 * the series may convert to text by using the ->> operator instead of ->.
 *
 * Returns a tuple of ["Last property name", "Last property type", "Dotted path", "Remainder of text",
 * "Whether the last property is an array index", "Last property that is a key, or null"]
 */
type ParseJsonAccessor<
  Input extends string,
  Path extends string = '',
  LastKey = null,
> = Input extends `->${infer Remainder}`
  ? Remainder extends `>${infer Remainder}`
    ? ParseJsonKey<EatWhitespace<Remainder>> extends [
        infer Name,
        `${infer Remainder}`,
        infer IsIndex,
        infer Segment,
      ]
      ? [
          Name,
          'text',
          JoinJsonPath<Path, Segment>,
          Remainder,
          IsIndex,
          IsIndex extends true ? LastKey : Name,
        ]
      : ParserError<'Expected property name after `->>`'>
    : ParseJsonKey<EatWhitespace<Remainder>> extends [
          infer Name,
          `${infer Remainder}`,
          infer IsIndex,
          infer Segment,
        ]
      ? ParseJsonAccessor<
          Remainder,
          JoinJsonPath<Path, Segment>,
          IsIndex extends true ? LastKey : Name
        > extends [
          infer PropertyName,
          infer PropertyType,
          infer FullPath,
          `${infer Remainder}`,
          infer LastIsIndex,
          infer FinalKey,
        ]
        ? [PropertyName, PropertyType, FullPath, Remainder, LastIsIndex, FinalKey]
        : [
            Name,
            'json',
            JoinJsonPath<Path, Segment>,
            Remainder,
            IsIndex,
            IsIndex extends true ? LastKey : Name,
          ]
      : ParserError<'Expected property name after `->`'>
  : ParserError<'Expected ->'>

type JoinJsonPath<Path extends string, Key> = Path extends ''
  ? Key & string
  : `${Path}.${Key & string}`

type QuoteLastSegment<Path> = Path extends `${infer Head}.${infer Rest}`
  ? `${Head}.${QuoteLastSegment<Rest> & string}`
  : `"${Path & string}"`

type IsJsonIndex<Key> = Key extends `-${infer Digits}` ? IsDigits<Digits> : IsDigits<Key>

type IsDigits<S> = S extends `${Token.Digit}${infer Rest}`
  ? Rest extends ''
    ? true
    : IsDigits<Rest>
  : false

// The alias the parser derived from a JSON path, which an aggregate name replaces.
type JsonAlias<Field> = Field extends { jsonPath: string } ? 'alias' : never

/**
 * Parses a JSON key or array index: letters, digits, `_`, and `-` not starting `->`/`->>`
 * (`foo-bar`, `-1`), or a double-quoted key. Returns [Key, Remainder, IsArrayIndex].
 */
type ParseJsonKey<Input extends string> =
  ParseJsonKeyHelper<Input, ''> extends [`${infer Key}`, `${infer Remainder}`]
    ? Key extends ''
      ? // A quoted key is never an index: `data->"0"` reads the key "0". Its path segment keeps the
        // quotes when it looks like an index, so type resolution does not treat it as one either.
        ParseQuotedLetters<Input> extends [infer Name, `${infer Remainder}`]
        ? [
            Name,
            EatWhitespace<Remainder>,
            false,
            IsJsonIndex<Name> extends true ? `"${Name & string}"` : Name,
          ]
        : ParserError<`Expected JSON key at \`${Input}\``>
      : [Key, EatWhitespace<Remainder>, IsJsonIndex<Key>, Key]
    : ParserError<`Expected JSON key at \`${Input}\``>

type ParseJsonKeyHelper<
  Input extends string,
  Acc extends string,
> = Input extends `${infer L}${infer Remainder}`
  ? L extends Token.Letter
    ? ParseJsonKeyHelper<Remainder, `${Acc}${L}`>
    : L extends '-'
      ? Remainder extends `>${string}`
        ? [Acc, Input]
        : ParseJsonKeyHelper<Remainder, `${Acc}-`>
      : [Acc, Input]
  : [Acc, '']

/**
 * Parses a field typecast (`::type`), returning a tuple of ["Type", "Remainder of text"].
 */
type ParseFieldTypeCast<Input extends string> =
  EatWhitespace<Input> extends `::${infer Remainder}`
    ? ParseIdentifier<EatWhitespace<Remainder>> extends [`${infer CastType}`, `${infer Remainder}`]
      ? [CastType, EatWhitespace<Remainder>]
      : ParserError<`Invalid type for \`::\` operator at \`${Remainder}\``>
    : ParserError<'Expected ::'>

/**
 * Parses a field aggregation (`.max()`), returning a tuple of ["Aggregate function", "Remainder of text"]
 */
type ParseFieldAggregation<Input extends string> =
  EatWhitespace<Input> extends `.${infer Remainder}`
    ? ParseIdentifier<EatWhitespace<Remainder>> extends [
        `${infer FunctionName}`,
        `${infer Remainder}`,
      ]
      ? // Ensure that aggregation function is valid.
        FunctionName extends Token.AggregateFunction
        ? ParseEmptyParens<Remainder> extends `${infer Remainder}`
          ? [FunctionName, Remainder]
          : ParserError<`Expected \`()\` after \`.\` operator \`${FunctionName}\``>
        : ParserError<`Invalid type for \`.\` operator \`${FunctionName}\``>
      : ParserError<`Invalid type for \`.\` operator at \`${Remainder}\``>
    : ParserError<'Expected .'>

/**
 * Parses a (possibly double-quoted) identifier.
 * Identifiers are sequences of 1 or more letters.
 */
type ParseIdentifier<Input extends string> =
  ParseLetters<Input> extends [infer Name, `${infer Remainder}`]
    ? [Name, EatWhitespace<Remainder>]
    : ParseQuotedLetters<Input> extends [infer Name, `${infer Remainder}`]
      ? [Name, EatWhitespace<Remainder>]
      : ParserError<`No (possibly double-quoted) identifier at \`${Input}\``>

/**
 * Parse a consecutive sequence of 1 or more letter, where letters are `[0-9a-zA-Z_]`.
 */
type ParseLetters<Input extends string> = string extends Input
  ? GenericStringError
  : ParseLettersHelper<Input, ''> extends [`${infer Letters}`, `${infer Remainder}`]
    ? Letters extends ''
      ? ParserError<`Expected letter at \`${Input}\``>
      : [Letters, Remainder]
    : ParseLettersHelper<Input, ''>

type ParseLettersHelper<Input extends string, Acc extends string> = string extends Input
  ? GenericStringError
  : Input extends `${infer L}${infer Remainder}`
    ? L extends Token.Letter
      ? ParseLettersHelper<Remainder, `${Acc}${L}`>
      : [Acc, Input]
    : [Acc, '']

/**
 * Parse a consecutive sequence of 1 or more double-quoted letters,
 * where letters are `[^"]`.
 */
type ParseQuotedLetters<Input extends string> = string extends Input
  ? GenericStringError
  : Input extends `"${infer Remainder}`
    ? ParseQuotedLettersHelper<Remainder, ''> extends [`${infer Letters}`, `${infer Remainder}`]
      ? Letters extends ''
        ? ParserError<`Expected string at \`${Remainder}\``>
        : [Letters, Remainder]
      : ParseQuotedLettersHelper<Remainder, ''>
    : ParserError<`Not a double-quoted string at \`${Input}\``>

type ParseQuotedLettersHelper<Input extends string, Acc extends string> = string extends Input
  ? GenericStringError
  : Input extends `${infer L}${infer Remainder}`
    ? L extends '"'
      ? [Acc, Remainder]
      : ParseQuotedLettersHelper<Remainder, `${Acc}${L}`>
    : ParserError<`Missing closing double-quote in \`"${Acc}${Input}\``>

/**
 * Trims whitespace from the left of the input.
 */
type EatWhitespace<Input extends string> = string extends Input
  ? GenericStringError
  : Input extends `${Token.Whitespace}${infer Remainder}`
    ? EatWhitespace<Remainder>
    : Input

/**
 * Creates a new {@link ParserError} if the given input is not already a parser error.
 */
type CreateParserErrorIfRequired<Input, Message extends string> =
  Input extends ParserError<string> ? Input : ParserError<Message>

/**
 * Parser errors.
 */
export type ParserError<Message extends string> = { error: true } & Message
type GenericStringError = ParserError<'Received a generic string'>

export namespace Ast {
  export type Node = FieldNode | StarNode | SpreadNode

  export type FieldNode = {
    type: 'field'
    name: string
    alias?: string
    hint?: string
    innerJoin?: true
    castType?: string
    jsonPath?: string
    jsonAccessor?: '->' | '->>'
    aggregateFunction?: Token.AggregateFunction
    children?: Node[]
  }

  export type StarNode = {
    type: 'star'
  }

  export type SpreadNode = {
    type: 'spread'
    target: FieldNode & { children: Node[] }
  }
}

namespace Token {
  export type Whitespace = ' ' | '\n' | '\t'

  type LowerAlphabet =
    | 'a'
    | 'b'
    | 'c'
    | 'd'
    | 'e'
    | 'f'
    | 'g'
    | 'h'
    | 'i'
    | 'j'
    | 'k'
    | 'l'
    | 'm'
    | 'n'
    | 'o'
    | 'p'
    | 'q'
    | 'r'
    | 's'
    | 't'
    | 'u'
    | 'v'
    | 'w'
    | 'x'
    | 'y'
    | 'z'

  type Alphabet = LowerAlphabet | Uppercase<LowerAlphabet>

  export type Digit = '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | '0'

  export type Letter = Alphabet | Digit | '_'

  export type AggregateFunction = 'count' | 'sum' | 'avg' | 'min' | 'max'
}

// `_Remainder` keeps one node type per parse position, as the inline literals these replace had,
// so equal leaves of different embeds stay distinct types.
type BareField<Name, _Remainder> = { type: 'field'; name: Name }
type CountField<_Remainder> = { type: 'field'; name: 'count'; aggregateFunction: 'count' }
type CastCountField<CastType, _Remainder> = {
  type: 'field'
  name: 'count'
  aggregateFunction: 'count'
  castType: CastType
}
