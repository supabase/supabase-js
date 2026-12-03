#!/usr/bin/env node
// Generates type-perf fixtures into bench/types/generated/<name>/.
// Per fixture: fixture.ts + tsconfig.json (timed lane) and validate.ts + tsconfig.validate.json (untimed lane: the
// same queries plus exact expectType<TypeEqual<...>> assertions from test/types.ts on the key result/error shapes).
// Usage: node bench/types/gen.mjs [--out <dir under bench/types/generated>] [--set core,pr2990,stage,ab] [--only name,name]
// The `ab` set holds A/B variants that prove a fixture exercises its target type; it is not in the default sets.
// Safety: --out must be bench/types/generated or a child of it; only files listed in the previous manifest are deleted.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const args = Object.fromEntries(
  process.argv
    .slice(2)
    .flatMap((a, i, all) => (a.startsWith('--') ? [[a.slice(2), all[i + 1]]] : []))
)
const genRoot = path.join(here, 'generated')
const outDir = path.resolve(args.out ?? genRoot)
const relOut = path.relative(genRoot, outDir)
if (relOut.startsWith('..') || path.isAbsolute(relOut)) {
  console.error(`refusing --out ${outDir}: must be ${genRoot} or a child of it`)
  process.exit(2)
}
const sets = (args.set ?? 'core,pr2990,stage').split(',')
const only = args.only?.split(',')

const range = (n) => Array.from({ length: n }, (_, i) => i)
const q = (s) => JSON.stringify(s)

// ---- Database type emitters -------------------------------------------------
const row = (cols) => `{ ${cols.map(([n, t]) => `${q(n)}: ${t}`).join('; ')} }`
const optRow = (cols) => `{ ${cols.map(([n, t]) => `${q(n)}?: ${t}`).join('; ')} }`
const rel = (name, cols, ref, refCols, extra = '') =>
  `{ foreignKeyName: ${q(name)}; columns: ${JSON.stringify(cols)}; referencedRelation: ${q(ref)}; referencedColumns: ${JSON.stringify(refCols)}${extra} }`
const table = (cols, rels = []) =>
  `{ Row: ${row(cols)}; Insert: ${row(cols)}; Update: ${optRow(cols)}; Relationships: [${rels.join(', ')}] }`
const view = (cols, rels = []) => `{ Row: ${row(cols)}; Relationships: [${rels.join(', ')}] }`
const db = ({ tables = {}, views = {}, fns = {} }) => {
  const obj = (o) =>
    `{\n${Object.entries(o)
      .map(([k, v]) => `      ${q(k)}: ${v}`)
      .join('\n')}\n    }`
  return `type Database = {\n  public: {\n    Tables: ${obj(tables)}\n    Views: ${obj(views)}\n    Functions: ${obj(fns)}\n  }\n}`
}
const fn = (args, returns, setof) =>
  `{ Args: ${args}; Returns: ${returns}${setof ? `; SetofOptions: ${setof}` : ''} }`

// Current build context. `validate` switches on the exact assertions (untimed validation lane).
const cur = { src: '', tt: '', validate: false, missing: 0 }
const header = () =>
  `import { PostgrestClient } from '${cur.src}/index'\n` +
  (cur.validate
    ? `import { expectType, TypeEqual } from '${cur.tt}'\nimport type { SelectQueryError } from '${cur.src}/select-query-parser/utils'\n`
    : '')
const client = `const client = new PostgrestClient<Database>('http://localhost')\n`
const lit = (fields) => `{ ${fields.map(([n, t]) => `${q(n)}: ${t}`).join('; ')} }`
const list = (t) => `${t}[] | null`
const sqe = (msg) => `SelectQueryError<${q(msg)}>`
const eq = (actual, expected) => {
  if (!cur.validate) return ''
  if (expected === undefined) {
    cur.missing++
    return ''
  }
  return `expectType<TypeEqual<${actual}, ${expected}>>(true)\n`
}
// query(from, sel, use, expected): builds the query and reads data (timed lane: plus a nested member access via
// `use`); `expected` is the exact `data` type, asserted only in the validation lane.
let counter = 0
const query = (from, sel, use = '', expected) => {
  const n = `q${counter++}`
  return (
    `const ${n} = client.from(${q(from)}).select(${q(sel)})\ntype R${n} = Awaited<typeof ${n}>['data']\n` +
    (cur.validate
      ? eq(`R${n}`, expected)
      : `declare const r${n}: NonNullable<R${n}>\nexport const o${n} = r${n}${use}\n`)
  )
}

// ---- Fixtures ----------------------------------------------------------------
const fixtures = []
const add = (set, name, build) => fixtures.push({ set, name, build })
const colTy = (k) => (k % 2 ? 'string' : 'number')

