// Hand-written stand-in for what the mapper emits for the schema `fno` when the project declares function claims
// (`functions` of supabase.overrides.ts next to this file): a declared `value` is referred to by type, a
// `nullable: false` drops the null of a result or a column of one, `args.fields` narrows an argument, and
// `args.variants` prints the function once per variant: the keys it lists are required, the other keys some variant
// lists are `never`, and the arguments no variant lists are what the catalog says. Everything not declared is what the
// database proves.

type PgrstObject<R> = [R] extends [unknown]
  ? { [K in keyof R as K extends string ? `${K}` : K]: R[K] }
  : never
type Fn = import('./supabase.overrides.js').Overrides['functions']
type Settings = Fn['fno.settings(text)']['returns']['value']
type Owner = Fn['fno.settings(text)']['args']['fields']['owner']['value']
type Plan = Fn['fno.plan_of(text)']['returns']['fields']['plan']['value']
type City = Fn['fno.addresses()']['returns']['fields']['city']['value']
type Record_ = Fn['fno.account_record()']['returns']['value']

type AccountRow = PgrstObject<{
  id: number
  name: string
  plan: string | null
}>
type AccountSources = { id: 'id'; name: 'name'; plan: 'plan' }

declare global {
  interface SupabaseDatabase {
    fno: {
      Tables: {
        accounts: {
          Row: {
            id: number
            name: string
            plan: string | null
          }
          Insert: {
            id?: number
            name: string
            plan?: string | null
          }
          Update: {
            id?: number
            name?: string
            plan?: string | null
          }
          FactColumns: 'id' | 'name' | 'plan'
          Relationships: []
        }
      }
      Views: {}
      Functions: {
        // `returns: { nullable: false }`: the scalar has no null
        account_plan: { Args: { name_param: string }; Returns: string }
        // a declared shape for the document, and the owners the argument takes; the result keeps its null
        settings: { Args: { owner: Owner }; Returns: Settings | null }
        // a column of the table the function returns: the declared value, and no null
        plan_of: {
          Args: { name_param: string }
          Returns: { name: string | null; plan: Plan }[]
          SetofOptions: { from: '*'; to: ''; isOneToOne: false; isSetofReturn: true }
        }
        addresses: {
          Args: Record<string, never>
          Returns: { street: string; city: City | null }[]
          SetofOptions: { from: '*'; to: ''; isOneToOne: false; isSetofReturn: true }
        }
        // `args.variants`: `search` and `in_plan` go together or are both left out; the name and `max_rows` are free
        find_accounts:
          | {
              Args: { search_name: string; search: string; in_plan: string; max_rows?: number }
              Returns: { id: number; name: string; plan: string | null }[]
              SetofOptions: { from: '*'; to: 'accounts'; isOneToOne: false; isSetofReturn: true }
            }
          | {
              Args: { search_name: string; search?: never; in_plan?: never; max_rows?: number }
              Returns: { id: number; name: string; plan: string | null }[]
              SetofOptions: { from: '*'; to: 'accounts'; isOneToOne: false; isSetofReturn: true }
            }
        // the same signature without variants: any subset of the optional keys is a call
        find_accounts_plain: {
          Args: { search_name: string; search?: string; in_plan?: string; max_rows?: number }
          Returns: { id: number; name: string; plan: string | null }[]
          SetofOptions: { from: '*'; to: 'accounts'; isOneToOne: false; isSetofReturn: true }
        }
        // seven free optional keys: the consumer cannot list the key sets a call serializes to, and the variants hold anyway
        many_options:
          | {
              Args: {
                id: number
                o0: number
                o1: number
                o2?: number
                o3?: number
                o4?: number
                o5?: number
                o6?: number
                o7?: number
                o8?: number
              }
              Returns: number | null
            }
          | {
              Args: {
                id: number
                o0?: never
                o1?: never
                o2?: number
                o3?: number
                o4?: number
                o5?: number
                o6?: number
                o7?: number
                o8?: number
              }
              Returns: number | null
            }
        account_record: { Args: Record<string, never>; Returns: Record_ | null }
      }
      Enums: {}
    }
  }

  interface SupabaseSelects {
    'f|fno|account_plan|*': {
      calls: [
        {
          allowed: 'name_param'
          method: 'POST'
          form: 'single-scalar'
          row: string
          source: never
        },
      ]
    }
    'f|fno|settings|*': {
      calls: [
        {
          allowed: 'owner'
          method: 'POST'
          form: 'single-scalar'
          row: Settings | null
          source: never
        },
      ]
    }
    'f|fno|plan_of|*': {
      calls: [
        {
          allowed: 'name_param'
          method: 'POST'
          form: 'rows'
          row: PgrstObject<{ name: string; plan: Plan }>
          source: {
            row: PgrstObject<{ name: string; plan: Plan }>
            sources: { name: 'name'; plan: 'plan' }
          }
        },
      ]
    }
    'f|fno|plan_of|plan': {
      calls: [
        {
          allowed: 'name_param'
          method: 'POST'
          form: 'rows'
          row: PgrstObject<{ plan: Plan }>
          source: {
            row: PgrstObject<{ name: string; plan: Plan }>
            sources: { name: 'name'; plan: 'plan' }
          }
          sources: { plan: 'plan' }
        },
      ]
    }
    'f|fno|addresses|*': {
      calls: [
        {
          allowed: never
          method: 'POST'
          form: 'rows'
          row: PgrstObject<{ street: string; city: City | null }>
          source: {
            row: PgrstObject<{ street: string; city: City | null }>
            sources: { street: 'street'; city: 'city' }
          }
        },
      ]
    }
    // the planner answers for the signature: the variants are checked against the `Args` members
    'f|fno|find_accounts|*': {
      calls: [
        {
          allowed: 'search_name' | 'search' | 'in_plan' | 'max_rows'
          method: 'POST'
          form: 'rows'
          row: AccountRow
          source: { row: AccountRow; sources: AccountSources }
        },
      ]
    }
    'f|fno|find_accounts_plain|*': {
      calls: [
        {
          allowed: 'search_name' | 'search' | 'in_plan' | 'max_rows'
          method: 'POST'
          form: 'rows'
          row: AccountRow
          source: { row: AccountRow; sources: AccountSources }
        },
      ]
    }
    'f|fno|many_options|*': {
      calls: [
        {
          allowed: 'id' | 'o0' | 'o1' | 'o2' | 'o3' | 'o4' | 'o5' | 'o6' | 'o7' | 'o8'
          method: 'POST'
          form: 'single-scalar'
          row: number | null
          source: never
        },
      ]
    }
    'f|fno|account_record|*': {
      calls: [
        {
          allowed: never
          method: 'POST'
          form: 'single-scalar'
          row: Record_ | null
          source: never
        },
      ]
    }
  }
}

export {}
