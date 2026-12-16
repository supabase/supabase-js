import { PostgrestClient } from '../src/index'
import { CustomUserDataTypeSchema } from './column-types'
import type { Json } from './postgrest.generated'
import { expectType, TypeEqual } from './types'
import { z } from 'zod'
import { RequiredDeep } from 'type-fest'

const REST_URL = 'http://localhost:54321/rest/v1'
const postgrest = new PostgrestClient(REST_URL)

const UsersRowSchema = z.object({
  age_range: z.unknown().nullable(),
  catchphrase: z.unknown().nullable(),
  data: CustomUserDataTypeSchema.nullable(),
  status: z.enum(['ONLINE', 'OFFLINE'] as const).nullable(),
  username: z.string(),
})

const ChannelDetailsRowSchema = z.object({
  details: z.string().nullable(),
  id: z.number(),
})

test('nested query with selective fields', async () => {
  const res = await postgrest
    .from('users')
    .select('username, messages(id, message)')
    .order('id', { referencedTable: 'messages' })
    .order('username', { ascending: false })
    .limit(1)
    .single()
  expect(res).toMatchInlineSnapshot(`
    {
      "count": null,
      "data": {
        "messages": [
          {
            "id": 1,
            "message": "Hello World 👋",
          },
          {
            "id": 2,
            "message": "Perfection is attained, not when there is nothing more to add, but when there is nothing left to take away.",
          },
          {
            "id": 3,
            "message": "Some message on channel without details",
          },
          {
            "id": 4,
            "message": "Some message on channel without details",
          },
        ],
        "username": "supabot",
      },
      "error": null,
      "status": 200,
      "statusText": "OK",
      "success": true,
    }
  `)
  type Result = Exclude<typeof res.data, null>
  const ExpectedSchema = z.object({
    username: z.string(),
    messages: z.array(
      z.object({
        id: z.number(),
        message: z.string().nullable(),
      })
    ),
  })
  type Expected = z.infer<typeof ExpectedSchema>
  expectType<TypeEqual<Result, Expected>>(true)
  ExpectedSchema.parse(res.data)
})

test('nested query with multiple levels and selective fields', async () => {
  const res = await postgrest
    .from('users')
    .select('username, messages(id, message, channels(id, slug))')
    .order('id', { referencedTable: 'messages' })
    .order('username', { ascending: false })
    .limit(1)
    .single()
  expect(res).toMatchInlineSnapshot(`
    {
      "count": null,
      "data": {
        "messages": [
          {
            "channels": {
              "id": 1,
              "slug": "public",
            },
            "id": 1,
            "message": "Hello World 👋",
          },
          {
            "channels": {
              "id": 2,
              "slug": "random",
            },
            "id": 2,
            "message": "Perfection is attained, not when there is nothing more to add, but when there is nothing left to take away.",
          },
          {
            "channels": {
              "id": 3,
              "slug": "other",
            },
            "id": 3,
            "message": "Some message on channel without details",
          },
          {
            "channels": {
              "id": 3,
              "slug": "other",
            },
            "id": 4,
            "message": "Some message on channel without details",
          },
        ],
        "username": "supabot",
      },
      "error": null,
      "status": 200,
      "statusText": "OK",
      "success": true,
    }
  `)
  type Result = Exclude<typeof res.data, null>
  const ExpectedSchema = z.object({
    username: z.string(),
    messages: z.array(
      z.object({
        id: z.number(),
        message: z.string().nullable(),
        channels: z.object({
          id: z.number(),
          slug: z.string().nullable(),
        }),
      })
    ),
  })
  type Expected = z.infer<typeof ExpectedSchema>
  expectType<TypeEqual<Result, Expected>>(true)
  ExpectedSchema.parse(res.data)
})