// wide-schema: chain t_i -> t_{i-1}
for (const [t, c] of [
  [50, 20],
  [50, 100],
  [200, 20],
  [200, 100],
]) {
  add('core', `wide-schema-t${t}-c${c}`, () => {
    const cols = [
      ['id', 'number'],
      ['parent_id', 'number'],
      ...range(c).map((k) => [`c${k}`, colTy(k)]),
    ]
    const tables = Object.fromEntries(
      range(t).map((i) => [
        `t${i}`,
        table(cols, i ? [rel(`t${i}_parent_fkey`, ['parent_id'], `t${i - 1}`, ['id'])] : []),
      ])
    )
    const mid = Math.floor(t / 2)
    return (
      header() +
      db({ tables }) +
      '\n' +
      client +
      query(`t${mid}`, '*', '[0]', list(lit(cols))) +
      query(
        `t${mid}`,
        `id, c0, c1, c${c - 1}, t${mid - 1}(id, c2)`,
        `[0].t${mid - 1}.c2`,
        list(
          lit([
            ['id', 'number'],
            ['c0', colTy(0)],
            ['c1', colTy(1)],
            [`c${c - 1}`, colTy(c - 1)],
            [
              `t${mid - 1}`,
              lit([
                ['id', 'number'],
                ['c2', colTy(2)],
              ]),
            ],
          ])
        )
      ) +
      query(
        `t${mid - 1}`,
        `id, t${mid}(id, c3)`,
        `[0].t${mid}[0].c3`,
        list(
          lit([
            ['id', 'number'],
            [
              `t${mid}`,
              `${lit([
                ['id', 'number'],
                ['c3', colTy(3)],
              ])}[]`,
            ],
          ])
        )
      )
    )
  })
}

// hub-fan-in: shape of test/select-query-parser/large-schema.test-d.ts
for (const n of [60, 100]) {
  add('core', `hub-fan-in-${n}`, () => {
    const tables = {
      items: table([['id', 'number']]),
      details: table([['value', 'string']]),
      ...Object.fromEntries(
        range(n).map((i) => [
          `child_${i}`,
          table(
            [
              ['id', 'number'],
              ['item_id', 'number'],
            ],
            [rel(`child_${i}_item_id_fkey`, ['item_id'], 'items', ['id'])]
          ),
        ])
      ),
    }
    const fns = {
      item_details: fn(
        '{ item: { id: number } }',
        '{ value: string }[]',
        `{ from: 'items'; to: 'details'; isOneToOne: false; isSetofReturn: true }`
      ),
    }
    const id = lit([['id', 'number']])
    return (
      header() +
      db({ tables, fns }) +
      '\n' +
      client +
      query(
        'items',
        'id, item_details!inner(value)',
        '[0].item_details[0].value',
        list(
          lit([
            ['id', 'number'],
            ['item_details', `${lit([['value', 'string']])}[]`],
          ])
        )
      ) +
      query(
        'items',
        'id, child_0(id), child_5(id, item_id), child_9(id)',
        '[0].child_0[0].id',
        list(
          lit([
            ['id', 'number'],
            ['child_0', `${id}[]`],
            [
              'child_5',
              `${lit([
                ['id', 'number'],
                ['item_id', 'number'],
              ])}[]`,
            ],
            ['child_9', `${id}[]`],
          ])
        )
      ) +
      query(
        `child_${n - 1}`,
        'id, items(id)',
        '[0].items.id',
        list(
          lit([
            ['id', 'number'],
            ['items', id],
          ])
        )
      )
    )
  })
}

// deep-embed: n0 -> n1 -> ... via forward FK
for (const d of [3, 6, 10]) {
  add('core', `deep-embed-d${d}`, () => {
    const tables = Object.fromEntries(
      range(d + 1).map((i) => [
        `n${i}`,
        table(
          [
            ['id', 'number'],
            ['next_id', 'number'],
            ['label', 'string'],
          ],
          i < d ? [rel(`n${i}_next_fkey`, ['next_id'], `n${i + 1}`, ['id'])] : []
        ),
      ])
    )
    let inner = 'id, label'
    let exp = lit([
      ['id', 'number'],
      ['label', 'string'],
    ])
    for (let i = d; i >= 1; i--) {
      inner = `id, label, n${i}(${inner})`
      exp = lit([
        ['id', 'number'],
        ['label', 'string'],
        [`n${i}`, exp],
      ])
    }
    const use =
      '[0]' +
      range(d)
        .map((i) => `.n${i + 1}`)
        .join('') +
      '.label'
    return header() + db({ tables }) + '\n' + client + query('n0', inner, use, list(exp))
  })
}

