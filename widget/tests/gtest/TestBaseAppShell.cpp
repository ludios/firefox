/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

#include "gtest/gtest.h"

#include "mozilla/RefPtr.h"
#include "nsBaseAppShell.h"
#include "nsCOMPtr.h"
#include "nsIThreadInternal.h"
#include "nsThreadUtils.h"

using namespace mozilla;

// Its native event queue holds at most one event, which calls
// NativeEventCallback.
class MockAppShell final : public nsBaseAppShell {
 public:
  void ScheduleNativeEventCallback() override {
    ++mScheduled;
    mPending = true;
  }

  bool ProcessNextNativeEvent(bool) override {
    if (!mPending) {
      return false;
    }
    mPending = false;
    NativeEventCallback();
    return true;
  }

  uint32_t mScheduled = 0;
  bool mPending = false;

 private:
  ~MockAppShell() = default;
};

class BaseAppShellTest : public ::testing::Test {
 protected:
  void SetUp() override {
    NS_ProcessPendingEvents(nullptr);
    mThread = do_QueryInterface(NS_GetCurrentThread());
    mThread->GetObserver(getter_AddRefs(mOldObserver));
    mThread->SetObserver(mShell);
  }
  void TearDown() override { mThread->SetObserver(mOldObserver); }

  static void Dispatch(std::function<void()>&& aFunction) {
    NS_DispatchToMainThread(
        NS_NewRunnableFunction("BaseAppShellTest", std::move(aFunction)));
  }

  RefPtr<MockAppShell> mShell = MakeRefPtr<MockAppShell>();
  nsCOMPtr<nsIThreadInternal> mThread;
  nsCOMPtr<nsIThreadObserver> mOldObserver;
};

TEST_F(BaseAppShellTest, NoNativeEventPerGeckoEvent) {
  uint32_t processed = 0;
  for (uint32_t i = 0; i < 100; i++) {
    Dispatch([&] { ++processed; });
  }
  Dispatch([&] { mShell->Exit(); });
  mShell->Run();
  EXPECT_EQ(processed, 100u);
  EXPECT_LT(mShell->mScheduled, 10u);
}

TEST_F(BaseAppShellTest, NativeLoopGetsToTheRemainingEvents) {
  bool ranLast = false;
  Dispatch([&] {
    // A native event loop that was started by a gecko event.
    mShell->mPending = false;
    mShell->ProcessNextNativeEvent(false);

    // One of its events processes only one of the remaining gecko events.
    NS_ProcessNextEvent(nullptr, false);
    EXPECT_FALSE(ranLast);
    EXPECT_TRUE(mShell->mPending);
    mShell->ProcessNextNativeEvent(false);
    EXPECT_TRUE(ranLast);
    mShell->Exit();
  });
  Dispatch([] {});
  Dispatch([&] { ranLast = true; });
  mShell->Run();
  EXPECT_TRUE(ranLast);
}
