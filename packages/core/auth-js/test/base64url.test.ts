import {
  codepointToUTF8,
  stringFromBase64URL,
  stringFromUTF8,
  stringToBase64URL,
  stringToUint8Array,
} from '../src/lib/base64url'

const EXAMPLES = [
  'a',
  'ab',
  'abc',
  'abcd',
  'hello world',
  'нешто на кирилица',
  'something with emojis 🤙🏾 ',
  'Supabaseは、オープンソースの Firebase 代替製品です。エンタープライズグレードのオープンソースツールを使って、Firebase の機能を構築しています。',
]

describe('stringToBase64URL', () => {
  EXAMPLES.forEach((example) => {
    test(`encode "${example}"`, () => {
      expect(stringToBase64URL(example)).toEqual(Buffer.from(example).toString('base64url'))
    })
  })
})

describe('stringFromBase64URL', () => {
  EXAMPLES.forEach((example) => {
    test(`decode "${example}"`, () => {
      expect(stringFromBase64URL('\r\t\n ' + Buffer.from(example).toString('base64url'))).toEqual(
        example
      )
    })
  })

  test('decode with invalid Base64-URL character', () => {
    expect(() => {
      stringFromBase64URL('*')
    }).toThrow(new Error(`Invalid Base64-URL character "*"`))
  })
})

// Supplementary-plane characters, i.e. surrogate pairs in UTF-16. Codepoints
// above U+1FFFF need the high surrogate's upper bits preserved.
const SUPPLEMENTARY_PLANE_EXAMPLES = [
  ['U+1F600 (plane 1 emoji)', '\u{1F600}'],
  ['U+1FFFF (last plane 1 codepoint)', '\u{1FFFF}'],
  ['U+20000 (first plane 2 codepoint)', '\u{20000}'],
  ['U+20BB7 (CJK Extension B)', '\u{20BB7}'],
  ['U+2F800 (CJK compatibility supplement)', '\u{2F800}'],
  ['U+E0001 (tag character)', '\u{E0001}'],
  ['U+10FFFF (last codepoint)', '\u{10FFFF}'],
  ['mixed text', 'a\u{20BB7}b\u{1F600}c\u{10FFFF}'],
]

describe('supplementary plane characters', () => {
  SUPPLEMENTARY_PLANE_EXAMPLES.forEach(([name, example]) => {
    test(`encodes ${name} identically to Buffer`, () => {
      expect(stringToBase64URL(example)).toEqual(Buffer.from(example, 'utf8').toString('base64url'))
      expect(Array.from(stringToUint8Array(example))).toEqual(
        Array.from(Buffer.from(example, 'utf8'))
      )
    })

    test(`round-trips ${name}`, () => {
      expect(stringFromBase64URL(stringToBase64URL(example))).toEqual(example)
    })
  })
})

const BAD_UTF8 = [
  [0xf8], // 11111000
  [0xff], // 11111111
  [0x80], // 10000000
  [0xf8, 1], // 11110000 00000001
  [0xe0, 1], // 11100000 00000001
  [0xc0, 1], // 11100000 00000001
]

describe('stringFromUTF8', () => {
  BAD_UTF8.forEach((example) => {
    test(`should recognize bad UTF-8 sequence ${example
      .map((x) => x.toString(16))
      .join(' ')}`, () => {
      expect(() => {
        const state = { utf8seq: 0, codepoint: 0 }
        example.forEach((byte) => {
          // eslint-disable-next-line @typescript-eslint/no-empty-function
          stringFromUTF8(byte, state, () => {})
        })
      }).toThrow(new Error('Invalid UTF-8 sequence'))
    })
  })
})

describe('codepointToUTF8', () => {
  test('invalid codepoints above 0x10ffff', () => {
    const invalidCodepoint = 0x10ffff + 1
    expect(() => {
      codepointToUTF8(invalidCodepoint, () => {
        throw new Error('Should not becalled')
      })
    }).toThrow(new Error(`Unrecognized Unicode codepoint: ${invalidCodepoint.toString(16)}`))
  })
})
