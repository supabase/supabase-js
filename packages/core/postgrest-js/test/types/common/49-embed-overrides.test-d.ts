import { supabase } from '../client'
import type { Data, Equal, Expect } from '../helpers'

// Embed claims, as the mapper prints them (fixture/embed-overrides.d.ts): a claim removes the null of a to-one embed the
// planner cannot prove present from the printed row. What a request then does to the embed is the consumer's to say:
// a filter on an embedded column, a limit or a range on the embed, takes rows away, and no claim overrides that.
const emb = supabase.schema('emb')

type Branch = { id: number; project: { name: string } }
type Pet = { id: number; owner: { id: number; cars: { id: number }[] } }
type BranchWide = { id: number; project: { name: string } | null }
type PetWide = { id: number; owner: { id: number; cars: { id: number }[] } | null }
type PetPlans = { id: number; owner: { id: number; plans: { id: number }[] } }
type PetPlansWide = { id: number; owner: { id: number; plans: { id: number }[] } | null }

// ---- the printed row: the claim removed the null
const view = emb.from('branches').select('id, project:projects(name)')
type _49a = Expect<Equal<Data<typeof view>, Branch[]>>

// ---- a claim does not override a filter on the embedded column, nor a limit or a range on the embed: each takes
// the embedded row away from the rows it does not keep
const filtered = view.eq('project.name', 'main')
type _49b = Expect<Equal<Data<typeof filtered>, BranchWide[]>>
const limited = emb
  .from('branches')
  .select('id, project:projects(name)')
  .limit(1, { referencedTable: 'project' })
type _49c = Expect<Equal<Data<typeof limited>, BranchWide[]>>
const ranged = emb
  .from('branches')
  .select('id, project:projects(name)')
  .range(0, 1, { referencedTable: 'project' })
type _49d = Expect<Equal<Data<typeof ranged>, BranchWide[]>>

// ---- an `!inner` to-many below a left to-one: a filter on the descendant removes the owner row that has no car
// matching it, and the pet's owner is null (the walk goes up through the inner join to the nearest left-joined one)
const nested = emb.from('pets').select('id, owner:owners(id, cars:cars!inner(id))')
type _49e = Expect<Equal<Data<typeof nested>, Pet[]>>
const nestedFiltered = nested.eq('owner.cars.id', 1)
type _49f = Expect<Equal<Data<typeof nestedFiltered>, PetWide[]>>

// ... through as many of them as there are
const deep = emb
  .from('pets')
  .select('id, owner:owners(id, cars:cars!inner(id, wheels:wheels!inner(id)))')
const deepFiltered = deep.eq('owner.cars.wheels.id', 1)
type _49g = Expect<
  Equal<
    Data<typeof deepFiltered>,
    {
      id: number
      owner: { id: number; cars: { id: number; wheels: { id: number }[] }[] } | null
    }[]
  >
>

// ---- the `!inner` descendant a claim lists can be a computed relationship: the row and the walk are the same as for a
// foreign key
const computed = emb.from('pets').select('id, owner:owners(id, plans:owner_plan!inner(id))')
type _49j = Expect<Equal<Data<typeof computed>, PetPlans[]>>
const computedFiltered = computed.eq('owner.plans.id', 1)
type _49k = Expect<Equal<Data<typeof computedFiltered>, PetPlansWide[]>>

// ---- a left-joined to-many stops the walk: a filter on its column loses elements of the array, not the owner
const left = emb.from('pets').select('id, owner:owners(id, cars:cars(id))')
const leftFiltered = left.eq('owner.cars.id', 1)
type _49h = Expect<Equal<Data<typeof leftFiltered>, Pet[]>>

// ---- an `!inner` to-many at the root has no embed above it to turn null
const root = emb.from('pets').select('id, cars:cars!inner(id)').eq('cars.id', 1)
type _49i = Expect<Equal<Data<typeof root>, { id: number; cars: { id: number }[] }[]>>
