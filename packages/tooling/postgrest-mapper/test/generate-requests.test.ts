import fs = require('node:fs')
import path = require('node:path')
import ts = require('typescript')
import { normalizeSelect, planKeysOf, planRequestOf, scanSource } from '../src'
import {
  canEnumerate,
  operandRequestOf,
  planOperandsOf,
  planRpcOf,
  variantsOf,
} from '../src/generate/requests'

const keysOf = (source: string, exposedSchemas?: string[]) =>
  planKeysOf(scanSource('a.ts', source, exposedSchemas ? { exposedSchemas } : {}), new Set()).map(
    (k) => k.key
  )

/** The client's own function, compiled from its source (the mapper has no dependency on the client package). */
function loadClientNormalizeSelect(): (select: string) => string {
  const file = path.resolve(__dirname, '../../../core/postgrest-js/src/normalizeSelect.ts')
  const { outputText } = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const mod: { exports: { normalizeSelect?: (select: string) => string } } = { exports: {} }
  new Function('module', 'exports', outputText)(mod, mod.exports)
  return mod.exports.normalizeSelect!
}
const clientNormalizeSelect = loadClientNormalizeSelect()

describe('normalizeSelect', () => {
  const inputs = [
    '*',
    'id, name',
    ' id ,\n  name\t',
    'a:b, "col umn", c',
    'id, "a ""b"" c", d',
    'id,\n  messages (id,\n    channels(id) )',
    '"unterminated, quote',
    '',
  ]

  it.each(inputs)('agrees with the postgrest-js function on %j', (select) => {
    expect(normalizeSelect(select)).toBe(clientNormalizeSelect(select))
  })

  it('removes whitespace outside double quotes only', () => {
    expect(normalizeSelect('id,  "a b" ,\n c')).toBe('id,"a b",c')
  })
})

describe('plan keys', () => {
  it('derives one key per kind, schema, relation and select as written, sorted and deduplicated', () => {
    const keys = keysOf(
      `
      supabase.from('users').select('username,  status')
      supabase.from('users').select('username,  status')
      supabase.from('users').select('username,status')
      supabase.schema('other').from('users').select('username')
      supabase.from('users').update({ a: 1 }).select('username')
      `,
      ['public']
    )
    expect(keys).toEqual([
      'r|other|users|username',
      'r|public|users|username,  status',
      'r|public|users|username,status',
      'w|public|users|username',
    ])
  })

  it('plans the write of a view an INSTEAD OF trigger takes for both answers, and no other', () => {
    const scan = scanSource(
      'a.ts',
      `
      supabase.from('v').update({ a: 1 }).select('id')
      supabase.from('v').select('id')
      supabase.from('users').update({ a: 1 }).select('id')
      `,
      { exposedSchemas: ['public'] }
    )
    expect(planKeysOf(scan, new Set(['public.v'])).map((k) => k.key)).toEqual([
      'r|public|v|id',
      't|public|v|id',
      'w|public|users|id',
      'w|public|v|id',
    ])
  })

  it('leaves out bare stars, rpc calls and unresolved schemas', () => {
    const keys = keysOf(
      `
      supabase.from('users').select('*')
      supabase.from('users').select()
      supabase.rpc('f', { a: 1 }).select('id')
      supabase.from('users').select('username')
      `
    )
    expect(keys).toEqual([])
  })

  it('plans a chain in every candidate schema and marks the ones it only guesses', () => {
    const scan = scanSource('a.ts', `supabase.from('users').select('username')`, {
      exposedSchemas: ['personal', 'public'],
    })
    const keys = planKeysOf(scan, new Set())
    expect(keys.map((k) => [k.key, k.schemaCount, k.speculative])).toEqual([
      ['r|personal|users|username', 2, false],
      ['r|public|users|username', 2, false],
    ])
    const guessed = planKeysOf(
      scanSource(
        'a.ts',
        `const s = 'id, channels(id)'\nsupabase.from('users')\nsupabase.from('messages')\nfoo(s)`,
        { exposedSchemas: ['public'] }
      ),
      new Set()
    )
    for (const k of guessed) expect(k.speculative).toBe(true)
  })
})

