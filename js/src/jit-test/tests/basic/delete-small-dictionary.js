// Deleting properties of objects with few enough properties for a linear
// search, and of objects that grow past that or shrink below it.

function make(n) {
  const o = {};
  for (let i = 0; i < n; i++) {
    o["p" + i] = i;
  }
  return o;
}

function check(o, expected) {
  assertEq(Object.keys(o).join(), expected.map(i => "p" + i).join());
  for (let i = 0; i < 40; i++) {
    const has = expected.includes(i);
    assertEq("p" + i in o, has);
    assertEq(Object.hasOwn(o, "p" + i), has);
    assertEq(o["p" + i], has ? i : undefined);
  }
}

const range = n => Array.from({ length: n }, (_, i) => i);

for (const n of [1, 2, 7, 8, 9, 15, 16, 17, 24, 25, 33]) {
  // One property at each position, then add it again.
  for (let i = 0; i < n; i++) {
    const o = make(n);
    assertEq(delete o["p" + i], true);
    assertEq(delete o["p" + i], true);
    const left = range(n).filter(j => j !== i);
    check(o, left);
    o["p" + i] = i;
    check(o, [...left, i]);
  }

  // All of them, in different orders, so that the maps get compacted.
  for (const order of [
    range(n),
    range(n).reverse(),
    range(n).sort((a, b) => (a % 3) - (b % 3) || a - b),
  ]) {
    const o = make(n);
    let left = range(n);
    for (const i of order) {
      delete o["p" + i];
      left = left.filter(j => j !== i);
      check(o, left);
    }
    o.p5 = 5;
    check(o, [5]);
  }

  // A GC discards the tables.
  const o = make(n);
  delete o.p0;
  gc();
  o.p30 = 30;
  delete o["p" + (n - 1)];
  gc();
  const left = range(n).slice(1, -1);
  check(o, n > 30 ? left : [...left, 30]);
}

// Grow a dictionary object after a deletion, then shrink it again.
{
  const o = make(5);
  delete o.p2;
  let left = [0, 1, 3, 4];
  for (let i = 5; i < 40; i++) {
    o["p" + i] = i;
    left.push(i);
    check(o, left);
  }
  while (left.length) {
    const [i] = left.splice(left.length >> 1, 1);
    delete o["p" + i];
    check(o, left);
  }
}

// Accessors, non-configurable properties, frozen objects and symbols.
{
  const sym = Symbol();
  const o = { a: 1, get b() { return this.a; }, [sym]: 3, d: 4 };
  delete o.a;
  assertEq(o.b, undefined);
  delete o.b;
  o.b = 5;
  assertEq(o.b, 5);
  assertEq(Object.getOwnPropertyDescriptor(o, "b").writable, true);
  delete o[sym];
  assertEq(sym in o, false);
  Object.defineProperty(o, "d", { configurable: false });
  assertEq(Reflect.deleteProperty(o, "d"), false);
  assertEq(o.d, 4);
  Object.freeze(o);
  assertEq(Reflect.deleteProperty(o, "b"), false);
  assertEq(Object.isFrozen(o), true);
}
