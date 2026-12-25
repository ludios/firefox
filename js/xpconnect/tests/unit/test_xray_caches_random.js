/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { AppConstants } = ChromeUtils.importESModule(
  "resource://gre/modules/AppConstants.sys.mjs"
);

// Runs random reads and changes in pages and in sandboxes, once with the caches
// for gets through Xrays and once without them, and compares descriptions of all
// results: the name of a function, the class of most objects. Also checks that
// these have no values of a page or of the other sandbox in a sandbox, and none
// of a sandbox in a page. This leaves out Xrays of plain objects, which do show
// the page's properties.
//
// XRAY_SEEDS=FIRST-LAST in the environment chooses the sequences. Better run
// several processes than one with more than 100 sequences, which get slower.

const PREF = "javascript.options.xray_caches";
const STEPS = 250;
// Readers are new functions in each phase of so many steps. After too many
// failures to attach a stub for changed objects, a function gets no more stubs.
const PHASE = 25;
const READERS = 5;
const ORIGINS = ["http://example.com/", "http://example.org/"];

const { gc, minorgc, startgc, gcslice } = Cu.getJSTestingFunctions();

const HTML = `
  <div id="d" title="t" class="c"></div><div id="e"></div><p id="p">text</p>
  <form id="f"><input id="n" name="n"></form><ul id="u"><li id="l"></ul>
  <a id="a" href="http://example.com/a"></a><svg id="g"><rect id="r"/></svg>
  <object id="o"></object><iframe id="i"></iframe>
  <style id="y">a { color: red } @media all { b { color: blue } }</style>`;

// Expressions for objects of a page. Xrays of plain objects and arrays show the
// page's own properties.
const OPEN_TARGETS = ["({ foo: 1 })", "[1, 2, 3]"];
const BUFFERS = [
  "new Uint8Array([1, 2, 3, 4])",
  "new Uint8Array([5, 6])",
  "new Float64Array([1.5, 2.5])",
  "new Uint32Array([1, 4294967295])",
  "new BigInt64Array(2)",
  "new Uint8Array(new ArrayBuffer(4, { maxByteLength: 16 }))",
];
const TARGETS = [
  ..."depfnulagroiy",
  "document",
  "document.body",
  "document.createTextNode('x')",
  "document.childNodes",
  "d.style",
  "d.classList",
  "d.attributes",
  "y.sheet.cssRules[0]",
  "y.sheet.cssRules[1]",
  "window",
  "Node.prototype",
  "Element.prototype",
  "HTMLElement.prototype",
  "HTMLDivElement.prototype",
  "Document.prototype",
  "EventTarget.prototype",
  "Object.prototype",
  "Uint8Array.prototype",
  "Object.getPrototypeOf(Uint8Array.prototype)",
  "Element",
  "HTMLDivElement",
  "PerformanceObserver",
  ...BUFFERS,
  "new Date(0)",
  "new Map()",
  "(function pageFunction() {})",
  "new Proxy({}, { get: () => 'PAGE', has: () => true })",
  ...OPEN_TARGETS,
];
const FIRST_BUFFER = TARGETS.indexOf(BUFFERS[0]);
const FIRST_PROTOTYPE = TARGETS.indexOf("Node.prototype");
const LAST_PROTOTYPE = TARGETS.indexOf("Object.prototype");
const CLOSED = TARGETS.length - OPEN_TARGETS.length;

// Assigning to these can change what others see legitimately.
const ATTRIBUTES = [
  "id",
  "className",
  "nodeType",
  "firstChild",
  "title",
  "hidden",
  "name",
  "tagName",
  "length",
  "origin",
  "closed",
  "document",
  "supportedEntryTypes",
  "ontouchstart",
];
const CALLS = {
  getAttribute: "'id'",
  hasAttributes: "",
  matches: "'div'",
  contains: "null",
  hasOwnProperty: "'foo'",
  toString: "",
  valueOf: "",
  item: "0",
  getPropertyValue: "'color'",
};
const NAMES = [
  ...ATTRIBUTES,
  ...Object.keys(CALLS),
  "getComputedStyle",
  "requestPointerLock",
  "AudioContext",
  "TouchEvent",
  "constructor",
  "Element",
  "HTMLDivElement",
  "Foo",
  "foo",
  "bar",
  "foo",
  "bar",
  "Symbol.toStringTag",
];

