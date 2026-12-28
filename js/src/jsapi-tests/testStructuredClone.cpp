/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

#include "jsapi-tests/tests.h"

#include "mozilla/EndianUtils.h"

#include "builtin/TestingFunctions.h"
#include "js/ArrayBuffer.h"  // JS::{IsArrayBufferObject,GetArrayBufferLengthAndData,NewExternalArrayBuffer}
#include "js/GlobalObject.h"        // JS_NewGlobalObject
#include "js/PropertyAndElement.h"  // JS_GetProperty, JS_SetProperty
#include "js/StructuredClone.h"

using namespace js;

#ifdef DEBUG
// Skip test, since it will abort with an assert in buf->Init(7).
#else
BEGIN_TEST(testStructuredClone_invalidLength) {
  auto buf = js::MakeUnique<JSStructuredCloneData>(
      JS::StructuredCloneScope::DifferentProcess);
  CHECK(buf);
  CHECK(buf->Init(7));
  RootedValue clone(cx);
  JS::CloneDataPolicy policy;
  CHECK(!JS_ReadStructuredClone(cx, *buf,
                                JS::StructuredCloneScope::DifferentProcess,
                                &clone, policy, nullptr, nullptr));
  return true;
}
END_TEST(testStructuredClone_invalidLength)
#endif

BEGIN_TEST(testStructuredClone_object) {
  JS::RootedObject g1(cx, createGlobal());
  JS::RootedObject g2(cx, createGlobal());
  CHECK(g1);
  CHECK(g2);

  JS::RootedValue v1(cx);

  {
    JSAutoRealm ar(cx, g1);
    JS::RootedValue prop(cx, JS::Int32Value(1337));

    JS::RootedObject obj(cx, JS_NewPlainObject(cx));
    v1 = JS::ObjectOrNullValue(obj);
    CHECK(v1.isObject());
    CHECK(JS_SetProperty(cx, obj, "prop", prop));
  }

  {
    JSAutoRealm ar(cx, g2);
    JS::RootedValue v2(cx);

    CHECK(JS_StructuredClone(cx, v1, &v2, nullptr, nullptr));
    CHECK(v2.isObject());
    JS::RootedObject obj(cx, &v2.toObject());

    JS::RootedValue prop(cx);
    CHECK(JS_GetProperty(cx, obj, "prop", &prop));
    CHECK(prop.isInt32());
    CHECK(&v1.toObject() != obj);
    CHECK_EQUAL(prop.toInt32(), 1337);
  }

  return true;
}
END_TEST(testStructuredClone_object)

BEGIN_TEST(testStructuredClone_string) {
  JS::RootedObject g1(cx, createGlobal());
  JS::RootedObject g2(cx, createGlobal());
  CHECK(g1);
  CHECK(g2);

  JS::RootedValue v1(cx);

  {
    JSAutoRealm ar(cx, g1);
    JS::RootedValue prop(cx, JS::Int32Value(1337));

    v1 = JS::StringValue(JS_NewStringCopyZ(cx, "Hello World!"));
    CHECK(v1.isString());
    CHECK(v1.toString());
  }

  {
    JSAutoRealm ar(cx, g2);
    JS::RootedValue v2(cx);

    CHECK(JS_StructuredClone(cx, v1, &v2, nullptr, nullptr));
    CHECK(v2.isString());
    CHECK(v2.toString());

    JS::RootedValue expected(
        cx, JS::StringValue(JS_NewStringCopyZ(cx, "Hello World!")));
    CHECK_SAME(v2, expected);
  }

  return true;
}
END_TEST(testStructuredClone_string)

