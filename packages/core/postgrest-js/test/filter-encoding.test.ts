import { PostgrestClient, encodeFilterValue } from '../src/index'
import type { FilterCondition } from '../src/index'
import { runInNewContext } from 'node:vm'
import { encodeValue } from '../src/encodeValue'

const postgrest = new PostgrestClient('http://localhost:54321/rest/v1')

// Values that are special in PostgREST's list syntax and in Postgres array literals, round-tripped through the
// database. The rows are told apart from any other by `price`.
const PRICE = 987654
const TAGS = ['a,b', 'say "hi"', 'C:\\dir', 'x y']
const PAYLOAD = { k: [1, 2], s: 'a,b' }
const COMMA_QUOTE = 'x,"y'
const BACKSLASH_PAREN = 'C:\\dir(1)'

// the builder keeps its URL in a protected field
const queryUrl = (query: unknown): string => String((query as { url: URL }).url)

describe('filter values round trip', () => {
  const inference = () => postgrest.from('inference_cases')
  // the notes of this test's rows that the filters keep, in order
  const rows = () => inference().select('note').eq('price', PRICE).order('note')
  const notes = async (
    query: PromiseLike<{ error: unknown; data: { note: string | null }[] | null }>
  ) => {
    const res = await query
    expect(res.error).toBeNull()
    return res.data!.map((row) => row.note)
  }

  beforeAll(async () => {
    const res = await inference().insert([
      { note: COMMA_QUOTE, price: PRICE, tags: TAGS, required_payload: PAYLOAD },
      { note: BACKSLASH_PAREN, price: PRICE, tags: ['plain'], required_payload: {} },
      { note: 'plain', price: PRICE, tags: [], required_payload: { k: 1 } },
    ])
    expect(res.error).toBeNull()
  })

  afterAll(async () => {
    await inference().delete().eq('price', PRICE)
  })

  test('in and notIn escape quotes, backslashes, commas and parentheses', async () => {
    expect(await notes(rows().in('note', [COMMA_QUOTE, BACKSLASH_PAREN]))).toEqual(
      [BACKSLASH_PAREN, COMMA_QUOTE].sort()
    )
    expect(await notes(rows().notIn('note', [COMMA_QUOTE, BACKSLASH_PAREN]))).toEqual(['plain'])
  })

  test('contains, containedBy and overlaps quote array elements', async () => {
    expect(await notes(rows().contains('tags', ['a,b', 'C:\\dir']))).toEqual([COMMA_QUOTE])
    expect(await notes(rows().overlaps('tags', ['say "hi"', 'nope']))).toEqual([COMMA_QUOTE])
    expect(await notes(rows().containedBy('tags', [...TAGS, 'extra']))).toEqual(
      [COMMA_QUOTE, 'plain'].sort()
    )
  })

  test('eq, neq and match on an array column take a JS array', async () => {
    expect(await notes(rows().eq('tags', TAGS))).toEqual([COMMA_QUOTE])
    expect(await notes(rows().neq('tags', TAGS))).toEqual([BACKSLASH_PAREN, 'plain'].sort())
    expect(await notes(rows().match({ tags: TAGS }))).toEqual([COMMA_QUOTE])
  })

  test('eq, neq and match on a jsonb column take an object', async () => {
    expect(await notes(rows().eq('required_payload', PAYLOAD))).toEqual([COMMA_QUOTE])
    expect(await notes(rows().neq('required_payload', PAYLOAD))).toEqual(
      [BACKSLASH_PAREN, 'plain'].sort()
    )
    expect(await notes(rows().match({ required_payload: PAYLOAD }))).toEqual([COMMA_QUOTE])
  })

  test('likeAllOf and likeAnyOf quote patterns with commas and quotes', async () => {
    expect(await notes(rows().likeAllOf('note', ['%,%', '%"%']))).toEqual([COMMA_QUOTE])
    expect(await notes(rows().ilikeAnyOf('note', ['X,"Y', 'nomatch']))).toEqual([COMMA_QUOTE])
  })

  test('encodeFilterValue makes a value safe inside or()', async () => {
    const query = rows().or(
      `note.eq.${encodeFilterValue(BACKSLASH_PAREN)},tags.eq.${encodeFilterValue(TAGS)}`
    )
    expect(await notes(query)).toEqual([BACKSLASH_PAREN, COMMA_QUOTE].sort())
  })

  describe('or() takes a tree of conditions and encodes every value', () => {
    test('a value with a comma, quote, parenthesis or backslash stays one value', async () => {
      const query = rows().or([
        { column: 'note', operator: 'eq', value: COMMA_QUOTE },
        { column: 'note', operator: 'eq', value: BACKSLASH_PAREN },
      ])
      expect(await notes(query)).toEqual([BACKSLASH_PAREN, COMMA_QUOTE].sort())
    })

    test('user input can not add a filter', async () => {
      // unencoded, the second half would be a condition of its own that every row satisfies
      const input = 'nothing,price.gt.0'
      expect(await notes(rows().or([{ column: 'note', operator: 'eq', value: input }]))).toEqual([])
      expect(
        await notes(
          rows().or([{ column: 'note', operator: 'in', value: [input, 'x),price.gt.(0'] }])
        )
      ).toEqual([])
    })

    test('in, is, like and a JSON path', async () => {
      expect(
        await notes(
          rows().or([{ column: 'note', operator: 'in', value: [COMMA_QUOTE, BACKSLASH_PAREN] }])
        )
      ).toEqual([BACKSLASH_PAREN, COMMA_QUOTE].sort())
      // no row has an optional payload
      expect(
        await notes(rows().or([{ column: 'optional_payload', operator: 'is', value: null }]))
      ).toHaveLength(3)
      expect(
        await notes(
          rows().or([{ not: { column: 'optional_payload', operator: 'is', value: null } }])
        )
      ).toEqual([])
      expect(
        await notes(rows().or([{ column: 'note', operator: 'ilike', value: '%,"Y' }]))
      ).toEqual([COMMA_QUOTE])
      expect(
        await notes(rows().or([{ column: 'required_payload->>s', operator: 'eq', value: 'a,b' }]))
      ).toEqual([COMMA_QUOTE])
    })

    test('and, or and not nest', async () => {
      expect(
        await notes(
          rows().or([
            {
              and: [
                { column: 'note', operator: 'like', value: '%,%' },
                { column: 'note', operator: 'like', value: '%"%' },
              ],
            },
            { column: 'note', operator: 'eq', value: 'plain' },
          ])
        )
      ).toEqual([COMMA_QUOTE, 'plain'].sort())
      // not on a condition, and on a group
      expect(
        await notes(rows().or([{ not: { column: 'note', operator: 'eq', value: 'plain' } }]))
      ).toEqual([BACKSLASH_PAREN, COMMA_QUOTE].sort())
      expect(
        await notes(
          rows().or([
            {
              not: {
                or: [
                  { column: 'note', operator: 'eq', value: COMMA_QUOTE },
                  { column: 'note', operator: 'eq', value: BACKSLASH_PAREN },
                ],
              },
            },
          ])
        )
      ).toEqual(['plain'])
      expect(
        await notes(
          rows().or([
            {
              not: {
                and: [
                  { column: 'note', operator: 'neq', value: 'plain' },
                  { column: 'tags', operator: 'cs', value: ['plain'] },
                ],
              },
            },
          ])
        )
      ).toEqual([COMMA_QUOTE, 'plain'].sort())
    })

    test('an array or an object value is a literal for an array or a jsonb column', async () => {
      expect(
        await notes(rows().or([{ column: 'tags', operator: 'cs', value: ['a,b', 'C:\\dir'] }]))
      ).toEqual([COMMA_QUOTE])
      expect(
        await notes(rows().or([{ column: 'tags', operator: 'ov', value: ['say "hi"', 'nope'] }]))
      ).toEqual([COMMA_QUOTE])
      expect(
        await notes(rows().or([{ column: 'tags', operator: 'cd', value: [...TAGS, 'extra'] }]))
      ).toEqual([COMMA_QUOTE, 'plain'].sort())
      expect(
        await notes(rows().or([{ column: 'required_payload', operator: 'eq', value: PAYLOAD }]))
      ).toEqual([COMMA_QUOTE])
      expect(
        await notes(rows().or([{ column: 'required_payload', operator: 'cs', value: { k: 1 } }]))
      ).toEqual(['plain'])
    })

    test('a Date is an ISO string', async () => {
      const MARKER = 987656
      const audit = () => postgrest.from('users_audit')
      const inserted = await audit().insert([
        { id: MARKER, created_at: '2001-02-03T04:05:06.000Z', previous_value: MARKER },
        { id: MARKER + 1, created_at: '2020-02-03T04:05:06.000Z', previous_value: MARKER },
      ])
      expect(inserted.error).toBeNull()
      try {
        const res = await audit()
          .select('created_at')
          .eq('previous_value', MARKER)
          // the generated types read a timestamptz as a string, the encoder takes a Date as well
          .or([
            {
              column: 'created_at',
              operator: 'lt',
              value: new Date('2010-01-01T00:00:00Z') as unknown as string,
            },
          ])
        expect(res.error).toBeNull()
        expect(res.data!.map((row) => new Date(row.created_at!).toISOString())).toEqual([
          '2001-02-03T04:05:06.000Z',
        ])
      } finally {
        await audit().delete().eq('previous_value', MARKER)
      }
    })

    test('a text search takes its configuration', async () => {
      const usernames = async (config?: string) => {
        const res = await postgrest
          .from('users')
          .select('username')
          .or([{ column: 'catchphrase', operator: 'wfts', value: 'fat rat', config }])
          .order('username')
        expect(res.error).toBeNull()
        return res.data!.map((row) => row.username)
      }
      expect(await usernames('english')).toEqual(['dragarcia'])
      expect(await usernames()).toEqual(['dragarcia'])
    })

    test('referencedTable filters the embed', async () => {
      const res = await postgrest
        .from('users')
        .select('username, messages(message)')
        .eq('username', 'supabot')
        .or(
          [
            { column: 'message', operator: 'eq', value: 'Hello World 👋' },
            { column: 'channel_id', operator: 'in', value: [2] },
          ],
          { referencedTable: 'messages' }
        )
      expect(res.error).toBeNull()
      expect(res.data![0].messages.map((m) => m.message).sort()).toEqual(
        [
          'Hello World 👋',
          'Perfection is attained, not when there is nothing more to add, but when there is nothing left to take away.',
        ].sort()
      )
    })

    test('an empty list or group throws and leaves the query unchanged', () => {
      const query = rows()
      const url = queryUrl(query)
      expect(() => query.or([])).toThrow(TypeError)
      expect(() =>
        query.or([{ column: 'note', operator: 'eq', value: 'x' }, { not: { and: [] } }])
      ).toThrow(TypeError)
      expect(queryUrl(query)).toBe(url)
    })

    test('an `in` without a list and an `is` without true, false or null throw and leave the query unchanged', () => {
      const query = rows()
      const url = queryUrl(query)
      // the types reject these: a value from outside the type system gets here
      const or = (condition: unknown) => query.or([condition as FilterCondition])
      for (const value of ['a', 1, null, undefined, { 0: 'a' }]) {
        expect(() => or({ column: 'note', operator: 'in', value })).toThrow(TypeError)
      }
      for (const value of ['unknown', 'true', 1, 0, undefined, []]) {
        expect(() => or({ column: 'note', operator: 'is', value })).toThrow(TypeError)
      }
      expect(() =>
        query.or([
          { column: 'note', operator: 'eq', value: 'x' },
          { not: { and: [{ column: 'note', operator: 'is', value: 'x' } as never] } },
        ])
      ).toThrow(TypeError)
      expect(queryUrl(query)).toBe(url)
      // what they do take
      expect(
        decodeURIComponent(
          queryUrl(
            rows().or([
              { column: 'a', operator: 'in', value: [] },
              { column: 'b', operator: 'is', value: true },
              { column: 'c', operator: 'is', value: false },
              { column: 'd', operator: 'is', value: null },
            ])
          )
        )
      ).toContain('or=(a.in.(),b.is.true,c.is.false,d.is.null)')
    })

    test('the URL', () => {
      const query = rows().or([
        { column: 'note', operator: 'eq', value: 'Smith, John' },
        {
          and: [
            { column: 'quantity', operator: 'gte', value: 18 },
            { column: 'status', operator: 'in', value: ['ONLINE', 'OFFLINE'] },
          ],
        },
        { not: { column: 'optional_payload', operator: 'is', value: null } },
        { column: 'note', operator: 'wfts', value: 'fat rat', config: 'english' },
      ])
      expect(new URL(queryUrl(query)).searchParams.get('or')).toBe(
        '(note.eq."Smith, John",and(quantity.gte.18,status.in.(ONLINE,OFFLINE)),optional_payload.not.is.null,note.wfts(english).fat rat)'
      )
    })
  })
})