// views-and-dup-rels: the unhinted embed `v_users` only resolves through the view fallback
// (FindMatchingViewRelationships over a 4-entry list) and every relationship list repeats one entry, so
// HasMultipleFKeysToFRel / DeduplicateRelationships do real work. `viewsAsTables` / `noDups` are the A/B variants.
const viewsAndDups =
  ({ viewsAsTables = false, noDups = false } = {}) =>
  () => {
    const N = 30
    const users = table([
      ['id', 'number'],
      ['username', 'string'],
    ])
    const mrel = (i) => [
      rel(`messages_${i}_sender_fkey`, ['sender_id'], 'users', ['id']),
      ...(noDups ? [] : [rel(`messages_${i}_sender_fkey`, ['sender_id'], 'users', ['id'])]),
      rel(`messages_${i}_receiver_fkey`, ['receiver_id'], 'users', ['id']),
      rel(`messages_${i}_viewer_fkey`, ['viewer_id'], 'v_users', ['id']),
    ]
    const msgCols = [
      ['id', 'number'],
      ['sender_id', 'number'],
      ['receiver_id', 'number'],
      ['viewer_id', 'number'],
      ['body', 'string'],
    ]
    const vCols = (extra = []) => [
      ['id', 'number'],
      ['sender_id', 'number'],
      ['receiver_id', 'number'],
      ...extra,
    ]
    const vusers = [
      ['id', 'number'],
      ['username', 'string'],
    ]
    const vRels = (i) => [
      rel(`v${i}_sender_fkey`, ['sender_id'], 'users', ['id']),
      rel(`v${i}_receiver_fkey`, ['receiver_id'], 'users', ['id']),
    ]
    const tables = {
      users,
      ...Object.fromEntries(range(N).map((i) => [`messages_${i}`, table(msgCols, mrel(i))])),
    }
    const views = {}
    const addView = (name, cols, rels) => {
      if (viewsAsTables) tables[name] = table(cols, rels)
      else views[name] = view(cols, rels)
    }
    addView('v_users', vusers, [])
    for (const i of range(N)) addView(`v_messages_${i}`, vCols(), vRels(i))
    const L = N - 1
    return (
      header() +
      db({ tables, views }) +
      '\n' +
      client +
      range(10)
        .map((i) =>
          query(
            `messages_${L - i}`,
            'id, v_users(username)',
            '[0].v_users',
            list(
              lit([
                ['id', 'number'],
                ['v_users', lit([['username', 'string']])],
              ])
            )
          )
        )
        .join('') +
      query(
        `messages_${L}`,
        `id, sender:users!messages_${L}_sender_fkey(username), receiver:users!receiver_id(username)`,
        '[0].sender.username',
        list(
          lit([
            ['id', 'number'],
            ['sender', lit([['username', 'string']])],
            ['receiver', lit([['username', 'string']])],
          ])
        )
      ) +
      query(
        `v_messages_${L}`,
        'id, users!sender_id(username)',
        '[0].users.username',
        list(
          lit([
            ['id', 'number'],
            ['users', lit([['username', 'string']])],
          ])
        )
      ) +
      query(
        'users',
        `id, messages_${L}!messages_${L}_sender_fkey(id)`,
        `[0].messages_${L}[0].id`,
        list(
          lit([
            ['id', 'number'],
            [`messages_${L}`, `${lit([['id', 'number']])}[]`],
          ])
        )
      )
    )
  }
add('core', 'views-and-dup-rels', viewsAndDups())
add('ab', 'views-and-dup-rels--views-as-tables', viewsAndDups({ viewsAsTables: true }))
add('ab', 'views-and-dup-rels--no-dups', viewsAndDups({ noDups: true }))

// functions-computed-fields: functions named like Row keys that take the row as sole argument are computed
// fields (omitted from `*`); GetComputedFields -> InferredComputedFields maps every Row key against the
// Functions table. 120 decoy functions and 5 same-named functions with the wrong argument shape add lookup noise.
const functionsComputed =
  ({ computed = true, decoys = true } = {}) =>
  () => {
    const cols = range(30).map((k) => [`c${k}`, 'string'])
    const rowCols = [['id', 'number'], ...cols]
    const tables = Object.fromEntries(range(10).map((i) => [`tbl_${i}`, table(rowCols)]))
    const fns = {}
    if (computed) for (const k of range(5)) fns[`c${k}`] = fn(`{ r: ${row(rowCols)} }`, 'string')
    if (decoys) {
      for (const k of range(10).slice(5)) fns[`c${k}`] = fn('{ a: number }', 'number')
      for (const i of range(120))
        fns[`fn_${i}`] =
          i % 3 === 0
            ? fn(`{ r: ${row(rowCols)}; extra: number }`, 'string')
            : i % 3 === 1
              ? fn('{ a: number }', 'number')
              : fn('Record<string, never>', 'string[]')
    }
    const rest = lit([['id', 'number'], ...cols.slice(5)])
    return (
      header() +
      db({ tables, fns }) +
      '\n' +
      client +
      range(10)
        .map((i) => query(`tbl_${i}`, '*', '[0].c7', list(rest)))
        .join('')
    )
  }
