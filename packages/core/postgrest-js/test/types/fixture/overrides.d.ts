// Hand-written stand-in for what the mapper emits for the schema `ovr` when the project declares column overrides
// (supabase.overrides.ts next to this file): a declared `value` is referred to by type, a `required` moves the key, a
// `nullable: false` drops the null. Everything not declared is what the database proves.
import type { PgrstJson, PgrstJsonText, SupabaseColumnType } from '../../../src/index'
import type { Json } from './db'

type PgrstObject<R> = [R] extends [unknown]
  ? { [K in keyof R as K extends string ? `${K}` : K]: R[K] }
  : never
type Declared = import('./supabase.overrides.js').Overrides['columns']
type Note = Declared['ovr.cases.note']['read']['value']
type Config = Declared['ovr.cases.config']['read']['value']
type Settings = Declared['ovr.cases.settings']['read']['value']
type Kind = SupabaseDatabase['ovr']['Enums']['case_kind']
type Lane = Declared['ovr.cases.lane']['read']['value']

declare global {
  interface SupabaseDatabase {
    ovr: {
      Tables: {
        cases: {
          Row: {
            id: SupabaseColumnType<'ovr.cases.id', number>
            // a database enum, untouched: every label
            kind: SupabaseColumnType<'ovr.cases.kind', Kind> | null
            // a database enum the declaration widens: the application stores a label the enum does not have
            lane: Lane | null
            note: Note | null
            config: Config | null
            settings: Settings
            quantity: SupabaseColumnType<'ovr.cases.quantity', number>
            priority: SupabaseColumnType<'ovr.cases.priority', number>
          }
          Insert: {
            id?: SupabaseColumnType<'ovr.cases.id', number>
            kind?: SupabaseColumnType<'ovr.cases.kind', Kind> | null
            lane?: SupabaseColumnType<'ovr.cases.lane', Kind> | null
            // a read declaration does not constrain a write
            note?: SupabaseColumnType<'ovr.cases.note', string> | null
            config?: SupabaseColumnType<'ovr.cases.config', Json> | null
            settings?: SupabaseColumnType<'ovr.cases.settings', Json>
            quantity: SupabaseColumnType<'ovr.cases.quantity', number>
            priority?: SupabaseColumnType<'ovr.cases.priority', number>
          }
          Update: {
            id?: SupabaseColumnType<'ovr.cases.id', number>
            kind?: SupabaseColumnType<'ovr.cases.kind', Kind> | null
            lane?: SupabaseColumnType<'ovr.cases.lane', Kind> | null
            note?: SupabaseColumnType<'ovr.cases.note', string> | null
            config?: SupabaseColumnType<'ovr.cases.config', Json> | null
            settings?: SupabaseColumnType<'ovr.cases.settings', Json>
            quantity?: SupabaseColumnType<'ovr.cases.quantity', number>
            priority: SupabaseColumnType<'ovr.cases.priority', number>
          }
          FactColumns: 'id' | 'kind' | 'lane' | 'note' | 'priority' | 'quantity' | 'settings'
          Relationships: []
        }
        // the same column as `cases.priority`, with nothing declared: an update does not need it
        cases_b: {
          Row: {
            id: SupabaseColumnType<'ovr.cases_b.id', number>
            priority: SupabaseColumnType<'ovr.cases_b.priority', number>
          }
          Insert: {
            id?: SupabaseColumnType<'ovr.cases_b.id', number>
            priority?: SupabaseColumnType<'ovr.cases_b.priority', number>
          }
          Update: {
            id?: SupabaseColumnType<'ovr.cases_b.id', number>
            priority?: SupabaseColumnType<'ovr.cases_b.priority', number>
          }
          FactColumns: 'id' | 'priority'
          Relationships: []
        }
      }
      Views: {
        cases_view: {
          Row: {
            id: SupabaseColumnType<'ovr.cases.id', number>
            // declared non-null: the view proves nothing about it
            label: SupabaseColumnType<'ovr.cases.label', string>
            // the same expression, nothing declared
            label_raw: SupabaseColumnType<'ovr.cases.label', string> | null
          }
          // the view takes writes and does not enforce its query: a write can hand back a row the query rejects, so the
          // declaration made for the reads does not hold for the row of a write
          WriteRow: {
            id: SupabaseColumnType<'ovr.cases.id', number>
            label: SupabaseColumnType<'ovr.cases.label', string> | null
            label_raw: SupabaseColumnType<'ovr.cases.label', string> | null
          }
          Insert: {
            id?: SupabaseColumnType<'ovr.cases.id', number>
            label?: SupabaseColumnType<'ovr.cases.label', string> | null
            label_raw?: SupabaseColumnType<'ovr.cases.label', string> | null
          }
          Update: {
            id?: SupabaseColumnType<'ovr.cases.id', number>
            label?: SupabaseColumnType<'ovr.cases.label', string> | null
            label_raw?: SupabaseColumnType<'ovr.cases.label', string> | null
          }
          FactColumns: 'id' | 'label' | 'label_raw'
          Relationships: []
        }
      }
      Functions: {}
      Enums: { case_kind: 'open' | 'closed' }
    }
  }

  interface SupabaseSelects {
    'r|ovr|cases|id, lane': {
      row: PgrstObject<{
        id: SupabaseColumnType<'ovr.cases.id', number>
        lane: Lane | null
      }>
      base: 'inherit'
      sources: { id: 'id'; lane: 'lane' }
      embeds: {}
    }
    'r|ovr|cases|settings, quantity': {
      row: PgrstObject<{
        settings: Settings
        quantity: SupabaseColumnType<'ovr.cases.quantity', number>
      }>
      base: 'inherit'
      sources: { settings: 'settings'; quantity: 'quantity' }
      embeds: {}
    }
    'r|ovr|cases|id, kind, note, config': {
      row: PgrstObject<{
        id: SupabaseColumnType<'ovr.cases.id', number>
        kind: SupabaseColumnType<'ovr.cases.kind', Kind> | null
        note: Note | null
        config: Config | null
      }>
      base: 'inherit'
      sources: { id: 'id'; kind: 'kind'; note: 'note'; config: 'config' }
      embeds: {}
    }
    'r|ovr|cases|a:config->theme, t:config->>theme, s:config->>size, g:config->tags->0': {
      row: PgrstObject<{
        a: PgrstJson<Config | null, [{ op: '->'; key: 'theme' }]>
        t: PgrstJsonText<Config | null, [{ op: '->>'; key: 'theme' }]>
        s: PgrstJsonText<Config | null, [{ op: '->>'; key: 'size' }]>
        g: PgrstJson<Config | null, [{ op: '->'; key: 'tags' }, { op: '->'; index: 0 }]>
      }>
      base: 'inherit'
      sources: {
        a: "\u0000config->'theme'"
        t: "\u0000config->>'theme'"
        s: "\u0000config->>'size'"
        g: "\u0000config->'tags'->0"
      }
      embeds: {}
    }
    'r|ovr|cases|url:settings->>endpoint, settings->realtime_enabled': {
      row: PgrstObject<{
        url: PgrstJsonText<Settings, [{ op: '->>'; key: 'endpoint' }]>
        realtime_enabled: PgrstJson<Settings, [{ op: '->'; key: 'realtime_enabled' }]>
      }>
      base: 'inherit'
      sources: {
        url: "\u0000settings->>'endpoint'"
        realtime_enabled: "\u0000settings->'realtime_enabled'"
      }
      embeds: {}
    }
    'r|ovr|cases_view|label, label_raw': {
      row: PgrstObject<{
        label: SupabaseColumnType<'ovr.cases.label', string>
        label_raw: SupabaseColumnType<'ovr.cases.label', string> | null
      }>
      base: 'inherit'
      sources: { label: 'label'; label_raw: 'label_raw' }
      embeds: {}
    }
    // the answer of a write has no read declaration: the label can be NULL in the row a write hands back
    'w|ovr|cases_view|label, label_raw': {
      row: PgrstObject<{
        label: SupabaseColumnType<'ovr.cases.label', string> | null
        label_raw: SupabaseColumnType<'ovr.cases.label', string> | null
      }>
      base: 'inherit'
      sources: { label: 'label'; label_raw: 'label_raw' }
      embeds: {}
    }
  }
}

export {}
