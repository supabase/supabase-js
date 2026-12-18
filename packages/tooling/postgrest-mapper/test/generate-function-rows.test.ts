import { Client } from 'pg'
import { createPlannerHost, type AcquiredSchema, type PlannerHost } from '../src'
import { acquireFromStack, plannerWasmPath, stackDbUrl } from './support/acquired'
import { typecheckConsumer } from './support/consumer'
import { generateText, withThemeCheck } from './support/declarations'

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const declarationsOf = (source: string, schema: AcquiredSchema = acquired): Promise<string> =>
  generateText(schema, source)

/** The entry printed for `key`, from `'key': {` to its closing brace. */
function entryOf(text: string, key: string): string {
  const start = text.indexOf(`'${key}': {`)
  expect(start).toBeGreaterThanOrEqual(0)
  return text.slice(start, text.indexOf('\n    }', start))
}

/** The `row:` line of the first call of an entry */
function rowOf(text: string, key: string): string {
  const row = /row: (.*)\n/.exec(entryOf(text, key))?.[1]
  expect(row).toBeDefined()
  return row!
}

/** The same schema with one function's volatility changed in the catalog */
function withVolatility(name: string, volatility: string): AcquiredSchema {
  return {
    ...acquired,
    supplementary: {
      ...acquired.supplementary,
      functions: acquired.supplementary.functions.map((f) =>
        f.name === name ? { ...f, volatility } : f
      ),
    },
  }
}

describe('the rows of a function the tracer proves', () => {
  it('keeps the nullability of the table for a SETOF table function with a single query body', async () => {
    const text = await declarationsOf(`
      supabase.rpc('get_messages_by_username', { search_username: 'x' }).select('id, username, channel_id, message, data')
      supabase.rpc('get_messages_by_username', { search_username: 'x' })
    `)
    const row = rowOf(
      text,
      'f|public|get_messages_by_username|id, username, channel_id, message, data'
    )
    // NOT NULL columns pass through `SELECT * FROM messages` untouched, nullable ones stay nullable
    expect(row).toContain("id: number;")
    expect(row).toContain("username: string;")
    expect(row).toContain("channel_id: number;")
    expect(row).toContain("message: string | null;")
    expect(row).toContain("data: Json | null")
    expect(rowOf(text, 'f|public|get_messages_by_username|*')).toContain(
      "username: string;"
    )
    const checked = typecheckConsumer({ files: { 'db.d.ts': text } })
    expect(checked.byFile.get('db.d.ts') ?? []).toEqual([])
  }, 180_000)

  it('types the columns of RETURNS TABLE from the columns the body selects', async () => {
    const text = await declarationsOf(`
      supabase.rpc('get_username_and_status', { name_param: 'x' })
    `)
    expect(rowOf(text, 'f|public|get_username_and_status|*')).toBe(
      "PgrstObject<{ username: string; status: SupabaseDatabase['public']['Enums']['user_status'] | null }>"
    )
  }, 180_000)

  it('applies the JSON Schema of a column the body passes through, and not to a function it cannot trace', async () => {
    const text = await declarationsOf(
      `
      supabase.rpc('function_returning_set_of_rows').select('theme:data->>theme')
      supabase.rpc('function_returning_row').select('theme:data->>theme')
      supabase.rpc('set_users_offline', { name_param: 'x' }).select('theme:data->>theme')
    `,
      withThemeCheck(acquired)
    )
    const derived = (key: string): string =>
      /PgrstJson(?:Text)?<(.*?)(?: \| null)?, \[/.exec(entryOf(text, key))?.[1] ?? ''
    // a set returned by `SELECT * FROM users` holds stored rows
    expect(derived('f|public|function_returning_set_of_rows|theme:data->>theme')).toContain(
      "'light' | 'dark'"
    )
    // so does the one row of a single query body
    expect(derived('f|public|function_returning_row|theme:data->>theme')).toContain(
      "'light' | 'dark'"
    )
    // an UPDATE ... RETURNING is not a query the tracer reads: the rows may be anything
    expect(derived('f|public|set_users_offline|theme:data->>theme')).toBe('Json')
  }, 180_000)

  it('keeps every field of a single composite nullable', async () => {
    const text = await declarationsOf(`supabase.rpc('function_returning_row')`)
    const row = rowOf(text, 'f|public|function_returning_row|*')
    expect(row).toContain("username: string | null;")
  }, 180_000)

  it('keeps the columns of a function the tracer cannot read nullable', async () => {
    const text = await declarationsOf(`supabase.rpc('set_users_offline', { name_param: 'x' })`)
    const row = rowOf(text, 'f|public|set_users_offline|*')
    expect(row).toContain("username: string | null;")
  }, 180_000)
})

describe('the to-one embeds of the rows of a function', () => {
  const SELECT = 'id, users(username), channels(id)'
  const KEY = `f|public|get_messages_by_username|${SELECT}`
  const SOURCE = `supabase.rpc('get_messages_by_username', { search_username: 'x' }).select('${SELECT}')`

  it('are restored by a foreign key for a STABLE function', async () => {
    const text = await declarationsOf(SOURCE)
    const row = rowOf(text, KEY)
    expect(row).toContain('users: PgrstObject<{ username: string }>;')
    expect(row).not.toMatch(/users: PgrstObject<\{[^}]*\}> \| null/)
    expect(row).not.toMatch(/channels: PgrstObject<\{[^}]*\}> \| null/)
  }, 180_000)

  it('stay nullable for a VOLATILE function, which sees a newer snapshot for each query', async () => {
    const text = await declarationsOf(SOURCE, withVolatility('get_messages_by_username', 'v'))
    const row = rowOf(text, KEY)
    expect(row).toMatch(/users: PgrstObject<\{[^}]*\}> \| null/)
    expect(row).toMatch(/channels: PgrstObject<\{[^}]*\}> \| null/)
    // the columns it passes through are still the table's
    expect(row).toContain("id: number;")
  }, 180_000)
})

