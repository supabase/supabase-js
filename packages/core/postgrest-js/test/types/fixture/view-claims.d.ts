// Hand-written stand-in for what the mapper emits for the schema `vcl` when the project declares a claim on a view
// column (`vcl.subscriptions.tier` of fixture/supabase.overrides.ts): the view column is an expression the catalog
// types as nullable text, and the claim says what it holds. Every select position that reads the column prints the
// claim: a top level read, a column nested under embeds, the rows of a computed relationship and of an rpc that read the
// view, and the operand of a filter on the nested path. What the query itself adds stays: the null of a left spread
// whose parent has no match, and the null a body adds by left-joining the view. A column nobody declared is what the
// database proves.
import type { SupabaseColumnType } from '../../../src/index'

type PgrstObject<R> = [R] extends [unknown]
  ? { [K in keyof R as K extends string ? `${K}` : K]: R[K] }
  : never
type Tier =
  import('./supabase.overrides.js').Overrides['columns']['vcl.subscriptions.tier']['read']['value']

type Note = SupabaseColumnType<'vcl.plans.note', string> | null
type Subscription = PgrstObject<{ tier: Tier; note: Note }>

declare global {
  interface SupabaseDatabase {
    vcl: {
      Tables: {
        accounts: {
          Row: { id: SupabaseColumnType<'vcl.accounts.id', number> }
          Insert: { id?: SupabaseColumnType<'vcl.accounts.id', number> }
          Update: { id?: SupabaseColumnType<'vcl.accounts.id', number> }
          FactColumns: 'id'
          Relationships: []
        }
        orgs: {
          Row: { id: SupabaseColumnType<'vcl.orgs.id', number> }
          Insert: { id?: SupabaseColumnType<'vcl.orgs.id', number> }
          Update: { id?: SupabaseColumnType<'vcl.orgs.id', number> }
          FactColumns: 'id'
          Relationships: []
        }
        invoices: {
          Row: { id: SupabaseColumnType<'vcl.invoices.id', number> }
          Insert: { id?: SupabaseColumnType<'vcl.invoices.id', number> }
          Update: { id?: SupabaseColumnType<'vcl.invoices.id', number> }
          FactColumns: 'id'
          Relationships: []
        }
      }
      Views: {
        subscriptions: {
          Row: {
            id: SupabaseColumnType<'vcl.plans.id', number>
            tier: Tier
            note: Note
          }
          FactColumns: 'id' | 'tier' | 'note'
          Relationships: []
        }
      }
      Functions: {
        // a computed relationship of orgs, and an rpc: both return rows of the view their body reads through
        org_subscriptions: {
          Args: { org: { id: number | null } }
          Returns: { id: number | null; tier: string | null; note: string | null }[]
          SetofOptions: { from: '*'; to: 'subscriptions'; isOneToOne: false; isSetofReturn: true }
        }
        all_subscriptions: {
          Args: Record<string, never>
          Returns: { id: number | null; tier: string | null; note: string | null }[]
          SetofOptions: { from: '*'; to: 'subscriptions'; isOneToOne: false; isSetofReturn: true }
        }
      }
      Enums: {}
    }
  }

  interface SupabaseSelects {
    // a column nested two embeds deep
    'r|vcl|accounts|id, orgs(id, subscriptions(tier, note))': {
      row: PgrstObject<{
        id: SupabaseColumnType<'vcl.accounts.id', number>
        orgs: PgrstObject<{
          id: SupabaseColumnType<'vcl.orgs.id', number>
          subscriptions: Subscription[]
        }>[]
      }>
      base: 'inherit'
      sources: { id: 'id' }
      embeds: {
        orgs: {
          path: ['orgs']
          rels: ['orgs']
          outputs: [['orgs']]
          join: 'left'
          cardinality: 'many'
        }
        'orgs.subscriptions': {
          path: ['orgs', 'subscriptions']
          rels: ['orgs', 'subscriptions']
          outputs: [['orgs', 'subscriptions']]
          join: 'left'
          cardinality: 'many'
        }
      }
    }
    // the rows of a computed relationship that reads the view
    'r|vcl|orgs|id, org_subscriptions(tier, note)': {
      row: PgrstObject<{
        id: SupabaseColumnType<'vcl.orgs.id', number>
        org_subscriptions: Subscription[]
      }>
      base: 'inherit'
      sources: { id: 'id' }
      embeds: {
        org_subscriptions: {
          path: ['org_subscriptions']
          rels: ['org_subscriptions']
          outputs: [['org_subscriptions']]
          join: 'left'
          cardinality: 'many'
        }
      }
    }
    // a left spread: the invoice may have no subscription, and that null is the query's, not the view's
    'r|vcl|invoices|id, ...subscriptions(tier, note)': {
      row: PgrstObject<{
        id: SupabaseColumnType<'vcl.invoices.id', number>
        tier: Tier | null
        note: Note
      }>
      base: 'inherit'
      sources: { id: 'id' }
      embeds: {
        subscriptions: {
          path: ['subscriptions']
          rels: ['subscriptions']
          outputs: [['tier'], ['note']]
          join: 'left'
          cardinality: 'one'
        }
      }
    }
    // an inner spread keeps only the invoices that have one
    'r|vcl|invoices|id, ...subscriptions!inner(tier, note)': {
      row: PgrstObject<{
        id: SupabaseColumnType<'vcl.invoices.id', number>
        tier: Tier
        note: Note
      }>
      base: 'inherit'
      sources: { id: 'id' }
      embeds: {
        subscriptions: {
          path: ['subscriptions']
          rels: ['subscriptions']
          outputs: [['tier'], ['note']]
          join: 'inner'
          cardinality: 'one'
        }
      }
    }
    'f|vcl|all_subscriptions|*': {
      calls: [
        {
          allowed: never
          method: 'POST'
          form: 'rows'
          row: PgrstObject<{
            id: SupabaseColumnType<'vcl.plans.id', number>
            tier: Tier
            note: Note
          }>
          source: {
            row: PgrstObject<{
              id: SupabaseColumnType<'vcl.plans.id', number>
              tier: Tier
              note: Note
            }>
            sources: { id: 'id'; tier: 'tier'; note: 'note' }
          }
        },
      ]
    }
    'f|vcl|all_subscriptions|id, tier, note': {
      calls: [
        {
          allowed: never
          method: 'POST'
          form: 'rows'
          row: PgrstObject<{
            id: SupabaseColumnType<'vcl.plans.id', number>
            tier: Tier
            note: Note
          }>
          source: {
            row: PgrstObject<{
              id: SupabaseColumnType<'vcl.plans.id', number>
              tier: Tier
              note: Note
            }>
            sources: { id: 'id'; tier: 'tier'; note: 'note' }
          }
          sources: { id: 'id'; tier: 'tier'; note: 'note' }
        },
      ]
    }
  }

  interface SupabaseOperands {
    // the operand of a filter on the nested path is the declared value
    'r|vcl|accounts|id, orgs(id, subscriptions(tier, note))|orgs.subscriptions.tier': {
      type: Tier
      embed: ['orgs', 'subscriptions']
    }
  }
}

export {}
