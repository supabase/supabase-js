import { PostgrestClient } from '../src/index'
import { CustomUserDataTypeSchema, Database } from './types.override'
import { expectType, TypeEqual } from './types'
import { z } from 'zod'
import { Json } from '../src/select-query-parser/types'
import type { SelectQueryError } from '../src/select-query-parser/utils'
import { RequiredDeep } from 'type-fest'

const REST_URL = 'http://localhost:54321/rest/v1'
const postgrest = new PostgrestClient<Database>(REST_URL)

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
            "id": 4,
            "message": "Some message on channel without details",
          },
          {
            "id": 3,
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
  let result: Exclude<typeof res.data, null>
  const ExpectedSchema = z.object({
    username: z.string(),
    messages: z.array(
      z.object({
        id: z.number(),
        message: z.string().nullable(),
      })
    ),
  })
  let expected: z.infer<typeof ExpectedSchema>
  expectType<TypeEqual<typeof result, typeof expected>>(true)
  ExpectedSchema.parse(res.data)
})

test('nested query with multiple levels and selective fields', async () => {
  const res = await postgrest
    .from('users')
    .select('username, messages(id, message, channels(id, slug))')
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
            "id": 4,
            "message": "Some message on channel without details",
          },
          {
            "channels": {
              "id": 3,
              "slug": "other",
            },
            "id": 3,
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
  let result: Exclude<typeof res.data, null>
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
  let expected: z.infer<typeof ExpectedSchema>
  expectType<TypeEqual<typeof result, typeof expected>>(true)
  ExpectedSchema.parse(res.data)
})

test('query with multiple one-to-many relationships', async () => {
  const res = await postgrest
    .from('users')
    .select('username, messages(id), user_profiles(id)')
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
            "id": 4,
          },
          {
            "id": 3,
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
  let result: Exclude<typeof res.data, null>
  const ExpectedSchema = z.object({
    username: z.string(),
    messages: z.array(z.object({ id: z.number() })),
    user_profiles: z.array(z.object({ id: z.number() })),
  })
  let expected: z.infer<typeof ExpectedSchema>
  expectType<TypeEqual<typeof result, typeof expected>>(true)
  ExpectedSchema.parse(res.data)
})

test('many-to-one relationship', async () => {
  const res = await postgrest.from('messages').select('user:users(*)').limit(1).single()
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
  let result: Exclude<typeof res.data, null>
  const ExpectedSchema = z.object({
    user: UsersRowSchema,
  })
  let expected: RequiredDeep<z.infer<typeof ExpectedSchema>>
  expectType<TypeEqual<typeof result, typeof expected>>(true)
  ExpectedSchema.parse(res.data)
})

test('one-to-many relationship', async () => {
  const res = await postgrest.from('users').select('messages(*)').limit(1).single()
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
            "id": 4,
            "message": "Some message on channel without details",
            "username": "supabot",
          },
          {
            "channel_id": 3,
            "data": null,
            "id": 3,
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
  let result: Exclude<typeof res.data, null>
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
  // TODO: older versions of zod require this trick for non optional unknown data type
  // newer version of zod don't have this issue but require an upgrade of typescript minimal version
  let expected: RequiredDeep<z.infer<typeof ExpectedSchema>>
  expectType<TypeEqual<typeof result, typeof expected>>(true)
  ExpectedSchema.parse(res.data)
})

test('one-to-many relationship with selective columns', async () => {
  const res = await postgrest.from('users').select('messages(data)').limit(1).single()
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
  let result: Exclude<typeof res.data, null>
  const ExpectedSchema = z.object({
    messages: z.array(z.object({ data: z.unknown().nullable() })),
  })
  // TODO: older versions of zod require this trick for non optional unknown data type
  // newer version of zod don't have this issue but require an upgrade of typescript minimal version
  let expected: RequiredDeep<z.infer<typeof ExpectedSchema>>
  expectType<TypeEqual<typeof result, typeof expected>>(true)
  ExpectedSchema.parse(res.data)
})