test('query with multiple one-to-many relationships', async () => {
  const res = await postgrest
    .from('users')
    .select('username, messages(id), user_profiles(id)')
    .order('id', { referencedTable: 'messages' })
    .order('username', { ascending: false })
    .limit(1)
    .single()
  expect(res).toMatchInlineSnapshot(`
    {
      "count": null,
      "data": {
        "messages": [
          {
            "id": 1,
          },
          {
            "id": 2,
          },
          {
            "id": 3,
          },
          {
            "id": 4,
          },
        ],
        "user_profiles": [
          {
            "id": 1,
          },
        ],
        "username": "supabot",
      },
      "error": null,
      "status": 200,
      "statusText": "OK",
      "success": true,
    }
  `)
  type Result = Exclude<typeof res.data, null>
  const ExpectedSchema = z.object({
    username: z.string(),
    messages: z.array(z.object({ id: z.number() })),
    user_profiles: z.array(z.object({ id: z.number() })),
  })
  type Expected = z.infer<typeof ExpectedSchema>
  expectType<TypeEqual<Result, Expected>>(true)
  ExpectedSchema.parse(res.data)
})

test('many-to-one relationship', async () => {
  const res = await postgrest.from('messages').select('user:users(*)').order('id').limit(1).single()
  expect(res).toMatchInlineSnapshot(`
    {
      "count": null,
      "data": {
        "user": {
          "age_range": "[1,2)",
          "catchphrase": "'cat' 'fat'",
          "data": null,
          "status": "ONLINE",
          "username": "supabot",
        },
      },
      "error": null,
      "status": 200,
      "statusText": "OK",
      "success": true,
    }
  `)
  type Result = Exclude<typeof res.data, null>
  const ExpectedSchema = z.object({
    user: UsersRowSchema,
  })
  type Expected = RequiredDeep<z.infer<typeof ExpectedSchema>>
  expectType<TypeEqual<Result, Expected>>(true)
  ExpectedSchema.parse(res.data)
})

test('one-to-many relationship', async () => {
  const res = await postgrest
    .from('users')
    .select('messages(*)')
    .order('id', { referencedTable: 'messages' })
    .order('username', { ascending: false })
    .limit(1)
    .single()
  expect(res).toMatchInlineSnapshot(`
    {
      "count": null,
      "data": {
        "messages": [
          {
            "channel_id": 1,
            "data": null,
            "id": 1,
            "message": "Hello World 👋",
            "username": "supabot",
          },
          {
            "channel_id": 2,
            "data": null,
            "id": 2,
            "message": "Perfection is attained, not when there is nothing more to add, but when there is nothing left to take away.",
            "username": "supabot",
          },
          {
            "channel_id": 3,
            "data": null,
            "id": 3,
            "message": "Some message on channel without details",
            "username": "supabot",
          },
          {
            "channel_id": 3,
            "data": null,
            "id": 4,
            "message": "Some message on channel without details",
            "username": "supabot",
          },
        ],
      },
      "error": null,
      "status": 200,
      "statusText": "OK",
      "success": true,
    }
  `)
  type Result = Exclude<typeof res.data, null>
  const ExpectedSchema = z.object({
    messages: z.array(
      z.object({
        channel_id: z.number(),
        data: z.unknown().nullable(),
        id: z.number(),
        message: z.string().nullable(),
        username: z.string(),
      })
    ),
  })
  type Expected = { messages: SupabaseDatabase['public']['Tables']['messages']['Row'][] }
  expectType<TypeEqual<Result, Expected>>(true)
  ExpectedSchema.parse(res.data)
})

