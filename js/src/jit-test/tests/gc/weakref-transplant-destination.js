// WeakRefs and FinalizationRegistries keep a live target that is transplanted
// to another compartment, whichever compartment they are in themselves.

for (const where of ["source", "destination", "third"]) {
  const source = globalThis;
  const destination = newGlobal({newCompartment: true});
  const third = newGlobal({newCompartment: true});
  const home = {source, destination, third}[where];

  const {object, transplant} = transplantableObject();
  home.target = object;
  home.eval(`
    var ref = new WeakRef(target);
    var registry = new FinalizationRegistry(() => {});
    registry.register(target, 1, target);
  `);

  transplant(destination);

  object.x = 42;
  assertEq(home.eval("target.x"), 42);
  assertEq(home.eval("ref.deref() === target"), true);
  gc();
  assertEq(home.eval("ref.deref() === target"), true);
  assertEq(home.eval("registry.unregister(target)"), true);
}
