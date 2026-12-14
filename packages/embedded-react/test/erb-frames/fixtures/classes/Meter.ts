// A class and an instance of it from a file of their own.
export class Meter {
  private level: number;
  readonly unit = 'kPa';

  constructor(start: number) {
    this.level = start;
  }

  add(by: number) {
    this.level += by;
  }

  get reading() {
    return this.level + ' ' + this.unit;
  }
}

export const meter = new Meter(10);
