import PostgrestClient from './PostgrestClient'
import type { DefaultSchemaNameOf, PostgrestClientOptions, SchemaNameOf } from './PostgrestClient'
import PostgrestQueryBuilder from './PostgrestQueryBuilder'
import PostgrestFilterBuilder from './PostgrestFilterBuilder'
import PostgrestTransformBuilder from './PostgrestTransformBuilder'
import PostgrestBuilder from './PostgrestBuilder'
import PostgrestError from './PostgrestError'
import { encodeFilterValue } from './encodeValue'

export {
  PostgrestClient,
  PostgrestQueryBuilder,
  PostgrestFilterBuilder,
  PostgrestTransformBuilder,
  PostgrestBuilder,
  PostgrestError,
  encodeFilterValue,
}
export default {
  PostgrestClient,
  PostgrestQueryBuilder,
  PostgrestFilterBuilder,
  PostgrestTransformBuilder,
  PostgrestBuilder,
  PostgrestError,
}
export type { DefaultSchemaNameOf, PostgrestClientOptions, SchemaNameOf }
export type {
  PostgrestResponse,
  PostgrestResponseFailure,
  PostgrestResponseSuccess,
  PostgrestSingleResponse,
  PostgrestMaybeSingleResponse,
  PostgrestOpenApiSpec,
} from './types/types'
export type {
  Json,
  JsonIn,
  PgrstJson,
  PgrstJsonNull,
  PgrstJsonStep,
  PgrstJsonText,
} from './types/planner/json'
export type { ColumnOf, ColumnsRow } from './types/planner/columns'
export type { DefaultDatabase, GenericDatabase, SupabaseColumnType } from './types/planner/globals'
export type { RpcOptions, SelectOptions, MutOptions } from './types/planner/options'
export type { InsertOptions, UpsertOptions } from './PostgrestQueryBuilder'
export type { ExplainOptions, OrderOptions } from './PostgrestTransformBuilder'
export type {
  FilterCondition,
  FilterTree,
  InvalidMethodError,
  TextSearchOptions,
} from './PostgrestFilterBuilder'