describe('plan requests', () => {
  it('reads with GET, the normalised select and the schema profile', () => {
    expect(
      planRequestOf({ kind: 'r', schema: 'public', relation: 'users', select: 'id, "a b"' })
    ).toEqual({
      method: 'GET',
      url: '/users?select=id%2C%22a%20b%22',
      headers: { 'Accept-Profile': 'public' },
    })
  })

  it('writes with a POST that asks for the representation', () => {
    expect(
      planRequestOf({ kind: 'w', schema: 'other', relation: 'odd name', select: 'id' })
    ).toEqual({
      method: 'POST',
      url: '/odd%20name?select=id',
      headers: {
        'Content-Profile': 'other',
        'Content-Type': 'application/json',
        Prefer: 'return=representation',
      },
      body: '{}',
    })
  })
})

describe('rpc plan keys of a select that no chain reaches', () => {
  const SIGNATURES = new Map([
    ['public.f', [{ id: 'f(a, b)', required: ['a'], optional: ['b'], body: false }]],
  ])
  const HELPER = `
    function projected(builder) { return builder.select('x') }
    projected(supabase.rpc('f', { a: 1 }, { get: true }))
  `
  const entriesOf = (source: string, withObserved = true) => {
    const scan = scanSource('a.ts', source, { exposedSchemas: ['public'] })
    const used = withObserved ? scan : { ...scan, selects: [] }
    return planRpcOf(used, SIGNATURES)
      .filter((k) => k.select === 'x')
      .map((k) => [k.entry, k.keys, k.method])
  }

  it('plans the select for the methods the file calls the function with, at both ends of its one signature', () => {
    expect(entriesOf(HELPER)).toEqual([
      ['f|public|f|x', ['a', 'b'], 'GET'],
      ['f|public|f|x', ['a'], 'GET'],
    ])
  })

  it('plans it the same when the file calls it with no key set it can see', () => {
    expect(entriesOf(HELPER, false)).toEqual([
      ['f|public|f|x', ['a', 'b'], 'POST'],
      ['f|public|f|x', ['a'], 'POST'],
    ])
  })
})