// A second tag, so the rows below don't change what the tests above see.
const PRICE2 = 987655
describe('filter values round trip, special cases', () => {
  const inference = () => postgrest.from('inference_cases')
  const rows = () => inference().select('note').eq('price', PRICE2).order('note')
  const notes = async (
    query: PromiseLike<{ error: unknown; data: { note: string | null }[] | null }>
  ) => {
    const res = await query
    expect(res.error).toBeNull()
    return res.data!.map((row) => row.note).sort()
  }

  beforeAll(async () => {
    const res = await inference().insert([
      { note: '', price: PRICE2, tags: ['x'], required_payload: {} },
      { note: '{draft} v2', price: PRICE2, tags: ['x', 'y'], required_payload: {} },
      { note: 'plain', price: PRICE2, tags: [], required_payload: {} },
    ])
    expect(res.error).toBeNull()
  })

  afterAll(async () => {
    await inference().delete().eq('price', PRICE2)
  })

  test('encodeFilterValue quotes a value starting with a brace inside or()', async () => {
    const query = rows().or(`note.eq.${encodeFilterValue('{draft} v2')},note.eq.plain`)
    expect(await notes(query)).toEqual(['plain', '{draft} v2'])
  })

  test('in([""]) and notIn([""]) match an empty string, not an empty list', async () => {
    expect(await notes(rows().in('note', ['']))).toEqual([''])
    expect(await notes(rows().notIn('note', ['']))).toEqual(['plain', '{draft} v2'])
    expect(await notes(rows().in('note', ['', 'plain']))).toEqual(['', 'plain'])
  })

  test('isDistinct takes a JS array for an array column', async () => {
    expect(await notes(rows().isDistinct('tags', ['x']))).toEqual(['plain', '{draft} v2'])
  })
})

