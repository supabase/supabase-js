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

export type Overrides = {
  columns: {
    // narrows a text column to a string union
    'ovr.cases.note': {
      read: { value: 'gift' | 'rush' }
      reason: 'the shop only ever writes these two words'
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
  }
}
