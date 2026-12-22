import SupabaseClient from './SupabaseClient'
import type {
  DefaultDatabase,
  DefaultSchemaNameOf,
  PostgrestClientOptions,
  SchemaNameOf,
} from '@supabase/postgrest-js'
import type { SupabaseClientOptions } from './lib/types'

export * from '@supabase/auth-js'
export type { User as AuthUser, Session as AuthSession } from '@supabase/auth-js'
export type {
  PostgrestResponse,
  PostgrestResponseSuccess,
  PostgrestResponseFailure,
  PostgrestSingleResponse,
  PostgrestMaybeSingleResponse,
  PostgrestOpenApiSpec,
  PostgrestBuilder,
  PostgrestFilterBuilder,
  PostgrestTransformBuilder,
  PostgrestQueryBuilder,
  PostgrestClientOptions,
  Json,
  JsonIn,
  PgrstJson,
  PgrstJsonNull,
  PgrstJsonStep,
  PgrstJsonText,
  DefaultDatabase,
  GenericDatabase,
  RpcOptions,
  SelectOptions,
  MutOptions,
  InsertOptions,
  UpsertOptions,
  ExplainOptions,
  OrderOptions,
  FilterCondition,
  FilterTree,
  InvalidMethodError,
  TextSearchOptions,
} from '@supabase/postgrest-js'
export { PostgrestError, encodeFilterValue } from '@supabase/postgrest-js'
export { StorageApiError } from '@supabase/storage-js'
export type {
  AccessDelegation,
  AnalyticBucket,
  ApiResponse,
  AuthConfig,
  Bucket,
  BucketLifecycleConfiguration,
  BucketType,
  Camelize,
  CommitTableResponse,
  CopyOptions,
  CreateNamespaceResponse,
  CreateSettableVersioningStatus,
  CreateTableRequest,
  DeleteObjectEntry,
  DeleteVectorsOptions,
  DestinationOptions,
  DistanceMetric,
  DownloadResult,
  DropTableRequest,
  EncryptionConfiguration,
  ErrorResponse,
  FetchParameters,
  FileMetadata,
  FileObject,
  FileObjectV2,
  FileOptions,
  GetVectorsOptions,
  GetVectorsResponse,
  IcebergErrorResponse,
  IcebergRestCatalogOptions,
  IcebergType,
  LifecycleRule,
  LifecycleRuleFilter,
  LifecycleRuleStatus,
  ListBucketOptions,
  ListIndexesOptions,
  ListIndexesResponse,
  ListType,
  ListVectorBucketsOptions,
  ListVectorBucketsResponse,
  ListVectorsOptions,
  ListVectorsResponse,
  MapType,
  Metadata,
  MetadataConfiguration,
  NamespaceIdentifier,
  NamespaceMetadata,
  NoncurrentVersionExpiration,
  PartitionField,
  PartitionSpec,
  PrimitiveType,
  PrimitiveTypeValue,
  PurgeCacheOptions,
  PutVectorsOptions,
  QueryVectorsOptions,
  QueryVectorsResponse,
  SearchOptions,
  SearchV2Folder,
  SearchV2Object,
  SearchV2Options,
  SearchV2Result,
  SortBy,
  SortByV2,
  SortField,
  SortOrder,
  StructField,
  StructType,
  SuccessResponse,
  TableField,
  TableIdentifier,
  TableMetadata,
  TableSchema,
  TransformOptions,
  UpdateSettableVersioningStatus,
  UpdateTableRequest,
  VectorBucket,
  VectorData,
  VectorDataType,
  VectorFetchParameters,
  VectorFilter,
  VectorIndex,
  VectorMatch,
  VectorMetadata,
  VectorObject,
  VersioningStatus,
} from '@supabase/storage-js'
export type { FunctionInvokeOptions } from '@supabase/functions-js'
export {
  FunctionsHttpError,
  FunctionsFetchError,
  FunctionsRelayError,
  FunctionsError,
  FunctionRegion,
} from '@supabase/functions-js'
export * from '@supabase/realtime-js'
export { default as SupabaseClient } from './SupabaseClient'
export type {
  SupabaseClientOptions,
  TracePropagationOptions,
  QueryResult,
  QueryData,
  QueryError,
  DatabaseWithoutInternals,
} from './lib/types'

/**
 * Creates a new Supabase Client.
 *
 * @example Creating a Supabase client
 * ```ts
 * import { createClient } from '@supabase/supabase-js'
 *
 * const supabase = createClient('https://xyzcompany.supabase.co', 'your-publishable-key')
 * const { data, error } = await supabase.from('profiles').select('*')
 * ```
 */
export const createClient = <
  Database = DefaultDatabase,
  SchemaNameOrClientOptions extends SchemaNameOf<Database> | PostgrestClientOptions =
    DefaultSchemaNameOf<Database>,
  SchemaName extends SchemaNameOf<Database> =
    SchemaNameOrClientOptions extends SchemaNameOf<Database>
      ? SchemaNameOrClientOptions
      : DefaultSchemaNameOf<Database>,
>(
  supabaseUrl: string,
  supabaseKey: string,
  options?: SupabaseClientOptions<SchemaName>
): SupabaseClient<Database, SchemaNameOrClientOptions, SchemaName> => {
  return new SupabaseClient<Database, SchemaNameOrClientOptions, SchemaName>(
    supabaseUrl,
    supabaseKey,
    options
  )
}

// Check for Node.js <= 20 deprecation
function shouldShowDeprecationWarning(): boolean {
  // Skip in browser and Deno environments
  if (typeof window !== 'undefined' || (globalThis as any)['Deno'] !== undefined) {
    return false
  }

  // Skip if process is not available (e.g., Edge Runtime)
  // Use dynamic property access to avoid Next.js Edge Runtime static analysis warnings
  const _process = (globalThis as any)['process']
  if (!_process) {
    return false
  }

  const processVersion = _process['version']
  if (processVersion === undefined || processVersion === null) {
    return false
  }

  const versionMatch = processVersion.match(/^v(\d+)\./)
  if (!versionMatch) {
    return false
  }

  const majorVersion = parseInt(versionMatch[1], 10)
  return majorVersion <= 20
}

if (shouldShowDeprecationWarning()) {
  console.warn(
    `⚠️  Node.js 20 and below are deprecated and will no longer be supported in future versions of @supabase/supabase-js. ` +
      `Please upgrade to Node.js 22 or later. ` +
      `For more information, visit: https://github.com/orgs/supabase/discussions/45715`
  )
}