BEGIN_TEST(testStructuredClone_externalArrayBuffer) {
  ExternalData data("One two three four");
  auto dataPointer = data.pointer();
  JS::RootedObject g1(cx, createGlobal());
  JS::RootedObject g2(cx, createGlobal());
  CHECK(g1);
  CHECK(g2);

  JS::RootedValue v1(cx);

  {
    JSAutoRealm ar(cx, g1);

    JS::RootedObject obj(
        cx, JS::NewExternalArrayBuffer(cx, data.len(), std::move(dataPointer)));
    CHECK(!data.wasFreed());

    v1 = JS::ObjectOrNullValue(obj);
    CHECK(v1.isObject());
  }

  {
    JSAutoRealm ar(cx, g2);
    JS::RootedValue v2(cx);

    CHECK(JS_StructuredClone(cx, v1, &v2, nullptr, nullptr));
    CHECK(v2.isObject());

    JS::RootedObject obj(cx, &v2.toObject());
    CHECK(&v1.toObject() != obj);

    size_t len;
    bool isShared;
    uint8_t* clonedData;
    JS::GetArrayBufferLengthAndData(obj, &len, &isShared, &clonedData);

    // The contents of the two array buffers should be equal, but not the
    // same pointer.
    CHECK_EQUAL(len, data.len());
    CHECK(clonedData != data.contents());
    CHECK(strcmp(reinterpret_cast<char*>(clonedData), data.asString()) == 0);
    CHECK(!data.wasFreed());
  }

  // GC the array buffer before data goes out of scope
  v1.setNull();
  JS_GC(cx);
  JS_GC(cx);  // Trigger another to wait for background finalization to end

  CHECK(data.wasFreed());

  return true;
}
END_TEST(testStructuredClone_externalArrayBuffer)

BEGIN_TEST(testStructuredClone_externalArrayBufferDifferentThreadOrProcess) {
  CHECK(testStructuredCloneCopy(JS::StructuredCloneScope::SameProcess));
  CHECK(testStructuredCloneCopy(JS::StructuredCloneScope::DifferentProcess));
  return true;
}

bool testStructuredCloneCopy(JS::StructuredCloneScope scope) {
  ExternalData data("One two three four");
  auto dataPointer = data.pointer();
  JS::RootedObject buffer(
      cx, JS::NewExternalArrayBuffer(cx, data.len(), std::move(dataPointer)));
  CHECK(buffer);
  CHECK(!data.wasFreed());

  JS::RootedValue v1(cx, JS::ObjectValue(*buffer));
  JS::RootedValue v2(cx);
  CHECK(clone(scope, v1, &v2));
  JS::RootedObject bufferOut(cx, v2.toObjectOrNull());
  CHECK(bufferOut);
  CHECK(JS::IsArrayBufferObject(bufferOut));

  size_t len;
  bool isShared;
  uint8_t* clonedData;
  JS::GetArrayBufferLengthAndData(bufferOut, &len, &isShared, &clonedData);

  // Cloning should copy the data, so the contents of the two array buffers
  // should be equal, but not the same pointer.
  CHECK_EQUAL(len, data.len());
  CHECK(clonedData != data.contents());
  CHECK(strcmp(reinterpret_cast<char*>(clonedData), data.asString()) == 0);
  CHECK(!data.wasFreed());

  buffer = nullptr;
  bufferOut = nullptr;
  v1.setNull();
  v2.setNull();
  JS_GC(cx);
  JS_GC(cx);
  CHECK(data.wasFreed());

  return true;
}

bool clone(JS::StructuredCloneScope scope, JS::HandleValue v1,
           JS::MutableHandleValue v2) {
  JSStructuredCloneData data(scope);
  CHECK(JS_WriteStructuredClone(cx, v1, &data, scope, JS::CloneDataPolicy(),
                                nullptr, nullptr, JS::UndefinedHandleValue));
  CHECK(JS_ReadStructuredClone(cx, data, scope, v2, JS::CloneDataPolicy(),
                               nullptr, nullptr));
  return true;
}
END_TEST(testStructuredClone_externalArrayBufferDifferentThreadOrProcess)

struct StructuredCloneTestPrincipals final : public JSPrincipals {
  uint32_t rank;

  explicit StructuredCloneTestPrincipals(uint32_t rank, int32_t rc = 1)
      : rank(rank) {
    this->refcount = rc;
  }