test('one-to-one relationship', async () => {
  const res = await postgrest.from('channels').select('channel_details(*)').limit(1).single()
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
  let result: Exclude<typeof res.data, null>
  const ExpectedSchema = z.object({
    channel_details: ChannelDetailsRowSchema.nullable(),
  })
  let expected: z.infer<typeof ExpectedSchema>
  expectType<TypeEqual<typeof result, typeof expected>>(true)
  ExpectedSchema.parse(res.data)
})

test('select with type casting query', async () => {
  const res = await postgrest.from('best_friends').select('id::text').limit(1).single()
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
  let result: Exclude<typeof res.data, null>
  const ExpectedSchema = z.object({ id: z.string() })
  let expected: z.infer<typeof ExpectedSchema>
  expectType<TypeEqual<typeof result, typeof expected>>(true)
  ExpectedSchema.parse(res.data)
})

test('multiple times the same column in selection', async () => {
  const res = await postgrest.from('channels').select('id, id, id').limit(1).single()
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
  let result: Exclude<typeof res.data, null>
  const ExpectedSchema = z.object({ id: z.number() })
  let expected: z.infer<typeof ExpectedSchema>
  expectType<TypeEqual<typeof result, typeof expected>>(true)
  ExpectedSchema.parse(res.data)
})

test('embed resource with no fields', async () => {
  const res = await postgrest.from('messages').select('message, users()').limit(1).single()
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
  let result: Exclude<typeof res.data, null>
  const ExpectedSchema = z.object({ message: z.string().nullable() })
  let expected: z.infer<typeof ExpectedSchema>
  expectType<TypeEqual<typeof result, typeof expected>>(true)
  ExpectedSchema.parse(res.data)
})

test('select JSON object accessor on non-object fields (->)', async () => {
  const res = await postgrest
    .from('users')
    .select('data->foo->bar, data->foo->>baz')
    .limit(1)
    .filter('username', 'eq', 'jsonuser')
    .single()
  expect(res).toMatchInlineSnapshot(`
    {
      "count": null,
      "data": {
        "bar": null,
        "baz": null,
      },
      "error": null,
      "status": 200,
      "statusText": "OK",
      "success": true,
    }
  `)
  let result: Exclude<typeof res.data, null>
  // Paths into a non-object value are invalid for the declared type, so they keep the generic fallback
  let expected: { bar: Json; baz: string }
  expectType<TypeEqual<typeof result, typeof expected>>(true)
  z.object({ baz: z.null(), bar: z.null() }).parse(res.data)
})

test('select JSON string accessor on non-object fields (->>)', async () => {
  const res = await postgrest
    .from('users')
    .select('data->>foo, foo_json:data->foo')
    .limit(1)
    .filter('username', 'eq', 'jsonuser')
    .single()
  expect(res).toMatchInlineSnapshot(`
    {
      "count": null,
      "data": {
        "foo": "string value",
        "foo_json": "string value",
      },
      "error": null,
      "status": 200,
      "statusText": "OK",
      "success": true,
    }
  `)
  let result: Exclude<typeof res.data, null>
  const ExpectedSchema = z.object({
    foo: z.string().nullable(),
    foo_json: z.string().nullable(),
  })
  let expected: z.infer<typeof ExpectedSchema>
  expectType<TypeEqual<typeof result, typeof expected>>(true)
  ExpectedSchema.parse(res.data)
})

test('select JSON object accessor on object fields (->)', async () => {
  const res = await postgrest
    .from('users')
    .select('data->bar, bar_nested:data->fooRecord->bar, data->fooRecord')
    .limit(1)
    .filter('username', 'eq', 'jsonuserobj')
    .single()
  expect(res).toMatchInlineSnapshot(`
    {
      "count": null,
      "data": {
        "bar": {
          "baz": 42,
        },
        "bar_nested": {
          "nested": "deep",
        },
        "fooRecord": {
          "bar": {
            "nested": "deep",
          },
          "baz": "test",
        },
      },
      "error": null,
      "status": 200,
      "statusText": "OK",
      "success": true,
    }
  `)
  let result: Exclude<typeof res.data, null>
  const ExpectedSchema = z.object({
    bar: z
      .object({
        baz: z.number(),
      })
      .nullable(),
    bar_nested: z.record(z.string(), z.unknown()).nullable(),
    fooRecord: z
      .object({
        bar: z.record(z.string(), z.unknown()),
        baz: z.string(),
      })
      .nullable(),
  })
  let expected: z.infer<typeof ExpectedSchema>
  expectType<TypeEqual<typeof result, typeof expected>>(true)
  ExpectedSchema.parse(res.data)
})

