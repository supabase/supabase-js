// What this project declares about its columns and embeds, beyond what the database proves. `postgrest-mapper` reads this file
// (named by `overrides` in tsconfig.json), checks every declaration against the schema when it generates, and writes
// two files next to it: supabase.overrides.check.ts (a declared value that does not fit its column fails `pnpm check`)
// and supabase.overrides.manifest.json (what was proven, what was declared and why).
export type Overrides = {
  columns: {
    // The planner traces `post_summaries` and finds `editor_name` nullable (a left join). The feed never lacks an editor.
    'public.post_summaries.editor_name': {
      read: { nullable: false }
      reason: 'every post in the feed has an editor'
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
}