test('one-to-many relationship with selective columns', async () => {
  const res = await postgrest
    .from('users')
    .select('messages(data)')
    .order('id', { referencedTable: 'messages' })
    .order('username', { ascending: false })
    .limit(1)
    .single()
  expect(res).toMatchInlineSnapshot(`
    {
      "count": null,
      "data": {
        "messages": [
          {
            "data": null,
          },
          {
            "data": null,
          },
          {
            "data": null,
          },
          {
            "data": null,
          },
        ],
      },
      "error": null,
      "status": 200,
      "statusText": "OK",
      "success": true,
    }
  `)
  type Result = Exclude<typeof res.data, null>
  const ExpectedSchema = z.object({
    messages: z.array(z.object({ data: z.unknown().nullable() })),
  })
  type Expected = { messages: { data: Json }[] }
  expectType<TypeEqual<Result, Expected>>(true)
  ExpectedSchema.parse(res.data)
})

test('one-to-one relationship', async () => {
  const res = await postgrest
    .from('channels')
    .select('channel_details(*)')
    .order('id')
    .limit(1)
    .single()
  expect(res).toMatchInlineSnapshot(`
    {
      "count": null,
      "data": {
        "channel_details": {
          "details": "Details for public channel",
          "id": 1,
        },
      },
      "error": null,
      "status": 200,
      "statusText": "OK",
      "success": true,
    }
  `)
  type Result = Exclude<typeof res.data, null>
  const ExpectedSchema = z.object({
    channel_details: ChannelDetailsRowSchema.nullable(),
  })
  type Expected = z.infer<typeof ExpectedSchema>
  expectType<TypeEqual<Result, Expected>>(true)
  ExpectedSchema.parse(res.data)
})

test('select with type casting query', async () => {
  const res = await postgrest.from('best_friends').select('id::text').order('id').limit(1).single()
  expect(res).toMatchInlineSnapshot(`
    {
      "count": null,
      "data": {
        "id": "1",
      },
      "error": null,
      "status": 200,
      "statusText": "OK",
      "success": true,
    }
  `)
  type Result = Exclude<typeof res.data, null>
  const ExpectedSchema = z.object({ id: z.string() })
  type Expected = z.infer<typeof ExpectedSchema>
  expectType<TypeEqual<Result, Expected>>(true)
  ExpectedSchema.parse(res.data)
})

test('multiple times the same column in selection', async () => {
  const res = await postgrest.from('channels').select('id, id, id').order('id').limit(1).single()
  expect(res).toMatchInlineSnapshot(`
    {
      "count": null,
      "data": {
        "id": 1,
      },
      "error": null,
      "status": 200,
      "statusText": "OK",
      "success": true,
    }
  `)
  type Result = Exclude<typeof res.data, null>
  const ExpectedSchema = z.object({ id: z.number() })
  type Expected = z.infer<typeof ExpectedSchema>
  expectType<TypeEqual<Result, Expected>>(true)
  ExpectedSchema.parse(res.data)
})

test('embed resource with no fields', async () => {
  const res = await postgrest
    .from('messages')
    .select('message, users()')
    .order('id')
    .limit(1)
    .single()
  expect(res).toMatchInlineSnapshot(`
    {
      "count": null,
      "data": {
        "message": "Hello World 👋",
      },
      "error": null,
      "status": 200,
      "statusText": "OK",
      "success": true,
    }
  `)
  type Result = Exclude<typeof res.data, null>
  const ExpectedSchema = z.object({ message: z.string().nullable() })
  type Expected = z.infer<typeof ExpectedSchema>
  expectType<TypeEqual<Result, Expected>>(true)
  ExpectedSchema.parse(res.data)
})

test('select JSON accessor', async () => {
  const res = await postgrest
    .from('users')
    .select('data->foo->bar, data->foo->>baz')
    .order('username', { ascending: false })
    .limit(1)
    .filter('username', 'eq', 'jsonuser')
    .single()
  expect(res).toMatchInlineSnapshot(`
    {
      "count": null,
      "data": {
        "bar": {
          "nested": "value",
        },
        "baz": "string value",
      },
      "error": null,
      "status": 200,
      "statusText": "OK",
      "success": true,
    }
  `)
  type Result = Exclude<typeof res.data, null>
  const ExpectedSchema = z.object({
    bar: z.object({ nested: z.string() }),
    baz: z.string(),
  })
  // `users.data` is typed by the column override (column-types.ts), so the paths follow its shape;
  // a JSON path is nullable because the key may be missing from a row.
  type Expected = {
    bar: { nested: string } | null
    baz: string | null
  }
  expectType<TypeEqual<Result, Expected>>(true)
  ExpectedSchema.parse(res.data)
})

