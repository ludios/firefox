/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at http://mozilla.org/MPL/2.0/. */

#include <algorithm>
#include <limits>

#include "gtest/gtest.h"
#include "mozilla/dom/ReportingHeader.h"
#include "nsIURI.h"
#include "nsNetUtil.h"
#include "nsPrintfCString.h"

using namespace mozilla;
using namespace mozilla::dom;

TEST(ReportToParser, Basic)
{
  nsCOMPtr<nsIURI> uri;

  nsresult rv = NS_NewURI(getter_AddRefs(uri), "https://example.com");
  ASSERT_EQ(NS_OK, rv);

  bool urlEqual = false;

  // Empty header.
  UniquePtr<ReportingHeader::Client> client =
      ReportingHeader::ParseReportToHeader(nullptr, uri, ""_ns);
  ASSERT_TRUE(!client);

  // Empty header.
  client = ReportingHeader::ParseReportToHeader(nullptr, uri, "    "_ns);
  ASSERT_TRUE(!client);

  // No minimal attributes
  client = ReportingHeader::ParseReportToHeader(nullptr, uri, "{}"_ns);
  ASSERT_TRUE(!client);

  // Single client
  client = ReportingHeader::ParseReportToHeader(
      nullptr, uri,
      nsLiteralCString(
          "{\"max_age\": 42, \"endpoints\": [{\"url\": "
          "\"https://example.com\", \"priority\": 1, \"weight\": 2}]}"));
  ASSERT_TRUE(!!client);
  ASSERT_EQ((uint32_t)1, client->mGroups.Length());
  ASSERT_TRUE(client->mGroups.ElementAt(0).mName.EqualsLiteral("default"));
  ASSERT_FALSE(client->mGroups.ElementAt(0).mIncludeSubdomains);
  ASSERT_EQ(42, client->mGroups.ElementAt(0).mTTL);
  ASSERT_EQ((uint32_t)1, client->mGroups.ElementAt(0).mEndpoints.Length());
  ASSERT_TRUE(
      NS_SUCCEEDED(
          client->mGroups.ElementAt(0).mEndpoints.ElementAt(0).mUrl->Equals(
              uri, &urlEqual)) &&
      urlEqual);
  ASSERT_EQ((uint32_t)1,
            client->mGroups.ElementAt(0).mEndpoints.ElementAt(0).mPriority);
  ASSERT_EQ((uint32_t)2,
            client->mGroups.ElementAt(0).mEndpoints.ElementAt(0).mWeight);

  // 2 clients, same group name.
  client = ReportingHeader::ParseReportToHeader(
      nullptr, uri,
      nsLiteralCString(
          "{\"max_age\": 43, \"endpoints\": [{\"url\": "
          "\"https://example.com\", \"priority\": 1, \"weight\": 2}]},"
          "{\"max_age\": 44, \"endpoints\": [{\"url\": "
          "\"https://example.com\", \"priority\": 1, \"weight\": 2}]}"));
  ASSERT_TRUE(!!client);
  ASSERT_EQ((uint32_t)1, client->mGroups.Length());
  ASSERT_TRUE(client->mGroups.ElementAt(0).mName.EqualsLiteral("default"));
  ASSERT_EQ(43, client->mGroups.ElementAt(0).mTTL);

  // 2 clients, the first one with an invalid group name.
  client = ReportingHeader::ParseReportToHeader(
      nullptr, uri,
      nsLiteralCString(
          "{\"max_age\": 43, \"group\": 123, \"endpoints\": [{\"url\": "
          "\"https://example.com\", \"priority\": 1, \"weight\": 2}]},"
          "{\"max_age\": 44, \"endpoints\": [{\"url\": "
          "\"https://example.com\", \"priority\": 1, \"weight\": 2}]}"));
  ASSERT_TRUE(!!client);
  ASSERT_EQ((uint32_t)1, client->mGroups.Length());
  ASSERT_TRUE(client->mGroups.ElementAt(0).mName.EqualsLiteral("default"));
  ASSERT_EQ(44, client->mGroups.ElementAt(0).mTTL);

  // 2 clients, the first one with an invalid group name.
  client = ReportingHeader::ParseReportToHeader(
      nullptr, uri,
      nsLiteralCString(
          "{\"max_age\": 43, \"group\": null, \"endpoints\": [{\"url\": "
          "\"https://example.com\", \"priority\": 1, \"weight\": 2}]},"
          "{\"max_age\": 44, \"endpoints\": [{\"url\": "
          "\"https://example.com\", \"priority\": 1, \"weight\": 2}]}"));
  ASSERT_TRUE(!!client);
  ASSERT_EQ((uint32_t)1, client->mGroups.Length());
  ASSERT_TRUE(client->mGroups.ElementAt(0).mName.EqualsLiteral("default"));
  ASSERT_EQ(44, client->mGroups.ElementAt(0).mTTL);

  // 2 clients, the first one with an invalid group name.
  client = ReportingHeader::ParseReportToHeader(
      nullptr, uri,
      nsLiteralCString(
          "{\"max_age\": 43, \"group\": {}, \"endpoints\": [{\"url\": "
          "\"https://example.com\", \"priority\": 1, \"weight\": 2}]},"
          "{\"max_age\": 44, \"endpoints\": [{\"url\": "
          "\"https://example.com\", \"priority\": 1, \"weight\": 2}]}"));
  ASSERT_TRUE(!!client);
  ASSERT_EQ((uint32_t)1, client->mGroups.Length());
  ASSERT_TRUE(client->mGroups.ElementAt(0).mName.EqualsLiteral("default"));
  ASSERT_EQ(44, client->mGroups.ElementAt(0).mTTL);

  // Single client: optional params
  client = ReportingHeader::ParseReportToHeader(
      nullptr, uri,
      nsLiteralCString(
          "{\"max_age\": 45, \"group\": \"foobar\", \"include_subdomains\": "
          "true, \"endpoints\": [{\"url\": \"https://example.com\", "
          "\"priority\": 1, \"weight\": 2}]}"));
  ASSERT_TRUE(!!client);
  ASSERT_EQ((uint32_t)1, client->mGroups.Length());
  ASSERT_TRUE(client->mGroups.ElementAt(0).mName.EqualsLiteral("foobar"));
  ASSERT_TRUE(client->mGroups.ElementAt(0).mIncludeSubdomains);
  ASSERT_EQ(45, client->mGroups.ElementAt(0).mTTL);

  // 2 clients, the first incomplete: missing max_age.
  client = ReportingHeader::ParseReportToHeader(
      nullptr, uri,
      nsLiteralCString(
          "{\"endpoints\": [{\"url\": \"https://example.com\", \"priority\": "
          "1, \"weight\": 2}]},"
          "{\"max_age\": 46, \"endpoints\": [{\"url\": "
          "\"https://example.com\", \"priority\": 1, \"weight\": 2}]}"));
  ASSERT_TRUE(!!client);
  ASSERT_EQ((uint32_t)1, client->mGroups.Length());
  ASSERT_EQ(46, client->mGroups.ElementAt(0).mTTL);

  // 2 clients, the first incomplete: invalid max_age.
  client = ReportingHeader::ParseReportToHeader(
      nullptr, uri,
      nsLiteralCString(
          "{\"max_age\": null, \"endpoints\": [{\"url\": "
          "\"https://example.com\", \"priority\": 1, \"weight\": 2}]},"
          "{\"max_age\": 46, \"endpoints\": [{\"url\": "
          "\"https://example.com\", \"priority\": 1, \"weight\": 2}]}"));
  ASSERT_TRUE(!!client);
  ASSERT_EQ((uint32_t)1, client->mGroups.Length());
  ASSERT_EQ(46, client->mGroups.ElementAt(0).mTTL);

  // 2 clients, the first incomplete: invalid max_age.
  client = ReportingHeader::ParseReportToHeader(
      nullptr, uri,
      nsLiteralCString(
          "{\"max_age\": \"foobar\", \"endpoints\": [{\"url\": "
          "\"https://example.com\", \"priority\": 1, \"weight\": 2}]},"
          "{\"max_age\": 46, \"endpoints\": [{\"url\": "
          "\"https://example.com\", \"priority\": 1, \"weight\": 2}]}"));
  ASSERT_TRUE(!!client);
  ASSERT_EQ((uint32_t)1, client->mGroups.Length());
  ASSERT_EQ(46, client->mGroups.ElementAt(0).mTTL);

  // 2 clients, the first incomplete: invalid max_age.
  client = ReportingHeader::ParseReportToHeader(
      nullptr, uri,
      nsLiteralCString(
          "{\"max_age\": {}, \"endpoints\": [{\"url\": "
          "\"https://example.com\", \"priority\": 1, \"weight\": 2}]},"
          "{\"max_age\": 46, \"endpoints\": [{\"url\": "
          "\"https://example.com\", \"priority\": 1, \"weight\": 2}]}"));
  ASSERT_TRUE(!!client);
  ASSERT_EQ((uint32_t)1, client->mGroups.Length());
  ASSERT_EQ(46, client->mGroups.ElementAt(0).mTTL);

  // 2 clients, the first incomplete: missing endpoints
  client = ReportingHeader::ParseReportToHeader(
      nullptr, uri,
      nsLiteralCString(
          "{\"max_age\": 47},"
          "{\"max_age\": 48, \"endpoints\": [{\"url\": "
          "\"https://example.com\", \"priority\": 1, \"weight\": 2}]}"));
  ASSERT_TRUE(!!client);
  ASSERT_EQ((uint32_t)1, client->mGroups.Length());
  ASSERT_EQ(48, client->mGroups.ElementAt(0).mTTL);

  // 2 clients, the first incomplete: invalid endpoints
  client = ReportingHeader::ParseReportToHeader(
      nullptr, uri,
      nsLiteralCString(
          "{\"max_age\": 47, \"endpoints\": null },"
          "{\"max_age\": 48, \"endpoints\": [{\"url\": "
          "\"https://example.com\", \"priority\": 1, \"weight\": 2}]}"));
  ASSERT_TRUE(!!client);
  ASSERT_EQ((uint32_t)1, client->mGroups.Length());
  ASSERT_EQ(48, client->mGroups.ElementAt(0).mTTL);

  // 2 clients, the first incomplete: invalid endpoints
  client = ReportingHeader::ParseReportToHeader(
      nullptr, uri,
      nsLiteralCString(
          "{\"max_age\": 47, \"endpoints\": \"abc\" },"
          "{\"max_age\": 48, \"endpoints\": [{\"url\": "
          "\"https://example.com\", \"priority\": 1, \"weight\": 2}]}"));
  ASSERT_TRUE(!!client);
  ASSERT_EQ((uint32_t)1, client->mGroups.Length());
  ASSERT_EQ(48, client->mGroups.ElementAt(0).mTTL);

  // 2 clients, the first incomplete: invalid endpoints
  client = ReportingHeader::ParseReportToHeader(
      nullptr, uri,
      nsLiteralCString(
          "{\"max_age\": 47, \"endpoints\": 42 },"
          "{\"max_age\": 48, \"endpoints\": [{\"url\": "
          "\"https://example.com\", \"priority\": 1, \"weight\": 2}]}"));
  ASSERT_TRUE(!!client);
  ASSERT_EQ((uint32_t)1, client->mGroups.Length());
  ASSERT_EQ(48, client->mGroups.ElementAt(0).mTTL);

  // 2 clients, the first incomplete: invalid endpoints
  client = ReportingHeader::ParseReportToHeader(
      nullptr, uri,
      nsLiteralCString(
          "{\"max_age\": 47, \"endpoints\": {} },"
          "{\"max_age\": 48, \"endpoints\": [{\"url\": "
          "\"https://example.com\", \"priority\": 1, \"weight\": 2}]}"));
  ASSERT_TRUE(!!client);
  ASSERT_EQ((uint32_t)1, client->mGroups.Length());
  ASSERT_EQ(48, client->mGroups.ElementAt(0).mTTL);

  // 2 clients, the first incomplete: empty endpoints
  client = ReportingHeader::ParseReportToHeader(
      nullptr, uri,
      nsLiteralCString(
          "{\"max_age\": 49, \"endpoints\": []},"
          "{\"max_age\": 50, \"endpoints\": [{\"url\": "
          "\"https://example.com\", \"priority\": 1, \"weight\": 2}]}"));
  ASSERT_TRUE(!!client);
  ASSERT_EQ((uint32_t)1, client->mGroups.Length());
  ASSERT_EQ(50, client->mGroups.ElementAt(0).mTTL);

  // 2 endpoints, the first incomplete: missing url
  client = ReportingHeader::ParseReportToHeader(
      nullptr, uri,
      nsLiteralCString("{\"max_age\": 51, \"endpoints\": ["
                       " {\"priority\": 1, \"weight\": 2},"
                       " {\"url\": \"https://example.com\", \"priority\": 1, "
                       "\"weight\": 2}]}"));
  ASSERT_TRUE(!!client);
  ASSERT_EQ((uint32_t)1, client->mGroups.Length());
  ASSERT_EQ((uint32_t)1, client->mGroups.ElementAt(0).mEndpoints.Length());
  ASSERT_TRUE(
      NS_SUCCEEDED(
          client->mGroups.ElementAt(0).mEndpoints.ElementAt(0).mUrl->Equals(
              uri, &urlEqual)) &&
      urlEqual);
  ASSERT_EQ((uint32_t)1,
            client->mGroups.ElementAt(0).mEndpoints.ElementAt(0).mPriority);
  ASSERT_EQ((uint32_t)2,
            client->mGroups.ElementAt(0).mEndpoints.ElementAt(0).mWeight);

  // 2 endpoints, the first incomplete: invalid url
  client = ReportingHeader::ParseReportToHeader(
      nullptr, uri,
      nsLiteralCString("{\"max_age\": 51, \"endpoints\": ["
                       " {\"url\": 42, \"priority\": 1, \"weight\": 2},"
                       " {\"url\": \"https://example.com\", \"priority\": 1, "
                       "\"weight\": 2}]}"));
  ASSERT_TRUE(!!client);
  ASSERT_EQ((uint32_t)1, client->mGroups.Length());
  ASSERT_EQ((uint32_t)1, client->mGroups.ElementAt(0).mEndpoints.Length());
  ASSERT_TRUE(
      NS_SUCCEEDED(
          client->mGroups.ElementAt(0).mEndpoints.ElementAt(0).mUrl->Equals(
              uri, &urlEqual)) &&
      urlEqual);
  ASSERT_EQ((uint32_t)1,
            client->mGroups.ElementAt(0).mEndpoints.ElementAt(0).mPriority);
  ASSERT_EQ((uint32_t)2,
            client->mGroups.ElementAt(0).mEndpoints.ElementAt(0).mWeight);

  // 2 endpoints, the first incomplete: invalid url
  client = ReportingHeader::ParseReportToHeader(
      nullptr, uri,
      nsLiteralCString(
          "{\"max_age\": 51, \"endpoints\": ["
          " {\"url\": \"something here\", \"priority\": 1, \"weight\": 2},"
          " {\"url\": \"https://example.com\", \"priority\": 1, \"weight\": "
          "2}]}"));
  ASSERT_TRUE(!!client);
  ASSERT_EQ((uint32_t)1, client->mGroups.Length());
  ASSERT_EQ((uint32_t)1, client->mGroups.ElementAt(0).mEndpoints.Length());
  ASSERT_TRUE(
      NS_SUCCEEDED(
          client->mGroups.ElementAt(0).mEndpoints.ElementAt(0).mUrl->Equals(
              uri, &urlEqual)) &&
      urlEqual);
  ASSERT_EQ((uint32_t)1,
            client->mGroups.ElementAt(0).mEndpoints.ElementAt(0).mPriority);
  ASSERT_EQ((uint32_t)2,
            client->mGroups.ElementAt(0).mEndpoints.ElementAt(0).mWeight);

  // 2 endpoints, the first incomplete: invalid url
  client = ReportingHeader::ParseReportToHeader(
      nullptr, uri,
      nsLiteralCString("{\"max_age\": 51, \"endpoints\": ["
                       " {\"url\": {}, \"priority\": 1, \"weight\": 2},"
                       " {\"url\": \"https://example.com\", \"priority\": 1, "
                       "\"weight\": 2}]}"));
  ASSERT_TRUE(!!client);
  ASSERT_EQ((uint32_t)1, client->mGroups.Length());
  ASSERT_EQ((uint32_t)1, client->mGroups.ElementAt(0).mEndpoints.Length());
  ASSERT_TRUE(
      NS_SUCCEEDED(
          client->mGroups.ElementAt(0).mEndpoints.ElementAt(0).mUrl->Equals(
              uri, &urlEqual)) &&
      urlEqual);
  ASSERT_EQ((uint32_t)1,
            client->mGroups.ElementAt(0).mEndpoints.ElementAt(0).mPriority);
  ASSERT_EQ((uint32_t)2,
            client->mGroups.ElementAt(0).mEndpoints.ElementAt(0).mWeight);

  // 2 endpoints, the first one isn't an object
  client = ReportingHeader::ParseReportToHeader(
      nullptr, uri,
      nsLiteralCString("{\"max_age\": 51, \"endpoints\": [42,"
                       " {\"url\": \"https://example.com\", \"priority\": 1, "
                       "\"weight\": 2}]}"));
  ASSERT_TRUE(!!client);
  ASSERT_EQ((uint32_t)1, client->mGroups.Length());
  ASSERT_EQ((uint32_t)1, client->mGroups.ElementAt(0).mEndpoints.Length());
  ASSERT_EQ((uint32_t)1,
            client->mGroups.ElementAt(0).mEndpoints.ElementAt(0).mPriority);
  ASSERT_EQ((uint32_t)2,
            client->mGroups.ElementAt(0).mEndpoints.ElementAt(0).mWeight);

  // 2 endpoints, the first incomplete: missing priority
  client = ReportingHeader::ParseReportToHeader(
      nullptr, uri,
      nsLiteralCString("{\"max_age\": 52, \"endpoints\": ["
                       " {\"url\": \"https://example.com\", \"weight\": 3}]}"));
  ASSERT_TRUE(!!client);
  ASSERT_EQ((uint32_t)1, client->mGroups.Length());
  ASSERT_EQ((uint32_t)1, client->mGroups.ElementAt(0).mEndpoints.Length());
  ASSERT_TRUE(
      NS_SUCCEEDED(
          client->mGroups.ElementAt(0).mEndpoints.ElementAt(0).mUrl->Equals(
              uri, &urlEqual)) &&
      urlEqual);
  ASSERT_EQ((uint32_t)1,
            client->mGroups.ElementAt(0).mEndpoints.ElementAt(0).mPriority);
  ASSERT_EQ((uint32_t)3,
            client->mGroups.ElementAt(0).mEndpoints.ElementAt(0).mWeight);

  // 2 endpoints, the first incomplete: invalid priority
  client = ReportingHeader::ParseReportToHeader(
      nullptr, uri,
      nsLiteralCString("{\"max_age\": 52, \"endpoints\": ["
                       " {\"url\": \"https://example.com\", \"priority\": "
                       "{}, \"weight\": 2},"
                       " {\"url\": \"https://example.com\", \"priority\": 2, "
                       "\"weight\": 3}]}"));
  ASSERT_TRUE(!!client);
  ASSERT_EQ((uint32_t)1, client->mGroups.Length());
  ASSERT_EQ((uint32_t)1, client->mGroups.ElementAt(0).mEndpoints.Length());
  ASSERT_TRUE(
      NS_SUCCEEDED(
          client->mGroups.ElementAt(0).mEndpoints.ElementAt(0).mUrl->Equals(
              uri, &urlEqual)) &&
      urlEqual);
  ASSERT_EQ((uint32_t)2,
            client->mGroups.ElementAt(0).mEndpoints.ElementAt(0).mPriority);
  ASSERT_EQ((uint32_t)3,
            client->mGroups.ElementAt(0).mEndpoints.ElementAt(0).mWeight);

  // 2 endpoints, the first incomplete: invalid priority
  client = ReportingHeader::ParseReportToHeader(
      nullptr, uri,
      nsLiteralCString("{\"max_age\": 52, \"endpoints\": ["
                       " {\"url\": \"https://example.com\", \"priority\": "
                       "\"ok\", \"weight\": 2},"
                       " {\"url\": \"https://example.com\", \"priority\": 2, "
                       "\"weight\": 3}]}"));
  ASSERT_TRUE(!!client);
  ASSERT_EQ((uint32_t)1, client->mGroups.Length());
  ASSERT_EQ((uint32_t)1, client->mGroups.ElementAt(0).mEndpoints.Length());
  ASSERT_TRUE(
      NS_SUCCEEDED(
          client->mGroups.ElementAt(0).mEndpoints.ElementAt(0).mUrl->Equals(
              uri, &urlEqual)) &&
      urlEqual);
  ASSERT_EQ((uint32_t)2,
            client->mGroups.ElementAt(0).mEndpoints.ElementAt(0).mPriority);
  ASSERT_EQ((uint32_t)3,
            client->mGroups.ElementAt(0).mEndpoints.ElementAt(0).mWeight);

  // 2 endpoints, the first incomplete: missing weight
  client = ReportingHeader::ParseReportToHeader(
      nullptr, uri,
      nsLiteralCString(
          "{\"max_age\": 52, \"endpoints\": ["
          " {\"url\": \"https://example.com\", \"priority\": 5}]}"));
  ASSERT_TRUE(!!client);
  ASSERT_EQ((uint32_t)1, client->mGroups.Length());
  ASSERT_EQ((uint32_t)1, client->mGroups.ElementAt(0).mEndpoints.Length());
  ASSERT_TRUE(
      NS_SUCCEEDED(
          client->mGroups.ElementAt(0).mEndpoints.ElementAt(0).mUrl->Equals(
              uri, &urlEqual)) &&
      urlEqual);
  ASSERT_EQ((uint32_t)5,
            client->mGroups.ElementAt(0).mEndpoints.ElementAt(0).mPriority);
  ASSERT_EQ((uint32_t)1,
            client->mGroups.ElementAt(0).mEndpoints.ElementAt(0).mWeight);

  // 2 endpoints, the first incomplete: invalid weight
  client = ReportingHeader::ParseReportToHeader(
      nullptr, uri,
      nsLiteralCString("{\"max_age\": 52, \"endpoints\": ["
                       " {\"url\": \"https://example.com\", \"priority\": 4, "
                       "\"weight\": []},"
                       " {\"url\": \"https://example.com\", \"priority\": 5, "
                       "\"weight\": 6}]}"));
  ASSERT_TRUE(!!client);
  ASSERT_EQ((uint32_t)1, client->mGroups.Length());
  ASSERT_EQ((uint32_t)1, client->mGroups.ElementAt(0).mEndpoints.Length());
  ASSERT_TRUE(
      NS_SUCCEEDED(
          client->mGroups.ElementAt(0).mEndpoints.ElementAt(0).mUrl->Equals(
              uri, &urlEqual)) &&
      urlEqual);
  ASSERT_EQ((uint32_t)5,
            client->mGroups.ElementAt(0).mEndpoints.ElementAt(0).mPriority);
  ASSERT_EQ((uint32_t)6,
            client->mGroups.ElementAt(0).mEndpoints.ElementAt(0).mWeight);
}