add('core', 'functions-computed-fields', functionsComputed())
add(
  'ab',
  'functions-computed-fields--no-fns',
  functionsComputed({ computed: false, decoys: false })
)
add('ab', 'functions-computed-fields--decoys-only', functionsComputed({ computed: false }))

// long-select: N aliased fields plus plain columns
for (const n of [50, 100]) {
  add('core', `long-select-${n}`, () => {
    const cols = [['id', 'number'], ...range(n).map((k) => [`col${k}`, colTy(k)])]
    const tables = { wide: table(cols) }
    const sel = ['id', ...range(n).map((k) => (k % 3 ? `a${k}:col${k}` : `col${k}`))].join(', ')
    const exp = lit([
      ['id', 'number'],
      ...range(n).map((k) => [k % 3 ? `a${k}` : `col${k}`, colTy(k)]),
    ])
    return (
      header() +
      db({ tables }) +
      '\n' +
      client +
      query(
        'wide',
        sel,
        `[0].a${range(n)
          .reverse()
          .find((k) => k % 3)}`,
        list(exp)
      )
    )
  })
}

// quoted-identifiers: commas, punctuation, astral character
add('core', 'quoted-identifiers', () => {
  const cols = [
    ['id', 'number'],
    ['a,b', 'string'],
    ['x (y)', 'number'],
    ['c:d', 'string'],
    ['\u{1F642}', 'boolean'],
    ['weird.name', 'string'],
  ]
  const tables = {
    odd: table(cols),
    'odd,child': table(
      [
        ['id', 'number'],
        ['odd_id', 'number'],
      ],
      [rel('odd_child_fkey', ['odd_id'], 'odd', ['id'])]
    ),
  }
  return (
    header() +
    db({ tables }) +
    '\n' +
    client +
    query(
      'odd',
      `id, "a,b", "x (y)", alias:"c:d", "\u{1F642}", "weird.name"`,
      '[0]["a,b"]',
      list(
        lit([
          ['id', 'number'],
          ['a,b', 'string'],
          ['x (y)', 'number'],
          ['alias', 'string'],
          ['\u{1F642}', 'boolean'],
          ['weird.name', 'string'],
        ])
      )
    ) +
    query(
      'odd',
      `id, "odd,child"(id, odd_id)`,
      '[0]["odd,child"][0].id',
      list(
        lit([
          ['id', 'number'],
          [
            'odd,child',
            `${lit([
              ['id', 'number'],
              ['odd_id', 'number'],
            ])}[]`,
          ],
        ])
      )
    )
  )
})

// repeated-same-query vs distinct-queries
const repDb = () => {
  const tables = {
    authors: table([
      ['id', 'number'],
      ['name', 'string'],
      ['bio', 'string'],
    ]),
    posts: table(
      [
        ['id', 'number'],
        ['author_id', 'number'],
        ['title', 'string'],
        ['body', 'string'],
      ],
      [rel('posts_author_fkey', ['author_id'], 'authors', ['id'])]
    ),
  }
  return header() + db({ tables }) + '\n' + client
}
add(
  'core',
  'repeated-same-query-x50',
  () =>
    repDb() +
    range(50)
      .map(() =>
        query(
          'posts',
          'id, title, authors(id, name)',
          '[0].authors.name',
          list(
            lit([
              ['id', 'number'],
              ['title', 'string'],
              [
                'authors',
                lit([
                  ['id', 'number'],
                  ['name', 'string'],
                ]),
              ],
            ])
          )
        )
      )
      .join('')
)
add(
  'core',
  'distinct-queries-x50',
  () =>
    repDb() +
    range(50)
      .map((i) =>
        query(
          'posts',
          `id, t${i}:title, b${i}:body, authors(id, n${i}:name)`,
          `[0].authors.n${i}`,
          list(
            lit([
              ['id', 'number'],
              [`t${i}`, 'string'],
              [`b${i}`, 'string'],
              [
                'authors',
                lit([
                  ['id', 'number'],
                  [`n${i}`, 'string'],
                ]),
              ],
            ])
          )
        )
      )
      .join('')
)

