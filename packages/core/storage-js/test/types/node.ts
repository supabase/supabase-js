import { Buffer } from 'node:buffer'
import { Readable } from 'node:stream'

import { StorageClient } from '../../dist/index.cjs'

declare const storage: StorageClient
declare const stream: NodeJS.ReadableStream

const bucket = storage.from('uploads')
void bucket.upload('file', Buffer.from('data'))
void bucket.update('file', stream)
void bucket.uploadToSignedUrl('file', 'token', Readable.from(['data']))
