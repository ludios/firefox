// clearKeptObjects() must clear the lists of all zones, each time that one of
// them has kept an object since the last call.

const zones = [];
for (let i = 0; i < 4; i++) {
  const g = newGlobal({ newCompartment: true });
  g.eval(`
    let ref;
    function create() { ref = new WeakRef({}); }
    function isAlive() { return ref.deref() !== undefined; }
  `);
  zones.push(g);
}

function collect() {
  clearKeptObjects();
  gc();
}

// Nothing has been kept yet.
collect();

for (let round = 0; round < 3; round++) {
  // One zone at a time.
  for (const g of zones) {
    g.create();
    gc();
    assertEq(g.isAlive(), true);
    // isAlive() has kept the object again.
    gc();
    assertEq(g.isAlive(), true);
    collect();
    assertEq(g.isAlive(), false);
  }

  // All zones at once.
  zones.forEach(g => g.create());
  gc();
  assertEq(zones.every(g => g.isAlive()), true);
  collect();
  assertEq(zones.some(g => g.isAlive()), false);

  // Clearing twice, and with nothing to clear.
  clearKeptObjects();
  collect();
}
