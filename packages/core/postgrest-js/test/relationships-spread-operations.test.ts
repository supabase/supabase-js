import { PostgrestClient } from '../src/index'
import { expectType, TypeEqual } from './types'
import { z } from 'zod'

const REST_URL = 'http://localhost:54321/rest/v1'
const postgrest = new PostgrestClient(REST_URL)

test('select with aggregate count and spread', async () => {
  const res = await postgrest
    .from('users')
    .select('username, messages(channels(count(), ...channel_details(details)))')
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
              "count": 1,
              "details": "Details for public channel",
            },
          },
          {
            "channels": {
              "count": 1,
              "details": "Details for random channel",
            },
          },
          {
            "channels": {
              "count": 1,
              "details": null,
            },
          },
          {
            "channels": {
              "count": 1,
              "details": null,
            },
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
        channels: z.object({
          count: z.number(),
          details: z.string().nullable(),
        }),
      })
    ),
  })
  type Expected = z.infer<typeof ExpectedSchema>
  expectType<TypeEqual<Result, Expected>>(true)
  ExpectedSchema.parse(res.data)
})

test('spread resource with single column in select query', async () => {
  const res = await postgrest
    .from('users')
    .select('username, messages(channels(count(), ...channel_details(details)))')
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
              "count": 1,
              "details": "Details for public channel",
            },
          },
          {
            "channels": {
              "count": 1,
              "details": "Details for random channel",
            },
          },
          {
            "channels": {
              "count": 1,
              "details": null,
            },
          },
          {
            "channels": {
              "count": 1,
              "details": null,
            },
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
        channels: z.object({
          count: z.number(),
          details: z.string().nullable(),
        }),
      })
    ),
  })
  type Expected = z.infer<typeof ExpectedSchema>
  expectType<TypeEqual<Result, Expected>>(true)
  ExpectedSchema.parse(res.data)
})

test('spread resource with all columns in select query', async () => {
  const res = await postgrest
    .from('users')
    .select('username, messages(channels(count(), ...channel_details(*)))')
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
              "count": 1,
              "details": "Details for public channel",
              "id": 1,
            },
          },
          {
            "channels": {
              "count": 1,
              "details": "Details for random channel",
              "id": 2,
            },
          },
          {
            "channels": {
              "count": 1,
              "details": null,
              "id": null,
            },
          },
          {
            "channels": {
              "count": 1,
              "details": null,
              "id": null,
            },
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
        channels: z.object({
          count: z.number(),
          details: z.string().nullable(),
          id: z.number().nullable(),
        }),
      })
    ),
  })
  type Expected = z.infer<typeof ExpectedSchema>
  expectType<TypeEqual<Result, Expected>>(true)
  ExpectedSchema.parse(res.data)
})

test('select with aggregate sum and spread', async () => {
  const res = await postgrest
    .from('users')
    .select('username, messages(channels(id.sum(), ...channel_details(details)))')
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
              "details": "Details for public channel",
              "sum": 1,
            },
          },
          {
            "channels": {
              "details": "Details for random channel",
              "sum": 2,
            },
          },
          {
            "channels": {
              "details": null,
              "sum": 3,
            },
          },
          {
            "channels": {
              "details": null,
              "sum": 3,
            },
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
        channels: z.object({
          sum: z.number().nullable(),
          details: z.string().nullable(),
        }),
      })
    ),
  })
  type Expected = z.infer<typeof ExpectedSchema>
  expectType<TypeEqual<Result, Expected>>(true)
  ExpectedSchema.parse(res.data)
})

test('select with aggregate sum and spread on nested relation', async () => {
  const res = await postgrest
    .from('users')
    .select(
      'username, messages(channels(id.sum(), ...channel_details(details_sum:id.sum(), details)))'
    )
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
              "details": "Details for public channel",
              "details_sum": 1,
              "sum": 1,
            },
          },
          {
            "channels": {
              "details": "Details for random channel",
              "details_sum": 2,
              "sum": 2,
            },
          },
          {
            "channels": {
              "details": null,
              "details_sum": null,
              "sum": 3,
            },
          },
          {
            "channels": {
              "details": null,
              "details_sum": null,
              "sum": 3,
            },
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
        channels: z.object({
          sum: z.number().nullable(),
          details_sum: z.number().nullable(),
          details: z.string().nullable(),
        }),
      })
    ),
  })
  type Expected = z.infer<typeof ExpectedSchema>
  expectType<TypeEqual<Result, Expected>>(true)
  ExpectedSchema.parse(res.data)
})

test('select with spread on nested relation', async () => {
  const res = await postgrest
    .from('messages')
    .select('id, channels(id, ...channel_details(details_id:id, details))')
    .order('id')
    .limit(1)
    .single()
  expect(res).toMatchInlineSnapshot(`
    {
      "count": null,
      "data": {
        "channels": {
          "details": "Details for public channel",
          "details_id": 1,
          "id": 1,
        },
        "id": 1,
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
    channels: z.object({
      id: z.number(),
      details_id: z.number().nullable(),
      details: z.string().nullable(),
    }),
  })
  type Expected = z.infer<typeof ExpectedSchema>
  expectType<TypeEqual<Result, Expected>>(true)
  ExpectedSchema.parse(res.data)
})

test('select spread on many relation', async () => {
  const res = await postgrest
    .from('channels')
    .select('channel_id:id, ...messages(id, message)')
    .order('id', { referencedTable: 'messages' })
    .order('id')
    .limit(1)
    .single()
  expect(res).toMatchInlineSnapshot(`
    {
      "count": null,
      "data": {
        "channel_id": 1,
        "id": [
          1,
        ],
        "message": [
          "Hello World 👋",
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
    channel_id: z.number(),
    id: z.array(z.number()),
    message: z.array(z.string().nullable()),
  })
  type Expected = z.infer<typeof ExpectedSchema>
  expectType<TypeEqual<Result, Expected>>(true)
  ExpectedSchema.parse(res.data)
})

test('filter on a to-one embed beneath a spread to-many nulls the element, not the array', async () => {
  const res = await postgrest
    .from('users')
    .select('username, ...messages(channels(id))')
    .eq('messages.channels.id', -1)
    .order('username', { ascending: false })
    .limit(1)
    .single()
  expect(res.data).toEqual({ username: 'supabot', channels: [null, null, null, null] })
  type Result = Exclude<typeof res.data, null>
  const ExpectedSchema = z.object({
    username: z.string(),
    channels: z.array(z.object({ id: z.number() }).nullable()),
  })
  type Expected = z.infer<typeof ExpectedSchema>
  expectType<TypeEqual<Result, Expected>>(true)
  ExpectedSchema.parse(res.data)
})

test('filter on a to-one embed nested below an embed in a spread to-many nulls the innermost embed', async () => {
  const res = await postgrest
    .from('users')
    .select('username, ...messages(channels(channel_details(channels(id))))')
    .eq('messages.channels.channel_details.channels.id', -1)
    .order('username', { ascending: false })
    .limit(1)
    .single()
  type Result = Exclude<typeof res.data, null>
  const ExpectedSchema = z.object({
    username: z.string(),
    channels: z.array(
      z.object({
        channel_details: z.object({ channels: z.object({ id: z.number() }).nullable() }).nullable(),
      })
    ),
  })
  type Expected = z.infer<typeof ExpectedSchema>
  expectType<TypeEqual<Result, Expected>>(true)
  ExpectedSchema.parse(res.data)
  expect(res.data?.channels.map((c) => c.channel_details?.channels ?? null)).toEqual([
    null,
    null,
    null,
    null,
  ])
})
