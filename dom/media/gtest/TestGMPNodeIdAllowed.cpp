/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

#include "GMPDecoderModule.h"
#include "GMPServiceParent.h"
#include "gtest/gtest.h"
#include "mozilla/BasePrincipal.h"
#include "mozilla/dom/LoadedOriginSet.h"

using namespace mozilla;
using namespace mozilla::gmp;
using mozilla::dom::LoadedOriginSet;
using mozilla::dom::RemoteType;

namespace {

already_AddRefed<LoadedOriginSet> ProcessThatLoaded(
    const nsACString& aRemoteType, const nsACString& aOrigin) {
  RefPtr set = new LoadedOriginSet(RemoteType::Parse(aRemoteType));
  nsCOMPtr<nsIPrincipal> principal =
      BasePrincipal::CreateContentPrincipal(aOrigin);
  EXPECT_TRUE(set->AddInternal(principal, /* aTentative */ false));
  return set.forget();
}

bool IsOriginAllowed(LoadedOriginSet* aSet, const nsAString& aOrigin,
                     const nsAString& aTopLevelOrigin) {
  return GMPServiceParent::IsNodeIdAllowed(
      *aSet, NodeIdParts{nsString(aOrigin), nsString(aTopLevelOrigin),
                         u"gmp-fake"_ns});
}

}  // namespace

TEST(GMPNodeIdAllowed, IsolatedProcess)
{
  RefPtr<LoadedOriginSet> set = ProcessThatLoaded(
      "webIsolated=https://example.com"_ns, "https://www.example.com"_ns);

  EXPECT_TRUE(IsOriginAllowed(set, u"https://www.example.com"_ns,
                              u"https://www.example.com"_ns));
  EXPECT_TRUE(IsOriginAllowed(set, u"https://www.example.com"_ns,
                              u"https://example.org"_ns));
  EXPECT_TRUE(IsOriginAllowed(
      set, u"https://www.example.com^partitionKey=%28https%2Cexample.org%29"_ns,
      u"https://example.org"_ns));
  EXPECT_TRUE(IsOriginAllowed(
      set, u"moz-nullprincipal:{0a27d2cb-5a24-4c0a-9f5b-6d7f6ec7d6e5}"_ns,
      u"https://example.org"_ns));
  EXPECT_TRUE(IsOriginAllowed(set, u""_ns, u""_ns));
  EXPECT_TRUE(IsOriginAllowed(set, u"null"_ns, u"null"_ns));

  EXPECT_FALSE(IsOriginAllowed(set, u"https://example.org"_ns,
                               u"https://example.org"_ns));
  EXPECT_FALSE(IsOriginAllowed(set, u"https://example.org"_ns,
                               u"https://www.example.com"_ns));
  EXPECT_FALSE(
      IsOriginAllowed(set, u"file:///etc/hosts"_ns, u"file:///etc/hosts"_ns));
  EXPECT_FALSE(
      IsOriginAllowed(set, u"data:text/html,"_ns, u"data:text/html,"_ns));
  EXPECT_FALSE(
      IsOriginAllowed(set, u"[System Principal]"_ns, u"[System Principal]"_ns));
}

TEST(GMPNodeIdAllowed, OriginAttributes)
{
  const struct {
    nsCString mRemoteType;
    nsString mOrigin;
  } processes[] = {
      {"webIsolated=https://example.com"_ns, u"https://example.com"_ns},
      {"webIsolated=https://example.com^userContextId=2"_ns,
       u"https://example.com^userContextId=2"_ns},
      {"webIsolated=https://example.com^privateBrowsingId=1"_ns,
       u"https://example.com^privateBrowsingId=1"_ns},
      // Without site isolation.
      {"web"_ns, u"https://example.com"_ns},
      {"web=^privateBrowsingId=1"_ns,
       u"https://example.com^privateBrowsingId=1"_ns},
  };
  for (const auto& process : processes) {
    RefPtr<LoadedOriginSet> set = ProcessThatLoaded(
        process.mRemoteType, NS_ConvertUTF16toUTF8(process.mOrigin));
    for (const auto& other : processes) {
      EXPECT_EQ(IsOriginAllowed(set, other.mOrigin, other.mOrigin),
                other.mOrigin == process.mOrigin)
          << NS_ConvertUTF16toUTF8(other.mOrigin).get() << " in "
          << process.mRemoteType.get();
    }
  }
}

TEST(GMPNodeIdAllowed, FileProcess)
{
  RefPtr<LoadedOriginSet> set =
      ProcessThatLoaded("file"_ns, "file:///tmp/video.html"_ns);
  EXPECT_TRUE(IsOriginAllowed(set, u"file:///tmp/video.html"_ns,
                              u"file:///tmp/video.html"_ns));
  // Files of all containers and browsing modes share the process.
  EXPECT_TRUE(
      IsOriginAllowed(set, u"file:///tmp/video.html^privateBrowsingId=1"_ns,
                      u"file:///tmp/video.html^privateBrowsingId=1"_ns));
}

TEST(GMPNodeIdAllowed, FinishedNodeId)
{
  RefPtr<LoadedOriginSet> set = ProcessThatLoaded(
      "webIsolated=https://example.com"_ns, "https://www.example.com"_ns);
  EXPECT_TRUE(GMPServiceParent::IsNodeIdAllowed(*set, nsCString(""_ns)));
  EXPECT_TRUE(GMPServiceParent::IsNodeIdAllowed(
      *set, nsCString(SHARED_GMP_DECODING_NODE_ID)));
  EXPECT_FALSE(GMPServiceParent::IsNodeIdAllowed(
      *set, nsCString("0123456789abcdef0123456789abcdef"_ns)));
}
