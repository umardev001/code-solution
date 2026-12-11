/** Server clock. Tests can move it forward (POST /__test__/clock) to check expiry rules. */
export class Clock {
  private offset = 0;
  now(): number {
    return Date.now() + this.offset;
  }
  advance(ms: number): number {
    this.offset += ms;
    return this.now();
  }
  reset(): void {
    this.offset = 0;
  }
}
