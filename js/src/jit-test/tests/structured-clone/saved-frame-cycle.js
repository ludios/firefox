const scope = {scope: "DifferentProcess"};

const savedFrame = [
  0xffff0016ffff0018n,  // SCTAG_SAVED_FRAME_OBJECT, SCTAG_NULL_JSPRINCIPALS
  0xffff000200000000n,  // mutedErrors
  0xffff000480000000n,  // source
  0xffff000300000001n,  // line
  0xffff000300000001n,  // column
  0xffff000000000000n,  // functionDisplayName
  0xffff000000000000n,  // asyncCause
];
const array = 0xffff000700000002n;
const index = i => 0xffff000300000000n | BigInt(i);
const backReference = i => 0xffff000d00000000n | BigInt(i);
const nullParent = 0xffff000000000000n;
const endOfKeys = 0xffff001300000000n;

function read(...data) {
  const clone = serialize(null, undefined, scope);
  clone.clonebuffer = new BigUint64Array([0xfff1000000000002n, ...data]).buffer;
  return deserialize(clone, scope);
}

function assertCyclic(...data) {
  let ex = null;
  try {
    read(...data);
  } catch (e) {
    ex = e;
  }
  assertEq(ex?.message.includes("cyclic SavedFrame parents"), true);
}

// A frame that is its own parent, two frames that are each other's parent, and
// such a pair as the parent of a third frame.
assertCyclic(...savedFrame, backReference(0), endOfKeys);
assertCyclic(...savedFrame, ...savedFrame, backReference(0), endOfKeys,
             endOfKeys);
assertCyclic(...savedFrame, ...savedFrame, ...savedFrame, backReference(1),
             endOfKeys, endOfKeys, endOfKeys);

// Two frames can have the same parent.
const [a, b] = read(array,
                    index(0), ...savedFrame,
                    ...savedFrame, nullParent, endOfKeys, endOfKeys,
                    index(1), ...savedFrame, backReference(2), endOfKeys,
                    endOfKeys);
assertEq(a.parent, b.parent);
assertEq(a.parent.parent, null);
