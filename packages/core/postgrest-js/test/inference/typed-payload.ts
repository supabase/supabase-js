import { MergeDeep } from 'type-fest'
import { PostgrestClient } from '../../src/index'
import { Database } from '../types.generated'
import { REST_URL } from './client'

export type Payload = {
  a: string
  b: number | null
  c?: { street: string; n: number }
  d: 'x' | 'y'
  e: boolean
  f: string[]
}

// inference_cases with its jsonb columns typed, as users do with MergeDeep overrides.
export type TypedDatabase = MergeDeep<
  Database,
  {
    public: {
      Tables: {
        inference_cases: {
          Row: { required_payload: Payload; optional_payload: Payload | null }
        }
      }
    }
  }
>

export const typed = new PostgrestClient<TypedDatabase>(REST_URL)

// `c` is the optional key and is absent.
export const payloadWithoutC: Payload = { a: 'x', b: 1, d: 'x', e: true, f: ['s'] }