  bool write(JSContext* cx, JSStructuredCloneWriter* writer) override {
    return JS_WriteUint32Pair(writer, rank, 0);
  }

  bool isSystemPrincipal() override { return true; }
  bool isAddonPrincipal() override { return true; }

  static bool read(JSContext* cx, JSStructuredCloneReader* reader,
                   JSPrincipals** outPrincipals) {
    uint32_t rank;
    uint32_t unused;
    if (!JS_ReadUint32Pair(reader, &rank, &unused)) {
      return false;
    }

    *outPrincipals = new StructuredCloneTestPrincipals(rank);
    return !!*outPrincipals;
  }

  static void destroy(JSPrincipals* p) {
    auto p1 = static_cast<StructuredCloneTestPrincipals*>(p);
    delete p1;
  }

  static uint32_t getRank(JSPrincipals* p) {
    if (!p) {
      return 0;
    }
    return static_cast<StructuredCloneTestPrincipals*>(p)->rank;
  }

  static bool subsumes(JSPrincipals* a, JSPrincipals* b) {
    return getRank(a) > getRank(b);
  }

  static JSSecurityCallbacks securityCallbacks;

  static StructuredCloneTestPrincipals testPrincipals;
};

JSSecurityCallbacks StructuredCloneTestPrincipals::securityCallbacks = {
    nullptr,  // contentSecurityPolicyAllows
    nullptr,  // codeForEvalGets
    subsumes};

BEGIN_TEST(testStructuredClone_SavedFrame) {
  JS_SetSecurityCallbacks(cx,
                          &StructuredCloneTestPrincipals::securityCallbacks);
  JS_InitDestroyPrincipalsCallback(cx, StructuredCloneTestPrincipals::destroy);
  JS_InitReadPrincipalsCallback(cx, StructuredCloneTestPrincipals::read);

  auto testPrincipals = new StructuredCloneTestPrincipals(42, 0);
  CHECK(testPrincipals);

  auto DONE = (JSPrincipals*)0xDEADBEEF;

  struct {
    const char* name;
    JSPrincipals* principals;
  } principalsToTest[] = {
      {"IsSystem", &js::ReconstructedSavedFramePrincipals::IsSystem},
      {"IsNotSystem", &js::ReconstructedSavedFramePrincipals::IsNotSystem},
      {"testPrincipals", testPrincipals},
      {"nullptr principals", nullptr},
      {"DONE", DONE}};

  const char* FILENAME = "filename.js";

  for (auto* pp = principalsToTest; pp->principals != DONE; pp++) {
    fprintf(stderr, "Testing with principals '%s'\n", pp->name);

    JS::RealmOptions options;
    JS::RootedObject g(cx,
                       JS_NewGlobalObject(cx, getGlobalClass(), pp->principals,
                                          JS::FireOnNewGlobalHook, options));
    CHECK(g);
    JSAutoRealm ar(cx, g);

    CHECK(js::DefineTestingFunctions(cx, g, false, false));

    JS::RootedValue srcVal(cx);
    CHECK(
        evaluate("(function one() {                      \n"   // 1
                 "  return (function two() {             \n"   // 2
                 "    return (function three() {         \n"   // 3
                 "      return saveStack();              \n"   // 4
                 "    }());                              \n"   // 5
                 "  }());                                \n"   // 6
                 "}());                                  \n",  // 7
                 FILENAME, 1, &srcVal));

    CHECK(srcVal.isObject());
    JS::RootedObject srcObj(cx, &srcVal.toObject());

    CHECK(srcObj->is<js::SavedFrame>());
    JS::Rooted<js::SavedFrame*> srcFrame(cx, &srcObj->as<js::SavedFrame>());

    CHECK(srcFrame->getPrincipals() == pp->principals);

    JS::RootedValue destVal(cx);
    CHECK(JS_StructuredClone(cx, srcVal, &destVal, nullptr, nullptr));

    CHECK(destVal.isObject());
    JS::RootedObject destObj(cx, &destVal.toObject());

    CHECK(destObj->is<js::SavedFrame>());
    JS::Handle<js::SavedFrame*> destFrame = destObj.as<js::SavedFrame>();

    size_t framesCopied = 0;
    for (JS::Handle<js::SavedFrame*> f :
         js::SavedFrame::RootedRange(cx, destFrame)) {
      framesCopied++;

      CHECK(f != srcFrame);

      if (pp->principals == testPrincipals) {
        // We shouldn't get a pointer to the same
        // StructuredCloneTestPrincipals instance since we should have
        // serialized and then deserialized it into a new instance.
        CHECK(f->getPrincipals() != pp->principals);

        // But it should certainly have the same rank.
        CHECK(StructuredCloneTestPrincipals::getRank(f->getPrincipals()) ==
              StructuredCloneTestPrincipals::getRank(pp->principals));
      } else {
        // For our singleton principals, we should always get the same
        // pointer back.
        CHECK(js::ReconstructedSavedFramePrincipals::is(pp->principals) ||
              pp->principals == nullptr);
        CHECK(f->getPrincipals() == pp->principals);
      }

      CHECK(EqualStrings(f->getSource(), srcFrame->getSource()));
      CHECK(f->getLine() == srcFrame->getLine());
      CHECK(f->getColumn() == srcFrame->getColumn());
      CHECK(EqualStrings(f->getFunctionDisplayName(),
                         srcFrame->getFunctionDisplayName()));

      srcFrame = srcFrame->getParent();
    }

    // Four function frames + one global frame.
    CHECK(framesCopied == 4);
  }

  return true;
}
END_TEST(testStructuredClone_SavedFrame)