// error-paths: every query must compile cleanly and produce a specific SelectQueryError shape
add('core', 'error-paths', () => {
  const tables = {
    users: table([
      ['id', 'number'],
      ['name', 'string'],
    ]),
    messages: table(
      [
        ['id', 'number'],
        ['sender_id', 'number'],
        ['receiver_id', 'number'],
      ],
      [
        rel('m_sender_fkey', ['sender_id'], 'users', ['id']),
        rel('m_receiver_fkey', ['receiver_id'], 'users', ['id']),
      ]
    ),
  }
  const errq = (sel, expected) => {
    const n = `q${counter++}`
    return (
      `const ${n} = client.from('messages').select(${q(sel)})\ntype R${n} = Awaited<typeof ${n}>['data']\n` +
      (cur.validate
        ? eq(`R${n}`, expected)
        : `declare const r${n}: R${n}\nexport const o${n} = r${n}\n`)
    )
  }
  return (
    header() +
    db({ tables }) +
    '\n' +
    client +
    errq(
      'id, users(name)',
      list(
        lit([
          ['id', 'number'],
          [
            'users',
            sqe(
              "Could not embed because more than one relationship was found for 'users' and 'messages' you need to hint the column with users!<columnName> ?"
            ),
          ],
        ])
      )
    ) +
    errq(
      'id, nope(id)',
      list(
        lit([
          ['id', 'number'],
          ['nope', sqe('could not find the relation between messages and nope')],
        ])
      )
    ) +
    // two different hints to one table under the same key: the whole level collapses into one duplicate error
    errq(
      'id, users!sender_id(name), users!receiver_id(name)',
      list(
        lit([
          [
            'users',
            sqe('table "messages" specified more than once use hinting for desambiguation'),
          ],
        ])
      )
    ) +
    errq(
      'id, not_a_column',
      `${sqe("column 'not_a_column' does not exist on 'messages'.")}[] | null`
    ) +
    errq(
      'id, users!sender_id(not_a_column)',
      list(
        lit([
          ['id', 'number'],
          ['users', sqe("column 'not_a_column' does not exist on 'users'.")],
        ])
      )
    )
  )
})

// many-to-many: embeds resolved through join tables (FindJoinTableRelationship scans every table)
add('core', 'many-to-many', () => {
  const N = 20
  const tables = {
    ...Object.fromEntries(
      range(N).map((i) => [
        `e${i}`,
        table([
          ['id', 'number'],
          ['name', 'string'],
        ]),
      ])
    ),
    ...Object.fromEntries(
      range(N - 1).map((i) => [
        `j${i}`,
        table(
          [
            ['e_a', 'number'],
            ['e_b', 'number'],
          ],
          [
            rel(`j${i}_a_fkey`, ['e_a'], `e${i}`, ['id']),
            rel(`j${i}_b_fkey`, ['e_b'], `e${i + 1}`, ['id']),
          ]
        ),
      ])
    ),
  }
  const arr = (fields) => `${lit(fields)}[]`
  return (
    header() +
    db({ tables }) +
    '\n' +
    client +
    query(
      'e5',
      'id, e6(id, name)',
      '[0].e6[0].name',
      list(
        lit([
          ['id', 'number'],
          [
            'e6',
            arr([
              ['id', 'number'],
              ['name', 'string'],
            ]),
          ],
        ])
      )
    ) +
    query(
      'e6',
      'id, e5(id)',
      '[0].e5[0].id',
      list(
        lit([
          ['id', 'number'],
          ['e5', arr([['id', 'number']])],
        ])
      )
    ) +
    query(
      'e5',
      'id, e4(id), e6(id), j5(e_a)',
      '[0].e4[0].id',
      list(
        lit([
          ['id', 'number'],
          ['e4', arr([['id', 'number']])],
          ['e6', arr([['id', 'number']])],
          ['j5', arr([['e_a', 'number']])],
        ])
      )
    )
  )
})