describe('the to-one embeds of the rows of a function that meets another type in a set operation (c27: F1)', () => {
  const SELECT = 'id, s69_accounts(id)'
  const FUNCTIONS = ['s69_except_unread_arm', 's69_except_real_param', 's69_except_same_type']
  const SOURCE = FUNCTIONS.map((f) => `supabase.rpc('${f}').select('${SELECT}')`).join('\n')
  const embedOf = (text: string, fn: string): string =>
    /s69_accounts: (PgrstObject<\{[^}]*\}>(?: \| null)?)(?:;| \}>)/.exec(
      rowOf(text, `f|public|${fn}|${SELECT}`)
    )![1]!

  let text: string
  beforeAll(async () => {
    text = await declarationsOf(SOURCE)
  }, 180_000)

  // the second column is `bigint` in one arm and `real` in the other, and the key of a row that crosses `real` is rounded:
  // the account the stored key names is not the account of the rows
  it('stay nullable when the other arm is a call the tracer does not read', () => {
    expect(embedOf(text, 's69_except_unread_arm')).toBe('PgrstObject<{ id: number }> | null')
  })

  it('stay nullable when the other arm is a parameter of the other type', () => {
    expect(embedOf(text, 's69_except_real_param')).toBe('PgrstObject<{ id: number }> | null')
  })

  it('are restored when both arms are bigint, the key is the stored one and its foreign key proves the account', () => {
    expect(embedOf(text, 's69_except_same_type')).toBe('PgrstObject<{ id: number }>')
  })

  it('the rows: a rounded key has no account, an unconverted one has', async () => {
    const client = new Client({ connectionString: await stackDbUrl() })
    await client.connect()
    try {
      const accounts = async (fn: string): Promise<(string | null)[]> => {
        const { rows } = await client.query<{ account: string | null }>(
          `select a.id as account from public.${fn}() n left join public.s69_accounts a on a.id = n.account_id order by n.id`
        )
        return rows.map((row) => row.account)
      }
      expect(await accounts('s69_except_unread_arm')).toEqual(['10190', null])
      expect(await accounts('s69_except_real_param')).toEqual(['10190', null])
      expect(await accounts('s69_except_same_type')).toEqual(['10190', '33554433'])
    } finally {
      await client.end()
    }
  }, 60_000)
})

describe('a JSON path or an aggregate over a column of the rows of a function', () => {
  const SELECT = 'kind:payload->>kind, name.max()'
  const KEY = `f|public|users_payload_and_name|${SELECT}`
  const SOURCE = `supabase.rpc('users_payload_and_name').select('${SELECT}')`

  it('keeps the stored column the body passes through, so its JSON Schema and overrides apply', async () => {
    const text = await declarationsOf(SOURCE, withThemeCheck(acquired))
    const row = rowOf(text, KEY)
    expect(row).toContain(
      "PgrstJsonText<{ theme: 'light' | 'dark' } | null, [{ op: '->>'; key: 'kind' }]>"
    )
    expect(row).toContain("max: string | null")
    expect(typecheckConsumer({ files: { 'db.d.ts': text } }).byFile.get('db.d.ts') ?? []).toEqual(
      []
    )
  }, 180_000)
})