BEGIN_TEST(testStructuredClone_peekUint32Pair) {
  static const JSClass PeekTestClass = {"PeekTestObject", 0};

  JSStructuredCloneCallbacks callbacks = {};

  callbacks.write = [](JSContext* cx, JSStructuredCloneWriter* w,
                       JS::HandleObject obj, bool* sameProcessScopeRequired,
                       void* closure) {
    return JS_WriteUint32Pair(w, JS_SCTAG_USER_MIN, 0) &&
           JS_WriteUint32Pair(w, 1, 2) && JS_WriteUint32Pair(w, 3, 4);
  };

  // A mismatch should return nullptr making JS_ReadStructuredClone fail.
  callbacks.read = [](JSContext* cx, JSStructuredCloneReader* r,
                      const JS::CloneDataPolicy& policy, uint32_t tag,
                      uint32_t data, void* closure) -> JSObject* {
    uint32_t a, b;

    if (!JS_PeekUint32Pair(r, &a, &b) || a != 1 || b != 2) {
      return nullptr;
    }

    if (!JS_PeekUint32Pair(r, &a, &b) || a != 1 || b != 2) {
      return nullptr;
    }

    if (!JS_ReadUint32Pair(r, &a, &b) || a != 1 || b != 2) {
      return nullptr;
    }
    if (!JS_PeekUint32Pair(r, &a, &b) || a != 3 || b != 4) {
      return nullptr;
    }
    if (!JS_ReadUint32Pair(r, &a, &b) || a != 3 || b != 4) {
      return nullptr;
    }

    return JS_NewPlainObject(cx);
  };

  const auto scope = JS::StructuredCloneScope::DifferentProcess;

  JS::RootedObject obj(cx, JS_NewObject(cx, &PeekTestClass));
  CHECK(obj);
  JS::RootedValue src(cx, JS::ObjectValue(*obj));

  JSStructuredCloneData data(scope);
  CHECK(JS_WriteStructuredClone(cx, src, &data, scope, JS::CloneDataPolicy(),
                                &callbacks, nullptr, JS::UndefinedHandleValue));

  JS::RootedValue dst(cx);
  CHECK(JS_ReadStructuredClone(cx, data, scope, &dst, JS::CloneDataPolicy(),
                               &callbacks, nullptr));
  CHECK(dst.isObject());

  return true;
}
END_TEST(testStructuredClone_peekUint32Pair)

