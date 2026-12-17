import type { CustomUserDataType } from './column-types'

// The shape the tests give the `data` jsonb column of the users tables (a zod schema in column-types.ts), for reads only:
// the type has `unknown` record values, which the check file refuses in a payload that is stored.
export type Overrides = {
  columns: {
    'public.users.data': {
      read: { value: CustomUserDataType }
      reason: 'the tests store documents of CustomUserDataType in the column'
    }
    'personal.users.data': {
      read: { value: CustomUserDataType }
      reason: 'the tests store documents of CustomUserDataType in the column'
    }
  }
  functions: {
    'public.s24_strict_double(integer)': {
      returns: { nullable: false }
      reason: 'the tests never pass NULL, which a STRICT function answers with NULL'
    }
    'public.s33_strict_ip(inet)': {
      returns: { nullable: false }
      reason: 'the tests never pass NULL, which a STRICT function answers with NULL'
    }
    'public.s33_strict_json(jsonb)': {
      returns: { nullable: false }
      reason: 'the tests never pass NULL, which a STRICT function answers with NULL'
    }
    'public.s34_strict_null_default(integer)': {
      returns: { nullable: false }
      reason: 'the tests always pass n, which a STRICT function answers with NULL when it is left out'
    }
    'public.s34_strict_mixed(integer,integer,integer,public.s34_color)': {
      returns: { nullable: false }
      reason: 'the tests always pass b and d, which a STRICT function answers with NULL when they are left out'
    }
    'public.s34_strict_value_default(integer)': {
      returns: { nullable: false }
      reason: 'the tests never pass NULL, which a STRICT function answers with NULL'
    }
  }
}
