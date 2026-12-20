import type { BS, PickAll, PickCall, PickSig, Resolve } from '../../../src/types/planner/lookup'
import type { Equal, Expect } from '../helpers'

// Round 52, F8: the lookup of an rpc entry (`PickSig`, `PickCall`, `PickAll`) does not depend on how many calls the entry
// lists. One function/select entry holds the calls of every site that selects it, and the lookup used to walk that
// tuple recursively: TypeScript stops a conditional type at a thousand steps (TS2589), whichever call was asked for.

// 1,280 distinct calls without recursion: the tuple is doubled up to 1,024 and 256 more, then each element is mapped to
// the call of its own key (`I` is the index of the element)
type X1 = [0]
type X2 = [...X1, ...X1]
type X4 = [...X2, ...X2]
type X8 = [...X4, ...X4]
type X16 = [...X8, ...X8]
type X32 = [...X16, ...X16]
type X64 = [...X32, ...X32]
type X128 = [...X64, ...X64]
type X256 = [...X128, ...X128]
type X512 = [...X256, ...X256]
type X1024 = [...X512, ...X512]
type Slots = [...X1024, ...X256]
type NamedOf<T extends unknown[]> = {
  [I in keyof T]: { keys: `k${I & string}`; method: 'POST'; at: I }
}
type Named = NamedOf<Slots>

// the signatures of a function with one overload come after the named calls, one per method
type GetSig = { allowed: 'k1' | 'k2'; method: 'GET'; answer: 'get' }
type PostSig = { allowed: string; method: 'POST'; answer: 'post' }
type WithBody = [...Named, GetSig, PostSig]
type WithoutBody = [...Named, GetSig]
type _75size = Expect<Equal<WithBody['length'], 1282>>

// ---- PickSig: the signature found behind every named call, a miss, and a method that is not the signature's
type _75a = Expect<Equal<PickSig<WithBody, 'k1', never, 'GET'>, GetSig>>
type _75b = Expect<Equal<PickSig<WithBody, 'k1', 'k2', 'GET'>, GetSig>>
type _75c = Expect<Equal<PickSig<WithBody, 'k3', never, 'GET'>, never>>
type _75d = Expect<Equal<PickSig<WithBody, 'k3', 'k1', 'GET'>, never>>
type _75e = Expect<Equal<PickSig<WithBody, 'k1279', 'k1278', 'POST'>, PostSig>>
type _75f = Expect<Equal<PickSig<WithBody, 'k1', never, 'HEAD'>, never>>
type _75g = Expect<Equal<PickSig<WithoutBody, 'k1279', never, 'POST'>, never>>

// ---- PickCall: the key set and the method decide, however far into the tuple the call is
type _75h = Expect<Equal<PickCall<WithBody, 'k0', 'POST'>, { keys: 'k0'; method: 'POST'; at: '0' }>>
type _75i = Expect<
  Equal<PickCall<WithBody, 'k1279', 'POST'>, { keys: 'k1279'; method: 'POST'; at: '1279' }>
>
type _75j = Expect<Equal<PickCall<WithBody, 'k1279', 'GET'>, { unplanned: true }>>
type _75k = Expect<Equal<PickCall<WithBody, 'k1279' | 'k1', 'POST'>, { unplanned: true }>>
type _75l = Expect<Equal<PickCall<WithBody, 'nope', 'POST'>, { unplanned: true }>>

// ---- PickAll: the signature wins over a named call of its method, a key set falls through to its named call, and a
// key set no call lists is unplanned
type _75m = Expect<Equal<PickAll<WithBody, [['k7', never], 'POST'], false>, PostSig>>
type _75n = Expect<Equal<PickAll<WithBody, [['k2', 'k1'], 'GET'], false>, GetSig>>
type _75o = Expect<
  Equal<
    PickAll<WithoutBody, [['k1279', never], 'POST'], false>,
    { keys: 'k1279'; method: 'POST'; at: '1279' }
  >
>
type _75p = Expect<
  Equal<
    PickAll<WithoutBody, [['k5', 'k1279'], 'POST'], false>,
    { keys: 'k5'; method: 'POST'; at: '5' } | { unplanned: true }
  >
>
type _75q = Expect<
  Equal<PickAll<WithoutBody, [['nope', never], 'POST'], false>, { unplanned: true }>
>
type _75r = Expect<
  Equal<
    PickAll<WithoutBody, [['k1', never], 'GET'] | [['k1279', never], 'POST'], false>,
    GetSig | { keys: 'k1279'; method: 'POST'; at: '1279' }
  >
>

// ---- the entry the consumer reads (`{ calls }`)
type Fn<Km extends [[string, string], string]> = BS<'f', 'public', 'fn', {}, never, '', Km>
type _75s = Expect<
  Equal<
    Resolve<Fn<[['k1279', never], 'POST']>, { calls: WithoutBody }>,
    { keys: 'k1279'; method: 'POST'; at: '1279' }
  >
>
type _75t = Expect<Equal<Resolve<Fn<[['k1', never], 'GET']>, { calls: WithoutBody }>, GetSig>>
