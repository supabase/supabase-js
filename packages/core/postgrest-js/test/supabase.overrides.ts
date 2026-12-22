import type { CustomUserDataType } from './column-types'

// The shape the tests give the `data` jsonb column of the users tables (a zod schema in column-types.ts), for reads only:
// the type has `unknown` record values, which the check file refuses in a payload that is stored.
export type Overrides = {
  embeds: [
    {
      origin: 'public.s55_orders'
      via: 's55_orders_account_id_fkey'
      target: 'public.s55_accounts'
      nullable: false
      requires: [{ via: 's55_accounts_region_id_fkey'; target: 'public.s55_regions' }]
      reason: 'every stored order has an account, and every account has a region'
    },
    {
      origin: 'public.s55_plain_orders'
      via: 's55_plain_orders_account_id_fkey'
      target: 'public.s55_accounts'
      nullable: false
      requires: [{ via: 's55_accounts_region_id_fkey'; target: 'public.s55_regions' }]
      reason: 'every stored order has an account, and every account has a region'
    },
  ]
  columns: {
    'public.users.data': {
      read: { value: CustomUserDataType }
      reason: 'the tests store documents of CustomUserDataType in the column'
    }
    'personal.users.data': {
      read: { value: CustomUserDataType }
      reason: 'the tests store documents of CustomUserDataType in the column'
    }
    'public.s47_named_active_users.status': {
      read: { nullable: false }
      reason: 'the view below keeps the online users, which have a status'
    }
    'public.s47_named_active_users_cascaded.status': {
      read: { nullable: false }
      reason: 'the view below keeps the online users, which have a status'
    }
    'public.s49_checked_online_users.status': {
      read: { nullable: false }
      reason: 'the option keeps the online users, which have a status'
    }
    'public.s49_cascaded_named_users.status': {
      read: { nullable: false }
      reason: 'the tests store a status for every user'
    }
    'public.s49_local_over_online_columns.status': {
      read: { nullable: false }
      reason: 'the view below keeps the online users, which have a status'
    }
    'public.s49_cascaded_over_online_columns.status': {
      read: { nullable: false }
      reason: 'the view below keeps the online users, which have a status'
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
    'public.s36_strict_body(integer)': {
      returns: { nullable: false }
      reason: 'the tests pass n where they name the overload, which a STRICT function answers with NULL when it is left out'
    }
    'public.s36_org_tag(public.s15_orgs,text)': {
      returns: { nullable: false }
      reason: 'the tests always pass prefix, which a STRICT function answers with NULL when it is left out'
    }
    'public.s36_org_value(public.s15_orgs,text)': {
      returns: { nullable: false }
      reason: 'the prefix defaults to a value, so the function never answers NULL'
    }
    'public.s36_org_plain(public.s15_orgs,text)': {
      returns: { nullable: false }
      reason: 'the body never answers NULL'
    }
    'public.s41_org_tag(public.s15_orgs,text)': {
      returns: { nullable: false }
      reason: 'the tests always pass the argument, which a STRICT function answers with NULL when it is left out'
    }
    'public.s41_org_value(public.s15_orgs,text)': {
      returns: { nullable: false }
      reason: 'the argument defaults to a value, so the function never answers NULL'
    }
  }
}
