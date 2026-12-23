export type Json = unknown

export type Database = {
  personal: {
    Tables: {
      user_notes: {
        Row: {
          author: string
          id: number
          note: string
          personal_author: string | null
        }
        ComputedFields: never
        Insert: {
          author: string
          id?: number
          note: string
          personal_author?: string | null
        }
        Update: {
          author?: string
          id?: number
          note?: string
          personal_author?: string | null
        }
        Relationships: [
          {
            foreignKeyName: 'user_notes_personal_author_fkey'
            columns: ['personal_author']
            isOneToOne: false
            referencedRelation: 'users'
            referencedColumns: ['username']
          },
        ]
      }
      users: {
        Row: {
          age_range: unknown
          data: Json | null
          status: Database['public']['Enums']['user_status'] | null
          username: string
          username_label: string | null
        }
        ComputedFields: 'username_label'
        Insert: {
          age_range?: unknown
          data?: Json | null
          status?: Database['public']['Enums']['user_status'] | null
          username: string
        }
        Update: {
          age_range?: unknown
          data?: Json | null
          status?: Database['public']['Enums']['user_status'] | null
          username?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      get_status: {
        Args: { name_param: string }
        Returns: Database['public']['Enums']['user_status']
      }
      username_label: {
        Args: {
          user_row: Omit<
            Database['personal']['Tables']['users']['Row'],
            Database['personal']['Tables']['users']['ComputedFields']
          >
        }
        Returns: string
      }
    }
    Enums: {
      user_status: 'ONLINE' | 'OFFLINE'
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
  public: {
    Tables: {
      best_friends: {
        Row: {
          first_user: string
          id: number
          second_user: string
          third_wheel: string | null
        }
        ComputedFields: never
        Insert: {
          first_user: string
          id?: number
          second_user: string
          third_wheel?: string | null
        }
        Update: {
          first_user?: string
          id?: number
          second_user?: string
          third_wheel?: string | null
        }
        Relationships: [
          {
            foreignKeyName: 'best_friends_first_user_fkey'
            columns: ['first_user']
            isOneToOne: false
            referencedRelation: 'active_users'
            referencedColumns: ['username']
          },
          {
            foreignKeyName: 'best_friends_first_user_fkey'
            columns: ['first_user']
            isOneToOne: false
            referencedRelation: 'non_updatable_view'
            referencedColumns: ['username']
          },
          {
            foreignKeyName: 'best_friends_first_user_fkey'
            columns: ['first_user']
            isOneToOne: false
            referencedRelation: 'trigger_writable_view'
            referencedColumns: ['username']
          },
          {
            foreignKeyName: 'best_friends_first_user_fkey'
            columns: ['first_user']
            isOneToOne: false
            referencedRelation: 'updatable_view'
            referencedColumns: ['username']
          },
          {
            foreignKeyName: 'best_friends_first_user_fkey'
            columns: ['first_user']
            isOneToOne: false
            referencedRelation: 'update_only_trigger_view'
            referencedColumns: ['username']
          },
          {
            foreignKeyName: 'best_friends_first_user_fkey'
            columns: ['first_user']
            isOneToOne: false
            referencedRelation: 'users'
            referencedColumns: ['username']
          },
          {
            foreignKeyName: 'best_friends_second_user_fkey'
            columns: ['second_user']
            isOneToOne: false
            referencedRelation: 'active_users'
            referencedColumns: ['username']
          },
          {
            foreignKeyName: 'best_friends_second_user_fkey'
            columns: ['second_user']
            isOneToOne: false
            referencedRelation: 'non_updatable_view'
            referencedColumns: ['username']
          },
          {
            foreignKeyName: 'best_friends_second_user_fkey'
            columns: ['second_user']
            isOneToOne: false
            referencedRelation: 'trigger_writable_view'
            referencedColumns: ['username']
          },
          {
            foreignKeyName: 'best_friends_second_user_fkey'
            columns: ['second_user']
            isOneToOne: false
            referencedRelation: 'updatable_view'
            referencedColumns: ['username']
          },
          {
            foreignKeyName: 'best_friends_second_user_fkey'
            columns: ['second_user']
            isOneToOne: false
            referencedRelation: 'update_only_trigger_view'
            referencedColumns: ['username']
          },
          {
            foreignKeyName: 'best_friends_second_user_fkey'
            columns: ['second_user']
            isOneToOne: false
            referencedRelation: 'users'
            referencedColumns: ['username']
          },
          {
            foreignKeyName: 'best_friends_third_wheel_fkey'
            columns: ['third_wheel']
            isOneToOne: false
            referencedRelation: 'active_users'
            referencedColumns: ['username']
          },
          {
            foreignKeyName: 'best_friends_third_wheel_fkey'
            columns: ['third_wheel']
            isOneToOne: false
            referencedRelation: 'non_updatable_view'
            referencedColumns: ['username']
          },
          {
            foreignKeyName: 'best_friends_third_wheel_fkey'
            columns: ['third_wheel']
            isOneToOne: false
            referencedRelation: 'trigger_writable_view'
            referencedColumns: ['username']
          },
          {
            foreignKeyName: 'best_friends_third_wheel_fkey'
            columns: ['third_wheel']
            isOneToOne: false
            referencedRelation: 'updatable_view'
            referencedColumns: ['username']
          },
          {
            foreignKeyName: 'best_friends_third_wheel_fkey'
            columns: ['third_wheel']
            isOneToOne: false
            referencedRelation: 'update_only_trigger_view'
            referencedColumns: ['username']
          },
          {
            foreignKeyName: 'best_friends_third_wheel_fkey'
            columns: ['third_wheel']
            isOneToOne: false
            referencedRelation: 'users'
            referencedColumns: ['username']
          },
        ]
      }
      booking: {
        Row: {
          hotel_id: number | null
          id: number
        }
        ComputedFields: never
        Insert: {
          hotel_id?: number | null
          id?: number
        }
        Update: {
          hotel_id?: number | null
          id?: number
        }
        Relationships: [
          {
            foreignKeyName: 'booking_hotel_id_fkey'
            columns: ['hotel_id']
            isOneToOne: false
            referencedRelation: 'hotel'
            referencedColumns: ['id']
          },
        ]
      }
      categories: {
        Row: {
          description: string | null
          id: number
          name: string
        }
        ComputedFields: never
        Insert: {
          description?: string | null
          id?: number
          name: string
        }
        Update: {
          description?: string | null
          id?: number
          name?: string
        }
        Relationships: []
      }
      channel_details: {
        Row: {
          details: string | null
          id: number
        }
        ComputedFields: never
        Insert: {
          details?: string | null
          id: number
        }
        Update: {
          details?: string | null
          id?: number
        }
        Relationships: [
          {
            foreignKeyName: 'channel_details_id_fkey'
            columns: ['id']
            isOneToOne: true
            referencedRelation: 'channels'
            referencedColumns: ['id']
          },
        ]
      }
      channels: {
        Row: {
          data: Json | null
          id: number
          slug: string | null
          get_messages: {
            channel_id: number
            data: Json | null
            id: number
            message: string | null
            username: string
          } | null
        }
        ComputedFields: 'get_messages'
        Insert: {
          data?: Json | null
          id?: number
          slug?: string | null
        }
        Update: {
          data?: Json | null
          id?: number
          slug?: string | null
        }
        Relationships: []
      }
      collections: {
        Row: {
          description: string | null
          id: number
          parent_id: number | null
        }
        ComputedFields: never
        Insert: {
          description?: string | null
          id?: number
          parent_id?: number | null
        }
        Update: {
          description?: string | null
          id?: number
          parent_id?: number | null
        }
        Relationships: [
          {
            foreignKeyName: 'collections_parent_id_fkey'
            columns: ['parent_id']
            isOneToOne: false
            referencedRelation: 'collections'
            referencedColumns: ['id']
          },
        ]
      }
      cornercase: {
        Row: {
          array_column: string[] | null
          'column whitespace': string | null
          id: number
        }
        ComputedFields: never
        Insert: {
          array_column?: string[] | null
          'column whitespace'?: string | null
          id: number
        }
        Update: {
          array_column?: string[] | null
          'column whitespace'?: string | null
          id?: number
        }
        Relationships: []
      }
      events: {
        Row: {
          created_at: string
          data: Json | null
          event_type: string | null
          id: number
          days_since_event: number | null
        }
        ComputedFields: 'days_since_event'
        Insert: {
          created_at?: string
          data?: Json | null
          event_type?: string | null
          id?: number
        }
        Update: {
          created_at?: string
          data?: Json | null
          event_type?: string | null
          id?: number
        }
        Relationships: []
      }
      events_2024: {
        Row: {
          created_at: string
          data: Json | null
          event_type: string | null
          id: number
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          data?: Json | null
          event_type?: string | null
          id?: number
        }
        Update: {
          created_at?: string
          data?: Json | null
          event_type?: string | null
          id?: number
        }
        Relationships: []
      }
      events_2025: {
        Row: {
          created_at: string
          data: Json | null
          event_type: string | null
          id: number
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          data?: Json | null
          event_type?: string | null
          id?: number
        }
        Update: {
          created_at?: string
          data?: Json | null
          event_type?: string | null
          id?: number
        }
        Relationships: []
      }
      hotel: {
        Row: {
          id: number
          name: string | null
        }
        ComputedFields: never
        Insert: {
          id?: number
          name?: string | null
        }
        Update: {
          id?: number
          name?: string | null
        }
        Relationships: []
      }
      inference_cases: {
        Row: {
          id: number
          note: string | null
          optional_payload: Json | null
          price: number
          quantity: number
          required_payload: NonNullable<Json>
          scores: number[] | null
          sequence_id: number
          shipping_address: Database['public']['CompositeTypes']['address'] | null
          status: Database['public']['Enums']['user_status']
          tags: string[]
          total: number | null
          inference_case_label: string | null
        }
        ComputedFields: 'inference_case_label'
        Insert: {
          id?: never
          note?: string | null
          optional_payload?: Json | null
          price: number
          quantity?: number
          required_payload: NonNullable<Json>
          scores?: number[] | null
          sequence_id?: number
          shipping_address?: Database['public']['CompositeTypes']['address'] | null
          status?: Database['public']['Enums']['user_status']
          tags?: string[]
          total?: never
        }
        Update: {
          id?: never
          note?: string | null
          optional_payload?: Json | null
          price?: number
          quantity?: number
          required_payload?: NonNullable<Json>
          scores?: number[] | null
          sequence_id?: number
          shipping_address?: Database['public']['CompositeTypes']['address'] | null
          status?: Database['public']['Enums']['user_status']
          tags?: string[]
          total?: never
        }
        Relationships: []
      }
      lab: {
        Row: {
          id: number
          main: number | null
          name: string | null
          parent: number | null
          type: string | null
        }
        ComputedFields: never
        Insert: {
          id?: number
          main?: number | null
          name?: string | null
          parent?: number | null
          type?: string | null
        }
        Update: {
          id?: number
          main?: number | null
          name?: string | null
          parent?: number | null
          type?: string | null
        }
        Relationships: [
          {
            foreignKeyName: 'lab_main_fkey'
            columns: ['main']
            isOneToOne: false
            referencedRelation: 'lab'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'lab_parent_fkey'
            columns: ['parent']
            isOneToOne: false
            referencedRelation: 'lab'
            referencedColumns: ['id']
          },
        ]
      }
      messages: {
        Row: {
          channel_id: number
          data: Json | null
          id: number
          message: string | null
          username: string
          blurb_message: string | null
          function_returning_single_row: {
            age_range: unknown
            catchphrase: unknown
            data: Json | null
            status: Database['public']['Enums']['user_status'] | null
            username: string
          } | null
        }
        ComputedFields: 'blurb_message' | 'function_returning_single_row'
        Insert: {
          channel_id: number
          data?: Json | null
          id?: number
          message?: string | null
          username: string
        }
        Update: {
          channel_id?: number
          data?: Json | null
          id?: number
          message?: string | null
          username?: string
        }
        Relationships: [
          {
            foreignKeyName: 'messages_channel_id_fkey'
            columns: ['channel_id']
            isOneToOne: false
            referencedRelation: 'channels'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'messages_username_fkey'
            columns: ['username']
            isOneToOne: false
            referencedRelation: 'active_users'
            referencedColumns: ['username']
          },
          {
            foreignKeyName: 'messages_username_fkey'
            columns: ['username']
            isOneToOne: false
            referencedRelation: 'non_updatable_view'
            referencedColumns: ['username']
          },
          {
            foreignKeyName: 'messages_username_fkey'
            columns: ['username']
            isOneToOne: false
            referencedRelation: 'trigger_writable_view'
            referencedColumns: ['username']
          },
          {
            foreignKeyName: 'messages_username_fkey'
            columns: ['username']
            isOneToOne: false
            referencedRelation: 'updatable_view'
            referencedColumns: ['username']
          },
          {
            foreignKeyName: 'messages_username_fkey'
            columns: ['username']
            isOneToOne: false
            referencedRelation: 'update_only_trigger_view'
            referencedColumns: ['username']
          },
          {
            foreignKeyName: 'messages_username_fkey'
            columns: ['username']
            isOneToOne: false
            referencedRelation: 'users'
            referencedColumns: ['username']
          },
        ]
      }
      product_categories: {
        Row: {
          category_id: number
          product_id: number
        }
        ComputedFields: never
        Insert: {
          category_id: number
          product_id: number
        }
        Update: {
          category_id?: number
          product_id?: number
        }
        Relationships: [
          {
            foreignKeyName: 'product_categories_category_id_fkey'
            columns: ['category_id']
            isOneToOne: false
            referencedRelation: 'categories'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'product_categories_product_id_fkey'
            columns: ['product_id']
            isOneToOne: false
            referencedRelation: 'products'
            referencedColumns: ['id']
          },
        ]
      }
      products: {
        Row: {
          description: string | null
          id: number
          name: string
          price: number
        }
        ComputedFields: never
        Insert: {
          description?: string | null
          id?: number
          name: string
          price: number
        }
        Update: {
          description?: string | null
          id?: number
          name?: string
          price?: number
        }
        Relationships: []
      }
      remote_users: {
        Row: {
          status: Database['public']['Enums']['user_status'] | null
          username: string
          describe_remote_user: string | null
        }
        ComputedFields: 'describe_remote_user'
        Insert: {
          status?: Database['public']['Enums']['user_status'] | null
          username: string
        }
        Update: {
          status?: Database['public']['Enums']['user_status'] | null
          username?: string
        }
        Relationships: []
      }
      reserved_column_items: {
        Row: {
          id: number
          order: number
          plan_id: number
        }
        ComputedFields: never
        Insert: {
          id: number
          order: number
          plan_id: number
        }
        Update: {
          id?: number
          order?: number
          plan_id?: number
        }
        Relationships: [
          {
            foreignKeyName: 'reserved_column_items_plan_id_fkey'
            columns: ['plan_id']
            isOneToOne: false
            referencedRelation: 'reserved_column_plans'
            referencedColumns: ['id']
          },
        ]
      }
      reserved_column_plans: {
        Row: {
          id: number
          limit: number
          offset: number
          order: number
        }
        ComputedFields: never
        Insert: {
          id: number
          limit: number
          offset: number
          order: number
        }
        Update: {
          id?: number
          limit?: number
          offset?: number
          order?: number
        }
        Relationships: []
      }
      shops: {
        Row: {
          address: string | null
          id: number
          shop_geom: unknown
        }
        ComputedFields: never
        Insert: {
          address?: string | null
          id: number
          shop_geom?: unknown
        }
        Update: {
          address?: string | null
          id?: number
          shop_geom?: unknown
        }
        Relationships: []
      }
      user_profiles: {
        Row: {
          id: number
          username: string | null
        }
        ComputedFields: never
        Insert: {
          id?: number
          username?: string | null
        }
        Update: {
          id?: number
          username?: string | null
        }
        Relationships: [
          {
            foreignKeyName: 'user_profiles_username_fkey'
            columns: ['username']
            isOneToOne: false
            referencedRelation: 'active_users'
            referencedColumns: ['username']
          },
          {
            foreignKeyName: 'user_profiles_username_fkey'
            columns: ['username']
            isOneToOne: false
            referencedRelation: 'non_updatable_view'
            referencedColumns: ['username']
          },
          {
            foreignKeyName: 'user_profiles_username_fkey'
            columns: ['username']
            isOneToOne: false
            referencedRelation: 'trigger_writable_view'
            referencedColumns: ['username']
          },
          {
            foreignKeyName: 'user_profiles_username_fkey'
            columns: ['username']
            isOneToOne: false
            referencedRelation: 'updatable_view'
            referencedColumns: ['username']
          },
          {
            foreignKeyName: 'user_profiles_username_fkey'
            columns: ['username']
            isOneToOne: false
            referencedRelation: 'update_only_trigger_view'
            referencedColumns: ['username']
          },
          {
            foreignKeyName: 'user_profiles_username_fkey'
            columns: ['username']
            isOneToOne: false
            referencedRelation: 'users'
            referencedColumns: ['username']
          },
        ]
      }
      users: {
        Row: {
          age_range: unknown
          catchphrase: unknown
          data: Json | null
          status: Database['public']['Enums']['user_status'] | null
          username: string
          function_using_setof_rows_one: {
            id: number
            username: string | null
          } | null
          function_using_table_returns: {
            id: number
            username: string | null
          } | null
          get_messages: {
            channel_id: number
            data: Json | null
            id: number
            message: string | null
            username: string
          } | null
          get_user_messages: {
            channel_id: number
            data: Json | null
            id: number
            message: string | null
            username: string
          } | null
          get_user_profile: {
            id: number
            username: string | null
          } | null
          get_user_profile_non_nullable: {
            id: number
            username: string | null
          } | null
          get_user_recent_messages: {
            channel_id: number
            data: Json | null
            id: number
            message: string | null
            username: string
          } | null
          postgrest_resolvable_with_override_function: {
            channel_id: number
            data: Json | null
            id: number
            message: string | null
            username: string
          } | null
        }
        ComputedFields:
          | 'function_using_setof_rows_one'
          | 'function_using_table_returns'
          | 'get_messages'
          | 'get_user_messages'
          | 'get_user_profile'
          | 'get_user_profile_non_nullable'
          | 'get_user_recent_messages'
          | 'postgrest_resolvable_with_override_function'
        Insert: {
          age_range?: unknown
          catchphrase?: unknown
          data?: Json | null
          status?: Database['public']['Enums']['user_status'] | null
          username: string
        }
        Update: {
          age_range?: unknown
          catchphrase?: unknown
          data?: Json | null
          status?: Database['public']['Enums']['user_status'] | null
          username?: string
        }
        Relationships: []
      }
      users_audit: {
        Row: {
          created_at: string | null
          id: number
          previous_value: number | null
          created_ago: number | null
        }
        ComputedFields: 'created_ago'
        Insert: {
          created_at?: string | null
          id?: number
          previous_value?: number | null
        }
        Update: {
          created_at?: string | null
          id?: number
          previous_value?: number | null
        }
        Relationships: []
      }
      users_with_required_json: {
        Row: {
          id: number
          required_data: NonNullable<Json>
          username: string
        }
        ComputedFields: never
        Insert: {
          id?: number
          required_data: NonNullable<Json>
          username: string
        }
        Update: {
          id?: number
          required_data?: NonNullable<Json>
          username?: string
        }
        Relationships: []
      }
    }
    Views: {
      active_users: {
        Row: {
          age_range: unknown
          catchphrase: unknown
          data: Json | null
          status: Database['public']['Enums']['user_status'] | null
          username: string
          get_active_user_messages: {
            channel_id: number
            data: Json | null
            id: number
            message: string | null
            username: string
          } | null
          get_user_first_message: {
            channel_id: number
            data: Json | null
            id: number
            message: string | null
            username: string
          } | null
          get_user_recent_messages: {
            channel_id: number
            data: Json | null
            id: number
            message: string | null
            username: string
          } | null
        }
        ComputedFields:
          | 'get_active_user_messages'
          | 'get_user_first_message'
          | 'get_user_recent_messages'
        Insert: {
          age_range?: unknown
          catchphrase?: unknown
          data?: Json | null
          status?: Database['public']['Enums']['user_status'] | null
          username?: string | null
        }
        Update: {
          age_range?: unknown
          catchphrase?: unknown
          data?: Json | null
          status?: Database['public']['Enums']['user_status'] | null
          username?: string | null
        }
        Relationships: []
      }
      non_updatable_view: {
        Row: {
          username: string
        }
        ComputedFields: never
        Relationships: []
      }
      recent_messages: {
        Row: {
          channel_id: number
          data: Json | null
          id: number
          message: string | null
          username: string
        }
        ComputedFields: never
        Relationships: [
          {
            foreignKeyName: 'messages_channel_id_fkey'
            columns: ['channel_id']
            isOneToOne: false
            referencedRelation: 'channels'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'messages_username_fkey'
            columns: ['username']
            isOneToOne: false
            referencedRelation: 'active_users'
            referencedColumns: ['username']
          },
          {
            foreignKeyName: 'messages_username_fkey'
            columns: ['username']
            isOneToOne: false
            referencedRelation: 'non_updatable_view'
            referencedColumns: ['username']
          },
          {
            foreignKeyName: 'messages_username_fkey'
            columns: ['username']
            isOneToOne: false
            referencedRelation: 'trigger_writable_view'
            referencedColumns: ['username']
          },
          {
            foreignKeyName: 'messages_username_fkey'
            columns: ['username']
            isOneToOne: false
            referencedRelation: 'updatable_view'
            referencedColumns: ['username']
          },
          {
            foreignKeyName: 'messages_username_fkey'
            columns: ['username']
            isOneToOne: false
            referencedRelation: 'update_only_trigger_view'
            referencedColumns: ['username']
          },
          {
            foreignKeyName: 'messages_username_fkey'
            columns: ['username']
            isOneToOne: false
            referencedRelation: 'users'
            referencedColumns: ['username']
          },
        ]
      }
      trigger_writable_view: {
        Row: {
          status: Database['public']['Enums']['user_status'] | null
          username: string
        }
        ComputedFields: never
        Insert: {
          status?: Database['public']['Enums']['user_status'] | null
          username?: string | null
        }
        Update: {
          status?: Database['public']['Enums']['user_status'] | null
          username?: string | null
        }
        Relationships: []
      }
      updatable_view: {
        Row: {
          non_updatable_column: number
          username: string
        }
        ComputedFields: never
        Insert: {
          non_updatable_column?: never
          username?: string | null
        }
        Update: {
          non_updatable_column?: never
          username?: string | null
        }
        Relationships: []
      }
      update_only_trigger_view: {
        Row: {
          status: Database['public']['Enums']['user_status'] | null
          username: string
        }
        ComputedFields: never
        Update: {
          status?: Database['public']['Enums']['user_status'] | null
          username?: string | null
        }
        Relationships: []
      }
      user_status_counts: {
        Row: {
          status: Database['public']['Enums']['user_status'] | null
          total: number
          describe_status_count: string | null
        }
        ComputedFields: 'describe_status_count'
        Relationships: []
      }
    }
    Functions: {
      blurb_message: {
        Args: { '': Database['public']['Tables']['messages']['Row'] }
        Returns: {
          error: true
        } & 'the function public.blurb_message with parameter or with a single unnamed json/jsonb parameter, but no matches were found in the schema cache'
      }
      created_ago: {
        Args: { '': Database['public']['Tables']['users_audit']['Row'] }
        Returns: {
          error: true
        } & 'the function public.created_ago with parameter or with a single unnamed json/jsonb parameter, but no matches were found in the schema cache'
      }
      days_since_event: {
        Args: { '': Database['public']['Tables']['events']['Row'] }
        Returns: {
          error: true
        } & 'the function public.days_since_event with parameter or with a single unnamed json/jsonb parameter, but no matches were found in the schema cache'
      }
      describe_remote_user: {
        Args: {
          remote_row: Omit<
            Database['public']['Tables']['remote_users']['Row'],
            Database['public']['Tables']['remote_users']['ComputedFields']
          >
        }
        Returns: string
      }
      describe_status_count: {
        Args: {
          count_row: Omit<
            Database['public']['Views']['user_status_counts']['Row'],
            Database['public']['Views']['user_status_counts']['ComputedFields']
          >
        }
        Returns: string
      }
      echo_address: {
        Args: { address: Database['public']['CompositeTypes']['address'] }
        Returns: Database['public']['CompositeTypes']['address']
        SetofOptions: {
          from: 'address'
          to: 'address'
          isOneToOne: true
          isSetofReturn: false
        }
      }
      echo_bigint_as_text: { Args: { bigint_param: number }; Returns: string }
      extract_jsonb_bigint_as_text: { Args: { payload: Json }; Returns: string }
      function_returning_row: {
        Args: Record<PropertyKey, never>
        Returns: {
          age_range: unknown
          catchphrase: unknown
          data: Json | null
          status: Database['public']['Enums']['user_status'] | null
          username: string
        }
        SetofOptions: {
          from: '*'
          to: 'users'
          isOneToOne: true
          isSetofReturn: false
        }
      }
      function_returning_set_of_rows: {
        Args: Record<PropertyKey, never>
        Returns: {
          age_range: unknown
          catchphrase: unknown
          data: Json | null
          status: Database['public']['Enums']['user_status'] | null
          username: string
        }[]
        SetofOptions: {
          from: '*'
          to: 'users'
          isOneToOne: false
          isSetofReturn: true
        }
      }
      function_returning_single_row: {
        Args: {
          messages: Omit<
            Database['public']['Tables']['messages']['Row'],
            Database['public']['Tables']['messages']['ComputedFields']
          >
        }
        Returns: {
          age_range: unknown
          catchphrase: unknown
          data: Json | null
          status: Database['public']['Enums']['user_status'] | null
          username: string
        }
        SetofOptions: {
          from: 'messages'
          to: 'users'
          isOneToOne: true
          isSetofReturn: false
        }
      }
      function_using_setof_rows_one: {
        Args: {
          user_row: Omit<
            Database['public']['Tables']['users']['Row'],
            Database['public']['Tables']['users']['ComputedFields']
          >
        }
        Returns: {
          id: number
          username: string | null
        }
        SetofOptions: {
          from: 'users'
          to: 'user_profiles'
          isOneToOne: true
          isSetofReturn: true
        }
      }
      function_using_table_returns: {
        Args: {
          user_row: Omit<
            Database['public']['Tables']['users']['Row'],
            Database['public']['Tables']['users']['ComputedFields']
          >
        }
        Returns: {
          id: number
          username: string | null
        }
        SetofOptions: {
          from: 'users'
          to: 'user_profiles'
          isOneToOne: true
          isSetofReturn: false
        }
      }
      function_with_array_param: { Args: { param: string[] }; Returns: undefined }
      function_with_optional_param: { Args: { param?: string }; Returns: string }
      get_active_user_messages: {
        Args: {
          active_user_row: Omit<
            Database['public']['Views']['active_users']['Row'],
            Database['public']['Views']['active_users']['ComputedFields']
          >
        }
        Returns: {
          channel_id: number
          data: Json | null
          id: number
          message: string | null
          username: string
        }[]
        SetofOptions: {
          from: 'active_users'
          to: 'messages'
          isOneToOne: false
          isSetofReturn: true
        }
      }
      get_messages:
        | {
            Args: {
              channel_row: Omit<
                Database['public']['Tables']['channels']['Row'],
                Database['public']['Tables']['channels']['ComputedFields']
              >
            }
            Returns: {
              channel_id: number
              data: Json | null
              id: number
              message: string | null
              username: string
            }[]
            SetofOptions: {
              from: 'channels'
              to: 'messages'
              isOneToOne: false
              isSetofReturn: true
            }
          }
        | {
            Args: {
              user_row: Omit<
                Database['public']['Tables']['users']['Row'],
                Database['public']['Tables']['users']['ComputedFields']
              >
            }
            Returns: {
              channel_id: number
              data: Json | null
              id: number
              message: string | null
              username: string
            }[]
            SetofOptions: {
              from: 'users'
              to: 'messages'
              isOneToOne: false
              isSetofReturn: true
            }
          }
      get_messages_by_username: {
        Args: { search_username: string }
        Returns: {
          channel_id: number
          data: Json | null
          id: number
          message: string | null
          username: string
        }[]
        SetofOptions: {
          from: '*'
          to: 'messages'
          isOneToOne: false
          isSetofReturn: true
        }
      }
      get_personal_users: {
        Args: Record<PropertyKey, never>
        Returns: Database['personal']['Tables']['users']['Row'][]
        SetofOptions: {
          from: '*'
          to: 'users'
          isOneToOne: false
          isSetofReturn: true
        }
      }
      get_recent_messages_by_username: {
        Args: { search_username: string }
        Returns: {
          channel_id: number
          data: Json | null
          id: number
          message: string | null
          username: string
        }[]
        SetofOptions: {
          from: '*'
          to: 'recent_messages'
          isOneToOne: false
          isSetofReturn: true
        }
      }
      get_remote_users: {
        Args: Record<PropertyKey, never>
        Returns: {
          status: Database['public']['Enums']['user_status'] | null
          username: string
        }[]
        SetofOptions: {
          from: '*'
          to: 'remote_users'
          isOneToOne: false
          isSetofReturn: true
        }
      }
      get_status: {
        Args: { name_param: string }
        Returns: Database['public']['Enums']['user_status']
      }
      get_user_first_message: {
        Args: {
          active_user_row: Omit<
            Database['public']['Views']['active_users']['Row'],
            Database['public']['Views']['active_users']['ComputedFields']
          >
        }
        Returns: {
          channel_id: number
          data: Json | null
          id: number
          message: string | null
          username: string
        }
        SetofOptions: {
          from: 'active_users'
          to: 'recent_messages'
          isOneToOne: true
          isSetofReturn: true
        }
      }
      get_user_messages: {
        Args: {
          user_row: Omit<
            Database['public']['Tables']['users']['Row'],
            Database['public']['Tables']['users']['ComputedFields']
          >
        }
        Returns: {
          channel_id: number
          data: Json | null
          id: number
          message: string | null
          username: string
        }[]
        SetofOptions: {
          from: 'users'
          to: 'messages'
          isOneToOne: false
          isSetofReturn: true
        }
      }
      get_user_profile: {
        Args: {
          user_row: Omit<
            Database['public']['Tables']['users']['Row'],
            Database['public']['Tables']['users']['ComputedFields']
          >
        }
        Returns: {
          id: number
          username: string | null
        }
        SetofOptions: {
          from: 'users'
          to: 'user_profiles'
          isOneToOne: true
          isSetofReturn: false
        }
      }
      get_user_profile_non_nullable: {
        Args: {
          user_row: Omit<
            Database['public']['Tables']['users']['Row'],
            Database['public']['Tables']['users']['ComputedFields']
          >
        }
        Returns: {
          id: number
          username: string | null
        }
        SetofOptions: {
          from: 'users'
          to: 'user_profiles'
          isOneToOne: true
          isSetofReturn: true
        }
      }
      get_user_recent_messages:
        | {
            Args: {
              active_user_row: Omit<
                Database['public']['Views']['active_users']['Row'],
                Database['public']['Views']['active_users']['ComputedFields']
              >
            }
            Returns: {
              channel_id: number
              data: Json | null
              id: number
              message: string | null
              username: string
            }[]
            SetofOptions: {
              from: 'active_users'
              to: 'recent_messages'
              isOneToOne: false
              isSetofReturn: true
            }
          }
        | {
            Args: {
              user_row: Omit<
                Database['public']['Tables']['users']['Row'],
                Database['public']['Tables']['users']['ComputedFields']
              >
            }
            Returns: {
              channel_id: number
              data: Json | null
              id: number
              message: string | null
              username: string
            }[]
            SetofOptions: {
              from: 'users'
              to: 'recent_messages'
              isOneToOne: false
              isSetofReturn: true
            }
          }
      get_user_status_counts: {
        Args: Record<PropertyKey, never>
        Returns: {
          status: Database['public']['Enums']['user_status'] | null
          total: number
        }[]
        SetofOptions: {
          from: '*'
          to: 'user_status_counts'
          isOneToOne: false
          isSetofReturn: true
        }
      }
      get_username_and_status: {
        Args: { name_param: string }
        Returns: {
          status: Database['public']['Enums']['user_status']
          username: string
        }[]
      }
      inference_case_label: {
        Args: {
          inference_row: Omit<
            Database['public']['Tables']['inference_cases']['Row'],
            Database['public']['Tables']['inference_cases']['ComputedFields']
          >
        }
        Returns: string
      }
      note: { Args: Record<PropertyKey, never>; Returns: string }
      offline_user: {
        Args: { name_param: string }
        Returns: Database['public']['Enums']['user_status']
      }
      polymorphic_function_with_different_return: { Args: { '': string }; Returns: string }
      polymorphic_function_with_no_params_or_unnamed:
        | { Args: Record<PropertyKey, never>; Returns: number }
        | { Args: { '': string }; Returns: string }
      polymorphic_function_with_unnamed_default:
        | {
            Args: Record<PropertyKey, never>
            Returns: {
              error: true
            } & 'Could not choose the best candidate function between: public.polymorphic_function_with_unnamed_default(), public.polymorphic_function_with_unnamed_default( => text). Try renaming the parameters or the function itself in the database so function overloading can be resolved'
          }
        | { Args: { ''?: string }; Returns: string }
      polymorphic_function_with_unnamed_default_overload:
        | {
            Args: Record<PropertyKey, never>
            Returns: {
              error: true
            } & 'Could not choose the best candidate function between: public.polymorphic_function_with_unnamed_default_overload(), public.polymorphic_function_with_unnamed_default_overload( => text). Try renaming the parameters or the function itself in the database so function overloading can be resolved'
          }
        | { Args: { ''?: string }; Returns: string }
      polymorphic_function_with_unnamed_json: { Args: { '': Json }; Returns: number }
      polymorphic_function_with_unnamed_jsonb: { Args: { '': Json }; Returns: number }
      polymorphic_function_with_unnamed_text: { Args: { '': string }; Returns: number }
      postgrest_resolvable_with_override_function:
        | { Args: Record<PropertyKey, never>; Returns: undefined }
        | { Args: { a: string }; Returns: number }
        | { Args: { b: number }; Returns: string }
        | {
            Args: { cid: number; search?: string }
            Returns: {
              channel_id: number
              data: Json | null
              id: number
              message: string | null
              username: string
            }[]
            SetofOptions: {
              from: '*'
              to: 'messages'
              isOneToOne: false
              isSetofReturn: true
            }
          }
        | {
            Args: { profile_id: number }
            Returns: {
              id: number
              username: string | null
            }[]
            SetofOptions: {
              from: '*'
              to: 'user_profiles'
              isOneToOne: false
              isSetofReturn: true
            }
          }
        | {
            Args: {
              user_row: Omit<
                Database['public']['Tables']['users']['Row'],
                Database['public']['Tables']['users']['ComputedFields']
              >
            }
            Returns: {
              channel_id: number
              data: Json | null
              id: number
              message: string | null
              username: string
            }[]
            SetofOptions: {
              from: 'users'
              to: 'messages'
              isOneToOne: false
              isSetofReturn: true
            }
          }
      postgrest_unresolvable_function:
        | { Args: Record<PropertyKey, never>; Returns: undefined }
        | {
            Args: { a: number }
            Returns: {
              error: true
            } & 'Could not choose the best candidate function between: public.postgrest_unresolvable_function(a => int4), public.postgrest_unresolvable_function(a => text). Try renaming the parameters or the function itself in the database so function overloading can be resolved'
          }
        | {
            Args: { a: string }
            Returns: {
              error: true
            } & 'Could not choose the best candidate function between: public.postgrest_unresolvable_function(a => int4), public.postgrest_unresolvable_function(a => text). Try renaming the parameters or the function itself in the database so function overloading can be resolved'
          }
      set_users_offline: {
        Args: { name_param: string }
        Returns: {
          age_range: unknown
          catchphrase: unknown
          data: Json | null
          status: Database['public']['Enums']['user_status'] | null
          username: string
        }[]
        SetofOptions: {
          from: '*'
          to: 'users'
          isOneToOne: false
          isSetofReturn: true
        }
      }
      sum_scores: { Args: { offset_by?: number; scores: number[] }; Returns: number }
      void_func: { Args: Record<PropertyKey, never>; Returns: undefined }
    }
    Enums: {
      user_status: 'ONLINE' | 'OFFLINE'
    }
    CompositeTypes: {
      address: {
        street: string | null
        city: string | null
      }
    }
  }
}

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
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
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
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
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
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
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
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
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
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions['schema']]['CompositeTypes'][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema['CompositeTypes']
    ? DefaultSchema['CompositeTypes'][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  personal: {
    Enums: {
      user_status: ['ONLINE', 'OFFLINE'],
    },
  },
  public: {
    Enums: {
      user_status: ['ONLINE', 'OFFLINE'],
    },
  },
} as const
