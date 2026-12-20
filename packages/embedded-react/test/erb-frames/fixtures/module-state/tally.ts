// A `let` and an object with methods from another file.
export let total = 0;

export function add(amount: number) {
  total += amount;
}

export const tally = {
  entries: 0,
  record() {
    this.entries += 1;
    return this.entries;
  },
};
