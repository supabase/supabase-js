import { expectType, TypeEqual } from '../types'
import type { ParseQuery, ParserError } from '../../src/select-query-parser/parser'

// This test file is here to ensure some of our perser behave as expected
// it's useful to track down if the result type of a query is invalid becase of bad parsing
// or because of invalid matching against the final database type
// Basic select with multiple fields
{
  expectType<
    TypeEqual<
      ParseQuery<'username, email, created_at'>,
      [
        { type: 'field'; name: 'username' },
        { type: 'field'; name: 'email' },
        { type: 'field'; name: 'created_at' },
      ]
    >
  >(true)
}

// Select with star
{
  expectType<TypeEqual<ParseQuery<'*'>, [{ type: 'star' }]>>(true)
}

{
  expectType<
    TypeEqual<ParseQuery<'username, *'>, [{ type: 'field'; name: 'username' }, { type: 'star' }]>
  >(true)
}

// Select with renamed field
{
  expectType<
    TypeEqual<
      ParseQuery<'display_name:username'>,
      [{ type: 'field'; name: 'username'; alias: 'display_name' }]
    >
  >(true)
}

// Select with embedded resource
{
  expectType<
    TypeEqual<
      ParseQuery<'posts(id, title, content)'>,
      [
        {
          type: 'field'
          name: 'posts'
          children: [
            { type: 'field'; name: 'id' },
            { type: 'field'; name: 'title' },
            { type: 'field'; name: 'content' },
          ]
        },
      ]
    >
  >(true)
}

// Select with nested embedded resources
{
  expectType<
    TypeEqual<
      ParseQuery<'posts(id, title, author(name, email))'>,
      [
        {
          type: 'field'
          name: 'posts'
          children: [
            { type: 'field'; name: 'id' },
            { type: 'field'; name: 'title' },
            {
              type: 'field'
              name: 'author'
              children: [{ type: 'field'; name: 'name' }, { type: 'field'; name: 'email' }]
            },
          ]
        },
      ]
    >
  >(true)
}

// Select with aggregation
{
  expectType<
    TypeEqual<
      ParseQuery<'posts(count)'>,
      [
        {
          type: 'field'
          name: 'posts'
          children: [{ type: 'field'; name: 'count'; aggregateFunction: 'count' }]
        },
      ]
    >
  >(true)
}

// Select with JSON accessor
{
  expectType<
    TypeEqual<
      ParseQuery<'data->preferences->theme'>,
      [
        {
          type: 'field'
          name: 'data'
          alias: 'theme'
          castType: 'json'
          jsonPath: 'preferences.theme'
          jsonAccessor: '->'
        },
      ]
    >
  >(true)
}

// Select with JSON accessor and text conversion
{
  expectType<
    TypeEqual<
      ParseQuery<'data->preferences->>theme'>,
      [
        {
          type: 'field'
          name: 'data'
          alias: 'theme'
          castType: 'text'
          jsonPath: 'preferences.theme'
          jsonAccessor: '->>'
        },
      ]
    >
  >(true)
}
{
  expectType<
    TypeEqual<
      ParseQuery<'data->preferences->>theme, data->>some, data->foo->bar->>biz'>,
      [
        {
          type: 'field'
          name: 'data'
          alias: 'theme'
          castType: 'text'
          jsonPath: 'preferences.theme'
          jsonAccessor: '->>'
        },
        {
          type: 'field'
          name: 'data'
          alias: 'some'
          castType: 'text'
          jsonPath: 'some'
          jsonAccessor: '->>'
        },
        {
          type: 'field'
          name: 'data'
          alias: 'biz'
          castType: 'text'
          jsonPath: 'foo.bar.biz'
          jsonAccessor: '->>'
        },
      ]
    >
  >(true)
}
// Select with spread
{
  expectType<
    TypeEqual<
      ParseQuery<'username, ...posts(id, title)'>,
      [
        {
          type: 'field'
          name: 'username'
        },
        {
          type: 'spread'
          target: {
            type: 'field'
            name: 'posts'
            children: [{ type: 'field'; name: 'id' }, { type: 'field'; name: 'title' }]
          }
        },
      ]
    >
  >(true)
}
{
  expectType<
    TypeEqual<
      ParseQuery<'...users (first_name, last_name)'>,
      [
        {
          type: 'spread'
          target: {
            type: 'field'
            name: 'users'
            children: [{ type: 'field'; name: 'first_name' }, { type: 'field'; name: 'last_name' }]
          }
        },
      ]
    >
  >(true)
}

