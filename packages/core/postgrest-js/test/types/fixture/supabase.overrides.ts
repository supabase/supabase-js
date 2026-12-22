// The overrides file of the `ovr` schema below: what a project declares and the mapper reads (type-only, never run).
export interface CaseConfig {
  theme: 'light' | 'dark'
  size?: number
  tags: string[]
}

export interface ServiceSettings {
  endpoint: string
  db_schema: string
  realtime_enabled?: boolean
}

export interface AccountSettings {
  theme: 'light' | 'dark'
  seats: number
}

export type Overrides = {
  columns: {
    // narrows a text column to a string union
    'ovr.cases.note': {
      read: { value: 'gift' | 'rush' }
      reason: 'the shop only ever writes these two words'
    }
    // widens a database enum: the application also stores a lane the enum does not list
    'ovr.cases.lane': {
      read: { value: 'open' | 'closed' | 'fly' }
      reason: 'fly lanes are written by the scheduler, outside the enum'
    }
    // gives a jsonb column a shape
    'ovr.cases.config': {
      read: { value: CaseConfig }
      reason: 'the dashboard is the only writer'
    }
    // a NOT NULL jsonb column with a shape: a required member is never absent
    'ovr.cases.settings': {
      read: { value: ServiceSettings }
      reason: 'the storage format of a service configuration'
    }
    // an insert requirement stricter than the table: it has a default, the API wants it stated
    'ovr.cases.quantity': {
      insert: { required: true }
      reason: 'a case without a quantity makes no sense'
    }
    // an update that must restate a field
    'ovr.cases.priority': {
      update: { required: true }
      reason: 'a change of priority is always explicit'
    }
    // a view column no constraint proves non-null
    'ovr.cases_view.label': {
      read: { nullable: false }
      reason: 'the view filters out the rows without a label'
    }
    // a view column that is an expression (`metadata ->> 'tier'`): no constraint proves it non-null, and the claim is the
    // only thing that says what it holds. Every select position that reads it takes the claim
    'vcl.subscriptions.tier': {
      read: { value: 'free' | 'pro'; nullable: false }
      reason: 'every plan names a tier'
    }
  }
  // the `fno` schema of fixture/function-overrides.d.ts
  functions: {
    // a scalar the body cannot be proven non-null
    'fno.account_plan(text)': {
      returns: { nullable: false }
      reason: 'every account has a plan'
    }
    // a JSON result with a shape, and an argument narrowed to the owners the application knows
    'fno.settings(text)': {
      returns: { value: AccountSettings }
      args: { fields: { owner: { value: 'ada' | 'bob' } } }
      reason: 'the settings document is written by the dashboard only'
    }
    // a column of RETURNS TABLE: a stored column the body passes through
    'fno.plan_of(text)': {
      returns: { fields: { plan: { value: 'free' | 'pro'; nullable: false } } }
      reason: 'the plan of an account is one of two'
    }
    // the columns of a set of composites
    'fno.addresses()': {
      returns: { fields: { street: { nullable: false }; city: { value: 'Lisbon' | 'Porto' } } }
      reason: 'every address has a street, the city is one of two'
    }
    // a search on a word and a plan takes both or neither
    'fno.find_accounts(text,text,text,integer)': {
      args: { variants: [['search', 'in_plan'], []] }
      reason: 'a plan is never searched without the word it is searched in'
    }
    // more optional arguments than the consumer lists the key sets of: the variants still bind
    'fno.many_options(integer,integer,integer,integer,integer,integer,integer,integer,integer,integer)': {
      args: { variants: [['o0', 'o1'], []] }
      reason: 'o0 and o1 are sent together'
    }
    // an anonymous record
    'fno.account_record()': {
      returns: { value: { id: number; label: string } }
      reason: 'the record the body builds'
    }
  }
}