// self-reference: parent/child on one table, and two FKs to itself (unhinted = ambiguity error)
add('core', 'self-reference', () => {
  const N = 10
  const tables = {
    ...Object.fromEntries(
      range(N).map((i) => [
        `col_${i}`,
        table(
          [
            ['id', 'number'],
            ['parent_id', 'number'],
            ['name', 'string'],
          ],
          [rel(`col_${i}_parent_fkey`, ['parent_id'], `col_${i}`, ['id'])]
        ),
      ])
    ),
    lab: table(
      [
        ['id', 'number'],
        ['main', 'number'],
        ['parent', 'number'],
      ],
      [
        rel('lab_main_fkey', ['main'], 'lab', ['id']),
        rel('lab_parent_fkey', ['parent'], 'lab', ['id']),
      ]
    ),
  }
  const id = lit([['id', 'number']])
  return (
    header() +
    db({ tables }) +
    '\n' +
    client +
    query(
      'col_5',
      'id, parent:col_5!parent_id(id), col_5(id)',
      '[0].col_5[0].id',
      list(
        lit([
          ['id', 'number'],
          ['parent', `${id}[]`],
          ['col_5', `${id}[]`],
        ])
      )
    ) +
    query(
      'col_5',
      'id, parent:col_5!parent_id(id, parent:col_5!parent_id(id, parent:col_5!parent_id(id)))',
      '[0].parent[0].id',
      list(
        lit([
          ['id', 'number'],
          [
            'parent',
            `${lit([
              ['id', 'number'],
              [
                'parent',
                `${lit([
                  ['id', 'number'],
                  ['parent', `${id}[]`],
                ])}[]`,
              ],
            ])}[]`,
          ],
        ])
      )
    ) +
    query(
      'lab',
      'id, m:lab!main(id), p:lab!lab_parent_fkey(id)',
      '[0].m[0].id',
      list(
        lit([
          ['id', 'number'],
          ['m', `${id}[]`],
          ['p', `${id}[]`],
        ])
      )
    ) +
    query(
      'lab',
      'id, lab(id)',
      '',
      list(
        lit([
          ['id', 'number'],
          [
            'lab',
            sqe(
              "Could not embed because more than one relationship was found for 'lab' and 'lab' you need to hint the column with lab!<columnName> ?"
            ),
          ],
        ])
      )
    )
  )
})

// ---- #2990 set: JSON path casts, ->/->> chains, aggregates ---------------------
add('pr2990', 'json-paths-and-casts', () => {
  const tables = {
    docs: table([
      ['id', 'number'],
      ['data', '{ x: { y: string }; q: string; z: string }'],
      ['body', '{ a: { b: number }; kind: string; list: number[]; opt: { c: string } | null }'],
      ['amount', 'number'],
      ['label', 'string'],
    ]),
  }
  const sel = [
    'id',
    'a:body->a->b',
    'k:body->kind',
    't:body->>kind',
    'n:body->list->>0::int4',
    'kc:body->kind::text',
    'c:body->opt->c',
    'ab:body->a->b::numeric',
    'd1:data->x->>y',
    'd2:data->x->y::jsonb',
    'd3:data->>q::int4',
    'd4:data->z::text',
  ].join(', ')
  return (
    header() +
    db({ tables }) +
    '\n' +
    client +
    query(
      'docs',
      sel,
      '[0].a',
      list(
        lit([
          ['id', 'number'],
          ['a', 'number'],
          ['k', 'string'],
          ['t', 'string'],
          ['n', 'number'],
          ['kc', 'string'],
          ['c', 'string | null'],
          ['ab', 'number'],
          ['d1', 'string'],
          ['d2', 'string'],
          ['d3', 'number'],
          ['d4', 'string'],
        ])
      )
    ) +
    query(
      'docs',
      range(50)
        .map((i) => `p${i}:body->a->>b::int4`)
        .join(', '),
      '[0].p49',
      list(lit(range(50).map((i) => [`p${i}`, 'number'])))
    )
  )
})
add('pr2990', 'aggregates-and-casts', () => {
  const tables = {
    customers: table([
      ['id', 'number'],
      ['name', 'string'],
      ['credit', 'number'],
    ]),
    orders: table(
      [
        ['id', 'number'],
        ['customer_id', 'number'],
        ['amount', 'number'],
        ['label', 'string'],
        ['flag', 'boolean'],
        ['created_at', 'string'],
      ],
      [rel('orders_customer_fkey', ['customer_id'], 'customers', ['id'])]
    ),
  }
  return (
    header() +
    db({ tables }) +
    '\n' +
    client +
    query(
      'orders',
      'amount.sum(), avg:amount.avg(), min:amount.min(), max:amount.max(), n:amount.count()',
      '[0].avg',
      list(
        lit([
          ['sum', 'number | null'],
          ['avg', 'number | null'],
          ['min', 'number | null'],
          ['max', 'number | null'],
          ['n', 'number'],
        ])
      )
    ) +
    query(
      'orders',
      'flag_count:flag::bool.count(), avg_int:amount.avg()::int, avg_text:amount::int.avg()::text, max_label:label::text.max(), min_date:created_at::date.min()',
      '[0].avg_int',
      list(
        lit([
          ['flag_count', 'number'],
          ['avg_int', 'number | null'],
          ['avg_text', 'string | null'],
          ['max_label', 'string | null'],
          ['min_date', 'string | null'],
        ])
      )
    ) +
    query(
      'orders',
      'id, ...customers(total:credit::int.sum(), name_max:name::text.max(), n:id.count())',
      '[0].total',
      list(
        lit([
          ['id', 'number'],
          ['total', 'number | null'],
          ['name_max', 'string | null'],
          ['n', 'number'],
        ])
      )
    ) +
    query(
      'orders',
      range(40)
        .map((i) => `s${i}:amount::int.sum()`)
        .join(', '),
      '[0].s39',
      list(lit(range(40).map((i) => [`s${i}`, 'number | null'])))
    )
  )
})

