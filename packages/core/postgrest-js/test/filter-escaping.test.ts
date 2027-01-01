import { PostgrestClient } from '../src/index'

const REST_URL = 'http://localhost:54321/rest/v1'

const unused: typeof fetch = () => Promise.reject(new Error('not called'))
const postgrest = new PostgrestClient(REST_URL, { fetch: unused })
const query = () => postgrest.from('items').select()
const params = (builder: unknown) => [...(builder as { url: URL }).url.searchParams]

describe('escaping filter values', () => {
  test('quotes and escapes in() values that contain delimiters, quotes, or backslashes', () => {
    const builder = query().in('id', ['1,2', 'a"b', 'c\\d', 'a)b', 'plain'])

    expect(params(builder)).toContainEqual(['id', String.raw`in.("1,2","a\"b","c\\d","a)b",plain)`])
  })

  test('quotes and escapes notIn() values the same way', () => {
    const builder = query().notIn('id', ['1,2', 'a"b', 'c\\d', 'a)b', 'plain'])

    expect(params(builder)).toContainEqual([
      'id',
      String.raw`not.in.("1,2","a\"b","c\\d","a)b",plain)`,
    ])
  })

  test('a value containing an escaped quote cannot split or close the list early', () => {
    const builder = query().in('id', ['1","2', 'a\\",b'])

    expect(params(builder)).toContainEqual(['id', String.raw`in.("1\",\"2","a\\\",b")`])
  })

  test('quotes empty strings and NULL strings in lists and arrays', () => {
    expect(params(query().in('id', ['a', '']))).toContainEqual(['id', 'in.(a,"")'])
    expect(params(query().notIn('id', ['a', '']))).toContainEqual(['id', 'not.in.(a,"")'])
    expect(params(query().contains('tags', ['', 'NULL', 'null', 'plain']))).toContainEqual([
      'tags',
      String.raw`cs.{"","NULL","null",plain}`,
    ])
  })

  test('quotes an array element with an opening brace and a combined backslash and quote', () => {
    expect(params(query().contains('tags', ['{start', 'a\\"b']))).toContainEqual([
      'tags',
      String.raw`cs.{"{start","a\\\"b"}`,
    ])
  })

  test('quotes array elements that contain commas, braces, quotes, backslashes, or whitespace', () => {
    const values = ['a,b', 'a}b', 'a"b', 'c\\d', 'with space', 'plain', 1]
    const expected = String.raw`{"a,b","a}b","a\"b","c\\d","with space",plain,1}`

    expect(params(query().contains('tags', values))).toContainEqual(['tags', `cs.${expected}`])
    expect(params(query().containedBy('tags', values))).toContainEqual(['tags', `cd.${expected}`])
    expect(params(query().overlaps('tags', values))).toContainEqual(['tags', `ov.${expected}`])
  })

  test('quotes like(all) and like(any) patterns that need array quoting', () => {
    const patterns = ['a,b', 'c"d', 'e\\f', 'plain%']
    const expected = String.raw`{"a,b","c\"d","e\\f",plain%}`

    expect(params(query().likeAllOf('name', patterns))).toContainEqual([
      'name',
      `like(all).${expected}`,
    ])
    expect(params(query().likeAnyOf('name', patterns))).toContainEqual([
      'name',
      `like(any).${expected}`,
    ])
    expect(params(query().ilikeAllOf('name', patterns))).toContainEqual([
      'name',
      `ilike(all).${expected}`,
    ])
    expect(params(query().ilikeAnyOf('name', patterns))).toContainEqual([
      'name',
      `ilike(any).${expected}`,
    ])
  })

  test('formats array arguments when rpc is called with get: true', () => {
    const builder = postgrest.rpc('search', { tags: ['a,b', 'c"d', 'plain'] } as any, { get: true })

    expect(params(builder)).toContainEqual(['tags', String.raw`{"a,b","c\"d",plain}`])
  })

  test('leaves simple values unchanged', () => {
    expect(params(query().in('id', [1, 2]))).toContainEqual(['id', 'in.(1,2)'])
    expect(params(query().notIn('id', [1, 2]))).toContainEqual(['id', 'not.in.(1,2)'])
    expect(params(query().contains('tags', [1, 2]))).toContainEqual(['tags', 'cs.{1,2}'])
    expect(params(query().containedBy('tags', [1, 2]))).toContainEqual(['tags', 'cd.{1,2}'])
    expect(params(query().overlaps('tags', [1, 2]))).toContainEqual(['tags', 'ov.{1,2}'])
    expect(params(query().contains('range', '[1,2]'))).toContainEqual(['range', 'cs.[1,2]'])
    expect(params(query().containedBy('range', '[1,2]'))).toContainEqual(['range', 'cd.[1,2]'])
    expect(params(query().overlaps('range', '[1,2]'))).toContainEqual(['range', 'ov.[1,2]'])
    expect(params(query().likeAllOf('name', ['a%', 'b%']))).toContainEqual([
      'name',
      'like(all).{a%,b%}',
    ])
    expect(params(query().likeAnyOf('name', ['a%', 'b%']))).toContainEqual([
      'name',
      'like(any).{a%,b%}',
    ])
    expect(params(query().ilikeAllOf('name', ['a%', 'b%']))).toContainEqual([
      'name',
      'ilike(all).{a%,b%}',
    ])
    expect(params(query().ilikeAnyOf('name', ['a%', 'b%']))).toContainEqual([
      'name',
      'ilike(any).{a%,b%}',
    ])
    const builder = postgrest.rpc('search', { tags: ['a', 'b'] }, { get: true })
    expect(params(builder)).toContainEqual(['tags', '{a,b}'])
  })
})
