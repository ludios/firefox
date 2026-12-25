/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/*
 * JIT info so SpiderMonkey can efficiently work with Gecko XrayWrapper
 * instances.
 *
 * This header is completely irrelevant to non-Gecko embedders.
 */

#ifndef js_friend_XrayJitInfo_h
#define js_friend_XrayJitInfo_h

#include <stddef.h>  // size_t
#include <stdint.h>  // uint64_t

#include "jstypes.h"  // JS_PUBLIC_API

#include "js/TypeDecls.h"

class JS_PUBLIC_API JSObject;

namespace js {

class JS_PUBLIC_API BaseProxyHandler;

}  // namespace js

namespace JS {

// Callbacks and other information for use by the JITs when optimizing accesses
// on xray wrappers.
struct XrayJitInfo {
  // Test whether a proxy handler is a cross compartment xray with no
  // security checks.
  bool (*isCrossCompartmentXray)(const js::BaseProxyHandler* handler);

  // Test whether xrays in |obj|'s compartment have expandos of their own,
  // instead of sharing them with Xrays from other compartments.
  bool (*compartmentHasExclusiveExpandos)(JSObject* obj);

  // Test whether |obj| is a cross compartment xray of an Object.prototype, with
  // no security checks. The prototype chains of most DOM xrays end with one.
  bool (*isObjectPrototypeXray)(JSObject* obj);

  // Test whether |xray|, which has its default prototypes, can get a property
  // |id| without a change of an expando, for example when a pref changes, where
  // a lookup finds it before the one of |holder|. That's null if there is no
  // such property yet. Also returns true if that isn't known.
  bool (*canGainProperty)(JSContext* cx, JS::Handle<JSObject*> xray,
                          JS::Handle<JS::PropertyKey> id,
                          JS::Handle<JSObject*> holder);

  // Test whether |id| is the name of an interface object or a namespace that no
  // pref, permission etc. hides from windows.
  bool (*isUnconditionalInterfaceName)(JS::PropertyKey id);

  // Test whether |obj| is a cross compartment xray with no security checks,
  // which would show the elements of a typed array to its compartment's
  // scripts.
  bool (*canReadTypedArrayElementsThroughXray)(JSObject* obj);

  // Test whether |obj| is a proxy between a sandbox's global and the object
  // that was specified as the sandbox's prototype.
  bool (*isSandboxPrototypeProxy)(JSObject* obj);

  // Proxy reserved slot used by xrays in sandboxes to store their holder
  // object.
  size_t xrayHolderSlot;

  // Reserved slot used by xray holders to store the xray's expando object.
  size_t holderExpandoSlot;

  // Reserved slot used by xray expandos to store a custom prototype.
  size_t expandoProtoSlot;

  // Incremented when lookups through xrays can have other results than before,
  // for example when a wrapper is nuked. Only used on the main thread.
  uint64_t lookupGeneration = 1;
};

extern JS_PUBLIC_API void SetXrayJitInfo(XrayJitInfo* info);

}  // namespace JS

#endif  // js_friend_XrayJitInfo_h