// ---- Stage fixtures: exported types only ---------------------------------------
const stageDb = (n) => {
  const tables = {
    hub: table([
      ['id', 'number'],
      ['name', 'string'],
    ]),
    ...Object.fromEntries(
      range(n).map((i) => [
        `spoke_${i}`,
        table(
          [
            ['id', 'number'],
            ['hub_id', 'number'],
            ['v', 'string'],
          ],
          [rel(`spoke_${i}_hub_fkey`, ['hub_id'], 'hub', ['id'])]
        ),
      ])
    ),
  }
  return db({ tables })
}
const stageSrc = () => cur.src
add('stage', 'stage-parse-long', () => {
  const long = range(200)
    .map((i) => (i % 2 ? `a${i}:col${i}` : `col${i}::int4`))
    .join(', ')
  const deep = range(20).reduce((acc) => `id, e(${acc})`, 'id')
  return `import type { ParseQuery } from '${stageSrc()}/select-query-parser/parser'
${cur.validate ? `import { expectType, TypeEqual } from '${cur.tt}'\n` : ''}export type A = ParseQuery<${q(long)}>
export type B = ParseQuery<${q(deep)}>
export declare const a: A
export declare const b: B
export type Len = A extends unknown[] ? A['length'] : 0
export declare const len: Len
${eq('Len', '200')}${eq('B extends { error: true } ? true : false', 'false')}`
})
const vImport = () => (cur.validate ? `import { expectType, TypeEqual } from '${cur.tt}'\n` : '')
// Resolution that cannot be answered from the current table's own list: the field is an FK name / FK column of
// a spoke, so ResolveForwardRelationship falls back to TableForwardRelationships (scans all 101 relations).
add(
  'stage',
  'stage-resolve-hub',
  () =>
    `import type { ResolveRelationship } from '${stageSrc()}/select-query-parser/utils'
${vImport()}${stageDb(100)}
type S = Database['public']
type ByFkName = { type: 'field'; name: 'spoke_57_hub_fkey'; children: [{ type: 'field'; name: 'id' }] }
type ByColumn = { type: 'field'; name: 'hub_id'; children: [{ type: 'field'; name: 'id' }] }
export type A = ResolveRelationship<S, S['Tables']['hub']['Relationships'], ByFkName, 'hub'>
export type B = ResolveRelationship<S, S['Tables']['hub']['Relationships'], ByColumn, 'hub'>
export declare const a: A
export declare const b: B
export const an = a.relationName
export const bn = b.relationName
${eq("A['type']", "'found-by-match'")}${eq("A['relationName']", "'spoke_57'")}${eq("A['direction']", "'forward'")}${eq("A['from']", "'hub'")}${eq("A['relation']['match']", "'fkname'")}${eq("A['relation']['foreignKeyName']", "'spoke_57_hub_fkey'")}${eq("B['type']", "'found-by-match'")}${eq("B['direction']", "'forward'")}${eq("B['relation']['match']", "'col'")}${eq("B['relationName'] extends `spoke_${number}` ? true : false", 'true')}`
)
// Resolution by table name from the hub side (found-by-name): the cheap path, kept as the contrast.
add(
  'stage',
  'stage-resolve-hub-byname',
  () =>
    `import type { ResolveRelationship } from '${stageSrc()}/select-query-parser/utils'
${vImport()}${stageDb(100)}
type S = Database['public']
type Field = { type: 'field'; name: 'hub'; children: [{ type: 'field'; name: 'id' }] }
type Rev = { type: 'field'; name: 'spoke_57'; children: [{ type: 'field'; name: 'id' }] }
export type A = ResolveRelationship<S, S['Tables']['spoke_3']['Relationships'], Field, 'spoke_3'>
export type B = ResolveRelationship<S, S['Tables']['hub']['Relationships'], Rev, 'hub'>
export declare const a: A
export declare const b: B
export const an = a.relationName
export const bn = b.relationName
${eq("A['direction']", "'reverse'")}${eq("A['relationName']", "'hub'")}${eq("B['type']", "'found-by-name'")}${eq("B['relationName']", "'spoke_57'")}${eq("B['direction']", "'forward'")}`
)

