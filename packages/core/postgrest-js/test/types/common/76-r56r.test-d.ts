import type { PickAll } from '../../../src/types/planner/lookup'
import type { AmbiguousRpcMessage, DynamicRpcMessage } from '../../../src/types/planner/globals'
import type { Equal, Expect } from '../helpers'

// Round 56 (r56r): the ranges of an rpc entry (`range: [Lo, Hi]`, the key sets from `Lo` to `Hi` one overload takes,
// printed past the bound the generator lists key sets to) as `PickAll` dispatches a key set: its own call first (an
// error too), then the ranges of the overloads that take it by its names, then the body fallback of a POST, then
// unplanned. Two overloads' ranges are an ambiguous call (PGRST203); one overload's several ranges answer as a union.

type Exact = { keys: 'a' | 'b'; method: 'POST'; answer: 'exact' }
type ExactError = { keys: 'a' | 'c'; method: 'POST'; error: 'ambiguous for this key set' }
type Ordinary = {
  range: ['a', 'a' | 'b' | 'c' | 'd']
  method: 'POST'
  overload: 'f(a, b, c, d)'
  answer: 'ordinary'
}
type Fallback = {
  range: [never, 'a' | 'b' | 'c' | 'd' | 'e']
  method: 'POST'
  overload: 'f(jsonb)'
  bodyFallback: true
  answer: 'body'
}
type GetRange = { range: ['a', 'a' | 'b']; method: 'GET'; overload: 'f(a, b, c, d)'; answer: 'get' }
type Calls = [Exact, ExactError, Ordinary, Fallback, GetRange]

type At<S extends string, Mth extends string, P extends string = never> = PickAll<
  Calls,
  [[S, P], Mth],
  true
>

// ---- a key set's own call wins over every range it lies in, its error too
type _76a = Expect<Equal<At<'a' | 'b', 'POST'>, Exact>>
type _76b = Expect<Equal<At<'a' | 'c', 'POST'>, ExactError>>

// ---- a key set from `Lo` to `Hi` takes the range, as one set (not key by key)
type _76c = Expect<Equal<At<'a' | 'd', 'POST'>, Ordinary>>
type _76d = Expect<Equal<At<'a' | 'b' | 'c' | 'd', 'POST'>, Ordinary>>
type _76e = Expect<Equal<At<'a', 'POST'>, Ordinary>>

// ---- the body fallback answers only where no overload takes the key set by its names, the empty set too
type _76f = Expect<Equal<At<'b' | 'c', 'POST'>, Fallback>>
type _76g = Expect<Equal<At<'a' | 'e', 'POST'>, Fallback>>
type _76h = Expect<Equal<At<never, 'POST'>, Fallback>>

// ---- outside every range, or by another method: unplanned (GET has no body fallback, HEAD no range)
type _76i = Expect<Equal<At<'z', 'POST'>, { unplanned: true }>>
type _76j = Expect<Equal<At<'a', 'GET'>, GetRange>>
type _76k = Expect<Equal<At<'a' | 'c', 'GET'>, { unplanned: true }>>
type _76l = Expect<Equal<At<'a', 'HEAD'>, { unplanned: true }>>

// ---- each key set of a call with maybe-keys is dispatched on its own
type _76m = Expect<Equal<At<'a', 'POST', 'b'>, Ordinary | Exact>>
type _76n = Expect<Equal<At<'e', 'POST', 'a'>, Fallback>>

// ---- ranges of two overloads that take the key set are ambiguous; one overload's ranges answer together
type Other = {
  range: ['d', 'a' | 'd' | 'x']
  method: 'POST'
  overload: 'g(d, a, x)'
  answer: 'other'
}
type Twice = { range: ['d', 'a' | 'd']; method: 'POST'; overload: 'f(a, b, c, d)'; answer: 'twice' }
type _76o = Expect<
  Equal<
    PickAll<[Ordinary, Other], [['a' | 'd', never], 'POST'], true>,
    { error: AmbiguousRpcMessage }
  >
>
type _76p = Expect<Equal<PickAll<[Ordinary, Other], [['a' | 'b', never], 'POST'], true>, Ordinary>>
type _76q = Expect<
  Equal<PickAll<[Ordinary, Twice], [['a' | 'd', never], 'POST'], true>, Ordinary | Twice>
>
// two body fallbacks (a json and a jsonb overload) are ambiguous too, and an ordinary range wins over them
type Fallback2 = {
  range: [never, 'a' | 'z']
  method: 'POST'
  overload: 'f(json)'
  bodyFallback: true
}
type _76r = Expect<
  Equal<
    PickAll<[Fallback, Fallback2], [['a', never], 'POST'], true>,
    { error: AmbiguousRpcMessage }
  >
>
type _76s = Expect<
  Equal<PickAll<[Fallback, Fallback2, Ordinary], [['a', never], 'POST'], true>, Ordinary>
>

// ---- a range does not lift the consumer's bound: seven maybe-keys stay dynamic
type _76t = Expect<
  Equal<
    PickAll<Calls, [['a', 'b' | 'c' | 'd' | 'e' | 'f' | 'g' | 'h'], 'POST'], true>,
    { error: DynamicRpcMessage }
  >
>
