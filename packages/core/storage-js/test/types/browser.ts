import { StorageClient } from '../../dist/index.mjs'

declare const storage: StorageClient
declare const stream: ReadableStream<Uint8Array>

const bucket = storage.from('uploads')
void bucket.upload('file', new Blob())
void bucket.update('file', new Uint8Array([1]))
void bucket.uploadToSignedUrl('file', 'token', stream)

// @ts-expect-error Upload requires a supported body.
void bucket.upload('file', 42)
// @ts-expect-error Update requires a supported body.
void bucket.update('file', 42)
// @ts-expect-error Signed upload requires a supported body.
void bucket.uploadToSignedUrl('file', 'token', 42)