// Select with inner join
{
  expectType<
    TypeEqual<
      ParseQuery<'posts!inner(id, title)'>,
      [
        {
          type: 'field'
          name: 'posts'
          innerJoin: true
          children: [{ type: 'field'; name: 'id' }, { type: 'field'; name: 'title' }]
        },
      ]
    >
  >(true)
}

// Select with left join
{
  expectType<
    TypeEqual<
      ParseQuery<'posts!left(id, title)'>,
      [
        {
          type: 'field'
          name: 'posts'
          children: [{ type: 'field'; name: 'id' }, { type: 'field'; name: 'title' }]
        },
      ]
    >
  >(true)
}

// Select with rename and hint
{
  expectType<
    TypeEqual<
      ParseQuery<'author:users!user_id(id, name)'>,
      [
        {
          type: 'field'
          name: 'users'
          alias: 'author'
          hint: 'user_id'
          children: [{ type: 'field'; name: 'id' }, { type: 'field'; name: 'name' }]
        },
      ]
    >
  >(true)
}

// Complex select combining multiple features
{
  expectType<
    TypeEqual<
      ParseQuery<'id, username, posts!left(id, title, comments(id, content)), profile->settings->>theme::text'>,
      [
        { type: 'field'; name: 'id' },
        { type: 'field'; name: 'username' },
        {
          type: 'field'
          name: 'posts'
          children: [
            { type: 'field'; name: 'id' },
            { type: 'field'; name: 'title' },
            {
              type: 'field'
              name: 'comments'
              children: [{ type: 'field'; name: 'id' }, { type: 'field'; name: 'content' }]
            },
          ]
        },
        {
          type: 'field'
          name: 'profile'
          alias: 'theme'
          castType: 'text'
          jsonPath: 'settings.theme'
          jsonAccessor: '->>'
        },
      ]
    >
  >(true)
}
{
  expectType<
    TypeEqual<
      ParseQuery<'id, posts(count), comments(sum:id.sum())'>,
      [
        { type: 'field'; name: 'id' },
        {
          type: 'field'
          name: 'posts'
          children: [{ type: 'field'; name: 'count'; aggregateFunction: 'count' }]
        },
        {
          type: 'field'
          name: 'comments'
          children: [{ type: 'field'; alias: 'sum'; name: 'id'; aggregateFunction: 'sum' }]
        },
      ]
    >
  >(true)
}
{
  expectType<
    TypeEqual<
      ParseQuery<'id, posts(count), comments(id.sum())'>,
      [
        { type: 'field'; name: 'id' },
        {
          type: 'field'
          name: 'posts'
          children: [{ type: 'field'; name: 'count'; aggregateFunction: 'count' }]
        },
        {
          type: 'field'
          name: 'comments'
          children: [{ type: 'field'; name: 'id'; aggregateFunction: 'sum' }]
        },
      ]
    >
  >(true)
}
{
  expectType<
    TypeEqual<
      ParseQuery<'id, posts(id.count())'>,
      [
        { type: 'field'; name: 'id' },
        {
          type: 'field'
          name: 'posts'
          children: [{ type: 'field'; name: 'id'; aggregateFunction: 'count' }]
        },
      ]
    >
  >(true)
}
{
  expectType<
    TypeEqual<
      ParseQuery<'id, posts(aliased:id.count())'>,
      [
        { type: 'field'; name: 'id' },
        {
          type: 'field'
          name: 'posts'
          children: [{ type: 'field'; name: 'id'; alias: 'aliased'; aggregateFunction: 'count' }]
        },
      ]
    >
  >(true)
}
{
  expectType<
    TypeEqual<
      ParseQuery<'id, posts(count())'>,
      [
        { type: 'field'; name: 'id' },
        {
          type: 'field'
          name: 'posts'
          children: [{ type: 'field'; name: 'count'; aggregateFunction: 'count' }]
        },
      ]
    >
  >(true)
}
{
  expectType<
    TypeEqual<
      ParseQuery<'id, posts(renamed_count:count())'>,
      [
        { type: 'field'; name: 'id' },
        {
          type: 'field'
          name: 'posts'
          children: [
            { type: 'field'; alias: 'renamed_count'; name: 'count'; aggregateFunction: 'count' },
          ]
        },
      ]
    >
  >(true)
}
{
  expectType<
    TypeEqual<
      ParseQuery<'username, messages(channels(channel_count:count()))'>,
      [
        { type: 'field'; name: 'username' },
        {
          type: 'field'
          name: 'messages'
          children: [
            {
              type: 'field'
              name: 'channels'
              children: [
                {
                  type: 'field'
                  alias: 'channel_count'
                  name: 'count'
                  aggregateFunction: 'count'
                },
              ]
            },
          ]
        },
      ]
    >
  >(true)
}
// Other than count aggregation function without column name
// should be a field like any other
{
  expectType<
    TypeEqual<
      ParseQuery<'posts(sum)'>,
      [{ type: 'field'; name: 'posts'; children: [{ type: 'field'; name: 'sum' }] }]
    >
  >(true)
}
// Should be considered embeded with parenthesis
{
  expectType<
    TypeEqual<
      ParseQuery<'posts(sum())'>,
      [
        {
          type: 'field'
          name: 'posts'
          children: [{ type: 'field'; name: 'sum'; children: [] }]
        },
      ]
    >
  >(true)
}