BEGIN_TEST(testStructuredClone_failInsteadOfRunningScript) {
  JS::RootedValue v(cx);

  EVAL(
      "({a: [1, 'x', {b: new Date(0)}], c: new Map([[{}, new Set([1n])]]),"
      "  d: new Uint8Array(4), e: new class { f = 1; }, g: /x/, h: Object(1),"
      "  i: {9999999: 1, 2: {}, j: 1}})",
      &v);
  CHECK(write(v));

  EXEC("var ran = false;");
  for (const char* code : {
           "({a: 1, get b() { ran = true; }})",
           "[1, {a: {get b() { ran = true; }}}]",
           "Object.defineProperty([1], 0, {get() { ran = true; }})",
           "({get 9999999() { ran = true; }})",
           "new Map([[1, {get a() { ran = true; }}]])",
           "new Set([{get a() { ran = true; }}])",
           "({a: new Proxy({}, {ownKeys() { ran = true; return []; }})})",
           "Object.assign(new Error(), {message: {toString() { ran = true; "
           "}}})",
           "Object.defineProperty(new Error(), 'name',"
           "                      {get() { ran = true; }})",
       }) {
    EVAL(code, &v);
    CHECK(!write(v));
    JS_ClearPendingException(cx);
    EVAL("ran", &v);
    CHECK(v.isFalse());
  }

  return true;
}

bool write(JS::HandleValue v) {
  const auto scope = JS::StructuredCloneScope::DifferentProcess;
  JS::CloneDataPolicy policy;
  policy.failInsteadOfRunningScript();
  JSStructuredCloneData data(scope);
  return JS_WriteStructuredClone(cx, v, &data, scope, policy, nullptr, nullptr,
                                 JS::UndefinedHandleValue);
}
END_TEST(testStructuredClone_failInsteadOfRunningScript)

BEGIN_TEST(testStructuredClone_shareLongAtoms) {
  JS::RootedValue v(cx);
  JS::RootedValue copy(cx);

  EXEC(
      "var atomize = s => Object.keys({[s]: 0})[0];"
      "var a = atomize('a'.repeat(1000)), b = atomize('\\u1234'.repeat(1000));"
      "var c = 'c'.repeat(1000), d = atomize('d'.repeat(127));"
      "var value = {x: [a, b, a, b, c, c, d, d], y: {z: a, [a]: b},"
      "             m: new Map([[b, a]]), o: Object(a)};");
  EVAL("value", &v);

  JSStructuredCloneData separate(scope);
  CHECK(write(v, &separate, JS::CloneDataPolicy()));
  JSStructuredCloneData shared(scope);
  JS::CloneDataPolicy policy;
  policy.shareLongAtoms();
  CHECK(write(v, &shared, policy));
  // Leaves out |a| four times, as a value or key, and |b| three times.
  CHECK_EQUAL(separate.Size() - shared.Size(), size_t(4 * 1000 + 3 * 2000));

  CHECK(read(shared, &copy));
  CHECK(JS_SetProperty(cx, global, "copy", copy));
  EVAL(
      "[copy.m.size, copy.m.get(b) === a, copy.o.valueOf() === a,"
      " JSON.stringify(copy) === JSON.stringify(value)].join()",
      &v);
  JSString* str = v.toString();
  bool match;
  CHECK(JS_StringEqualsLiteral(cx, str, "1,true,true,true", &match));
  CHECK(match);

  return true;
}

static constexpr auto scope = JS::StructuredCloneScope::DifferentProcess;

bool write(JS::HandleValue v, JSStructuredCloneData* data,
           const JS::CloneDataPolicy& policy) {
  return JS_WriteStructuredClone(cx, v, data, scope, policy, nullptr, nullptr,
                                 JS::UndefinedHandleValue);
}

bool read(const JSStructuredCloneData& data, JS::MutableHandleValue v) {
  return JS_ReadStructuredClone(cx, data, scope, v, JS::CloneDataPolicy(),
                                nullptr, nullptr);
}
END_TEST(testStructuredClone_shareLongAtoms)