// A third tag for the empty-array rows.
const PRICE3 = 987656
describe('an empty array', () => {
  const inference = () => postgrest.from('inference_cases')
  const rows = () => inference().select('note').eq('price', PRICE3).order('note')

  beforeAll(async () => {
    const res = await inference().insert([
      { note: 'empty array column', price: PRICE3, tags: [], required_payload: {} },
      { note: 'jsonb array', price: PRICE3, tags: ['x'], required_payload: [] },
      { note: 'jsonb object', price: PRICE3, tags: ['x'], required_payload: {} },
    ])
    expect(res.error).toBeNull()
  })

  afterAll(async () => {
    await inference().delete().eq('price', PRICE3)
  })

  test('matches an empty array column', async () => {
    const res = await rows().eq('tags', [])
    expect(res.error).toBeNull()
    expect(res.data!.map((row) => row.note)).toEqual(['empty array column'])
  })

  test('is an error for a jsonb column, never the rows with an empty object', async () => {
    const res = await rows().eq('required_payload', [] as any)
    expect(res.error).not.toBeNull()
    expect(res.data).toBeNull()
  })

  test('JSON.stringify([]) matches a jsonb empty array', async () => {
    const res = await rows().eq('required_payload', JSON.stringify([]) as any)
    expect(res.error).toBeNull()
    expect(res.data!.map((row) => row.note)).toEqual(['jsonb array'])
  })
})

