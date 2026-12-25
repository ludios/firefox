// Many objects with the same keys, and objects that differ from the previous
// ones in one way: their keys, the order, or the kind of property.

load(libdir + "asserts.js");

function check(make, makeCopy = make) {
  let numbers = Array.from({length: 40}, (_, i) => i);
  let value = numbers.map(makeCopy);
  let copy = deserialize(serialize(numbers.map(make)));
  assertEq(copy.length, value.length);
  for (let i = 0; i < value.length; i++) {
    assertDeepEq(copy[i], value[i]);
    assertEq(Object.keys(copy[i]).join(), Object.keys(value[i]).join());
    for (let key of Object.keys(copy[i])) {
      let {writable, enumerable, configurable} =
        Object.getOwnPropertyDescriptor(copy[i], key);
      assertEq(writable && enumerable && configurable, true);
    }
  }
}

let long = "k".repeat(300);
let keys = ["a", "bc", "d\xe9", "\u1234", "eightcha", "ninechars", "", long];

check(i => ({id: i, url: "https://example.com/" + i, title: "\u1234" + i}));
check(i => Object.fromEntries(keys.map((key, j) => [key, i * j])));
check(i => Object.fromEntries(keys.slice(i % 8).map(key => [key, key])));
check(i => (i % 3 ? {a: i, b: 1} : {b: 1, a: i}));
check(i => (i % 5 ? {a: i, b: 1} : {a: i, bb: 1, c: 2}));
check(i => ({a: {a: {a: i, b: [i, {a: 1, b: 2}]}, b: i}, b: {}, c: []}));
check(i => ({a: i, [i % 4]: "index", b: 1.5, "-1": 2, "4294967295": 3}));
check(i => ({a: i, ["__proto__"]: 1, constructor: 2}));
check(i => Object.assign([1, , 3], {a: i, length: 5, b: {a: i}}));
check(i => {
  let obj = {a: i, b: i, c: i, d: i};
  delete obj[["a", "b", "x"][i % 3]];
  return obj;
});
check(i => Object.fromEntries(Array.from({length: 600}, (_, j) => ["k" + j, i])));

// Keys that were read as a value before.
let shared = {key: 1};
check(i => ({v: "key", key: shared, other: shared, k: i}));

// Properties that can't be read without running script, and those that an
// earlier getter adds or removes.
check(i => ({a: i, get b() { return i; }, c: {get d() { return {a: i}; }}}),
      i => ({a: i, b: i, c: {d: {a: i}}}));
{
  let value = {
    a: 1,
    get b() { delete this.c; this.e = 1; return {a: 2}; },
    c: 3,
    d: 4,
  };
  let copy = deserialize(serialize([value]))[0];
  assertEq(Object.keys(copy).join(), "a,b,d");
}
{
  let value = [1, 2, 3];
  Object.defineProperty(value, 0, {get() { value.length = 2; return 0; }});
  assertDeepEq(deserialize(serialize(value)), [0, 2, ,]);
}

// Reading adds the properties itself, whatever the prototype has.
Object.defineProperty(Object.prototype, "setter", {
  set() { throw new Error("called"); },
  configurable: true,
});
Object.defineProperty(Object.prototype, "readonly", {value: 1, configurable: true});
check(i => {
  let obj = {a: i};
  Object.defineProperty(obj, "setter",
    {value: i, writable: true, enumerable: true, configurable: true});
  Object.defineProperty(obj, "readonly",
    {value: i, writable: true, enumerable: true, configurable: true});
  return obj;
});
delete Object.prototype.setter;
delete Object.prototype.readonly;

// The same objects while the garbage collector moves them.
gczeal(14, 50);
check(i => ({id: i, name: "name" + i, more: {id: i, list: [{id: i}]}}));
gczeal(0);