describe('an overload set of a function only partly traced', () => {
  const NAME = 'postgrest_resolvable_with_override_function'
  const SOURCE = `supabase.rpc('${NAME}', { profile_id: 1 })`
  const KEY = `f|public|${NAME}|*`

  /** The `profile_id bigint` overload made untraced (not SQL), and optionally a traced SQL twin taking `text` */
  function withUntracedProfileOverload(twin: boolean): AcquiredSchema {
    const isProfile = (f: { name: string; argNames: string[] | null }): boolean =>
      f.name === NAME && f.argNames?.[0] === 'profile_id'
    const original = acquired.supplementary.functions.find(isProfile)!
    expect(original.language).toBe('sql')
    return {
      ...acquired,
      supplementary: {
        ...acquired.supplementary,
        functions: [
          ...acquired.supplementary.functions.map((f) =>
            isProfile(f) ? { ...f, language: 'plpgsql', source: null } : f
          ),
          ...(twin ? [{ ...original, argTypes: ['text'] }] : []),
        ],
      },
    }
  }

  it('does not take the rows of a traced overload of other argument types', async () => {
    const untraced = rowOf(await declarationsOf(SOURCE, withUntracedProfileOverload(false)), KEY)
    expect(untraced).toContain(' | null')
    expect(rowOf(await declarationsOf(SOURCE, withUntracedProfileOverload(true)), KEY)).toBe(
      untraced
    )
  }, 180_000)
})