describe('match()', () => {
  test('a value that cannot be encoded leaves the builder unchanged', () => {
    const circular: Record<string, unknown> = {}
    circular.self = circular
    const builder = postgrest.from('inference_cases').select('note')
    const before = builder['url'].toString()
    expect(() => builder.match({ note: 'a', required_payload: circular } as any)).toThrow()
    expect(builder['url'].toString()).toBe(before)
  })
})

describe('rpc GET with an array argument', () => {
  const id = '00000000-0000-0000-0000-000000000000'
  const id2 = '00000000-0000-0000-0000-000000000001'
  test('a rectangular nested array is a multidimensional uuid[]', async () => {
    const res = await postgrest.rpc(
      'function_with_array_param',
      {
        param: [
          [id, id2],
          [id2, id],
        ],
      } as any,
      { get: true }
    )
    expect(res.error).toBeNull()
    expect(res.status).toBe(204)
  })

  test('a ragged nested array is rejected by Postgres, so the literal is really parsed', async () => {
    const res = await postgrest.rpc(
      'function_with_array_param',
      { param: [[id, id2], [id]] } as any,
      {
        get: true,
      }
    )
    expect(res.error?.code).toBe('22P02')
    expect(`${res.error?.message} ${res.error?.details}`).toMatch(/matching dimensions/)
  })
})

