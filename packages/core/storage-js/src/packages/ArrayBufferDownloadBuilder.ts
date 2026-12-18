import { isStorageError } from '../lib/common/errors'
import { DownloadResult } from '../lib/types'

export default class ArrayBufferDownloadBuilder implements Promise<DownloadResult<ArrayBuffer>> {
  readonly [Symbol.toStringTag]: string = 'ArrayBufferDownloadBuilder'
  private promise: Promise<DownloadResult<ArrayBuffer>> | null = null

  constructor(
    private downloadFn: () => Promise<Response>,
    private shouldThrowOnError: boolean
  ) {}

  then<TResult1 = DownloadResult<ArrayBuffer>, TResult2 = never>(
    onfulfilled?: ((value: DownloadResult<ArrayBuffer>) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null
  ): Promise<TResult1 | TResult2> {
    return this.getPromise().then(onfulfilled, onrejected)
  }

  catch<TResult = never>(
    onrejected?: ((reason: any) => TResult | PromiseLike<TResult>) | null
  ): Promise<DownloadResult<ArrayBuffer> | TResult> {
    return this.getPromise().catch(onrejected)
  }

  finally(onfinally?: (() => void) | null): Promise<DownloadResult<ArrayBuffer>> {
    return this.getPromise().finally(onfinally)
  }

  private getPromise(): Promise<DownloadResult<ArrayBuffer>> {
    if (!this.promise) {
      this.promise = this.execute()
    }
    return this.promise
  }

  private async execute(): Promise<DownloadResult<ArrayBuffer>> {
    try {
      const result = await this.downloadFn()

      return {
        data: await result.arrayBuffer(),
        error: null,
      }
    } catch (error) {
      if (this.shouldThrowOnError) {
        throw error
      }

      if (isStorageError(error)) {
        return { data: null, error }
      }

      throw error
    }
  }
}
