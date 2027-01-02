import { PostgrestClient } from '../src/index'

test.each(['insert', 'upsert'] as const)(
  '%s collects bulk columns in first-seen order',
  async (op) => {
    const fetch = jest.fn().mockResolvedValue(new Response(null, { status: 201 }))
    const client = new PostgrestClient('http://localhost/rest/v1', { fetch })

    await client.from('items')[op]([
      { id: 1, name: 'a' },
      { color: 'red', id: 2 },
    ])

    expect(new URL(fetch.mock.calls[0][0]).searchParams.get('columns')).toBe('"id","name","color"')
  }
)