// ProcessNodes and GetResult get one compiler run each (a shared file would hide who pays). The AST is the literal
// parser output of the selection below (asserted in the validation lane); no casts touch the result.
const hubSel = 'id, name, spoke_1(id, v), spoke_50(id, hub_id), spoke_99(v)'
const hubNodes = `[
  { type: 'field'; name: 'id' },
  { type: 'field'; name: 'name' },
  { type: 'field'; name: 'spoke_1'; children: [{ type: 'field'; name: 'id' }, { type: 'field'; name: 'v' }] },
  { type: 'field'; name: 'spoke_50'; children: [{ type: 'field'; name: 'id' }, { type: 'field'; name: 'hub_id' }] },
  { type: 'field'; name: 'spoke_99'; children: [{ type: 'field'; name: 'v' }] },
]`
const hubExpected = lit([
  ['id', 'number'],
  ['name', 'string'],
  [
    'spoke_1',
    `${lit([
      ['id', 'number'],
      ['v', 'string'],
    ])}[]`,
  ],
  [
    'spoke_50',
    `${lit([
      ['id', 'number'],
      ['hub_id', 'number'],
    ])}[]`,
  ],
  ['spoke_99', `${lit([['v', 'string']])}[]`],
])
add(
  'stage',
  'stage-process-nodes',
  () =>
    `import type { ProcessNodes } from '${stageSrc()}/select-query-parser/result'
${cur.validate ? `import type { ParseQuery } from '${stageSrc()}/select-query-parser/parser'\n` : ''}${vImport()}${stageDb(100)}
type S = Database['public']
type Nodes = ${hubNodes}
export type P = ProcessNodes<{}, S, S['Tables']['hub']['Row'], 'hub', S['Tables']['hub']['Relationships'], Nodes>
export declare const p: P
export const pv = p.spoke_1[0].v
${eq('P', hubExpected)}${eq(`ParseQuery<${q(hubSel)}>`, 'Nodes')}`
)
add(
  'stage',
  'stage-get-result',
  () =>
    `import type { GetResult } from '${stageSrc()}/select-query-parser/result'
${vImport()}${stageDb(100)}
type S = Database['public']
export type G = GetResult<S, S['Tables']['hub']['Row'], 'hub', S['Tables']['hub']['Relationships'], ${q(hubSel)}, {}>
export declare const g: G
export const gv = g.spoke_1[0].v
${eq('G', hubExpected)}`
)

// ---- Emit ----------------------------------------------------------------------
const tsconfig = (file) => ({
  files: [file],
  compilerOptions: {
    noEmit: true,
    strict: true,
    skipLibCheck: true,
    incremental: false,
    target: 'ES2022',
    lib: ['ES2022', 'DOM'],
    types: [],
    module: 'esnext',
    moduleResolution: 'bundler',
    esModuleInterop: true,
  },
})
const owned = (f) => /^(fixture\.ts|validate\.ts|tsconfig(\.validate|\.v[^/]*)?\.json)$/.test(f)
// Delete only what a previous run of this generator listed in its manifest; never recurse.
const manifestPath = path.join(outDir, 'manifest.json')
if (fs.existsSync(manifestPath)) {
  for (const { name } of JSON.parse(fs.readFileSync(manifestPath, 'utf8'))) {
    const dir = path.join(outDir, name)
    if (!fs.existsSync(dir)) continue
    for (const f of fs.readdirSync(dir).filter(owned)) fs.rmSync(path.join(dir, f))
    try {
      fs.rmdirSync(dir)
    } catch {
      /* not empty: holds files we do not own */
    }
  }
}
fs.mkdirSync(outDir, { recursive: true })
const names = []
for (const f of fixtures) {
  if (!sets.includes(f.set) || (only && !only.includes(f.name))) continue
  const dir = path.join(outDir, f.name)
  fs.mkdirSync(dir, { recursive: true })
  const emit = (validate, file, cfg) => {
    counter = 0
    cur.validate = validate
    cur.missing = 0
    cur.src = path.relative(dir, path.resolve(here, '../../src')).split(path.sep).join('/')
    cur.tt = path.relative(dir, path.resolve(here, '../../test/types')).split(path.sep).join('/')
    fs.writeFileSync(path.join(dir, file), f.build())
    fs.writeFileSync(path.join(dir, cfg), JSON.stringify(tsconfig(file), null, 2) + '\n')
    if (validate && cur.missing && f.set !== 'ab')
      throw new Error(`${f.name}: ${cur.missing} query/queries without an expected type`)
  }
  emit(false, 'fixture.ts', 'tsconfig.json')
  emit(true, 'validate.ts', 'tsconfig.validate.json')
  names.push({ name: f.name, set: f.set })
}
fs.writeFileSync(manifestPath, JSON.stringify(names, null, 2) + '\n')
console.log(`generated ${names.length} fixtures in ${outDir}`)