const isSymbol = name => name.includes(".");
const keyOf = name => (isSymbol(name) ? name : `"${name}"`);
const access = (object, name) => `${object}[${keyOf(name)}]`;

// Code for the global of each page and sandbox.
const SHARED = `
  var targets = [], protos = [], readers = {};
  var up = (object, steps) => {
    while (steps--) {
      object = Object.getPrototypeOf(object);
    }
    return object;
  };
  var readAll = (() => {
    const toString = Function.prototype.call.bind(Object.prototype.toString);
    function describe(value) {
      const index = targets.indexOf(value);
      if (index >= 0) {
        return "#" + index;
      }
      if (typeof value == "function") {
        return "function " + value.name;
      }
      if (typeof value != "object" || value === null) {
        return typeof value + " " + String(value);
      }
      return toString(value);
    }
    return (reader, expression, indexes, count, key, i) => {
      const results = [];
      const read = (readers[reader] ??=
        Function("x", "k", "i", "return " + expression));
      for (let n = 0; n < count; n++) {
        for (let at = 0; at < indexes.length; at++) {
          let result;
          try {
            result = describe(read(targets[indexes[at]], key, i));
          } catch (e) {
            result = "throws " + e;
          }
          if (n == 0) {
            results.push(result);
          } else if (result !== results[at]) {
            results.push("then " + n + ": " + result);
          }
        }
      }
      return results.join("; ");
    };
  })();`;

function makeRandom(seed) {
  return n => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), seed | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
}

