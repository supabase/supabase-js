/**
 * Where each request first warned, by the position its effect takes (the end of a call, the start of anything else):
 * what is found out about a request from there on is no finding, and a finding that takes effect before stands. The one
 * rule of the scanner, which names a request by the call that created it, and of the generator, which names it by the id
 * of the coverage entries it grades (`CoverageEntry.request`).
 */
export class WarnedRequests<K> {
  private readonly firsts = new Map<K, number>()

  warn(request: K, at: number): void {
    this.firsts.set(request, Math.min(at, this.firsts.get(request) ?? at))
  }

  /** Where `request` first warned, if it did */
  first(request: K): number | undefined {
    return this.firsts.get(request)
  }

  /** Whether `request` has not warned at or before `at`: what is found out about it there is a finding */
  unwarned(request: K | undefined, at: number): boolean {
    return request === undefined || (this.firsts.get(request) ?? Infinity) > at
  }
}