test('select JSON string accessor on object fields (->>)', async () => {
  const res = await postgrest
    .from('users')
    .select('data->bar->>baz, data->>en, baz_nested:data->fooRecord->>baz')
    .limit(1)
    .filter('username', 'eq', 'jsonuserobj')
    .single()
  expect(res).toMatchInlineSnapshot(`
    {
      "count": null,
      "data": {
        "baz": "42",
        "baz_nested": "test",
        "en": "TWO",
      },
      "error": null,
      "status": 200,
      "statusText": "OK",
      "success": true,
    }
  `)
  let result: Exclude<typeof res.data, null>
  const ExpectedSchema = z.object({
    baz: z.string().nullable(),
    en: z.enum(['ONE', 'TWO', 'THREE']).nullable(),
    baz_nested: z.string().nullable(),
  })
  let expected: z.infer<typeof ExpectedSchema>
  expectType<TypeEqual<typeof result, typeof expected>>(true)
  ExpectedSchema.parse(res.data)
})

test('select JSON accessor with null fields', async () => {
  const res = await postgrest
    .from('users')
    .select('data->bar->baz, data->en, data->bar')
    .limit(1)
    .filter('username', 'eq', 'jsonusernull')
    .single()
  expect(res).toMatchInlineSnapshot(`
    {
      "count": null,
      "data": {
        "bar": null,
        "baz": null,
        "en": "ONE",
      },
      "error": null,
      "status": 200,
      "statusText": "OK",
      "success": true,
    }
  `)
  let result: Exclude<typeof res.data, null>
  const ExpectedSchema = z.object({
    baz: z.number().nullable(),
    en: z.enum(['ONE', 'TWO', 'THREE']).nullable(),
    bar: z
      .object({
        baz: z.number(),
      })
      .nullable(),
  })
  let expected: z.infer<typeof ExpectedSchema>
  expectType<TypeEqual<typeof result, typeof expected>>(true)
  ExpectedSchema.parse(res.data)
})

test('select JSON accessor with null nested object fields', async () => {
  const res = await postgrest
    .from('users')
    .select('data->fooRecord->bar, data->fooRecord->bar->nested, data->fooRecord->>baz')
    .limit(1)
    .filter('username', 'eq', 'jsonusernull')
    .single()
  expect(res).toMatchInlineSnapshot(`
    {
      "count": null,
      "data": {
        "bar": null,
        "baz": "string value",
        "nested": null,
      },
      "error": null,
      "status": 200,
      "statusText": "OK",
      "success": true,
    }
  `)
  let result: Exclude<typeof res.data, null>
  const ExpectedSchema = z.object({
    bar: z.record(z.string(), z.unknown()).nullable(),
    nested: z.unknown(),
    baz: z.string().nullable(),
  })
  // unknown get infered to `nested?: unknown` by zod, so we need to make it required
  let expected: Required<z.infer<typeof ExpectedSchema>>
  expectType<TypeEqual<typeof result, typeof expected>>(true)
  ExpectedSchema.parse(res.data)
})

test('select JSON accessor with missing properties', async () => {
  const res = await postgrest
    .from('users')
    .select('data->bar->baz, data->missing->field, data->>missing, data->bar')
    .limit(1)
    .filter('username', 'eq', 'jsonusermissing')
    .single()
  expect(res).toMatchInlineSnapshot(`
    {
      "count": null,
      "data": {
        "bar": null,
        "baz": null,
        "field": null,
        "missing": null,
      },
      "error": null,
      "status": 200,
      "statusText": "OK",
      "success": true,
    }
  `)
  let result: Exclude<typeof res.data, null>
  const ExpectedSchema = z.object({
    baz: z.number().nullable(),
    field: z.null(),
    missing: z.null(),
    bar: z
      .object({
        baz: z.number(),
      })
      .nullable(),
  })
  // Keys absent from the declared type keep the generic fallback
  let expected: {
    baz: number | null
    field: Json
    missing: string
    bar: { baz: number } | null
  }
  expectType<TypeEqual<typeof result, typeof expected>>(true)
  ExpectedSchema.parse(res.data)
})

