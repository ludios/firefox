/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

#include "Http3TestStubs.h"
#include "gtest/gtest.h"
#include "mozilla/Atomics.h"
#include "mozilla/Preferences.h"
#include "nsHttpHandler.h"
#include "nsPrintfCString.h"
#include "nsThreadUtils.h"

using namespace mozilla;
using namespace mozilla::net;

// The socket thread and DNS over HTTPS use strings that prefs can change.
TEST(TestHttpHandler, RequestStringsOnAnotherThread)
{
  InitHttpHandler();

  constexpr auto kUserAgentPref = "general.useragent.override";
  constexpr auto kEncodingPref = "network.http.accept-encoding";
  const nsPrintfCString userAgents[] = {nsPrintfCString("%0300d", 1),
                                        nsPrintfCString("%0400d", 2)};
  const nsPrintfCString encodings[] = {nsPrintfCString("test, %0300d", 1),
                                       nsPrintfCString("%0400d, test", 2)};
  auto setPrefs = [&](int aIndex) {
    Preferences::SetCString(kUserAgentPref, userAgents[aIndex]);
    Preferences::SetCString(kEncodingPref, encodings[aIndex]);
  };
  setPrefs(0);

  Atomic<bool> done{false};
  Atomic<uint32_t> reads{0};
  Atomic<uint32_t> wrong{0};
  nsCOMPtr<nsIThread> thread;
  ASSERT_TRUE(NS_SUCCEEDED(NS_NewNamedThread(
      "ReadStrings", getter_AddRefs(thread),
      NS_NewRunnableFunction("ReadStrings", [&] {
        while (!done) {
          nsCString userAgent(gHttpHandler->UserAgent(false));
          if ((userAgent != userAgents[0] && userAgent != userAgents[1]) ||
              !gHttpHandler->IsAcceptableEncoding("test", false)) {
            wrong++;
          }
          reads++;
        }
      }))));

  for (int i = 0; i < 20000 || reads < 20000; i++) {
    setPrefs(i % 2);
  }
  done = true;
  thread->Shutdown();
  EXPECT_EQ(wrong, 0u);

  Preferences::ClearUser(kUserAgentPref);
  Preferences::ClearUser(kEncodingPref);
}
