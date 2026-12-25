// The rejection of an async module reaches all of its async parents, however
// long the chain is.

let rejectLeaf;
globalThis.blocker = new Promise((_, reject) => { rejectLeaf = reject; });

registerModule("m0", parseModule("await blocker;"));
let first = import("m0");

const length = 20000;
let last;
for (let i = 1; i <= length; i++) {
  registerModule(`m${i}`, parseModule(`import "m${i - 1}";`));
  last = import(`m${i}`);
  last.catch(() => {});
  drainJobQueue();
}

const results = [];
first.catch(e => results.push(e));
last.catch(e => results.push(e));
rejectLeaf("rejected");
drainJobQueue();
assertEq(results.join(), "rejected,rejected");