test('self reference relation', async () => {
  const res = await postgrest
    .from('collections')
    .select('*, collections(*)')
    .order('id')
    .order('id', { referencedTable: 'collections' })
    .limit(1)
    .single()
  expect(res).toMatchInlineSnapshot(`
    {
      "count": null,
      "data": {
        "collections": [
          {
            "description": "Child of Root",
            "id": 2,
            "parent_id": 1,
          },
          {
            "description": "Another Child of Root",
            "id": 3,
            "parent_id": 1,
          },
        ],
        "description": "Root Collection",
        "id": 1,
        "parent_id": null,
      },
      "error": null,
      "status": 200,
      "statusText": "OK",
      "success": true,
    }
  `)
  type Result = Exclude<typeof res.data, null>
  const ExpectedSchema = z.object({
    id: z.number(),
    description: z.string().nullable(),
    parent_id: z.number().nullable(),
    collections: z.array(
      z.object({
        description: z.string().nullable(),
        id: z.number(),
        parent_id: z.number().nullable(),
      })
    ),
  })
  type Expected = z.infer<typeof ExpectedSchema>
  expectType<TypeEqual<Result, Expected>>(true)
  ExpectedSchema.parse(res.data)
})

test('self reference relation via column', async () => {
  const res = await postgrest
    .from('collections')
    .select('*, parent_id(*)')
    .eq('id', 2)
    .limit(1)
    .single()
  expect(res).toMatchInlineSnapshot(`
    {
      "count": null,
      "data": {
        "description": "Child of Root",
        "id": 2,
        "parent_id": {
          "description": "Root Collection",
          "id": 1,
          "parent_id": null,
        },
      },
      "error": null,
      "status": 200,
      "statusText": "OK",
      "success": true,
    }
  `)
  type Result = Exclude<typeof res.data, null>
  const ExpectedSchema = z.object({
    description: z.string().nullable(),
    id: z.number(),
    parent_id: z
      .object({
        description: z.string().nullable(),
        id: z.number(),
        parent_id: z.number().nullable(),
      })
      .nullable(),
  })
  type Expected = z.infer<typeof ExpectedSchema>
  expectType<TypeEqual<Result, Expected>>(true)
  ExpectedSchema.parse(res.data)
})

test('self reference relation via aliased column with multiple foreign keys', async () => {
  const res = await postgrest.from('lab').select('*, parents:parent(*)').eq('id', 2).single()
  expect(res).toMatchInlineSnapshot(`
    {
      "count": null,
      "data": {
        "id": 2,
        "main": null,
        "name": "First Task",
        "parent": 1,
        "parents": {
          "id": 1,
          "main": null,
          "name": "Main Board",
          "parent": null,
          "type": "board",
        },
        "type": "task",
      },
      "error": null,
      "status": 200,
      "statusText": "OK",
      "success": true,
    }
  `)
  type Result = Exclude<typeof res.data, null>
  const ExpectedSchema = z.object({
    id: z.number(),
    main: z.number().nullable(),
    name: z.string().nullable(),
    parent: z.number().nullable(),
    parents: z
      .object({
        id: z.number(),
        main: z.number().nullable(),
        name: z.string().nullable(),
        parent: z.number().nullable(),
        type: z.string().nullable(),
      })
      .nullable(),
    type: z.string().nullable(),
  })
  type Expected = z.infer<typeof ExpectedSchema>
  expectType<TypeEqual<Result, Expected>>(true)
  ExpectedSchema.parse(res.data)

  // @ts-expect-error PGRST201
  const ambiguousRes = await postgrest.from('lab').select('children:lab(*)')
  expect(ambiguousRes.error?.code).toBe('PGRST201')
})

