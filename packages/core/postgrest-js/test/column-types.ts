import { z } from 'zod'

export const CustomUserDataTypeSchema = z.object({
  foo: z.object({
    bar: z.object({ nested: z.string() }),
    baz: z.string(),
  }),
  bar: z.object({
    baz: z.number(),
  }),
  en: z.enum(['ONE', 'TWO', 'THREE']),
  record: z.record(z.string(), z.unknown()).nullable(),
  recordNumber: z.record(z.number(), z.unknown()).nullable(),
})

export type CustomUserDataType = z.infer<typeof CustomUserDataTypeSchema>
