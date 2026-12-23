import { PostgrestClient, PostgrestQueryBuilder } from '../src/index'

// The type tests run without lib "dom" (see tsconfig.tstyche.json), like a
// Node-only project. The headers option must still be checked there instead of
// falling back to `any`.
const REST_URL = 'http://localhost:3000'

new PostgrestClient(REST_URL, { headers: { apikey: 'key' } })
new PostgrestClient(REST_URL, { headers: [['apikey', 'key']] })
new PostgrestClient(REST_URL, { headers: new Headers({ apikey: 'key' }) })
new PostgrestQueryBuilder(new URL(`${REST_URL}/users`), { headers: { apikey: 'key' } })

// @ts-expect-error Type 'number' is not assignable
new PostgrestClient(REST_URL, { headers: 42 })

// @ts-expect-error Type 'number' is not assignable
new PostgrestQueryBuilder(new URL(`${REST_URL}/users`), { headers: 42 })
