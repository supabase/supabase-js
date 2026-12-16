import type { PostgrestClient } from '../../../src/index'

// A function with one unnamed json or jsonb parameter takes the whole POST body (PostgREST reads the body as the
// parameter whatever its keys are), so an object with any keys, or none, is a call to it. GET and HEAD carry the
// arguments in the query string, where the parameter can't be named: they hold to the named keys. An unnamed text
// parameter is no body. This file runs under both policies, so what it accepts is accepted by both.
type Json = string | number | boolean | null | { [k: string]: Json | undefined } | Json[]
type Db = {
  public: {
    Tables: {}
    Views: {}
    Functions: {
      body: { Args: { '': Json }; Returns: number }
      text: { Args: { '': string }; Returns: number }
      // what the mapper prints for an unnamed xml parameter: `unknown`, which every object is assignable to
      xml: { Args: { '': unknown }; Returns: number }
      // a default value on the unnamed parameter makes the key optional
      body_default: { Args: { ''?: Json }; Returns: number }
      named: { Args: { n: number }; Returns: number }
      // the body overload next to a named one
      both: { Args: { '': Json }; Returns: number } | { Args: { n: number }; Returns: string }
    }
  }
}
declare const db: PostgrestClient<Db>
declare const flag: boolean

// ---- POST: any object is the body
db.rpc('body', {})
db.rpc('body', { a: 1 })
db.rpc('body', { a: 1, b: [1, 2] })
db.rpc('body', { '': { a: 1 } })
db.rpc('body')
db.rpc('body', undefined, { count: 'exact' })
db.rpc('body', {}, { count: 'exact' })
db.rpc('body', { a: 1 }, { get: false })
db.rpc('both', {})
db.rpc('both', { a: 1 })
db.rpc('both', { n: 1 })

// ---- a default value on the unnamed parameter does not stop it taking the body
db.rpc('body_default')
db.rpc('body_default', {})
db.rpc('body_default', { a: 1 })
db.rpc('body_default', { a: 1 }, { count: 'exact' })
// @ts-expect-error 'a' does not exist in type
db.rpc('body_default', { a: 1 }, { get: true })
db.rpc('body_default', { '': { a: 1 } })

// ---- GET and HEAD name the parameter
// @ts-expect-error no overload of 'body' takes no arguments
db.rpc('body', {}, { get: true })
// @ts-expect-error 'a' does not exist in type
db.rpc('body', { a: 1 }, { get: true })
// @ts-expect-error no overload of 'body' takes no arguments
db.rpc('body', {}, { head: true })
// @ts-expect-error 'a' does not exist in type
db.rpc('body', { a: 1 }, { get: flag })
db.rpc('body', { '': 'x' }, { get: true })

// ---- what is no body is still refused
// @ts-expect-error no overload of 'text' takes no arguments
db.rpc('text', {})
// @ts-expect-error 'a' does not exist in type
db.rpc('text', { a: 1 })
// @ts-expect-error no overload of 'text' takes no arguments
db.rpc('text')
// @ts-expect-error no overload of 'named' takes no arguments
db.rpc('named', {})
// @ts-expect-error 'a' does not exist in type
db.rpc('named', { a: 1 })
// @ts-expect-error no overload of 'xml' takes no arguments
db.rpc('xml', {})
// @ts-expect-error 'a' does not exist in type
db.rpc('xml', { a: 1 })
// @ts-expect-error no overload of 'xml' takes no arguments
db.rpc('xml')
db.rpc('xml', { '': '<a/>' })
db.rpc('text', { '': 'x' })
db.rpc('named', { n: 1 })

// ---- a finite union of names is checked against each name's own overloads: one name's body does not take the
// arguments of another
// @ts-expect-error 'a' does not exist in type
db.rpc(flag ? 'body' : 'named', { a: 1 })
// @ts-expect-error 'a' does not exist in type
db.rpc(flag ? 'named' : 'body', { a: 1 })
// @ts-expect-error 'a' does not exist in type
db.rpc(flag ? 'body' : 'text', { a: 1 })
// @ts-expect-error 'a' does not exist in type
db.rpc(flag ? 'body' : 'xml', { a: 1 })
db.rpc(flag ? 'body' : 'named', { n: 1 })
db.rpc(flag ? 'body' : 'body_default', { a: 1 })
db.rpc(flag ? 'body' : 'both', { a: 1 })
db.rpc(flag ? 'body' : 'both', {})