describe('the rows of a computed relationship', () => {
  /** The same schema with the overload of `name` whose first argument is `argName` made untraced (not SQL) */
  function withUntraced(name: string, argName: string): AcquiredSchema {
    return {
      ...acquired,
      supplementary: {
        ...acquired.supplementary,
        functions: acquired.supplementary.functions.map((f) =>
          f.name === name && f.argNames?.[0] === argName
            ? { ...f, language: 'plpgsql', source: null }
            : f
        ),
      },
    }
  }

  const embeddedRow = (text: string, select: string, from = 'users'): string =>
    rowOf(text, `r|public|${from}|${select}`)

  it('keeps the nullability of the table for a SETOF table function the tracer proves', async () => {
    const select = 'username, user_messages:get_messages(*)'
    const text = await declarationsOf(`supabase.from('users').select('${select}')`)
    const row = embeddedRow(text, select)
    // NOT NULL columns pass through `SELECT * FROM messages` untouched, nullable ones stay nullable
    expect(row).toContain("id: number;")
    expect(row).toContain("username: string;")
    expect(row).toContain("channel_id: number")
    expect(row).toContain("message: string | null;")
    expect(row).toContain("data: Json | null;")
    expect(row).toMatch(/\}>\[\] \}>$/)
    expect(typecheckConsumer({ files: { 'db.d.ts': text } }).byFile.get('db.d.ts') ?? []).toEqual(
      []
    )
  }, 180_000)

  it('takes the overload whose argument is the parent row, and leaves the rows of an untraced one nullable', async () => {
    const forUsers = 'username, user_messages:get_messages(id)'
    const forChannels = 'id, channel_messages:get_messages(id)'
    const source = `
      supabase.from('users').select('${forUsers}')
      supabase.from('channels').select('${forChannels}')
    `
    const stored = "id: number"
    const traced = await declarationsOf(source)
    expect(embeddedRow(traced, forUsers)).toContain(`${stored} }`)
    expect(embeddedRow(traced, forChannels, 'channels')).toContain(`${stored} }`)
    // only the overload of `users` loses its trace: the one of `channels` is told apart by its argument type
    const text = await declarationsOf(source, withUntraced('get_messages', 'user_row'))
    expect(embeddedRow(text, forUsers)).toContain(`${stored} | null }`)
    expect(embeddedRow(text, forChannels, 'channels')).toContain(`${stored} }`)
  }, 180_000)

  it('keeps every field of a function that returns one composite nullable', async () => {
    const select = 'username, profile:get_user_profile(id, username)'
    const text = await declarationsOf(`supabase.from('users').select('${select}')`)
    const row = embeddedRow(text, select)
    // Postgres expands a null composite to a row of nulls, so even the NOT NULL `id` can be null; the embed is never null
    expect(row).toContain("id: number | null;")
    expect(row).toMatch(/profile: PgrstObject<\{[^}]*\}> \}>$/)
  }, 180_000)

  it('traces a computed relationship inside a computed relationship for its own rows', async () => {
    const select = 'username, user_messages:get_messages(id, channel:message_channel(id, slug))'
    const source = `supabase.from('users').select('${select}')`
    const row = embeddedRow(await declarationsOf(source), select)
    expect(row).toContain("id: number;")
    // the inner function is traced for the channel's own columns; no key proves its row, so the embed is nullable
    expect(row).toContain(
      "channel: PgrstObject<{ id: number; slug: string | null }> | null"
    )
    // each function is traced for its own rows: without the inner trace only the channel's columns widen
    const inner = embeddedRow(
      await declarationsOf(source, withUntraced('message_channel', 'message_row')),
      select
    )
    expect(inner).toContain("id: number;")
    expect(inner).toContain(
      "channel: PgrstObject<{ id: number | null;"
    )
    // and without the outer one, the message's columns widen but the channel's stay
    const outer = embeddedRow(
      await declarationsOf(source, withUntraced('get_messages', 'user_row')),
      select
    )
    expect(outer).toContain("id: number | null;")
    expect(outer).toContain(
      "channel: PgrstObject<{ id: number;"
    )
  }, 180_000)

  describe('the to-one embeds of the rows', () => {
    const select = 'id, channel_messages:get_messages(id, channels(id, slug))'
    const source = `supabase.from('channels').select('${select}')`
    const embed = /channels: PgrstObject<\{(?<fields>[^}]*)\}>(?<nullable> \| null)?/

    it('are restored by a foreign key for a STABLE function, and keep the key of their own columns', async () => {
      const row = embeddedRow(await declarationsOf(source), select, 'channels')
      const match = embed.exec(row)
      expect(match).not.toBeNull()
      expect(match!.groups!['nullable']).toBeUndefined()
      // the columns of a plain embed are those of its table, not of the rows of the function around it
      expect(match!.groups!['fields']).toContain(
        "id: number"
      )
    }, 180_000)

    it('stay nullable for a VOLATILE function, and for one that is not traced', async () => {
      for (const schema of [
        withVolatility('get_messages', 'v'),
        withUntraced('get_messages', 'channel_row'),
      ]) {
        const match = embed.exec(
          embeddedRow(await declarationsOf(source, schema), select, 'channels')
        )
        expect(match!.groups!['nullable']).toBe(' | null')
        expect(match!.groups!['fields']).toContain(
          "id: number"
        )
      }
    }, 180_000)

    it('stay nullable when the embed is filtered, whatever the key proves', async () => {
      // the filter can drop the embedded row: the real planner answers `filtered` for it, not `function-rows`
      const filtered = (url: string): string =>
        url.includes('get_messages') ? `${url}&channel_messages.channels.id=eq.-1` : url
      const createHost = (): PlannerHost => {
        const host = createPlannerHost({ wasmPath: plannerWasmPath() })
        return {
          ...host,
          close: () => host.close(),
          plan: (r) => host.plan({ ...r, url: filtered(r.url) }),
          planMany: (rs) => host.planMany(rs.map((r) => ({ ...r, url: filtered(r.url) }))),
        }
      }
      const text = await generateText(acquired, source, { createHost })
      expect(embed.exec(embeddedRow(text, select, 'channels'))!.groups!['nullable']).toBe(' | null')
      // the key restores it without the filter
      const unfiltered = await declarationsOf(source)
      expect(embed.exec(embeddedRow(unfiltered, select, 'channels'))!.groups!['nullable']).toBe(
        undefined
      )
    }, 180_000)
  })

  it('reads through the view a function returns, but proves no foreign key of its rows', async () => {
    const select = 'username, recent_messages:get_user_recent_messages(id, channels(id))'
    const text = await declarationsOf(`supabase.from('users').select('${select}')`)
    const row = embeddedRow(text, select)
    expect(row).toContain("id: number;")
    // there is no table for the trace to find the key column in
    expect(row).toMatch(/channels: PgrstObject<\{[^}]*\}> \| null/)
  }, 180_000)
})