// Select with nested JSON accessors
{
  expectType<
    TypeEqual<
      ParseQuery<'data->preferences->theme->color'>,
      [
        {
          type: 'field'
          name: 'data'
          alias: 'color'
          castType: 'json'
          jsonPath: 'preferences.theme.color'
          jsonAccessor: '->'
        },
      ]
    >
  >(true)
}

// Select with multiple spreads
{
  expectType<
    TypeEqual<
      ParseQuery<'id, ...profile(name, email), ...settings(theme, language)'>,
      [
        { type: 'field'; name: 'id' },
        {
          type: 'spread'
          target: {
            type: 'field'
            name: 'profile'
            children: [{ type: 'field'; name: 'name' }, { type: 'field'; name: 'email' }]
          }
        },
        {
          type: 'spread'
          target: {
            type: 'field'
            name: 'settings'
            children: [{ type: 'field'; name: 'theme' }, { type: 'field'; name: 'language' }]
          }
        },
      ]
    >
  >(true)
}

// Select with multiple hints
{
  expectType<
    TypeEqual<
      ParseQuery<'author:users!user_id(id, name), posts!post_id(title, content)'>,
      [
        {
          type: 'field'
          alias: 'author'
          name: 'users'
          hint: 'user_id'
          children: [{ type: 'field'; name: 'id' }, { type: 'field'; name: 'name' }]
        },
        {
          type: 'field'
          name: 'posts'
          hint: 'post_id'
          children: [{ type: 'field'; name: 'title' }, { type: 'field'; name: 'content' }]
        },
      ]
    >
  >(true)
}

// Select with combination of inner and left joins
{
  expectType<
    TypeEqual<
      ParseQuery<'users!inner(id, name), posts!left(title, content)'>,
      [
        {
          type: 'field'
          name: 'users'
          innerJoin: true
          children: [{ type: 'field'; name: 'id' }, { type: 'field'; name: 'name' }]
        },
        {
          type: 'field'
          name: 'posts'
          children: [{ type: 'field'; name: 'title' }, { type: 'field'; name: 'content' }]
        },
      ]
    >
  >(true)
}