// Counts how often each endpoint of the group is chosen for 1000 reports. The
// last number is for the reports without an endpoint.
static nsTArray<uint32_t> CountChosenEndpoints(const nsACString& aHeader) {
  nsCOMPtr<nsIURI> uri;
  MOZ_ALWAYS_SUCCEEDS(NS_NewURI(getter_AddRefs(uri), "https://example.com"));
  UniquePtr<ReportingHeader::Client> client =
      ReportingHeader::ParseReportToHeader(nullptr, uri, aHeader);
  MOZ_RELEASE_ASSERT(client);
  const ReportingHeader::Group& group = client->mGroups.ElementAt(0);

  nsTArray<nsCString> specs;
  for (const auto& endpoint : group.mEndpoints.NonObservingRange()) {
    specs.AppendElement(endpoint.mUrl->GetSpecOrDefault());
  }
  specs.AppendElement(""_ns);

  nsTArray<uint32_t> counts;
  counts.AppendElements(specs.Length());
  for (auto& count : counts) {
    count = 0;
  }
  for (uint32_t i = 0; i < 1000; i++) {
    nsAutoCString chosen;
    ReportingHeader::GetEndpointForReportInternal(group, chosen);
    counts[specs.IndexOf(chosen)]++;
  }
  return counts;
}

