import { expect } from 'tstyche'
import { PostgrestClient, PostgrestError, isPostgrestError } from '../src/index'
import type { PostgrestErrorLike } from '../src/index'
import { Database } from './types.override'

const postgrest = new PostgrestClient<Database>('http://localhost:54321/rest/v1')

// A value of unknown type narrows to the structural type, without class-only members
{
  const value: unknown = JSON.parse('{}')
  if (isPostgrestError(value)) {
    expect(value).type.toBe<PostgrestErrorLike>()
    expect(value.hint).type.toBe<string | null>()
    expect(value.details).type.toBe<string | null>()
    expect(value).type.not.toHaveProperty('toJSON')
  }
}

// A value already typed as the class keeps the class type
{
  const { error } = await postgrest.from('users').select()
  if (isPostgrestError(error)) {
    expect(error).type.toBe<PostgrestError>()
    expect(error.toJSON).type.not.toBe<never>()
  }
}

// An instance is assignable to the structural type
{
  const error = new PostgrestError({ message: 'm', details: '', hint: '', code: 'PGRST116' })
  expect(error).type.toBeAssignableTo<PostgrestErrorLike>()
}
