import { StorageClient } from '../src/index'

type FileBody = Parameters<ReturnType<StorageClient['from']>['upload']>[1]

describe.each(['upload', 'update', 'signed'] as const)(
  '%s multipart uploads drop conflicting Content-Type headers',
  (operation) => {
    const bytes = Buffer.from('multipart payload')

    test.each([
      ['a client-level header', { 'Content-Type': 'application/json' }, undefined],
      [
        'an option-level header',
        { 'Content-Type': 'application/json' },
        { headers: { 'content-type': 'text/plain' } },
      ],
    ])(
      'removes %s so fetch can set the multipart boundary',
      async (_, clientHeaders, fileOptions) => {
        const fetchMock = jest.fn().mockResolvedValue(
          new Response(JSON.stringify({ Id: 'id', Key: 'bucket/sample.bin' }), {
            headers: { 'content-type': 'application/json' },
          })
        )
        const files = new StorageClient(
          'http://localhost/storage/v1',
          clientHeaders,
          fetchMock
        ).from('bucket')

        const payload: FileBody = new Blob([bytes], { type: 'text/plain' })
        const result =
          operation === 'upload'
            ? await files.upload('sample.bin', payload, fileOptions)
            : operation === 'update'
              ? await files.update('sample.bin', payload, fileOptions)
              : await files.uploadToSignedUrl('sample.bin', 'token', payload, fileOptions)

        expect(result.error).toBeNull()
        const [url, init] = fetchMock.mock.calls[0]
        const request = new Request(url, init)
        expect(request.headers.get('content-type')).toMatch(/^multipart\/form-data; boundary=/)
        const parsed = await new Response(await request.arrayBuffer(), {
          headers: request.headers,
        }).formData()
        expect(parsed.getAll('').length + parsed.getAll('file').length).toBeGreaterThan(0)
      }
    )
  }
)