TEST(ReportToEndpoint, WeightsAreZero)
{
  auto counts = CountChosenEndpoints(
      R"({"max_age": 42, "endpoints": [{"url": "https://a.example/", "weight": 0}]})"_ns);
  EXPECT_EQ(counts, (nsTArray<uint32_t>{1000, 0}));

  counts = CountChosenEndpoints(
      R"({"max_age": 42, "endpoints": [{"url": "https://a.example/", "weight": 0},
          {"url": "https://b.example/", "weight": 5}]})"_ns);
  EXPECT_EQ(counts, (nsTArray<uint32_t>{0, 1000, 0}));
}

TEST(ReportToEndpoint, SumOfWeightsNeedsMoreThan32Bits)
{
  auto counts = CountChosenEndpoints(
      R"({"max_age": 42, "endpoints": [{"url": "https://a.example/", "weight": 2147483648},
          {"url": "https://b.example/", "weight": 2147483648}]})"_ns);
  EXPECT_GT(counts[0], 300u);
  EXPECT_GT(counts[1], 300u);
  EXPECT_EQ(counts[2], 0u);
}

TEST(ReportToEndpoint, EachReportGetsAnEndpoint)
{
  auto counts = CountChosenEndpoints(
      R"({"max_age": 42, "endpoints": [{"url": "https://a.example/", "weight": 1},
          {"url": "https://b.example/", "weight": 3},
          {"url": "https://c.example/", "weight": 1, "priority": 2}]})"_ns);
  EXPECT_GT(counts[0], 150u);
  EXPECT_LT(counts[0], 350u);
  EXPECT_GT(counts[1], 650u);
  EXPECT_EQ(counts[2], 0u);
  EXPECT_EQ(counts[3], 0u);
}

