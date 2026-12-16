// Hand-written stand-in for what the mapper emits for the schema `emb` when the project declares embed claims
// (`embeds` of an overrides file, see the comments on each select): a claim says a to-one embed the planner cannot
// prove present is present, so the printed row has no `| null` for it. Everything else is what the planner proves.
// The consumer widens that row by what a request does afterwards (a filter on an embedded column, a limit or a range
// on the embed): a claim never overrides it, for a claim is about the rows the database holds, not the rows a request
// keeps.
import type { SupabaseColumnType } from '../../../src/index'

type PgrstObject<R> = [R] extends [unknown]
  ? { [K in keyof R as K extends string ? `${K}` : K]: R[K] }
  : never

declare global {
  interface SupabaseDatabase {
    emb: {
      Tables: {
        branches: {
          Row: { id: SupabaseColumnType<'emb.branches.id', number> }
          Insert: { id?: SupabaseColumnType<'emb.branches.id', number> }
          Update: { id?: SupabaseColumnType<'emb.branches.id', number> }
          FactColumns: 'id'
          Relationships: []
        }
        pets: {
          Row: { id: SupabaseColumnType<'emb.pets.id', number> }
          Insert: { id?: SupabaseColumnType<'emb.pets.id', number> }
          Update: { id?: SupabaseColumnType<'emb.pets.id', number> }
          FactColumns: 'id'
          Relationships: []
        }
      }
      Views: {
        projects: {
          Row: { name: SupabaseColumnType<'emb.projects.name', string> }
          FactColumns: 'name'
          Relationships: []
        }
      }
      Functions: {}
      Enums: {}
    }
  }

  interface SupabaseSelects {
    // a view is the target: the planner cannot prove the row exists, the claim on branches -> projects says it does
    'r|emb|branches|id, project:projects(name)': {
      row: PgrstObject<{
        id: SupabaseColumnType<'emb.branches.id', number>
        project: PgrstObject<{ name: SupabaseColumnType<'emb.projects.name', string> }>
      }>
      base: 'inherit'
      sources: { id: 'id' }
      embeds: {
        project: {
          path: ['project']
          rels: ['projects']
          outputs: [['project']]
          join: 'left'
          cardinality: 'one'
        }
      }
    }
    // an `!inner` descendant: the claim on pets -> owners lists it under `requires`, so the owner is present, with its
    // cars (an owner without one drops out of the join, and the pet with it)
    'r|emb|pets|id, owner:owners(id, cars:cars!inner(id))': {
      row: PgrstObject<{
        id: SupabaseColumnType<'emb.pets.id', number>
        owner: PgrstObject<{
          id: SupabaseColumnType<'emb.owners.id', number>
          cars: PgrstObject<{ id: SupabaseColumnType<'emb.cars.id', number> }>[]
        }>
      }>
      base: 'inherit'
      sources: { id: 'id' }
      embeds: {
        owner: {
          path: ['owner']
          rels: ['owners']
          outputs: [['owner']]
          join: 'left'
          cardinality: 'one'
        }
        'owner.cars': {
          path: ['owner', 'cars']
          rels: ['owners', 'cars']
          outputs: [['owner', 'cars']]
          join: 'inner'
          cardinality: 'many'
        }
      }
    }
    // the `!inner` descendant is a computed relationship (`owner_plan(owner)`, a function of the owner's row): the claim
    // lists it as `public.owner_plan(public.owners)`, and the printed row is the same as for a foreign key
    'r|emb|pets|id, owner:owners(id, plans:owner_plan!inner(id))': {
      row: PgrstObject<{
        id: SupabaseColumnType<'emb.pets.id', number>
        owner: PgrstObject<{
          id: SupabaseColumnType<'emb.owners.id', number>
          plans: PgrstObject<{ id: SupabaseColumnType<'emb.plans.id', number> }>[]
        }>
      }>
      base: 'inherit'
      sources: { id: 'id' }
      embeds: {
        owner: {
          path: ['owner']
          rels: ['owners']
          outputs: [['owner']]
          join: 'left'
          cardinality: 'one'
        }
        'owner.plans': {
          path: ['owner', 'plans']
          rels: ['owners', 'owner_plan']
          outputs: [['owner', 'plans']]
          join: 'inner'
          cardinality: 'many'
        }
      }
    }
    // two `!inner` to-many descendants, one below the other
    'r|emb|pets|id, owner:owners(id, cars:cars!inner(id, wheels:wheels!inner(id)))': {
      row: PgrstObject<{
        id: SupabaseColumnType<'emb.pets.id', number>
        owner: PgrstObject<{
          id: SupabaseColumnType<'emb.owners.id', number>
          cars: PgrstObject<{
            id: SupabaseColumnType<'emb.cars.id', number>
            wheels: PgrstObject<{ id: SupabaseColumnType<'emb.wheels.id', number> }>[]
          }>[]
        }>
      }>
      base: 'inherit'
      sources: { id: 'id' }
      embeds: {
        owner: {
          path: ['owner']
          rels: ['owners']
          outputs: [['owner']]
          join: 'left'
          cardinality: 'one'
        }
        'owner.cars': {
          path: ['owner', 'cars']
          rels: ['owners', 'cars']
          outputs: [['owner', 'cars']]
          join: 'inner'
          cardinality: 'many'
        }
        'owner.cars.wheels': {
          path: ['owner', 'cars', 'wheels']
          rels: ['owners', 'cars', 'wheels']
          outputs: [['owner', 'cars', 'wheels']]
          join: 'inner'
          cardinality: 'many'
        }
      }
    }
    // the same select with a left-joined to-many descendant: the claim has nothing to list
    'r|emb|pets|id, owner:owners(id, cars:cars(id))': {
      row: PgrstObject<{
        id: SupabaseColumnType<'emb.pets.id', number>
        owner: PgrstObject<{
          id: SupabaseColumnType<'emb.owners.id', number>
          cars: PgrstObject<{ id: SupabaseColumnType<'emb.cars.id', number> }>[]
        }>
      }>
      base: 'inherit'
      sources: { id: 'id' }
      embeds: {
        owner: {
          path: ['owner']
          rels: ['owners']
          outputs: [['owner']]
          join: 'left'
          cardinality: 'one'
        }
        'owner.cars': {
          path: ['owner', 'cars']
          rels: ['owners', 'cars']
          outputs: [['owner', 'cars']]
          join: 'left'
          cardinality: 'many'
        }
      }
    }
    // an `!inner` to-many embed at the root: the pets without a car are not in the response at all
    'r|emb|pets|id, cars:cars!inner(id)': {
      row: PgrstObject<{
        id: SupabaseColumnType<'emb.pets.id', number>
        cars: PgrstObject<{ id: SupabaseColumnType<'emb.cars.id', number> }>[]
      }>
      base: 'inherit'
      sources: { id: 'id' }
      embeds: {
        cars: {
          path: ['cars']
          rels: ['cars']
          outputs: [['cars']]
          join: 'inner'
          cardinality: 'many'
        }
      }
    }
  }

  interface SupabaseOperands {
    'r|emb|branches|id, project:projects(name)|project.name': {
      type: SupabaseColumnType<'emb.projects.name', string>
      embed: ['project']
    }
    'r|emb|pets|id, owner:owners(id, cars:cars!inner(id))|owner.cars.id': {
      type: SupabaseColumnType<'emb.cars.id', number>
      embed: ['owner', 'cars']
    }
    'r|emb|pets|id, owner:owners(id, plans:owner_plan!inner(id))|owner.plans.id': {
      type: SupabaseColumnType<'emb.plans.id', number>
      embed: ['owner', 'plans']
    }
    'r|emb|pets|id, owner:owners(id, cars:cars!inner(id, wheels:wheels!inner(id)))|owner.cars.wheels.id': {
      type: SupabaseColumnType<'emb.wheels.id', number>
      embed: ['owner', 'cars', 'wheels']
    }
    'r|emb|pets|id, owner:owners(id, cars:cars(id))|owner.cars.id': {
      type: SupabaseColumnType<'emb.cars.id', number>
      embed: ['owner', 'cars']
    }
    'r|emb|pets|id, cars:cars!inner(id)|cars.id': {
      type: SupabaseColumnType<'emb.cars.id', number>
      embed: ['cars']
    }
  }
}

export {}
