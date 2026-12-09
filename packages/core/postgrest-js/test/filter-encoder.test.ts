import defaultExport, {
  encodeFilterValue,
  FilterEncodingContext,
  FilterPrimitiveValue,
  FilterValue,
} from '../src/index'

describe('encodeFilterValue', () => {
  test('is exported as a named export only (not added to default export)', () => {
    expect(typeof encodeFilterValue).toBe('function')
    expect('encodeFilterValue' in defaultExport).toBe(false)
  })

  describe('postgrest-list context', () => {
    test('keeps plain strings and non-delimiter characters unquoted', () => {
      expect(encodeFilterValue('hello', 'postgrest-list')).toBe('hello')
      expect(encodeFilterValue('in progress', 'postgrest-list')).toBe('in progress')
      expect(encodeFilterValue("O'Brien", 'postgrest-list')).toBe("O'Brien")
      expect(encodeFilterValue('São Paulo 👋', 'postgrest-list')).toBe('São Paulo 👋')
      expect(encodeFilterValue('1.5', 'postgrest-list')).toBe('1.5')
      expect(encodeFilterValue('a:b', 'postgrest-list')).toBe('a:b')
      expect(encodeFilterValue('%supa%', 'postgrest-list')).toBe('%supa%')
      expect(encodeFilterValue('a_b', 'postgrest-list')).toBe('a_b')
      expect(encodeFilterValue('{a}', 'postgrest-list')).toBe('{a}')
    })

    test('quotes string "null" case-insensitively to distinguish it from JS null', () => {
      expect(encodeFilterValue('null', 'postgrest-list')).toBe('"null"')
      expect(encodeFilterValue('NULL', 'postgrest-list')).toBe('"NULL"')
      expect(encodeFilterValue('Null', 'postgrest-list')).toBe('"Null"')
      expect(encodeFilterValue(null, 'postgrest-list')).toBe('null')
      expect(encodeFilterValue([null, 'null', 'NULL'], 'postgrest-list')).toBe(
        '(null,"null","NULL")'
      )
    })

    test('quotes empty strings, surrounding whitespace, and internal or surrounding CR/LF', () => {
      expect(encodeFilterValue('', 'postgrest-list')).toBe('""')
      expect(encodeFilterValue(' ', 'postgrest-list')).toBe('" "')
      expect(encodeFilterValue(' a', 'postgrest-list')).toBe('" a"')
      expect(encodeFilterValue('a ', 'postgrest-list')).toBe('"a "')
      expect(encodeFilterValue(' a ', 'postgrest-list')).toBe('" a "')
      expect(encodeFilterValue('\ra', 'postgrest-list')).toBe('"\ra"')
      expect(encodeFilterValue('a\r', 'postgrest-list')).toBe('"a\r"')
      expect(encodeFilterValue('\na', 'postgrest-list')).toBe('"\na"')
      expect(encodeFilterValue('a\n', 'postgrest-list')).toBe('"a\n"')
      expect(encodeFilterValue('\r\na\r\n', 'postgrest-list')).toBe('"\r\na\r\n"')
      expect(encodeFilterValue('\ta\n', 'postgrest-list')).toBe('"\ta\n"')
      expect(encodeFilterValue('\r\n', 'postgrest-list')).toBe('"\r\n"')
      expect(encodeFilterValue('a\nb', 'postgrest-list')).toBe('"a\nb"')
      expect(encodeFilterValue('a\rb', 'postgrest-list')).toBe('"a\rb"')
      expect(encodeFilterValue('a\r\nb', 'postgrest-list')).toBe('"a\r\nb"')
    })

    test('quotes and escapes commas, parentheses, double quotes, and backslashes', () => {
      expect(encodeFilterValue('a,b', 'postgrest-list')).toBe('"a,b"')
      expect(encodeFilterValue('(a)', 'postgrest-list')).toBe('"(a)"')
      expect(encodeFilterValue('a(b,c)', 'postgrest-list')).toBe('"a(b,c)"')
      expect(encodeFilterValue('{a,b}', 'postgrest-list')).toBe('"{a,b}"')
      expect(encodeFilterValue('say "hi"', 'postgrest-list')).toBe('"say \\"hi\\""')
      expect(encodeFilterValue('"', 'postgrest-list')).toBe('"\\""')
      expect(encodeFilterValue('""', 'postgrest-list')).toBe('"\\"\\""')
      expect(encodeFilterValue('C:\\tmp', 'postgrest-list')).toBe('"C:\\\\tmp"')
      expect(encodeFilterValue('\\', 'postgrest-list')).toBe('"\\\\"')
      expect(encodeFilterValue('a\\\\b', 'postgrest-list')).toBe('"a\\\\\\\\b"')
      expect(encodeFilterValue('\\"', 'postgrest-list')).toBe('"\\\\\\""')
      expect(encodeFilterValue('"\\', 'postgrest-list')).toBe('"\\"\\\\"')
      expect(encodeFilterValue('a, "b"\\c', 'postgrest-list')).toBe('"a, \\"b\\"\\\\c"')
    })

    test('encodes numbers, booleans, null, and valid Dates', () => {
      expect(encodeFilterValue(0, 'postgrest-list')).toBe('0')
      expect(encodeFilterValue(-0, 'postgrest-list')).toBe('0')
      expect(encodeFilterValue(-42, 'postgrest-list')).toBe('-42')
      expect(encodeFilterValue(3.14, 'postgrest-list')).toBe('3.14')
      expect(encodeFilterValue(true, 'postgrest-list')).toBe('true')
      expect(encodeFilterValue(false, 'postgrest-list')).toBe('false')
      expect(encodeFilterValue(null, 'postgrest-list')).toBe('null')
      expect(encodeFilterValue(new Date('2026-12-09T07:46:03.000Z'), 'postgrest-list')).toBe(
        '2026-12-09T07:46:03.000Z'
      )
      expect(encodeFilterValue(new Date('2026-12-09T07:46:03.123+05:30'), 'postgrest-list')).toBe(
        '2026-12-09T02:16:03.123Z'
      )
      expect(encodeFilterValue(new Date(0), 'postgrest-list')).toBe('1970-01-01T00:00:00.000Z')
    })

    test('encodes flat arrays using PostgREST (...) syntax', () => {
      expect(encodeFilterValue([], 'postgrest-list')).toBe('()')
      expect(encodeFilterValue(['hello'], 'postgrest-list')).toBe('(hello)')

      const mixed = [
        'plain',
        '',
        'null',
        'a,b',
        'say "hi"',
        'C:\\tmp',
        ' a ',
        'a\nb',
        42,
        true,
        null,
        new Date('2026-01-01T00:00:00.000Z'),
      ] as const
      expect(encodeFilterValue(mixed, 'postgrest-list')).toBe(
        '(plain,"","null","a,b","say \\"hi\\"","C:\\\\tmp"," a ","a\nb",42,true,null,2026-01-01T00:00:00.000Z)'
      )
    })
  })

  describe('pg-array context', () => {
    test('always double-quotes string values and escapes backslashes and double quotes', () => {
      expect(encodeFilterValue('hello', 'pg-array')).toBe('"hello"')
      expect(encodeFilterValue('', 'pg-array')).toBe('""')
      expect(encodeFilterValue('null', 'pg-array')).toBe('"null"')
      expect(encodeFilterValue('NULL', 'pg-array')).toBe('"NULL"')
      expect(encodeFilterValue('Null', 'pg-array')).toBe('"Null"')
      expect(encodeFilterValue('in progress', 'pg-array')).toBe('"in progress"')
      expect(encodeFilterValue('São Paulo 👋', 'pg-array')).toBe('"São Paulo 👋"')
      expect(encodeFilterValue(' a ', 'pg-array')).toBe('" a "')
      expect(encodeFilterValue('a,b', 'pg-array')).toBe('"a,b"')
      expect(encodeFilterValue('{a,b}', 'pg-array')).toBe('"{a,b}"')
      expect(encodeFilterValue('%supa%', 'pg-array')).toBe('"%supa%"')
      expect(encodeFilterValue('a\r\nb', 'pg-array')).toBe('"a\r\nb"')
      expect(encodeFilterValue('say "hi"', 'pg-array')).toBe('"say \\"hi\\""')
      expect(encodeFilterValue('""', 'pg-array')).toBe('"\\"\\""')
      expect(encodeFilterValue('C:\\tmp', 'pg-array')).toBe('"C:\\\\tmp"')
      expect(encodeFilterValue('a\\\\b', 'pg-array')).toBe('"a\\\\\\\\b"')
      expect(encodeFilterValue('\\"', 'pg-array')).toBe('"\\\\\\""')
      expect(encodeFilterValue('"\\', 'pg-array')).toBe('"\\"\\\\"')
      expect(encodeFilterValue('a, "b"\\c', 'pg-array')).toBe('"a, \\"b\\"\\\\c"')
    })

    test('encodes null as unquoted SQL NULL, numbers, booleans, and Dates as quoted ISO strings', () => {
      expect(encodeFilterValue(null, 'pg-array')).toBe('NULL')
      expect(encodeFilterValue(0, 'pg-array')).toBe('0')
      expect(encodeFilterValue(-0, 'pg-array')).toBe('0')
      expect(encodeFilterValue(-42, 'pg-array')).toBe('-42')
      expect(encodeFilterValue(3.14, 'pg-array')).toBe('3.14')
      expect(encodeFilterValue(true, 'pg-array')).toBe('true')
      expect(encodeFilterValue(false, 'pg-array')).toBe('false')
      expect(encodeFilterValue(new Date('2026-12-09T07:46:03.000Z'), 'pg-array')).toBe(
        '"2026-12-09T07:46:03.000Z"'
      )
      expect(encodeFilterValue(new Date('2026-12-09T07:46:03.123+05:30'), 'pg-array')).toBe(
        '"2026-12-09T02:16:03.123Z"'
      )
      expect(encodeFilterValue(new Date(0), 'pg-array')).toBe('"1970-01-01T00:00:00.000Z"')
    })

    test('encodes flat arrays using PostgreSQL {...} syntax', () => {
      expect(encodeFilterValue([], 'pg-array')).toBe('{}')
      expect(encodeFilterValue(['hello'], 'pg-array')).toBe('{"hello"}')

      const mixed = [
        'plain',
        '',
        'null',
        'a,b',
        'say "hi"',
        'C:\\tmp',
        42,
        false,
        null,
        new Date('2026-01-01T00:00:00.000Z'),
      ] as const
      expect(encodeFilterValue(mixed, 'pg-array')).toBe(
        '{"plain","","null","a,b","say \\"hi\\"","C:\\\\tmp",42,false,NULL,"2026-01-01T00:00:00.000Z"}'
      )
    })
  })

  describe('invalid input rejection', () => {
    const contexts: FilterEncodingContext[] = ['postgrest-list', 'pg-array']

    test.each(contexts)('rejects non-finite numbers in %s context', (context) => {
      expect(() => encodeFilterValue(NaN, context)).toThrow(TypeError)
      expect(() => encodeFilterValue(Infinity, context)).toThrow(TypeError)
      expect(() => encodeFilterValue(-Infinity, context)).toThrow(TypeError)
      expect(() => encodeFilterValue([1, NaN], context)).toThrow(TypeError)
      expect(() => encodeFilterValue([Infinity], context)).toThrow(TypeError)
    })

    test.each(contexts)('rejects invalid Dates in %s context', (context) => {
      expect(() => encodeFilterValue(new Date('invalid'), context)).toThrow(TypeError)
      expect(() => encodeFilterValue([new Date('not-a-date')], context)).toThrow(TypeError)
    })

    test.each(contexts)(
      'rejects undefined, plain objects, nested arrays, functions, symbols, and bigint in %s context',
      (context) => {
        expect(() => encodeFilterValue(undefined as unknown as FilterValue, context)).toThrow(
          TypeError
        )
        expect(() =>
          encodeFilterValue([undefined as unknown as FilterPrimitiveValue], context)
        ).toThrow(TypeError)
        // Sparse array with an empty slot
        // eslint-disable-next-line no-sparse-arrays
        expect(() => encodeFilterValue([1, , 2] as unknown as FilterValue, context)).toThrow(
          TypeError
        )
        expect(() => encodeFilterValue({ a: 1 } as unknown as FilterValue, context)).toThrow(
          TypeError
        )
        expect(() => encodeFilterValue([{ a: 1 }] as unknown as FilterValue, context)).toThrow(
          TypeError
        )
        expect(() => encodeFilterValue(new Map() as unknown as FilterValue, context)).toThrow(
          TypeError
        )
        expect(() => encodeFilterValue([['nested']] as unknown as FilterValue, context)).toThrow(
          TypeError
        )
        expect(() => encodeFilterValue((() => {}) as unknown as FilterValue, context)).toThrow(
          TypeError
        )
        expect(() => encodeFilterValue([() => {}] as unknown as FilterValue, context)).toThrow(
          TypeError
        )
        expect(() => encodeFilterValue(Symbol('x') as unknown as FilterValue, context)).toThrow(
          TypeError
        )
        expect(() => encodeFilterValue([Symbol('x')] as unknown as FilterValue, context)).toThrow(
          TypeError
        )
        expect(() => encodeFilterValue(BigInt(1) as unknown as FilterValue, context)).toThrow(
          TypeError
        )
      }
    )

    test('rejects unsupported encoding context at runtime', () => {
      expect(() => encodeFilterValue('hello', 'invalid' as FilterEncodingContext)).toThrow(
        TypeError
      )
      expect(() => encodeFilterValue(['hello'], 'invalid' as FilterEncodingContext)).toThrow(
        TypeError
      )
    })
  })
})