// Select with quoted identifiers
{
  expectType<
    TypeEqual<
      ParseQuery<'"user name":"complex name", "post-title":posts("content-body")'>,
      [
        { type: 'field'; name: 'complex name'; alias: 'user name' },
        {
          type: 'field'
          alias: 'post-title'
          name: 'posts'
          children: [{ type: 'field'; name: 'content-body' }]
        },
      ]
    >
  >(true)
}

// Select with nested aggregations and type castings
{
  expectType<
    TypeEqual<
      ParseQuery<'users(id, posts(count::int, avg_likes:likes.avg()::float))'>,
      [
        {
          type: 'field'
          name: 'users'
          children: [
            { type: 'field'; name: 'id' },
            {
              type: 'field'
              name: 'posts'
              children: [
                { type: 'field'; name: 'count'; castType: 'int'; aggregateFunction: 'count' },
                {
                  type: 'field'
                  alias: 'avg_likes'
                  name: 'likes'
                  castType: 'float'
                  aggregateFunction: 'avg'
                },
              ]
            },
          ]
        },
      ]
    >
  >(true)
}

// Invalid type cast
{
  expectType<
    TypeEqual<
      ParseQuery<'id::invalid_type'>,
      [
        {
          type: 'field'
          name: 'id'
          castType: 'invalid_type'
        },
      ]
    >
  >(true)
}

// Select with multiple type castings
{
  expectType<
    TypeEqual<
      ParseQuery<'id::text, created_at::date, data->age::int'>,
      [
        { type: 'field'; name: 'id'; castType: 'text' },
        { type: 'field'; name: 'created_at'; castType: 'date' },
        {
          type: 'field'
          name: 'data'
          alias: 'age'
          castType: 'int'
          jsonPath: 'age'
          jsonAccessor: '->'
        },
      ]
    >
  >(true)
}

// Select with type casting
{
  expectType<
    TypeEqual<
      ParseQuery<'id::text, created_at::date, other::int'>,
      [
        { type: 'field'; name: 'id'; castType: 'text' },
        { type: 'field'; name: 'created_at'; castType: 'date' },
        { type: 'field'; name: 'other'; castType: 'int' },
      ]
    >
  >(true)
}

// select JSON accessor
{
  expectType<
    TypeEqual<
      ParseQuery<'data->foo->bar, data->foo->>baz'>,
      [
        {
          type: 'field'
          name: 'data'
          alias: 'bar'
          castType: 'json'
          jsonPath: 'foo.bar'
          jsonAccessor: '->'
        },
        {
          type: 'field'
          name: 'data'
          alias: 'baz'
          castType: 'text'
          jsonPath: 'foo.baz'
          jsonAccessor: '->>'
        },
      ]
    >
  >(true)
}

// embed resource with no fields
{
  expectType<
    TypeEqual<
      ParseQuery<'message, users()'>,
      [{ type: 'field'; name: 'message' }, { type: 'field'; name: 'users'; children: [] }]
    >
  >(true)
}

// many-to-one join
{
  expectType<
    TypeEqual<
      ParseQuery<'message, channels (slug)'>,
      [
        { type: 'field'; name: 'message' },
        {
          type: 'field'
          name: 'channels'
          children: [{ type: 'field'; name: 'slug' }]
        },
      ]
    >
  >(true)
}

// many-to-one join with inner
{
  expectType<
    TypeEqual<
      ParseQuery<'message, channels!inner (slug)'>,
      [
        { type: 'field'; name: 'message' },
        {
          type: 'field'
          name: 'channels'
          innerJoin: true
          children: [{ type: 'field'; name: 'slug' }]
        },
      ]
    >
  >(true)
}

// ParserError test cases
// An empty select is `*`
{
  expectType<TypeEqual<ParseQuery<''>, ParseQuery<'*'>>>(true)
  expectType<TypeEqual<ParseQuery<'  '>, ParseQuery<'*'>>>(true)
}

