// Debugger.Object.prototype.getPromiseReactions leaves out suspended
// self-hosted functions. A handler on their frames could get at internal state.

const g = newGlobal({newCompartment: true});
const dbg = new Debugger();
const gw = dbg.addDebuggee(g);

g.eval(`
  var resolve, done = false;
  var promise = new Promise(r => { resolve = r; });
  var stack = new AsyncDisposableStack();
  stack.defer(() => promise);
  stack.disposeAsync().then(() => { done = true; });

  async function user() {
    await promise;
  }
  user();
`);

const reactions = gw.makeDebuggeeValue(g.promise).getPromiseReactions();
assertEq(reactions.length, 1);
assertEq(reactions[0] instanceof Debugger.Frame, true);
assertEq(reactions[0].callee.name, 'user');

// The self-hosted function still runs to its end.
g.resolve();
drainJobQueue();
assertEq(g.done, true);
