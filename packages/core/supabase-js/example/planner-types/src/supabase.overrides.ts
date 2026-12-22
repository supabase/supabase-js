// What this project declares about its columns and embeds, beyond what the database proves. `postgrest-mapper` reads this file
// (named by `overrides` in tsconfig.json), checks every declaration against the schema when it generates, and writes
// two files next to it: supabase.overrides.check.ts (a declared value that does not fit its column fails `pnpm check`)
// and supabase.overrides.manifest.json (what was proven, what was declared and why).
// The shape of `authors.socials`, a plain jsonb column the database cannot describe.
interface Socials {
  github?: string
  mastodon?: string
}

export type Overrides = {
  columns: {
    // A jsonb column with no CHECK is `Json | null`. The declaration replaces `Json` in every select, filter and write
    // payload that reaches the column; its null stays, because the column is nullable.
    'public.authors.socials': {
      read: { value: Socials }
      insert: { value: Socials }
      update: { value: Socials }
      reason: 'the profile form writes these two keys'
    }
    // `bio` is a nullable column the database cannot speak for. The data decides its null, so a declaration removes it.
    // (A null the query makes itself, such as the left join of `post_summaries.editor_name`, is refused: see `view`.)
    'public.authors.bio': {
      read: { nullable: false }
      reason: 'the sign-up form requires a bio'
    }
    // A text column narrowed: the value stays a string, and a plain `string` is no longer what a select returns.
    'public.authors.email': {
      read: { value: `${string}@${string}` }
      reason: 'the sign-up form only accepts addresses'
    }
    // A requirement stricter than the table: `likes` has a default, the API states it.
    'public.comments.likes': {
      insert: { required: true }
      reason: 'a comment is posted with the likes it already has'
    }
  }
  // A to-one embed the planner types as nullable and the data says is present. A declaration is about a relationship
  // (the foreign key `via`, from `origin` to `target`) and applies to every select that embeds it; `queries` narrows it
  // to the selects it was made about. It removes a null the data decides, never one a filter, an embedded limit, a
  // mutation or a nullable parent makes: those stay.
  embeds: [
    {
      origin: 'public.posts'
      via: 'posts_editor_id_fkey'
      target: 'public.authors'
      nullable: false
      reason: 'the editors were backfilled: every post has one, whatever the NOT VALID foreign key promises'
      queries: ['r|public|posts|title, editor:authors!editor_id(name, email)']
    },
  ]
  // What a function takes or returns that its signature cannot say. A function is named by its signature as the catalog
  // prints it (`schema.name(argument types)`, no space after a comma: an overload of the same name is another function).
  // `returns` removes the null of a result the tracer could not prove, or states a shape for a scalar or json result
  // (`value`) or for the columns of a table result (`fields`); `args` narrows what a call may send (`fields`) or lists
  // the combinations of some arguments it may carry (`variants`: `[['a', 'b'], []]` takes both or neither).
  functions: {
    // `criteria` is matched with `@>` against `posts.metadata`: it can only carry what that column does.
    'public.posts_matching(jsonb)': {
      args: {
        fields: {
          criteria: {
            value: { tags?: string[]; featured?: boolean; theme?: 'light' | 'dark' }
          }
        }
      }
      reason: 'a criteria is a part of the metadata of a post, whose shape the column declares'
    }
  }
}