describe('the key sets planned for an rpc target', () => {
  const sig = (required: string[], optional: string[], body = false) => ({
    id: JSON.stringify([required, optional, body]),
    required,
    optional,
    body,
  })
  const keysOf = (
    keys: string[] | null,
    signatures: ReturnType<typeof sig>[],
    maybe: string[] = []
  ) => variantsOf(keys, signatures, maybe).map((v) => [v.keys, v.signature !== undefined] as const)

  it('plans the only overload at the ends of its signature, however many optional keys it has', () => {
    const optional = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j']
    expect(keysOf(null, [sig(['id'], optional)])).toEqual([
      [['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'id', 'j'], true],
      [['id'], true],
    ])
    // whatever the call names: a literal inside the signature is no new key set
    expect(keysOf(['id', 'c'], [sig(['id'], optional)])).toEqual(
      keysOf(null, [sig(['id'], optional)])
    )
  })

  it('plans a literal key set the only overload does not take as written, to say why', () => {
    expect(keysOf(['id', 'nope'], [sig(['id'], ['a'])])).toEqual([
      [['a', 'id'], true],
      [['id', 'nope'], false],
      [['id'], true],
    ])
    expect(keysOf([], [sig(['id'], [])])).toEqual([
      [['id'], true],
      [[], false],
    ])
  })

  it('plans an overloaded function per key set, as PostgREST picks the overload by it', () => {
    const overloads = [sig(['a'], ['b']), sig(['c'], [])]
    expect(keysOf(null, overloads)).toEqual([
      [['a', 'b'], false],
      [['a'], false],
      [['c'], false],
    ])
    // a key written with a literal value is always sent, whatever an overload says about it
    expect(keysOf(['a', 'b'], overloads)).toEqual([[['a', 'b'], false]])
    // a key whose value may be undefined may be dropped from the request: the key sets an overload takes
    expect(keysOf(['a', 'b'], overloads, ['b'])).toEqual([
      [['a', 'b'], false],
      [['a'], false],
    ])
    // (`b` and `[]` select no overload: `a` is required, `c` is not a key of the call)
    expect(keysOf(['a', 'b'], overloads, ['a', 'b'])).toEqual([
      [['a', 'b'], false],
      [['a'], false],
    ])
  })

  it('lists every key set of a call only when the overloads need it and it can', () => {
    const overloads = [sig(['a'], []), sig([], [])]
    expect(canEnumerate(['a'], [], overloads)).toBe(true)
    // the keys that vary are the optional keys an overload takes, however many keys may be absent
    const seven = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
    expect(canEnumerate(seven, seven, overloads)).toBe(true)
    const optional = [sig([], seven), sig(['x'], [])]
    expect(canEnumerate(seven.slice(0, 6), seven.slice(0, 6), optional)).toBe(true)
    // one tail key past the bound is fully enumerated; two are not (generate-requests-r38e)
    expect(canEnumerate(seven, seven, optional)).toBe(true)
    const eight = [...seven, 'h']
    expect(canEnumerate(eight, eight, [sig([], eight), sig(['x'], [])])).toBe(false)
    expect(canEnumerate(null, [], overloads)).toBe(true)
    expect(canEnumerate(null, [], optional)).toBe(false)
    // one overload answers the same whatever is sent
    expect(canEnumerate(null, [], [sig(['a'], [])])).toBe(true)
  })

  it('stops enumerating the optional keys of an overloaded function past six', () => {
    const optional = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
    expect(keysOf(null, [sig(['id'], optional), sig(['x'], [])])).toEqual([[['x'], false]])
  })
})

describe('order requests', () => {
  const requestsOf = (source: string) =>
    planOperandsOf(scanSource('a.ts', source, { exposedSchemas: ['public'] }), new Map()).map(
      (k) => [k.entry, operandRequestOf(k).url] as const
    )

  it('plans an order column as an order parameter and a filter operand as a filter', () => {
    expect(
      requestsOf(
        `supabase.from('messages').select('id, channels(id)').order('channels(id)').eq('channels.id', 1)`
      )
    ).toEqual([
      [
        'order|r|public|messages|id, channels(id)|channels(id)',
        '/messages?select=id%2Cchannels(id)&order=channels(id).asc&channels(id)=is.null',
      ],
      [
        'r|public|messages|id, channels(id)|channels.id',
        '/messages?select=id%2Cchannels(id)&channels.id=is.null',
      ],
    ])
  })

  it('keeps an order column and a filter on the same name apart', () => {
    const keys = requestsOf(
      `supabase.from('messages').select('id, channels(id)').order('channels.id').eq('channels.id', 1)`
    ).map(([key]) => key)
    expect(keys).toEqual([
      'order|r|public|messages|id, channels(id)|channels.id',
      'r|public|messages|id, channels(id)|channels.id',
    ])
  })

  it("plans the order column of a single literal referencedTable as the embed's", () => {
    expect(
      requestsOf(
        `supabase.from('messages').select('id, channels(id)').order('id', { referencedTable: 'channels' })`
      )
    ).toEqual([
      [
        'order@channels|r|public|messages|id, channels(id)|id',
        '/messages?select=id%2Cchannels(id)&channels.order=id.asc&channels.id=is.null',
      ],
    ])
  })

  it('plans a nested embed by its dotted path, and a foreignTable like a referencedTable', () => {
    expect(
      requestsOf(
        `supabase.from('users').select('username, messages(id, channels(id))')
          .order('id', { referencedTable: 'messages.channels' })
          .order('id', { foreignTable: 'messages' })`
      ).map(([, url]) => url)
    ).toEqual([
      '/users?select=username%2Cmessages(id%2Cchannels(id))&messages.channels.order=id.asc&messages.channels.id=is.null',
      '/users?select=username%2Cmessages(id%2Cchannels(id))&messages.order=id.asc&messages.id=is.null',
    ])
  })

  it('keeps the order of a related column of the embed to the order parameter', () => {
    expect(
      requestsOf(
        `supabase.from('users').select('username, messages(id, channels(id))').order('channels(id)', { referencedTable: 'messages' })`
      ).map(([, url]) => url)
    ).toEqual([
      '/users?select=username%2Cmessages(id%2Cchannels(id))&messages.order=channels(id).asc',
    ])
  })

  it('keeps the root order column and the same name through a referencedTable apart', () => {
    expect(
      requestsOf(
        `supabase.from('messages').select('id, channels(id)').order('id').order('id', { referencedTable: 'channels' })`
      ).map(([key]) => key)
    ).toEqual([
      'order@channels|r|public|messages|id, channels(id)|id',
      'order|r|public|messages|id, channels(id)|id',
    ])
  })

  // round 64 (scope4 §1, referencedTable; §2 F13): every table the option may name is planned, one that resolves to
  // none is not
  it('plans an order column on each table the option may name', () => {
    expect(
      requestsOf(
        `declare const t: string
         supabase.from('messages').select('id, channels(id)')
           .order('a', { referencedTable: t })
           .order('b', { referencedTable: c ? 'channels' : 'other' })`
      )
    ).toEqual([
      [
        'order@channels|r|public|messages|id, channels(id)|b',
        '/messages?select=id%2Cchannels(id)&channels.order=b.asc&channels.b=is.null',
      ],
      [
        'order@other|r|public|messages|id, channels(id)|b',
        '/messages?select=id%2Cchannels(id)&other.order=b.asc&other.b=is.null',
      ],
    ])
  })

  it('plans the embed order of an rpc call', () => {
    const keys = planOperandsOf(
      scanSource(
        'a.ts',
        `supabase.rpc('f', { a: 1 }).select('id, channels(id)').order('id', { referencedTable: 'channels' })`,
        { exposedSchemas: ['public'] }
      ),
      new Map([['public.f', [{ id: 'f(a)', required: ['a'], optional: [], body: false }]]])
    )
    expect(keys.map((k) => [k.entry, operandRequestOf(k).url])).toEqual([
      [
        'order@channels|f|public|f|id, channels(id)|id',
        '/rpc/f?select=id%2Cchannels(id)&channels.order=id.asc&channels.id=is.null',
      ],
    ])
  })

  it('sends no filter for an order column named like a query parameter: the planner would read it as that parameter', () => {
    expect(
      requestsOf(
        `supabase.from('messages').select('id, channels(id)')
           .order('order')
           .order('limit', { referencedTable: 'channels' })
           .order('slug')
           .order('select', { referencedTable: 'channels' })
           .eq('order', 1)`
      ).map(([, url]) => url)
    ).toEqual([
      '/messages?select=id%2Cchannels(id)&channels.order=limit.asc',
      '/messages?select=id%2Cchannels(id)&channels.order=select.asc',
      '/messages?select=id%2Cchannels(id)&order=order.asc',
      '/messages?select=id%2Cchannels(id)&order=slug.asc&slug=is.null',
      // a filter has nothing but its filter to ask: it keeps it
      '/messages?select=id%2Cchannels(id)&order=is.null',
    ])
  })

  it('sends no filter for such an order column of an rpc call either', () => {
    const keys = planOperandsOf(
      scanSource('a.ts', `supabase.rpc('f', { a: 1 }).select('id').order('offset').order('x')`, {
        exposedSchemas: ['public'],
      }),
      new Map([['public.f', [{ id: 'f(a)', required: ['a'], optional: [], body: false }]]])
    )
    expect(keys.map((k) => operandRequestOf(k).url)).toEqual([
      '/rpc/f?select=id&order=offset.asc',
      '/rpc/f?select=id&order=x.asc&x=is.null',
    ])
  })
})