TEST(ReportToParser, KeepsCompletelyValidHeader)
{
  nsCOMPtr<nsIURI> uri;
  ASSERT_EQ(NS_OK, NS_NewURI(getter_AddRefs(uri), "https://example.com"));

  auto group = [](const char* aName, const char* aEndpoints) {
    return nsPrintfCString(
        "{\"group\": \"%s\", \"max_age\": 42, \"endpoints\": [%s]}", aName,
        aEndpoints);
  };
  auto keeps = [&](const nsCString& aHeader, size_t aGroups) {
    UniquePtr<ReportingHeader::Client> client =
        ReportingHeader::ParseReportToHeader(nullptr, uri, aHeader);
    if (!client) {
      ADD_FAILURE() << aHeader.get();
      return false;
    }
    EXPECT_EQ(aGroups, client->mGroups.Length());
    EXPECT_TRUE(client->mReportToHeader.IsEmpty() ||
                client->mReportToHeader == aHeader);
    return !client->mReportToHeader.IsEmpty();
  };

  const char* one = "{\"url\": \"https://example.com\"}";
  const char* two =
      "{\"url\": \"https://example.com\"}, "
      "{\"url\": \"https://example.org\"}";
  const char* invalidURL =
      "{\"url\": \"https://example.com\"}, {\"url\": \"example\"}";

  EXPECT_TRUE(keeps(group("a", one), 1));
  EXPECT_TRUE(keeps(group("a", one) + ", "_ns + group("b", two), 2));

  // These have something to report to the console for each response.
  EXPECT_FALSE(keeps(group("a", invalidURL), 1));
  EXPECT_FALSE(keeps(group("a", one) + ", "_ns + group("a", one), 1));
  EXPECT_FALSE(keeps(group("a", one) + ", "_ns + group("b", ""), 1));

  nsAutoCString longName;
  longName.SetLength(4096);
  std::fill_n(longName.BeginWriting(), longName.Length(), 'a');
  EXPECT_FALSE(keeps(group(longName.get(), one), 1));
}

TEST(ReportToParser, ClampsNumbers)
{
  nsCOMPtr<nsIURI> uri;
  ASSERT_EQ(NS_OK, NS_NewURI(getter_AddRefs(uri), "https://example.com"));

  UniquePtr<ReportingHeader::Client> client =
      ReportingHeader::ParseReportToHeader(
          nullptr, uri,
          R"({"max_age": 1e10, "endpoints": [{"url": "https://example.com",
              "priority": 4294967296, "weight": 1e300}]})"_ns);
  ASSERT_TRUE(client);
  const ReportingHeader::Group& group = client->mGroups.ElementAt(0);
  EXPECT_EQ(std::numeric_limits<int32_t>::max(), group.mTTL);
  EXPECT_EQ(std::numeric_limits<uint32_t>::max(),
            group.mEndpoints.ElementAt(0).mPriority);
  EXPECT_EQ(std::numeric_limits<uint32_t>::max(),
            group.mEndpoints.ElementAt(0).mWeight);
}