// Unexpected input at the end
{
  expectType<
    TypeEqual<
      ParseQuery<'id, name unexpected_input'>,
      ParserError<'Unexpected input: unexpected_input'>
    >
  >(true)
}

// Missing closing parenthesis
{
  expectType<TypeEqual<ParseQuery<'users(id, name'>, ParserError<'Expected ")" at ``'>>>(true)
}

// Incomplete JSON accessor
{
  expectType<TypeEqual<ParseQuery<'data->'>, ParserError<'Expected property name after `->`'>>>(
    true
  )
}

// Invalid hint (missing identifier after !)
{
  expectType<
    TypeEqual<
      ParseQuery<'users!(id, name)'>,
      ParserError<'Expected identifier after "!" at `(id, name)`'>
    >
  >(true)
}

// Invalid spread (missing field after ...)
{
  expectType<
    TypeEqual<ParseQuery<'...::'>, ParserError<'Unable to parse spread resource at `...::`'>>
  >(true)
}

// Invalid rename (missing field after :)
{
  expectType<
    TypeEqual<ParseQuery<'new_name:'>, ParserError<'Unable to parse renamed field at `new_name:`'>>
  >(true)
}

// Incomplete quoted identifier
{
  expectType<
    TypeEqual<ParseQuery<'"incomplete'>, ParserError<'Expected identifier at `"incomplete`'>>
  >(true)
}

// Invalid combination of inner and left join
{
  // a hint and a join modifier are accepted in either order, as PostgREST does
  expectType<TypeEqual<ParseQuery<'users!inner!fk(id)'>, ParseQuery<'users!fk!inner(id)'>>>(true)
  expectType<TypeEqual<ParseQuery<'users!left!fk(id)'>, ParseQuery<'users!fk(id)'>>>(true)
  // a hint that starts with a join modifier is still a hint
  expectType<
    TypeEqual<
      ParseQuery<'users!inner_fk(id)'>,
      [
        {
          type: 'field'
          name: 'users'
          hint: 'inner_fk'
          children: [{ type: 'field'; name: 'id' }]
        },
      ]
    >
  >(true)
  expectType<
    TypeEqual<
      ParseQuery<'users!inner!left(id, name)'>,
      ParserError<'Expected a hint with "!inner!left"'>
    >
  >(true)
}

// Missing opening parenthesis after aggregate function
{
  expectType<
    TypeEqual<ParseQuery<'posts(likes.avg'>, ParserError<'Expected `()` after `.` operator `avg`'>>
  >(true)
}

// Invalid nested JSON accessor
{
  expectType<
    TypeEqual<ParseQuery<'data->preferences->->theme'>, ParserError<'Unexpected input: ->->theme'>>
  >(true)
}

// JSON accessor within embedded tables
{
  expectType<
    TypeEqual<
      ParseQuery<'users(data->bar->>baz, data->>en, data->bar)'>,
      [
        {
          type: 'field'
          name: 'users'
          children: [
            {
              type: 'field'
              name: 'data'
              alias: 'baz'
              castType: 'text'
              jsonPath: 'bar.baz'
              jsonAccessor: '->>'
            },
            {
              type: 'field'
              name: 'data'
              alias: 'en'
              castType: 'text'
              jsonPath: 'en'
              jsonAccessor: '->>'
            },
            {
              type: 'field'
              name: 'data'
              alias: 'bar'
              castType: 'json'
              jsonPath: 'bar'
              jsonAccessor: '->'
            },
          ]
        },
      ]
    >
  >(true)
}