BEGIN_TEST(testStructuredClone_badStringReference) {
  JS::RootedValue v(cx);
  EVAL("var a = Object.keys({['a'.repeat(200)]: 0})[0]; [a, a]", &v);

  const auto scope = JS::StructuredCloneScope::DifferentProcess;
  JS::CloneDataPolicy policy;
  policy.shareLongAtoms();
  JSStructuredCloneData data(scope);
  CHECK(JS_WriteStructuredClone(cx, v, &data, scope, policy, nullptr, nullptr,
                                JS::UndefinedHandleValue));

  js::Vector<uint32_t, 0, js::SystemAllocPolicy> words;
  CHECK(words.resize(data.Size() / sizeof(uint32_t)));
  auto iter = data.Start();
  CHECK(data.ReadBytes(iter, reinterpret_cast<char*>(words.begin()),
                       data.Size()));

  // The second string is a reference to the first, whose index is 0.
  const uint32_t tag = mozilla::NativeEndian::swapToLittleEndian(0xFFFF0301);
  size_t i = 1;
  while (i < words.length() && words[i] != tag) {
    i += 2;
  }
  CHECK(i < words.length());
  for (uint32_t index : {0, 1, INT32_MAX}) {
    words[i - 1] = mozilla::NativeEndian::swapToLittleEndian(index);
    JSStructuredCloneData changed(scope);
    CHECK(changed.AppendBytes(reinterpret_cast<const char*>(words.begin()),
                              words.length() * sizeof(uint32_t)));
    bool ok = JS_ReadStructuredClone(cx, changed, scope, &v,
                                     JS::CloneDataPolicy(), nullptr, nullptr);
    CHECK_EQUAL(ok, index == 0);
    CHECK_EQUAL(JS_IsExceptionPending(cx), index != 0);
    JS_ClearPendingException(cx);
  }

  return true;
}
END_TEST(testStructuredClone_badStringReference)

BEGIN_TEST(testStructuredClone_shortStringsAcrossSegments) {
  // Strings on both sides of the limit for short ones, of which some end right
  // before the end of a segment of the buffer, and some don't fit into it.
  constexpr uint32_t count = 40000;
  JS::RootedValue v(cx);
  EVAL(
      "Array.from({length: 40000}, (_, i) =>"
      "  String.fromCharCode(33 + i % 90).repeat(i % 61))",
      &v);

  const auto scope = JS::StructuredCloneScope::DifferentProcess;
  JSStructuredCloneData data(scope);
  CHECK(JS_WriteStructuredClone(cx, v, &data, scope, JS::CloneDataPolicy(),
                                nullptr, nullptr, JS::UndefinedHandleValue));

  js::Vector<char, 0, js::SystemAllocPolicy> bytes;
  CHECK(bytes.resize(data.Size()));
  auto iter = data.Start();
  CHECK(data.ReadBytes(iter, bytes.begin(), data.Size()));

  // The headers of the data and of the array come first.
  size_t offset = 2 * sizeof(uint64_t);
  for (uint32_t i = 0; i < count; i++) {
    const uint32_t length = i % 61;
    char expected[sizeof(uint64_t) * 10] = {};
    mozilla::LittleEndian::writeUint32(expected, i);
    mozilla::LittleEndian::writeUint32(expected + 4, 0xFFFF0003);
    mozilla::LittleEndian::writeUint32(expected + 8, length | (1u << 31));
    mozilla::LittleEndian::writeUint32(expected + 12, 0xFFFF0004);
    memset(expected + 16, 33 + i % 90, length);

    const size_t size = 16 + (length + 7) / 8 * 8;
    CHECK(offset + size <= bytes.length());
    CHECK(memcmp(bytes.begin() + offset, expected, size) == 0);
    offset += size;
  }
  CHECK_EQUAL(offset + sizeof(uint64_t), bytes.length());

  return true;
}
END_TEST(testStructuredClone_shortStringsAcrossSegments)
