#!/bin/zsh
# Negative controls for the type tests: each mutation of the type machinery (or of a test expectation) must make
# the type check fail. A mutation that is not detected means the tests don't protect that rule.
# usage: test/types/mutate.sh   (from anywhere; uses the package's own tsc)
cd "${0:A:h}/../.." || exit 1
T=$PWD/node_modules/.bin/tsc
P=src/types/planner
typeset -A base
# the modes `loose` and `strict` check test/types against the hand-written fixture; `gen` checks the type-check:test
# project, whose tests are typed by the declarations the mapper generated (test/postgrest.generated.d.ts)
stage() { # mode
  rm -rf .mut && mkdir .mut && cp -r src test .mut/
  if [[ $1 == gen ]]; then
    print -r -- '{ "extends": "../tsconfig.test.json", "include": ["src", "test"], "exclude": ["test/types"], "compilerOptions": { "noEmit": true, "composite": false, "declaration": false, "declarationMap": false, "rootDir": ".", "paths": { "@supabase/postgrest-js": ["./src/index.ts"] } } }' > .mut/tsconfig.gen.json
  fi
}
check() { # mode
  if [[ $1 == gen ]]; then $T --noEmit -p .mut/tsconfig.gen.json 2>&1
  else $T --noEmit -p ".mut/test/types/tsconfig.$1.json" 2>&1; fi
}
# the type tests also hold `expect(...).type.toRaiseError` checks, which only tstyche reads: tsc reports those as errors
# on the untouched code too. A mutation is detected when it changes what tsc reports, so the baseline is kept per config
baseline() { # mode
  stage $1
  base[$1]=$(check $1)
}
mut() { # file, sed-expr, mode, label
  stage $3
  sed -i '' "$2" ".mut/$1"
  if cmp -s "$1" ".mut/$1"; then echo "NO-OP (sed matched nothing): $4"; rc=1; return; fi
  out=$(check $3)
  if [[ "$out" == "${base[$3]}" ]]; then echo "NOT DETECTED: $4"; rc=1; else echo "detected:     $4"; fi
}
rc=0
baseline loose
baseline strict
baseline gen
mut test/types/common/4-facts.test-d.ts "s/status: 'ONLINE' }\[\]>>$/status: Status | null }[]>>/;1,12s/{ username: string; status: 'ONLINE' }/{ username: string; status: Status | null }/" loose "eq narrowing expectation flipped"
mut test/types/common/5-embeds.test-d.ts "s/_5b = Expect<Equal<Data<typeof w>, { id: number; channels: { id: number } | null }/_5b = Expect<Equal<Data<typeof w>, { id: number; channels: { id: number } }/" loose "embed widening expectation flipped"
mut test/types/common/1-union.test-d.ts "s#// @ts-expect-error#// ok#" loose "rejection no longer expected"
mut test/types/common/7-response.test-d.ts "s/{ username: string; status?: Status }\[\]/{ username: string; status: Status | null }[]/" loose "stripNulls expectation flipped"
mut test/types/strict/strict.test-d.ts "s#// @ts-expect-error#// ok#" strict "strict rejection no longer expected"
mut src/PostgrestFilterBuilder.ts "s/F \& Gate<B, OpFacts<B, C> \& EqFact<B, C, V>>, M>\$/F, M>/" loose "eq stops adding facts"
mut $P/facts.ts "s/export type Gate<B extends BState, X> = B\['k'\] extends 'w' ? Widening<X> : X/export type Gate<B extends BState, X> = X/" loose "facts applied on mutations"
mut $P/lookup.ts "s/? \[HM\] extends \[Mth\]/? [HM] extends [string]/" loose "rpc dispatch ignores the method"
mut $P/rpc.ts "s/^export type KeyMethods<A, O> = A extends unknown\$/export type KeyMethods<A, O> = [A] extends [unknown]/" loose "rpc key sets stop distributing over argument unions"
mut $P/rpc.ts "s/\[\[SureKeys<A>, MaybeKeys<A>\], M\]/[[SureKeys<A>, never], M]/" loose "rpc maybe-keys dropped from the possible keys"
mut $P/facts.ts "s/^  ? Spread extends true\$/  ? Spread extends 0/" loose "spread .not narrows like an ordinary embed"
mut test/types/common/13-spread.test-d.ts "s/channel_key: number | null }\[\]>>/channel_key: number }[]>>/" loose "spread widening expectation flipped"
mut $P/rpc.ts "/-?: K extends NeverKeys<A>$/{n;s/? never/? K/;}" loose "never-keys treated as maybe-keys"
mut $P/rpc.ts "s/All<IsOp<Exclude<A\[K\], undefined>>> extends true/All<IsOp<Exclude<A[K], undefined>>> extends 0/" loose "operator-looking strings no longer rejected under GET and HEAD"
mut $P/rpc.ts "s/: LastSegment<K> extends/: K extends/" loose "reserved last-segment rule weakened to exact match"
mut $P/options.ts "s/    : 'HEAD' | NoHeadOne<G>/    : NoHeadOne<G>/" loose "non-literal head flag yields one method"
mut $P/options.ts "s/    : 'GET' | 'POST'\$/    : 'POST'/" loose "non-literal get flag yields one method"
mut $P/options.ts "s/^export type RequestedOf<O> = O extends unknown\$/export type RequestedOf<O> = [O] extends [unknown]/" loose "rpc method worked out over the whole option bag union"
mut $P/facts.ts "s/^type RefValues<O> = O extends unknown\$/type RefValues<O> = [O] extends [unknown]/" loose "referenced tables read over the whole option bag union"
mut $P/distribute.ts "s/^export type Selected<Q> = Q extends undefined ? Q0 : Q/export type Selected<Q> = Exclude<Q, undefined>/" loose "an undefined select string no longer means select=*"
mut $P/rpc.ts "s/Calls extends { method: 'HEAD' }/Calls extends { method: 'NONE' }/" loose "head rows leak into the other branch of a non-literal head flag"
mut $P/rpc.ts "s/? KeyRefusal<A, SureKeys<A> | MaybeKeys<A>>/? KeyRefusal<A, SureKeys<A>>/" loose "maybe-keys no longer checked under GET and HEAD"
mut $P/rpc.ts "s/  ? \[A\[keyof A \& string\]\] extends \[undefined\]/  ? string extends NeverKeys<A>/" loose "an index signature of never values is a bag of unknown keys"
mut $P/lookup.ts "s/{ \[K in keyof R \& F\]: K }/{ [K in keyof R \& string]: K }/" loose "star sources not limited to FactColumns"
mut $P/facts.ts "/true extends IsUnreadable<T>\$/{n;s/{ wide: true }/{}/;}" loose "non-literal referencedTable doesn't widen"
mut $P/lookup.ts "s/        ? RefOrderArg<B, C, T>/        ? C/" loose "the column of an order through a literal referencedTable is not checked"
mut $P/lookup.ts "s/> = \`order\${T extends '' ? '' : \`@\${T}\`}|/> = \`order|/" strict "the order key of an embed's column is the root's"
mut $P/lookup.ts "s/^    : Q extends '\*'\$/    : [B['q']] extends ['*']/" strict "the star exception of an order through a referencedTable is read over the whole projection, not per branch"
mut $P/lookup.ts "s/^    : Q extends '\*'\$/    : Q extends never/" loose "an order through a referencedTable is checked before the select of an rpc or a mutation is set"
mut src/PostgrestTransformBuilder.ts "s/    \.\.\.options: \[\] | \[options: O\]/    options?: O/" strict "an order option bag that may be absent loses its undefined"
mut src/PostgrestBuilder.ts "/^  declare readonly '~facts'?: (facts: F) => F\$/d" loose "the facts are not compared between builders (loose)"
mut src/PostgrestBuilder.ts "/^  declare readonly '~facts'?: (facts: F) => F\$/d" strict "the facts are not compared between builders (strict)"
mut src/PostgrestBuilder.ts "s/^  declare readonly '~facts'?: (facts: F) => F\$/  declare readonly '~facts'?: F/" loose "the facts are compared one way only: a builder with more facts is taken for one with fewer"
mut test/types/common/43-filter-state.test-d.ts "s/Equal<Elem<typeof data>\['channels'\], { id: number } | null>>\$/Equal<Elem<typeof data>['channels'], { id: number }>>/" loose "ternary and union expectations flipped"
mut test/types/common/43-filter-state.test-d.ts "s/^type Wide = { id: number; channels: { id: number } | null }\[\]\$/type Wide = { id: number; channels: { id: number } }[]/" loose "wide expectation of an embed filter flipped"
mut $P/facts.ts "s/export type Gate<B extends BState, X> = B\['k'\] extends 'w' ? Widening<X> : X/export type Gate<B extends BState, X> = B['k'] extends 'w' | 't' ? {} : X/" loose "a mutation drops the widening of an embed filter"
mut $P/lookup.ts "s/^  ? \[PickSig<Cs, S, P, Mth>\] extends \[never\]\$/  ? [never] extends [never]/" loose "a function with one overload is no longer dispatched by its signature"
mut $P/lookup.ts "s/^    ? \[S | P\] extends \[L\]\$/    ? [S | P] extends [string]/" strict "a signature call is taken by a member that may send a key outside the signature"
mut $P/lookup.ts "s/? { error: DynamicRpcMessage }/? Dynamic/" strict "an argument object whose keys can't be listed is not an error in strict"
mut $P/rpc.ts "s/^            ? \[SentUnder<A, S | P>\] extends \[Ce\]\$/            ? [A] extends [unknown]/" loose "the values of an argument object are not checked against the one overload it fits"
mut $P/rpc.ts "s/^  ? \[S\] extends \[ParamNames<X>\]\$/  ? [string] extends [string]/" loose "an overload is possible for a member that sends a key it doesn't have"
mut test/types/common/46-rpc-signature.test-d.ts "s/type _46a = Expect<Equal<Data<typeof s1>, 'post'>>/type _46a = Expect<Equal<Data<typeof s1>, 'get'>>/" loose "signature call expectation flipped"
mut test/types/common/46-rpc-signature.test-d.ts "s#// @ts-expect-error#// ok#" strict "signature rejections no longer expected"
mut $P/json.ts "/S extends { readonly key: infer K extends string }\$/{n;s/M extends readonly unknown\[\]/M extends never/;}" loose "a key reads the element of an array: ->'0' on an array is no longer NULL"
mut $P/json.ts "s/^  ? K extends OwnKeys<M>\$/  ? K extends keyof M/" loose "a member only an index signature matches is no longer optional"
mut $P/json.ts "s/^  : number extends M\['length'\]\$/  : number extends never/" loose "an array element past what the type knows is no longer missing"
mut $P/json.ts "s/^  ? M\[\`\${I}\`\]\$/  ? M[number]/" loose "a tuple position reads any element"
mut $P/json.ts "s/^        : null extends V\$/        : undefined extends V/" loose "a missing member counts as a JSON null"
mut $P/json.ts "s/^        : V extends string\$/        : V extends never/" loose "->> no longer keeps a string member's literals"
mut $P/facts.ts "s/^  ? En extends { jnull: true }\$/  ? En extends { jnull: 0 }/" loose "an IS NOT NULL on a -> path removes a JSON null"
mut $P/facts.ts "s/^type Literal<V> = V extends string\$/type Literal<V> = V extends 0/" loose "an eq on an enum member narrows to the enum member, not its literal"
mut test/types/common/45-json-facts.test-d.ts "s/type _indexK = Expect<Equal<typeof onIndexRow.k, string | null>>/type _indexK = Expect<Equal<typeof onIndexRow.k, string>>/" loose "a filter on an index narrows the numeric key's expression"
# a scalar result the tracer proves never NULL is printed without null, in `Returns` and in the planned row; forcing the
# proof off (the generated text of an unproven result) or on must change what the tests that read it report
mut test/types/fixture/db.d.ts "/'f|public|proven_count|\*'/,/source: never/s/row: number\$/row: number | null/" loose "a proven scalar row regains its null in the planned call"
mut test/types/fixture/db.d.ts "s/proven_ids: { Args: Record<string, never>; Returns: number\[\] }/proven_ids: { Args: Record<string, never>; Returns: (number | null)[] }/" loose "a proven set of scalars regains the null of its elements in Returns"
mut test/postgrest.generated.d.ts "/^        proof_count_messages: {\$/,/Returns:/s/Returns: number\$/Returns: number | null/" gen "proof forced off: the Returns of a proven count regains its null"
mut test/postgrest.generated.d.ts "/'f|public|proof_count_messages|\*'/,/source: never/s/row: number\$/row: number | null/" gen "proof forced off: the planned result of a proven count regains its null"
mut test/postgrest.generated.d.ts "/'f|public|proof_message_ids|\*'/,/source: never/s/row: number\$/row: number | null/" gen "proof forced off: the elements of a proven set regain their null"
mut test/postgrest.generated.d.ts "/^        proof_strict_count: {\$/,/Returns:/s/Returns: number | null\$/Returns: number/" gen "proof forced on: an unproven STRICT result loses its null"
# a column the file declares of a table reaches the `Returns` of a function whose body passes it through, as it does the planned rows
mut test/postgrest.generated.d.ts "/^        function_returning_set_of_rows: {\$/,/}\[\]\$/s#^\( *data: \).*\$#\1Json | null#" gen "the Returns of a function loses the claim of the stored column it passes through"
# a filter operand on a JSON path of a declared column takes the declared member type, as the select of that path does
mut test/postgrest.generated.d.ts "s#\(|data->>en': { type: \)import('@supabase/postgrest-js').PgrstJsonText<.*key: 'en' }]>;#\1string | null;#" gen "the operand of a filter on a declared ->> path regains the catalog type"
mut test/types/common/48-column-overrides.test-d.ts "s/^      t: 'light' | 'dark' | null\$/      t: string | null/" loose "a ->> of a declared string member no longer keeps its literals (expectation flipped)"
mut test/types/common/48-column-overrides.test-d.ts "s#// @ts-expect-error#// ok#" loose "the rejections of an overridden Insert and Update are no longer expected"
mut test/types/fixture/overrides.d.ts "/Insert: {/,/}/s/^\( *\)quantity:/\1quantity?:/" loose "an Insert requirement a column override declares is no longer required"
mut test/types/fixture/overrides.d.ts "/Update: {/,/}/s/^\( *\)priority:/\1priority?:/" strict "an Update requirement a column override declares is no longer required"
mut test/types/fixture/overrides.d.ts "/Update: {/,/}/s/^\( *\)quantity?:/\1quantity:/" strict "the Update of a column an override makes required on Insert becomes required too"
mut test/types/fixture/overrides.d.ts "/'r|ovr|cases_view|/,/base:/s/^\( *\)label: \(.*\)\$/\1label: \2 | null/" loose "a view column declared non-null keeps its null in the planned row"
mut $P/json.ts "/^type KeyOf<M, K extends string>/,/^  : undefined/s/^    ? M\[K\]\$/    ? M[K] | undefined/" loose "a required member of a declared JSON shape is read as maybe missing"
mut $P/facts.ts "s/^  ? E\[P\] extends { join: 'inner'; path: infer Pa extends readonly string\[\] }\$/  ? E[P] extends { join: 'inner'; cardinality: 'one'; path: infer Pa extends readonly string[] }/" loose "an inner-joined to-many below a left to-one no longer turns the to-one null (the walk stops at it)"
mut $P/facts.ts "/^    : E\[P\] extends { cardinality: 'many' }\$/{n;s/      ? never/      ? E[P] extends { path: infer Pa extends readonly string[] } ? Land<E, Init<Pa>> : never/;}" loose "a left-joined to-many no longer stops the walk: it climbs to the to-one above it, which the filter on its column turns null"
mut test/types/common/49-embed-overrides.test-d.ts "s/^type BranchWide = { id: number; project: { name: string } | null }/type BranchWide = { id: number; project: { name: string } }/" loose "a claim is taken to override the widening of a filter, a limit and a range on its embed"
mut test/types/fixture/embed-overrides.d.ts "/'r|emb|branches|id, project:projects(name)': {/,/base:/s/^\( *\)project: PgrstObject<\(.*\)>\$/\1project: PgrstObject<\2> | null/" loose "a claimed to-one embed keeps its null in the planned row"
mut test/types/common/49-embed-overrides.test-d.ts "s/^type PetPlansWide = { id: number; owner: { id: number; plans: { id: number }\[\] } | null }/type PetPlansWide = { id: number; owner: { id: number; plans: { id: number }[] } }/" loose "a filter on a computed !inner descendant is taken not to turn the claimed owner null"
mut test/types/fixture/embed-overrides.d.ts "/'r|emb|pets|id, owner:owners(id, plans:owner_plan!inner(id))': {/,/base:/s/^        }>\$/        }> | null/" loose "a claimed owner with a computed !inner descendant keeps its null in the planned row"
# function claims (fixture/function-overrides.d.ts): a declared result is the printed one, in `Returns` and in the planned
# call, a declared argument narrows the call, and the variants of a signature restrict the key sets a call may carry
mut test/types/common/50-function-overrides.test-d.ts "s/type _50a = Expect<Equal<Data<typeof plan>, string>>/type _50a = Expect<Equal<Data<typeof plan>, string | null>>/" loose "a scalar declared never null: expectation flipped"
mut test/types/common/50-function-overrides.test-d.ts "s#// @ts-expect-error#// ok#" loose "the rejections of a declared argument and of the variants are no longer expected"
mut test/types/fixture/function-overrides.d.ts "/'f|fno|account_plan|\*'/,/source: never/s/row: string\$/row: string | null/" loose "a scalar declared never null regains its null in the planned call"
mut test/types/fixture/function-overrides.d.ts "s/account_plan: { Args: { name_param: string }; Returns: string }/account_plan: { Args: { name_param: string }; Returns: string | null }/" loose "a scalar declared never null regains its null in Returns"
mut test/types/fixture/function-overrides.d.ts "s/settings: { Args: { owner: Owner }; Returns/settings: { Args: { owner: string }; Returns/" loose "a declared argument type is the catalog's again"
mut test/types/fixture/function-overrides.d.ts "/'f|fno|plan_of|\*'/,/source: {/s/^\( *row: PgrstObject<{ name: .*; plan: Plan\) }>\$/\1 | null }>/" loose "a declared column of a table function regains its null in the planned rows"
mut test/types/fixture/function-overrides.d.ts "/'f|fno|plan_of|plan'/,/source: {/s/row: PgrstObject<{ plan: Plan }>/row: PgrstObject<{ plan: Plan | null }>/" loose "a declared column of a table function regains its null in the projection of an rpc"
mut test/types/fixture/function-overrides.d.ts "/'f|fno|addresses|\*'/,/source: {/s/city: City | null/city: City/" loose "a composite attribute declared a value loses the null the composite may hold"
mut test/types/fixture/function-overrides.d.ts "/'f|fno|account_record|\*'/,/source: never/s/row: Record_ | null/row: Record_/" loose "an anonymous record declared a shape loses the null of the call"
mut test/types/fixture/function-overrides.d.ts "s/in_plan?: never/in_plan?: string/g" loose "a variant no longer leaves out one of the arguments that go together"
mut test/types/fixture/function-overrides.d.ts "s/in_plan?: never/in_plan?: string/g" strict "a variant no longer leaves out one of the arguments that go together (strict)"
mut test/types/fixture/function-overrides.d.ts "s/search?: never/search?: string/g" loose "a variant no longer leaves out the other one of the arguments that go together"
mut test/types/fixture/function-overrides.d.ts "/^        find_accounts:/,/^        find_accounts_plain/s/max_rows?: number/max_rows?: never/g" loose "the argument no variant lists is no longer free in a variant"
mut test/types/fixture/function-overrides.d.ts "/^        find_accounts:/,/^        find_accounts_plain/s/search_name: string;/search_name?: string;/g" loose "a variant makes the required argument it does not list optional"
# a write through a view that does not enforce its query answers with the `WriteRow` the Database lists for it (fixture/
# overrides.d.ts), not with the Row a declaration holds for the reads: in a planned select, in `*` and in an unplanned select
mut $P/lookup.ts "s/^type WriteRel<Rel> = Rel extends { WriteRow: infer W } ? Answering<Rel, W> : Rel\$/type WriteRel<Rel> = Rel/" loose "a write answers with the row of the reads: the WriteRow of the view is ignored"
mut $P/lookup.ts "s/^type WriteRel<Rel> = Rel extends { WriteRow: infer W } ? Answering<Rel, W> : Rel\$/type WriteRel<Rel> = Rel/" strict "a write answers with the row of the reads: the WriteRow of the view is ignored (strict)"
mut $P/lookup.ts "s/^  row: RowOf<AnswerRel<RelOf<DB, S, R>, St>>\$/  row: RowOf<RelOf<DB, S, R>>/" loose "the unplanned row of a write is the Row of the reads"
mut $P/lookup.ts "s/^  st: StarOf<AnswerRel<RelOf<DB, S, R>, St>, InferFns<DB, S>>\$/  st: StarOf<RelOf<DB, S, R>, InferFns<DB, S>>/" loose "the star of a write is the Row of the reads"
mut $P/lookup.ts "s/^  st: StarOf<AnswerRel<RelOf<DB, S, R>, St>, InferFns<DB, S>>\$/  st: StarOf<RelOf<DB, S, R>, InferFns<DB, S>>/" strict "the star of a write is the Row of the reads (strict)"
mut test/types/fixture/overrides.d.ts "/^          WriteRow: {\$/,/^          }\$/s/^\( *\)label: \(.*\) | null\$/\1label: \2/" loose "the WriteRow of a view takes the declaration of the reads: the label loses its null"
mut test/types/fixture/overrides.d.ts "/^          WriteRow: {\$/,/^          }\$/s/^\( *\)label: \(.*\) | null\$/\1label: \2/" strict "the WriteRow of a view takes the declaration of the reads: the label loses its null (strict)"
mut test/types/fixture/overrides.d.ts "/'w|ovr|cases_view|/,/base:/s/^\( *\)label: \(.*\) | null\$/\1label: \2/" loose "the planned row of a write through a view regains the declaration of the reads"
mut test/types/fixture/overrides.d.ts "/'w|ovr|cases_view|/,/base:/s/^\( *\)label: \(.*\) | null\$/\1label: \2/" strict "the planned row of a write through a view regains the declaration of the reads (strict)"
# a claim on a view column is the type of the column in every select position that reads it (fixture/view-claims.d.ts,
# declared in fixture/supabase.overrides.ts): nested, in the rows of a computed relationship and of an rpc, as a filter
# operand; what the query adds itself (a left spread's null) stays
mut test/types/fixture/view-claims.d.ts "s/^type Subscription = PgrstObject<{ tier: Tier; note: Note }>/type Subscription = PgrstObject<{ tier: Tier | null; note: Note }>/" loose "a claimed view column nested under embeds and in a computed relationship regains its null"
mut test/types/fixture/view-claims.d.ts "s/^type Subscription = PgrstObject<{ tier: Tier; note: Note }>/type Subscription = PgrstObject<{ tier: string | null; note: Note }>/" strict "a claimed view column nested under embeds and in a computed relationship is the catalog's again (strict)"
mut test/types/fixture/view-claims.d.ts "/'f|vcl|all_subscriptions|id, tier, note': {/,/source:/s/^\( *\)tier: Tier\$/\1tier: Tier | null/" loose "a claimed view column regains its null in the rows of an rpc that returns the view"
mut test/types/fixture/view-claims.d.ts "/'r|vcl|invoices|id, \.\.\.subscriptions(tier, note)': {/,/base:/s/tier: Tier | null/tier: Tier/" loose "a left spread loses the null the query adds when the parent has no match"
mut test/types/fixture/view-claims.d.ts "/'r|vcl|invoices|id, \.\.\.subscriptions!inner(tier, note)': {/,/base:/s/tier: Tier\$/tier: Tier | null/" loose "an inner spread of a claimed view column regains its null"
mut test/types/fixture/view-claims.d.ts "/|orgs.subscriptions.tier': {/,/embed:/s/type: Tier/type: string/" loose "the operand of a filter on the nested path is the catalog's type, not the claim"
mut test/types/common/52-view-column-claims.test-d.ts "s/^type Tier = 'free' | 'pro'\$/type Tier = 'free' | 'pro' | null/" loose "view column claim expectation flipped"
mut test/types/common/52-view-column-claims.test-d.ts "s#// @ts-expect-error#// ok#" loose "the rejection of a value the claim does not list is no longer expected"
# column lists (`.select([...])`, src/types/planner/columns.ts): the tuple, the union, the partial array and the empty
# list each have a rule, and a column reads as the select string reads it
mut $P/columns.ts "s/^    : EmptyListMessage\$/    : unknown/" loose "an empty tuple is no longer rejected"
mut $P/columns.ts "s/^      number extends Cols\['length'\]\$/      \[1\] extends \[0\]/" loose "an array that is not a tuple selects every column of its element type"
mut $P/columns.ts "s/^        ? keyof R \& string\$/        ? string/" loose "a column list may name any string"
mut $P/columns.ts "s/^> = ApplyFacts<ListDesc<RB<DB, Schema, Relation, Q0>, Cols>, {}>\$/> = Required<ApplyFacts<ListDesc<RB<DB, Schema, Relation, Q0>, Cols>, {}>>/" loose "the row of ColumnsRow is not the row .select(list) answers with, so a generic repository needs a cast"
mut test/types/common/51-column-lists.test-d.ts "s#// @ts-expect-error#// ok#" loose "the rejections of a column list are no longer expected"
mut $P/columns.ts "s/^  \[I in keyof Cols\]: Cols\[I\] extends infer C extends string ? Only<C> : never\$/  [I in keyof Cols]: Cols[I]/" loose "a column a condition picks inside a tuple is promised by the row"
# a filter of a write tests the rows before the write: its operands are the row of the reads, not the row a write answers with
# (only the write state is mutated: the read state's opRow is the same text, and its row already is the row of the reads)
mut $P/lookup.ts "/^export type WB</,/^}/s/^  opRow: RowOf<RelOf<DB, S, R>>\$/  opRow: RowOf<AnswerRel<RelOf<DB, S, R>, St>>/" loose "the operand of a write filter is typed by the row a write answers with"
mut $P/lookup.ts "/^export type WB</,/^}/s/^  opRow: RowOf<RelOf<DB, S, R>>\$/  opRow: RowOf<AnswerRel<RelOf<DB, S, R>, St>>/" strict "the operand of a write filter is typed by the row a write answers with (strict)"
mut test/types/common/51-column-lists.test-d.ts "s#// @ts-expect-error is not assignable to type 'Pick<UserRow, C> | null'#// ok#" loose "a generic repository returning the whole Pick of a loose array is accepted"
mut test/types/common/51-column-lists.test-d.ts "s/type _51zo = Expect<Equal<Awaited<typeof g3>, { username?: string } | null>>/type _51zo = Expect<Equal<Awaited<typeof g3>, { username: string } | null>>/" loose "the row of a non-tuple array expectation flipped"
mut test/types/common/51-column-lists.test-d.ts "s/^  Equal<Data<typeof o4>, { id: number; lane: 'open' | 'closed' | 'fly' | null }\[\]>\$/  Equal<Data<typeof o4>, { id: number; lane: 'open' | 'closed' | null }[]>/" loose "the widened enum of a list expectation flipped"
mut test/types/fixture/overrides.d.ts "s/^            lane: Lane | null\$/            lane: Kind | null/" loose "a list reads the column of the database, not its declaration"
mut test/types/strict/column-lists.test-d.ts "s#// @ts-expect-error#// ok#" strict "the strict policy of what follows a column list is no longer expected"
# argument variants on a call whose key sets the consumer cannot list (more than 6 maybe-keys)
mut $P/rpc.ts "s/^type SentFor<A, K extends string> = string extends K ? Sent<A> : SentUnder<A, K>\$/type SentFor<A, K extends string> = SentUnder<A, K>/" loose "a call with too many optional keys is held to every key being sent, so a variant is satisfied by the all-present one"
mut test/types/common/50-function-overrides.test-d.ts "s#// @ts-expect-error Argument of type '\[{ id: number; o0?: number | undefined; o1?: number | undefined; } \& Free\]'#// ok#" loose "the variable that may send one key of a pair is no longer expected to be refused"
# a computed column of a view is written by the statements an INSTEAD OF trigger takes, and by no other (migration 20)
mut test/postgrest.generated.d.ts "/^        s20_visible_accounts: {\$/,/Update: {/{/secret?/d;}" gen "a trigger-written computed column is left out of the insert the trigger takes"
mut test/postgrest.generated.d.ts "/^        s20_update_only_accounts: {\$/,/Update: {/s/^            name?: string\$/&; secret?: string | null/" gen "a computed column is written by an insert no trigger takes"
mut test/postgrest.generated.d.ts "/^        s20_untriggered_accounts: {\$/,/FactColumns/s/^            name?: string\$/&; secret?: string | null/" gen "a computed column is written through a view no trigger takes"
# a statement an INSTEAD OF trigger takes answers with the row the trigger returns (`TriggerRow`, the `t|` entries, fixture/
# db.d.ts `trig_things`), and a statement it does not take keeps what the view proves; the filters are planned once
mut $P/lookup.ts "s/^  tk: TakenIn<DB, S, R, St>\$/  tk: never/" loose "a statement the trigger takes is looked up as a write PostgreSQL does itself"
mut $P/lookup.ts "s/^  tk: TakenIn<DB, S, R, St>\$/  tk: never/" strict "a statement the trigger takes is looked up as a write PostgreSQL does itself (strict)"
mut $P/lookup.ts "s/^  tk: TakenIn<DB, S, R, St>\$/  tk: \`t|\${SchemaOf<DB, S>}|\${R}\`/" loose "every statement of a view with a trigger is looked up as the one the trigger takes"
mut $P/lookup.ts "s/^  tk: TakenIn<DB, S, R, St>\$/  tk: \`t|\${SchemaOf<DB, S>}|\${R}\`/" strict "every statement of a view with a trigger is looked up as the one the trigger takes (strict)"
# each member of a relation union is looked up as the statement that answers it: the one a trigger takes as `t`, the others as `w`
mut $P/lookup.ts "s/^  ? \`t|\${SR}\`\$/  ? \`w|\${SR}\`/" loose "a member of a relation union that a trigger takes is looked up as the write PostgreSQL does itself"
mut $P/lookup.ts "s/^  : \`w|\${SR}\`\$/  : \`t|\${SR}\`/" strict "a member of a relation union that no trigger takes is looked up as the one a trigger takes (strict)"
mut $P/lookup.ts "s/^  row: RowOf<AnswerRel<RelOf<DB, S, R>, St>>\$/  row: RowOf<WriteRel<RelOf<DB, S, R>>>/" loose "the unplanned row of a statement a trigger takes is the one of the write PostgreSQL does itself"
mut $P/lookup.ts "s/(true extends TakenBy/(X extends TakenBy/;s/(false extends TakenBy/(true extends TakenBy/;s/(X extends TakenBy/(false extends TakenBy/" loose "the rows of the statements a trigger takes and does not take are swapped"
# an upsert is an insert that may update: when the two answer differently the response is either row (58-mixed-upsert)
mut $P/lookup.ts "s/^      | (false extends TakenBy<Rel, St> ? WriteRel<Rel> : never)\$/      | ([TakenBy<Rel, St>] extends [false] ? WriteRel<Rel> : never)/" loose "a statement the trigger takes hides the row of the one it does not in an upsert"
mut $P/lookup.ts "s/^      | (true extends TakenBy<Rel, St>\$/      | ([TakenBy<Rel, St>] extends [true]/" loose "an upsert hides the row of the trigger behind the one of the write PostgreSQL does itself"
mut $P/lookup.ts "s/= Taken extends true\$/= [Taken] extends [false]/;s/^  ? \`t|\${SR}\`\$/  ? \`w|\${SR}\`/;s/^  : \`w|\${SR}\`\$/  : \`t|\${SR}\`/" loose "a member an upsert answers both ways is planned as the statement the trigger takes alone"
mut src/PostgrestQueryBuilder.ts "s/WB<DB, S, R, 'insert' | 'update'>/WB<DB, S, R, 'insert'>/" loose "an upsert is held to be an insert only: a trigger for the update widens nothing"
mut src/PostgrestQueryBuilder.ts "s/WB<DB, S, R, 'insert' | 'update'>/WB<DB, S, R, 'update'>/" loose "an upsert is held to be an update only: a trigger for the insert widens nothing"
mut src/PostgrestQueryBuilder.ts "s/WB<DB, S, R, 'update'>/WB<DB, S, R, 'insert'>/" loose "an update is looked up as the statement an insert is"
mut test/types/fixture/db.d.ts "s/^          InsteadOf: 'update'\$/          InsteadOf: 'insert'/" loose "the Database lists the other statement as the one the trigger takes"
mut test/types/fixture/db.d.ts "s/^          InsteadOf: 'update'\$/          InsteadOf: 'insert' | 'update'/" loose "the Database lists a trigger for the insert the view does not have"
# an INSTEAD rule that takes a DELETE answers with the row the rule returns, as a trigger does (`InsteadOf: 'delete'`)
mut src/PostgrestQueryBuilder.ts "s/WB<DB, S, R, 'delete'>/WB<DB, S, R, 'update'>/" loose "a delete is looked up as the statement an update is"
mut test/types/fixture/db.d.ts "s/^          InsteadOf: 'delete'\$/          InsteadOf: 'update'/" loose "the Database lists a rule that takes the delete as taking the update"
# the same through the declarations the mapper generated (migration 53): the rule of `s53_ruled_delete` takes its DELETE, and an
# upsert of `s53_checked_over_keyless` is an INSERT the rule answers or an UPDATE the trigger does
mut test/postgrest.generated.d.ts "/^        s53_ruled_delete: {\$/,/FactColumns/s/^          InsteadOf: 'delete'\$/          InsteadOf: 'update'/" gen "the generated Database lists the rule that takes the delete as taking the update"
mut test/postgrest.generated.d.ts "/^        s53_checked_over_keyless: {\$/,/FactColumns/s/^          InsteadOf: 'insert' | 'update'\$/          InsteadOf: 'update'/" gen "the generated Database leaves out the rule that takes the insert of the view: the insert answers with the row the option checks"
mut test/postgrest.generated.d.ts "/^        s53_keyless_ruled: {\$/,/FactColumns/s/^          InsteadOf: 'insert'\$/          InsteadOf: 'insert' | 'update'/" gen "the generated Database lists an update the view's rule does not take: an upsert answers with the rule's row alone"
# an rpc argument takes NULL where the database does, and a GET or HEAD has no way to send it (migration 24)
mut $P/rpc.ts "/HoldsNull<Exclude<A\[K\], undefined>> extends true/s/extends true/extends 0/" loose "a NULL under GET and HEAD is no longer refused"
mut test/types/fixture/db.d.ts "/^        null_sig:/s/a: number | null/a: number/" loose "a required argument no longer takes NULL"
mut test/types/fixture/db.d.ts "/^        null_sig:/s/b?: string | null/b?: string/" loose "an optional argument no longer takes NULL"
mut test/postgrest.generated.d.ts "/^        s24_default_arg: {\$/,/Returns/s/b?: number | null/b?: number/" gen "an argument that has a default no longer takes NULL"
# an argument object typed by an index signature: its values decide the GET and HEAD refusal, and it is no known empty key set
mut $P/rpc.ts "s/^    ? NullRefusal<A, K>\$/    ? never/" loose "an index signature is no longer checked for NULL under GET and HEAD"
mut $P/rpc.ts "/^    ? never\$/{n;s/^    : string\$/    : never/;}" loose "an index signature is a known empty key set again"
# a STRICT function declared never NULL: an argument that defaults to NULL is required, and a call that leaves it out keeps NULL (migration 36)
mut test/postgrest.generated.d.ts "/^        s34_strict_null_default: {\$/,/Returns/s/n: number/n?: number/" gen "an argument that defaults to NULL of a STRICT function declared never NULL is optional again"
mut test/postgrest.generated.d.ts "/^    'f|public|s36_strict_body|\*': {\$/,/keys: 'a'/s/row: number | null/row: number/" gen "an rpc call body-admitted without its NULL default argument is typed never NULL"
mut test/postgrest.generated.d.ts "/^    'r|public|s15_orgs|id, s36_org_tag/,/row:/s/s36_org_tag: string | null/s36_org_tag: string/" gen "a computed field that leaves out a NULL default argument is typed never NULL"
# the entry of a function that takes no argument allows no key, and a call of its generated `Args` type is matched to it (only the strict policy rejects one the lookup misses)
mut $P/lookup.ts "s/^    ? \[S | P\] extends \[L\]\$/    ? [L] extends [never] ? never : [S | P] extends [L]/" strict "an rpc entry that allows no key is no longer matched"
# a computed column a view above a rule and a trigger on one view forwards: the INSERT or the UPDATE the rule takes receives the
# whole row, so the generated Insert or Update keeps the column (migration 60)
mut test/postgrest.generated.d.ts "/^        s60_outer_insert_both: {\$/,/FactColumns/{/^          Insert: {\$/,/^          }\$/{/secret?/d;};}" gen "the generated Insert of a view above a rule and a trigger leaves out the computed column the rule receives"
mut test/postgrest.generated.d.ts "/^        s60_outer_update_both: {\$/,/FactColumns/{/^          Update: {\$/,/^          }\$/{/secret?/d;};}" gen "the generated Update of a view above a rule and a trigger leaves out the computed column the rule receives"
mut test/postgrest.generated.d.ts "/^        s60_outer_insert_rule: {\$/,/FactColumns/{/^          Insert: {\$/,/^          }\$/{/secret?/d;};}" gen "the generated Insert of a view above a rule alone leaves out the computed column the rule receives"
# a view whose only INSTEAD rule for a statement is conditional: PostgreSQL refuses the statement, so the generated type offers it
# no Insert or Update, and a view a trigger takes the INSERT of keeps the computed column (migration 63)
mut test/postgrest.generated.d.ts "/^        s63_cond_insert: {\$/,/FactColumns/s/^          Update: {\$/          Insert: { id: number; name: string }; Update: {/" gen "the generated type offers an INSERT a conditional-only INSTEAD rule view refuses"
mut test/postgrest.generated.d.ts "/^        s63_cond_update: {\$/,/FactColumns/s/^          Insert: {\$/          Update: { name?: string }; Insert: {/" gen "the generated type offers an UPDATE a conditional-only INSTEAD rule view refuses"
mut test/postgrest.generated.d.ts "/^        s63_cond_trigger: {\$/,/FactColumns/{/^          Insert: {\$/,/^          }\$/{/secret?/d;};}" gen "the generated Insert of a view a trigger takes beside a conditional rule leaves out the computed column"
# the ranges of an rpc entry (`range: [Lo, Hi]`), matched after the key set's own call and before the body fallback (r56r)
mut $P/lookup.ts "s/^    ? \[Lo\] extends \[K\]\$/    ? [never] extends [K]/" loose "a key set below the lower bound of a range takes the range"
mut $P/lookup.ts "s/^  : true extends IsUnion</  : false extends IsUnion</" loose "the ranges of two overloads are no longer ambiguous"
mut $P/lookup.ts "s/RangeCall<Cs\[number\], K, Mth, false>/RangeCall<Cs[number], K, Mth, boolean>/" loose "the body fallback is matched with the ordinary ranges"
rm -rf .mut
exit $rc
