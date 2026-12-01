import type { Database as GeneratedDatabase } from './types.generated'
import { MergeDeep } from 'type-fest'

import { z } from 'zod'

export const CustomUserDataTypeSchema = z
  .object({
    foo: z.string(),
    fooRecord: z.object({ bar: z.record(z.string(), z.unknown()), baz: z.string() }),
    bar: z.object({
      baz: z.number(),
    }),
    en: z.enum(['ONE', 'TWO', 'THREE']),
    record: z.record(z.string(), z.unknown()).nullable(),
    recordNumber: z.record(z.number(), z.unknown()).nullable(),
  })
  .nullable()

export type CustomUserDataType = z.infer<typeof CustomUserDataTypeSchema>

export const RequiredUserDataTypeSchema = z.object({
  id: z.number(),
  name: z.string(),
  nested: z.object({
    value: z.string(),
    count: z.number(),
  }),
  status: z.enum(['ACTIVE', 'INACTIVE']),
})

export type RequiredUserDataType = z.infer<typeof RequiredUserDataTypeSchema>

export type Database = MergeDeep<
  GeneratedDatabase,
  {
    personal: {
      Tables: {
        users: {
          Row: {
            data: CustomUserDataType
          }
          Insert: {
            data?: CustomUserDataType
          }
          Update: {
            data?: CustomUserDataType
          }
        }
      }
      Functions: {
        get_public_users: {
          Args: Record<PropertyKey, never>
          Returns: { id: string; user_id: string }[]
          SetofOptions: {
            from: '*'
            to: 'public.users'
            isOneToOne: false
            isSetofReturn: true
          }
        }
      }
      Views: {}
      Enums: {}
      CompositeTypes: {}
    }
    public: {
      Tables: {
        users: {
          Row: {
            data: CustomUserDataType
          }
          Insert: {
            data?: CustomUserDataType
          }
          Update: {
            data?: CustomUserDataType
          }
        }
        users_with_required_json: {
          Row: {
            id: number
            username: string
            required_data: RequiredUserDataType
          }
          Insert: {
            id?: number
            username: string
            required_data: RequiredUserDataType
          }
          Update: {
            id?: number
            username?: string
            required_data?: RequiredUserDataType
          }
        }
      }
      Functions: {
        // Hand-written fixtures: these functions do not exist in the test schema, and
        // `isNotNullable` is an override-only contract that pg-meta never emits (it
        // cannot prove non-nullability — PostgREST may still return null at runtime).
        // They live here rather than in types.generated.ts so `pnpm codegen:postgrest`
        // does not wipe them.
        scalar_computed_count: {
          Args: { '': GeneratedDatabase['public']['Tables']['users']['Row'] }
          Returns: number
          SetofOptions: {
            from: 'users'
            to: ''
            isSetofReturn: false
            isNotNullable: true
          }
        }
        scalar_computed_ids: {
          Args: { '': GeneratedDatabase['public']['Tables']['users']['Row'] }
          Returns: string[]
          SetofOptions: {
            from: 'users'
            to: ''
            isSetofReturn: true
          }
        }
      }
      Views: {}
      Enums: {}
      CompositeTypes: {}
    }
  }
>

type DatabaseWithoutInternals = Omit<Database, '__InternalSupabase'>

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, 'public'>]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema['Tables'] & DefaultSchema['Views'])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Views'])
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Views'])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema['Tables'] & DefaultSchema['Views'])
    ? (DefaultSchema['Tables'] & DefaultSchema['Views'])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema['Tables']
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables']
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema['Tables']
    ? DefaultSchema['Tables'][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema['Tables']
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables']
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema['Tables']
    ? DefaultSchema['Tables'][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema['Enums']
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions['schema']]['Enums']
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions['schema']]['Enums'][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema['Enums']
    ? DefaultSchema['Enums'][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema['CompositeTypes']
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions['schema']]['CompositeTypes']
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions['schema']]['CompositeTypes'][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema['CompositeTypes']
    ? DefaultSchema['CompositeTypes'][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      user_status: ['ONLINE', 'OFFLINE'],
    },
  },
} as const