// Quoted identifiers: separators and punctuation inside quotes stay in the name
{
  expectType<
    TypeEqual<
      ParseQuery<'"a,😀":"b,c",id'>,
      [{ type: 'field'; name: 'b,c'; alias: 'a,😀' }, { type: 'field'; name: 'id' }]
    >
  >(true)
  expectType<TypeEqual<ParseQuery<'"a:b(c)->d"'>, [{ type: 'field'; name: 'a:b(c)->d' }]>>(true)
  expectType<
    TypeEqual<ParseQuery<'"a:b":"c(d)->e"'>, [{ type: 'field'; name: 'c(d)->e'; alias: 'a:b' }]>
  >(true)
  expectType<
    TypeEqual<
      ParseQuery<'"a)b", "c::d"'>,
      [{ type: 'field'; name: 'a)b' }, { type: 'field'; name: 'c::d' }]
    >
  >(true)
  expectType<
    TypeEqual<
      ParseQuery<'"a(b)"(id)'>,
      [{ type: 'field'; name: 'a(b)'; children: [{ type: 'field'; name: 'id' }] }]
    >
  >(true)
  // a quoted name followed by a json arrow keeps the arrow inside the name's field (pinned)
  expectType<
    TypeEqual<
      ParseQuery<'"x->y"->z'>,
      [
        {
          type: 'field'
          name: 'x->y'
          alias: 'z'
          castType: 'json'
          jsonAccessor: '->'
          jsonPath: 'z'
        },
      ]
    >
  >(true)
}

// Quoted identifiers: consecutive quoted identifiers
{
  expectType<
    TypeEqual<ParseQuery<'"a","b"'>, [{ type: 'field'; name: 'a' }, { type: 'field'; name: 'b' }]>
  >(true)
  expectType<TypeEqual<ParseQuery<'"a" "b"'>, ParserError<'Unexpected input: "b"'>>>(true)
  expectType<TypeEqual<ParseQuery<'"a""b"'>, ParserError<'Unexpected input: "b"'>>>(true)
  expectType<TypeEqual<ParseQuery<'"a"b'>, ParserError<'Unexpected input: b'>>>(true)
  expectType<TypeEqual<ParseQuery<'"a":"b":"c"'>, ParserError<'Unexpected input: :"c"'>>>(true)
}

// Quoted identifiers: an empty quoted identifier is not an identifier (pinned)
{
  expectType<TypeEqual<ParseQuery<'""'>, ParserError<'Expected identifier at `""`'>>>(true)
  expectType<TypeEqual<ParseQuery<'"",id'>, ParserError<'Expected identifier at `"",id`'>>>(true)
  expectType<TypeEqual<ParseQuery<'id,""'>, ParserError<'Expected identifier at `""`'>>>(true)
  expectType<TypeEqual<ParseQuery<'"":a'>, ParserError<'Expected identifier at `"":a`'>>>(true)
  expectType<
    TypeEqual<ParseQuery<'a:"",id'>, ParserError<'Unable to parse renamed field at `a:"",id`'>>
  >(true)
}

// JSON path result names, as PostgREST 16.5 returns them: at the top level a path ending in an
// unquoted array index is named after its last key (or the column); inside an embed the index stays.
{
  type Aliases<Q extends string> =
    ParseQuery<Q> extends [infer N] ? (N extends { alias: infer A } ? A : never) : never
  expectType<TypeEqual<Aliases<'data->0'>, 'data'>>(true)
  expectType<TypeEqual<Aliases<'data->>-1'>, 'data'>>(true)
  expectType<TypeEqual<Aliases<'data->a->1'>, 'a'>>(true)
  expectType<TypeEqual<Aliases<'data->"a"->1'>, 'a'>>(true)
  expectType<TypeEqual<Aliases<'data->"0"'>, '0'>>(true)
  expectType<TypeEqual<Aliases<'x:data->0'>, 'x'>>(true)
  expectType<TypeEqual<Aliases<'data->foo-bar'>, 'foo-bar'>>(true)
  expectType<
    TypeEqual<
      ParseQuery<'users(data->0)'>,
      [
        {
          type: 'field'
          name: 'users'
          children: [
            {
              type: 'field'
              name: 'data'
              alias: '0'
              castType: 'json'
              jsonAccessor: '->'
              // an index that ends an embed is read as the object key "0"
              jsonPath: '"0"'
            },
          ]
        },
      ]
    >
  >(true)
}