describe('rpc GET with an object argument', () => {
  test('a jsonb argument is sent as JSON in the query string', async () => {
    const res = await postgrest.rpc(
      'extract_jsonb_bigint_as_text',
      { payload: { id: 'a,b' } },
      { get: true }
    )
    expect(res.error).toBeNull()
    expect(res.data).toBe('a,b')
  })
})

describe('encodeValue', () => {
  test.each([
    ['a string', 'x y,{}', 'x y,{}'],
    ['a number', 1.5, '1.5'],
    ['a bigint', 10n, '10'],
    ['a boolean', true, 'true'],
    ['null', null, 'null'],
    ['a date', new Date(0), '1970-01-01T00:00:00.000Z'],
    ['an object', { a: [1, 'b,c'] }, '{"a":[1,"b,c"]}'],
    ['an empty array', [], '{{}}'],
    ['an empty array in an array', [[], [1]], '{{},{1}}'],
    ['a plain array', [1, 'a'], '{1,a}'],
    ['NULL the string versus null', ['NULL', 'null', null], '{"NULL","null",NULL}'],
    ['an empty string and whitespace', ['', ' a', 'a\tb'], '{""," a","a\tb"}'],
    ['a backslash and a quote', ['a\\b', 'a"b'], '{"a\\\\b","a\\"b"}'],
    ['braces', ['{a}'], '{"{a}"}'],
    [
      'nested arrays',
      [
        [1, 2],
        ['a b', 'c'],
      ],
      '{{1,2},{"a b",c}}',
    ],
    ['a sparse array', [1, , 3], '{1,NULL,3}'], // eslint-disable-line no-sparse-arrays
    ['a class instance', new URL('https://example.com/'), 'https://example.com/'],
    ['a nested class instance', [new URL('https://example.com/')], '{https://example.com/}'],
    ['an object with a bigint', { n: 10n }, '{"n":"10"}'],
    ['a plain object of another realm', runInNewContext('({a: 1})'), '{"a":1}'],
    ['a null-prototype object', Object.assign(Object.create(null), { a: 1 }), '{"a":1}'],
    [
      'dates and objects in an array',
      [new Date(0), { a: 1 }],
      '{1970-01-01T00:00:00.000Z,"{\\"a\\":1}"}',
    ],
  ])('%s', (_name, value, expected) => {
    expect(encodeValue(value)).toBe(expected)
  })
})

describe('encodeFilterValue', () => {
  test.each([
    ['a plain string', 'abc', 'abc'],
    ['a number', 42, '42'],
    ['null', null, 'null'],
    ['a date', new Date(0), '1970-01-01T00:00:00.000Z'],
    ['an empty string', '', '""'],
    ['leading whitespace', ' a', '" a"'],
    ['a comma', 'a,b', '"a,b"'],
    ['parentheses', 'f(x)', '"f(x)"'],
    ['a quote', 'a"b', '"a\\"b"'],
    ['a backslash', 'a\\b', '"a\\\\b"'],
    ['dots and colons', 'a.b:c', 'a.b:c'],
    ['an array', [1, 2], '"{1,2}"'],
    ['an object', { a: 1 }, '"{\\"a\\":1}"'],
    ['a brace prefix', '{draft} v2', '"{draft} v2"'],
  ])('%s', (_name, value, expected) => {
    expect(encodeFilterValue(value)).toBe(expected)
  })
})