test('select JSON accessor with null data field', async () => {
  const res = await postgrest
    .from('users')
    .select('data->bar->baz, data->en, data->bar')
    .limit(1)
    .is('data', null)
    .single()
  expect(res).toMatchInlineSnapshot(`
    {
      "count": null,
      "data": {
        "bar": null,
        "baz": null,
        "en": null,
      },
      "error": null,
      "status": 200,
      "statusText": "OK",
      "success": true,
    }
  `)
  let result: Exclude<typeof res.data, null>
  const ExpectedSchema = z.object({
    baz: z.number().nullable(),
    en: z.enum(['ONE', 'TWO', 'THREE']).nullable(),
    bar: z
      .object({
        baz: z.number(),
      })
      .nullable(),
  })
  let expected: z.infer<typeof ExpectedSchema>
  expectType<TypeEqual<typeof result, typeof expected>>(true)
  ExpectedSchema.parse(res.data)
})

test('select JSON accessor on required (non-nullable) field - direct accessor', async () => {
  const res = await postgrest
    .from('users_with_required_json')
    .select('required_data->id, required_data->name, required_data->nested')
    .limit(1)
    .filter('username', 'eq', 'testuser1')
    .single()
  expect(res).toMatchInlineSnapshot(`
    {
      "count": null,
      "data": {
        "id": 1,
        "name": "testuser1",
        "nested": {
          "count": 10,
          "value": "test",
        },
      },
      "error": null,
      "status": 200,
      "statusText": "OK",
      "success": true,
    }
  `)
  let result: Exclude<typeof res.data, null>
  const ExpectedSchema = z.object({
    id: z.number(),
    name: z.string(),
    nested: z.object({
      value: z.string(),
      count: z.number(),
    }),
  })
  let expected: z.infer<typeof ExpectedSchema>
  expectType<TypeEqual<typeof result, typeof expected>>(true)
  ExpectedSchema.parse(res.data)
})

test('select JSON accessor on required (non-nullable) field - string accessor', async () => {
  const res = await postgrest
    .from('users_with_required_json')
    .select('required_data->>id, required_data->>name, required_data->>status')
    .limit(1)
    .filter('username', 'eq', 'testuser1')
    .single()
  expect(res).toMatchInlineSnapshot(`
    {
      "count": null,
      "data": {
        "id": "1",
        "name": "testuser1",
        "status": "ACTIVE",
      },
      "error": null,
      "status": 200,
      "statusText": "OK",
      "success": true,
    }
  `)
  let result: Exclude<typeof res.data, null>
  const ExpectedSchema = z.object({
    id: z.string(),
    name: z.string(),
    status: z.enum(['ACTIVE', 'INACTIVE']),
  })
  let expected: z.infer<typeof ExpectedSchema>
  expectType<TypeEqual<typeof result, typeof expected>>(true)
  ExpectedSchema.parse(res.data)
})

test('select JSON accessor on required (non-nullable) field - nested paths', async () => {
  const res = await postgrest
    .from('users_with_required_json')
    .select('required_data->nested->value, required_data->nested->>count, required_data->nested')
    .limit(1)
    .filter('username', 'eq', 'testuser1')
    .single()
  expect(res).toMatchInlineSnapshot(`
    {
      "count": null,
      "data": {
        "count": "10",
        "nested": {
          "count": 10,
          "value": "test",
        },
        "value": "test",
      },
      "error": null,
      "status": 200,
      "statusText": "OK",
      "success": true,
    }
  `)
  let result: Exclude<typeof res.data, null>
  const ExpectedSchema = z.object({
    value: z.string(),
    count: z.string(),
    nested: z.object({
      value: z.string(),
      count: z.number(),
    }),
  })
  let expected: z.infer<typeof ExpectedSchema>
  expectType<TypeEqual<typeof result, typeof expected>>(true)
  ExpectedSchema.parse(res.data)
})