function makeSequence(seed) {
  const random = makeRandom(seed);
  const pick = list => list[random(list.length)];
  const some = (n, f) => Array.from({ length: n }, f);

  // Few names and objects, so that many changes affect later reads.
  const names = some(2, () => pick(NAMES));
  const isAttribute = name => ATTRIBUTES.includes(name);
  const home = random(3) * TARGETS.length;
  const pool = some(4, () =>
    random(5) ? home + random(TARGETS.length) : random(3 * TARGETS.length)
  );
  if (random(3) == 0) {
    // Two elements of the same kind.
    pool.splice(0, 2, home, home + 1);
  }

  // Most steps have to do with one property of one object or its prototypes.
  let focus;
  const refocus = () => {
    const depths = [random(6), pick([0, 0, 1])];
    const changes = [random(8), random(8)];
    focus = { name: random(2), target: pick(pool), depths, changes };
  };
  const pickName = () => (random(4) ? names[focus.name] : pick(names));
  const pickChanged = () => (random(4) ? focus.target : pick(pool));
  const overridePrototypes = random(4) == 0;
  const other = pick(["content script", "expanded", "system"]);
  const kinds = ["content script", other];

  const makeReader = (value, at) => {
    const name = pick(names);
    const method = pick(Object.keys(CALLS));
    const plain = isSymbol(name) ? "Element" : name;
    const get = isSymbol(name) ? `[${name}]` : `.${name}`;
    if (at < names.length) {
      return isSymbol(names[at]) ? `x[${names[at]}]` : `x.${names[at]}`;
    }
    return pick([
      `x[k]`,
      `x[k]`,
      `x.${method}(${CALLS[method]})`,
      `x.${method}(${CALLS[method]})`,
      `typeof ${plain} == "undefined" ? undefined : ${plain}`,
      `typeof ${plain} == "undefined" ? undefined : ${plain}`,
      `typeof ${plain}`,
      `${keyOf(name)} in globalThis`,
      `getComputedStyle(x).position`,
      `x[i]`,
      `x[i]`,
      `x.length`,
      `x.length`,
      `k in x`,
      `${keyOf(name)} in x`,
      `Object.create(x)${get}`,
      `Reflect.get(x, k, targets[0])`,
      `({ __proto__: x, f() { return super${get}; } }).f()`,
      `Object.getPrototypeOf(x)`,
      `Object.getOwnPropertyDescriptor(x, k)?.value`,
      isAttribute(name) ? `x${get}` : `x${get} = ${value}`,
    ]);
  };

  // What pages do to their objects and sandboxes to their Xrays.
  const makeChange = (value, target) => {
    const name = pickName();
    // The object itself or one of its prototypes.
    const depth = random(4) ? pick(focus.depths) : random(6);
    const object = `up(targets[${target}], ${depth})`;
    const property = access(object, name);
    const define = descriptor =>
      `Object.defineProperty(${object}, ${keyOf(name)}, ` +
      `{ configurable: true, enumerable: true, ${descriptor} })`;
    const prototypes = [
      `{ [${keyOf(name)}]: ${value} }`,
      `new Proxy({}, { get: () => ${value}, has: () => true })`,
      `null`,
    ];
    // Only instances get these, to avoid endless lookups in cyclic chains.
    if (depth == 0 && target % TARGETS.length < FIRST_PROTOTYPE) {
      const window = target - (target % TARGETS.length);
      const other =
        FIRST_PROTOTYPE + random(LAST_PROTOTYPE + 1 - FIRST_PROTOTYPE);
      prototypes.push(`targets[${window + other}]`, `protos[${target}]`);
    }
    const prototype = pick(prototypes);
    const assign = isAttribute(name)
      ? define(`value: ${value}, writable: true`)
      : `${property} = ${value}`;
    const attribute = pick(["id", "className", "tagName"]);
    const changes = [
      assign,
      assign,
      `${property} = ${isAttribute(name) ? `"n"` : value}`,
      define(`get() { return ${value}; }`),
      define(`get() { delete this[${keyOf(name)}]; return ${value}; }`),
      define(
        `get: Object.getOwnPropertyDescriptor(Element.prototype, ` +
          `"${attribute}")?.get`
      ),
      `delete ${property}`,
      overridePrototypes
        ? `Object.setPrototypeOf(${object}, ${prototype})`
        : `delete ${property}`,
    ];
    return changes[random(4) ? pick(focus.changes) : random(changes.length)];
  };

  // Different at each step, to notice when a read finds an older value.
  const makeValue = marker =>
    pick([`"${marker}"`, `function ${marker}() { return "${marker}"; }`]);

  const makeScriptChange = value => {
    const name = pickName();
    const target = pickChanged();
    if (random(4)) {
      return makeChange(value, target);
    }
    return pick([
      `Object.defineProperty(globalThis, ${keyOf(name)}, ` +
        `{ configurable: true, writable: true, value: ${value} })`,
      `delete globalThis[${keyOf(name)}]`,
      `Object.prototype.foo = ${value}`,
      `delete Object.prototype.foo`,
      isAttribute(name)
        ? `0`
        : `${access(`targets[${target}].wrappedJSObject`, name)} = "PAGE"`,
    ]);
  };

  const makePageChange = (target, marker) => {
    const buffer = `targets[${FIRST_BUFFER + random(BUFFERS.length)}]`;
    if (random(5)) {
      return makeChange(makeValue(marker), target);
    }
    return pick([
      `${buffer}[${random(6)}] = 7`,
      `${buffer}.buffer.resize(${random(17)})`,
      `structuredClone(0, { transfer: [${buffer}.buffer] })`,
      `d.setAttribute("id", "${pick(names)}")`,
      `f.innerHTML = "<input name=${pick(names)}>"`,
      `document.body.insertAdjacentHTML("beforeend",
        "<img name=${pick(names)} id=${pick(names)}>")`,
      `document.body.insertAdjacentHTML("beforeend",
        "<iframe name=${pick(names)}></iframe>")`,
    ]);
  };

  const readers = [`"SCRIPT0"`, `"SCRIPT1"`, `"PAGE"`].map(value =>
    some(READERS, (_, at) => makeReader(value, at))
  );
  const makeRead = (step, readers, indexes) => {
    const at = random(3) ? focus.name : random(READERS);
    return {
      reader: `${Math.floor(step / PHASE)}.${at}`,
      expression: readers[at],
      indexes,
      count: pick([1, 3, 20, 40]),
      key: pick(names),
      i: random(6),
    };
  };

  const steps = some(STEPS, (_, step) => {
    if (step % PHASE == 0) {
      refocus();
    }
    const at = random(100);
    const sandbox = random(4) ? 0 : 1;
    if (at < 45) {
      const indexes = some(pick([1, 1, 2, 4]), pickChanged);
      return { sandbox, ...makeRead(step, readers[sandbox], indexes) };
    }
    const window = random(3);
    if (at < 55) {
      const indexes = pool.map(index => index % TARGETS.length);
      return {
        window,
        ...makeRead(step, readers[2], indexes.slice(random(4))),
      };
    }
    if (at < 67) {
      const target = pickChanged();
      return {
        window: Math.floor(target / TARGETS.length),
        code: makePageChange(target % TARGETS.length, `PAGE${step}`),
      };
    }
    if (at < 92) {
      const code = makeScriptChange(makeValue(`SCRIPT${sandbox}_${step}`));
      return { sandbox, code };
    }
    return pick([
      {
        action: "adopt",
        args: [random(3), random(13) + window * TARGETS.length],
      },
      {
        action: "adopt",
        args: [random(3), random(13) + window * TARGETS.length],
      },
      { action: "togglePref", args: ["dom.pointer-lock.enabled"] },
      { action: "togglePref", args: ["dom.webaudio.enabled"] },
      { action: "toggleTouch", args: [window] },
      { action: "toggleTouch", args: [window] },
      { action: "load", args: [pick([0, 2])] },
      { action: "makeSandbox", args: [sandbox] },
      { action: "collect", args: [random(6)] },
      { action: "collect", args: [random(6)] },
      { action: "collect", args: [random(6)] },
    ]);
  });

  return { kinds, steps };
}