test('self reference relation via hint matching column name', async () => {
  const res = await postgrest
    .from('collections')
    .select('*, collections!parent_id(*)')
    .eq('id', 1)
    .order('id', { referencedTable: 'collections' })
    .limit(1)
    .single()
  expect(res).toMatchInlineSnapshot(`
    {
      "count": null,
      "data": {
        "collections": [
          {
            "description": "Child of Root",
            "id": 2,
            "parent_id": 1,
          },
          {
            "description": "Another Child of Root",
            "id": 3,
            "parent_id": 1,
          },
        ],
        "description": "Root Collection",
        "id": 1,
        "parent_id": null,
      },
      "error": null,
      "status": 200,
      "statusText": "OK",
      "success": true,
    }
  `)
  type Result = Exclude<typeof res.data, null>
  const ExpectedSchema = z.object({
    id: z.number(),
    description: z.string().nullable(),
    parent_id: z.number().nullable(),
    collections: z.array(
      z.object({
        description: z.string().nullable(),
        id: z.number(),
        parent_id: z.number().nullable(),
      })
    ),
  })
  type Expected = z.infer<typeof ExpectedSchema>
  expectType<TypeEqual<Result, Expected>>(true)
  ExpectedSchema.parse(res.data)
})

// Documents a known PostgREST limitation: a self-referencing embed cannot be
// disambiguated by its foreign key constraint name, so this
// query fails at runtime with PGRST200. Use the column name hint instead (see the
// test above). The planner reports the same error, so the call is rejected at type level. See
// https://github.com/supabase/supabase-js/issues/2517
test('self reference relation via hint matching fk constraint name fails at runtime', async () => {
  const res = await postgrest
    .from('collections')
    // @ts-expect-error PGRST200
    .select('*, collections!collections_parent_id_fkey(*)')
    .eq('id', 1)
    .limit(1)
    .single()
  expect(res).toMatchInlineSnapshot(`
    {
      "count": null,
      "data": null,
      "error": {
        "code": "PGRST200",
        "details": "Searched for a foreign key relationship between 'collections' and 'collections' using the hint 'collections_parent_id_fkey' in the schema 'public', but no matches were found.",
        "hint": null,
        "message": "Could not find a relationship between 'collections' and 'collections' in the schema cache",
      },
      "status": 400,
      "statusText": "Bad Request",
      "success": false,
    }
  `)
  expectType<TypeEqual<typeof res.data, null>>(true)
})

test('many-to-many with join table', async () => {
  const res = await postgrest
    .from('products')
    .select('*, categories(*)')
    .order('id', { referencedTable: 'categories' })
    .eq('id', 1)
    .single()
  expect(res).toMatchInlineSnapshot(`
    {
      "count": null,
      "data": {
        "categories": [
          {
            "description": "Electronic devices and gadgets",
            "id": 1,
            "name": "Electronics",
          },
          {
            "description": "Computer and computer accessories",
            "id": 2,
            "name": "Computers",
          },
        ],
        "description": "High-performance laptop",
        "id": 1,
        "name": "Laptop",
        "price": 999.99,
      },
      "error": null,
      "status": 200,
      "statusText": "OK",
      "success": true,
    }
  `)
  type Result = Exclude<typeof res.data, null>
  const ExpectedSchema = z.object({
    id: z.number(),
    name: z.string(),
    description: z.string().nullable(),
    price: z.number(),
    categories: z.array(
      z.object({
        description: z.string().nullable(),
        id: z.number(),
        name: z.string(),
      })
    ),
  })
  type Expected = z.infer<typeof ExpectedSchema>
  expectType<TypeEqual<Result, Expected>>(true)
  ExpectedSchema.parse(res.data)
})