test('select JSON accessor - compare nullable vs required fields', async () => {
  const resNullable = await postgrest
    .from('users')
    .select('data->en')
    .limit(1)
    .filter('username', 'eq', 'jsonuser')
    .single()
  const resRequired = await postgrest
    .from('users_with_required_json')
    .select('required_data->>status')
    .limit(1)
    .filter('username', 'eq', 'testuser1')
    .single()
  expect(resNullable).toMatchInlineSnapshot(`
    {
      "count": null,
      "data": {
        "en": null,
      },
      "error": null,
      "status": 200,
      "statusText": "OK",
      "success": true,
    }
  `)
  expect(resRequired).toMatchInlineSnapshot(`
    {
      "count": null,
      "data": {
        "status": "ACTIVE",
      },
      "error": null,
      "status": 200,
      "statusText": "OK",
      "success": true,
    }
  `)
  let resultNullable: Exclude<typeof resNullable.data, null>
  let resultRequired: Exclude<typeof resRequired.data, null>
  const ExpectedSchemaNullable = z.object({
    en: z.enum(['ONE', 'TWO', 'THREE']).nullable(),
  })
  const ExpectedSchemaRequired = z.object({
    status: z.enum(['ACTIVE', 'INACTIVE']),
  })
  let expectedNullable: z.infer<typeof ExpectedSchemaNullable>
  let expectedRequired: z.infer<typeof ExpectedSchemaRequired>
  expectType<TypeEqual<typeof resultNullable, typeof expectedNullable>>(true)
  expectType<TypeEqual<typeof resultRequired, typeof expectedRequired>>(true)
  ExpectedSchemaNullable.parse(resNullable.data)
  ExpectedSchemaRequired.parse(resRequired.data)
})

test('self reference relation', async () => {
  const res = await postgrest.from('collections').select('*, collections(*)').limit(1).single()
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
  let result: Exclude<typeof res.data, null>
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
  let expected: z.infer<typeof ExpectedSchema>
  expectType<TypeEqual<typeof result, typeof expected>>(true)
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
  let result: Exclude<typeof res.data, null>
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
  let expected: z.infer<typeof ExpectedSchema>
  // TODO: fix this type, property merging override give invalid intersection types
  // See: result.ts#ProcessNodes comment for more details
  let crippledExpected: {
    description: (typeof expected)['description']
    id: (typeof expected)['id']
    parent_id: (number & (typeof expected)['parent_id']) | null
  }
  expectType<TypeEqual<typeof result, typeof crippledExpected>>(true)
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

  const ambiguousRes = await postgrest.from('lab').select('children:lab(*)')
  expect(ambiguousRes.error?.code).toBe('PGRST201')
  type AmbiguousResult = Exclude<typeof ambiguousRes.data, null>
  type ExpectedAmbiguousResult = {
    children: SelectQueryError<"Could not embed because more than one relationship was found for 'lab' and 'lab' you need to hint the column with lab!<columnName> ?">
  }[]
  expectType<TypeEqual<AmbiguousResult, ExpectedAmbiguousResult>>(true)
})

test('self reference relation via hint matching column name', async () => {
  const res = await postgrest
    .from('collections')
    .select('*, collections!parent_id(*)')
    .eq('id', 1)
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
  let result: Exclude<typeof res.data, null>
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
  let expected: z.infer<typeof ExpectedSchema>
  expectType<TypeEqual<typeof result, typeof expected>>(true)
  ExpectedSchema.parse(res.data)
})

// Documents a known PostgREST limitation: a self-referencing embed cannot be
// disambiguated by its foreign key constraint name, so this
// query fails at runtime with PGRST200. Use the column name hint instead (see the
// test above). The inferred type is still (correctly) an array. See
// https://github.com/supabase/supabase-js/issues/2517
test('self reference relation via hint matching fk constraint name fails at runtime', async () => {
  const res = await postgrest
    .from('collections')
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
  let result: Exclude<typeof res.data, null>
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
  let expected: z.infer<typeof ExpectedSchema>
  expectType<TypeEqual<typeof result, typeof expected>>(true)
})

test('many-to-many with join table', async () => {
  const res = await postgrest.from('products').select('*, categories(*)').eq('id', 1).single()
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
  let result: Exclude<typeof res.data, null>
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
  let expected: z.infer<typeof ExpectedSchema>
  expectType<TypeEqual<typeof result, typeof expected>>(true)
  ExpectedSchema.parse(res.data)
})
