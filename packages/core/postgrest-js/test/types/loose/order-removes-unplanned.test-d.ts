import { supabase } from '../client'
import type { Data, Equal, Expect } from '../helpers'

// an order of an embed by a column the planner has no entry for (the loose policy lets it through) may be a field that
// removes the row: the embed is widened. A column it planned as one that removes nothing is not (common/59).
const unplanned = supabase
  .from('messages')
  .select('id, channels(id)')
  .order('not_planned', { referencedTable: 'channels' })
type _L1 = Expect<Equal<Data<typeof unplanned>, { id: number; channels: { id: number } | null }[]>>
const planned = supabase
  .from('messages')
  .select('id, channels(id)')
  .order('slug', { referencedTable: 'channels' })
type _L2 = Expect<Equal<Data<typeof planned>, { id: number; channels: { id: number } }[]>>