class World {
  browsers = [];
  windows = [];
  sandboxes = [];
  objects = [];

  constructor({ kinds }) {
    this.kinds = kinds;
    this.load(0);
    this.load(2);
    this.makeSandbox(0);
    this.makeSandbox(1);
  }

  close() {
    this.sandboxes.forEach(sandbox => Cu.nukeSandbox(sandbox));
    this.browsers.forEach(browser => browser.close());
  }

  // Loads window 0 and its frame, which is window 1, or window 2.
  load(at) {
    this.browsers[at] ??= Services.appShell.createWindowlessBrowser(false);
    const principal =
      Services.scriptSecurityManager.createContentPrincipalFromOrigin(
        ORIGINS[at / 2]
      );
    this.browsers[at].docShell.createAboutBlankDocumentViewer(
      principal,
      principal
    );
    const window = this.browsers[at].document.defaultView;
    this.setUp(at, window);
    if (at == 0) {
      this.setUp(1, window.document.getElementById("i").contentWindow);
    }
  }

  setUp(at, window) {
    this.windows[at] = window;
    window.document.body.innerHTML = HTML;
    window.eval(SHARED);
    window.eval(`targets = [${TARGETS}]`);
    window.eval(`protos = targets.map(Object.getPrototypeOf)`);
    const targets = window.wrappedJSObject.targets;
    for (let i = 0; i < TARGETS.length; i++) {
      this.objects[at * TARGETS.length + i] = Cu.unwaiveXrays(targets[i]);
    }
    this.sandboxes.forEach(sandbox => this.setTargets(sandbox, at));
  }

  makeSandbox(at) {
    if (this.sandboxes[at]) {
      Cu.nukeSandbox(this.sandboxes[at]);
    }
    const sandbox = Cu.Sandbox(
      this.kinds[at] == "system"
        ? Services.scriptSecurityManager.getSystemPrincipal()
        : ORIGINS,
      {
        sandboxPrototype: this.windows[0],
        sameZoneAs: this.windows[0],
        wantXrays: true,
        isWebExtensionContentScript: this.kinds[at] == "content script",
      }
    );
    this.sandboxes[at] = sandbox;
    Cu.evalInSandbox(SHARED, sandbox);
    this.windows.forEach((_, window) => this.setTargets(sandbox, window));
  }

  setTargets(sandbox, window) {
    for (let i = 0; i < TARGETS.length; i++) {
      const index = window * TARGETS.length + i;
      sandbox.targets[index] = this.objects[index];
    }
    Cu.evalInSandbox(`protos = targets.map(Object.getPrototypeOf)`, sandbox);
  }

