// The async parents of a fulfilled async module are executed, however long the
// chain is.

let resolveLeaf;
globalThis.blocker = new Promise(resolve => { resolveLeaf = resolve; });

registerModule("m0", parseModule("await blocker;"));
let first = import("m0");

const length = 20000;
let last;
for (let i = 1; i <= length; i++) {
  registerModule(`m${i}`, parseModule(`import "m${i - 1}";`));
  last = import(`m${i}`);
  drainJobQueue();
}

const results = [];
first.then(() => results.push("first"));
last.then(() => results.push("last"));
resolveLeaf();
drainJobQueue();
assertEq(results.join(), "first,last");