  adopt(window, target) {
    this.windows[window].document.body.append(this.objects[target]);
  }

  togglePref(pref) {
    Services.prefs.setBoolPref(pref, !Services.prefs.getBoolPref(pref, true));
  }

  toggleTouch(window) {
    const { top } = this.windows[window].browsingContext;
    top.touchEventsOverride =
      top.touchEventsOverride == "enabled" ? "disabled" : "enabled";
  }

  collect(kind) {
    try {
      [
        () => minorgc(),
        () => gc(),
        () => gc(undefined, "shrinking"),
        () => Cu.forceCC(),
        () => startgc(1),
        () => gcslice(1000),
      ][kind]();
    } catch {
      // Whether a collection is in progress is a matter of timing.
    }
  }

  run(step) {
    const { window, sandbox, action, args, code } = step;
    if (action) {
      return this[action](...args);
    }
    const evaluate =
      sandbox === undefined
        ? source => this.windows[window].eval(source)
        : source => Cu.evalInSandbox(source, this.sandboxes[sandbox]);
    if (code) {
      return evaluate(`void (${code})`);
    }
    const { reader, expression, indexes, count, key, i } = step;
    return evaluate(
      `readAll("${reader}", ${JSON.stringify(expression)}, [${indexes}], ` +
        `${count}, ${keyOf(key)}, ${i})`
    );
  }
}

function runSequence(sequence) {
  const world = new World(sequence);
  const log = sequence.steps.map(step => {
    try {
      return String(world.run(step));
    } catch (e) {
      try {
        return `throws ${e}`;
      } catch {
        return "throws something without a name";
      }
    }
  });
  world.close();
  for (const pref of ["dom.pointer-lock.enabled", "dom.webaudio.enabled"]) {
    Services.prefs.clearUserPref(pref);
  }
  return log;
}

function findLeak({ steps }, log) {
  return steps.findIndex(({ window, sandbox, reader, indexes }, at) => {
    if (reader === undefined) {
      return false;
    }
    if (indexes.some(index => index % TARGETS.length >= CLOSED)) {
      return false;
    }
    if (window !== undefined) {
      return log[at].includes("SCRIPT");
    }
    return log[at].includes("PAGE") || log[at].includes(`SCRIPT${1 - sandbox}`);
  });
}

function describeSteps({ steps }, at, ...logs) {
  return steps
    .slice(Math.max(0, at - 12), at + 1)
    .map((step, i, { length }) => {
      const index = at + 1 - length + i;
      const results = logs.map(log => log[index]).join("\n    ");
      return `${index}: ${JSON.stringify(step)}\n    ${results}`;
    })
    .join("\n");
}

const SEEDS =
  Services.env.get("XRAY_SEEDS") || (AppConstants.DEBUG ? "1-3" : "1-8");
const [first, last = first] = SEEDS.split("-").map(Number);

// Links use the history service, which needs a profile.
do_get_profile();

add_task(function test_random_sequences() {
  Assert.lessOrEqual(first, last, "XRAY_SEEDS chooses at least one sequence");
  // The test never returns to the event loop.
  Services.prefs.setIntPref("dom.max_script_run_time", 0);
  registerCleanupFunction(() => {
    Services.prefs.clearUserPref("dom.max_script_run_time");
    Services.prefs.clearUserPref(PREF);
  });
  for (let seed = first; seed <= last; seed++) {
    const sequence = makeSequence(seed);
    Services.prefs.setBoolPref(PREF, false);
    const expected = runSequence(sequence);
    Services.prefs.setBoolPref(PREF, true);
    const cached = runSequence(sequence);

    const difference = expected.findIndex((result, i) => result !== cached[i]);
    if (difference >= 0) {
      info(describeSteps(sequence, difference, expected, cached));
    }
    Assert.equal(difference, -1, `seed ${seed}: the caches change nothing`);
    const leak = findLeak(sequence, cached);
    if (leak >= 0) {
      info(describeSteps(sequence, leak, cached));
    }
    Assert.equal(leak, -1, `seed ${seed}: no values leak`);
  }
});
