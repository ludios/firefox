/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

#include <windows.h>

#include <functional>
#include <random>
#include <thread>
#include <vector>

#include "WinUtils.h"
#include "gtest/gtest.h"
#include "mozilla/Atomics.h"
#include "mozilla/ScopeExit.h"
#include "mozilla/SpinEventLoopUntil.h"
#include "mozilla/TimeStamp.h"
#include "nsThreadUtils.h"

using namespace mozilla;
using namespace mozilla::widget;

// Nothing here should take this long unless a wake-up got lost.
static constexpr DWORD kLostMs = 2000;

static void SpinFor(uint32_t aCount) {
  while (aCount--) {
    YieldProcessor();
  }
}

TEST(WaitWaker, OnlyWakesAWaitingThread)
{
  WaitWaker waker;
  EXPECT_FALSE(waker.Wake());
  EXPECT_FALSE(WinUtils::WaitForMessage(1, &waker));
  EXPECT_FALSE(waker.Wake());
}

TEST(WaitWaker, NoSignalGetsLost)
{
  constexpr uint32_t kCount = 20000;
  constexpr UINT kSignal = WM_USER, kNoise = WM_USER + 1;
  WaitWaker waker;
  Atomic<DWORD> waiterId{0};
  Atomic<uint32_t> received{0};
  Atomic<bool> lost{false};
  uint32_t wakes = 0;

  std::thread waiter([&] {
    MSG msg;
    ::PeekMessageW(&msg, nullptr, 0, 0, PM_NOREMOVE);  // Creates the queue.
    waiterId = ::GetCurrentThreadId();
    TimeStamp last = TimeStamp::Now();
    while (received < kCount && !lost) {
      uint32_t signals = WinUtils::WaitForMessage(kLostMs, &waker) ? 1 : 0;
      while (::PeekMessageW(&msg, nullptr, 0, 0, PM_REMOVE)) {
        signals += msg.message == kSignal;
      }
      const TimeStamp now = TimeStamp::Now();
      if (signals) {
        received += signals;
        last = now;
      } else if ((now - last).ToMilliseconds() > kLostMs) {
        lost = true;
      }
    }
  });
  while (!waiterId) {
    ::SwitchToThread();
  }

  // These messages sometimes end the wait that Wake() is about to end.
  std::thread noise([&] {
    std::minstd_rand random(1);
    while (received < kCount && !lost) {
      SpinFor(random() % 5000);
      ::PostThreadMessageW(waiterId, kNoise, 0, 0);
    }
  });

  std::minstd_rand random(2);
  for (uint32_t i = 0; i < kCount && !lost; i++) {
    SpinFor(random() % 2000);
    if (waker.Wake()) {
      wakes++;
    } else {
      ::PostThreadMessageW(waiterId, kSignal, 0, 0);
    }
    while (received == i && !lost) {
      ::SwitchToThread();
    }
  }
  noise.join();
  waiter.join();

  EXPECT_FALSE(lost);
  EXPECT_EQ(received, kCount);
  EXPECT_GT(wakes, 0u);
  EXPECT_LT(wakes, kCount);
}

class AppShellTest : public ::testing::Test {
 protected:
  // Ends a wait that nothing else ends, so that the tests fail instead of
  // hanging.
  void SetUp() override {
    mTimer = ::SetTimer(nullptr, 0, kLostMs, nullptr);
    NS_ProcessPendingEvents(nullptr);
  }
  void TearDown() override { ::KillTimer(nullptr, mTimer); }

  static void Dispatch(std::function<void()>&& aFunction) {
    NS_DispatchToMainThread(
        NS_NewRunnableFunction("AppShellTest", std::move(aFunction)));
  }

 private:
  UINT_PTR mTimer = 0;
};

TEST_F(AppShellTest, DispatchesWakeTheMainThread) {
  constexpr uint32_t kThreads = 8, kPerThread = 1000;
  uint32_t ran = 0;
  TimeDuration longest;

  std::vector<std::thread> threads;
  for (uint32_t i = 0; i < kThreads; i++) {
    threads.emplace_back([&, i] {
      std::minstd_rand random(i + 1);
      for (uint32_t j = 0; j < kPerThread; j++) {
        if (random() % 4) {
          SpinFor(random() % 20000);
        } else {
          ::Sleep(random() % 4);
        }
        Dispatch([&, dispatched = TimeStamp::Now()] {
          longest = std::max(longest, TimeStamp::Now() - dispatched);
          ran++;
        });
      }
    });
  }
  SpinEventLoopUntil("DispatchesWakeTheMainThread"_ns,
                     [&] { return ran == kThreads * kPerThread; });
  for (auto& thread : threads) {
    thread.join();
  }

  EXPECT_LT(longest.ToMilliseconds(), kLostMs / 2);
}

// A message that arrives together with a dispatch, and whose window procedure
// runs a native event loop, must not keep later dispatches from running.
static Atomic<bool> sInNativeLoop{false};
static bool sEndNativeLoop = false;

static LRESULT CALLBACK NativeLoopWindowProc(HWND aWnd, UINT aMsg,
                                             WPARAM aWParam, LPARAM aLParam) {
  if (aMsg != WM_USER) {
    return ::DefWindowProcW(aWnd, aMsg, aWParam, aLParam);
  }
  sInNativeLoop = true;
  MSG msg;
  while (!sEndNativeLoop && ::GetMessageW(&msg, nullptr, 0, 0) > 0) {
    ::DispatchMessageW(&msg);
  }
  sInNativeLoop = false;
  return 0;
}

TEST_F(AppShellTest, DispatchesRunInNativeLoops) {
  constexpr uint32_t kRounds = 500;
  const HINSTANCE instance = ::GetModuleHandleW(nullptr);
  WNDCLASSW wc = {};
  wc.lpfnWndProc = NativeLoopWindowProc;
  wc.hInstance = instance;
  wc.lpszClassName = L"TestAppShellNativeLoop";
  ASSERT_TRUE(::RegisterClassW(&wc));
  const HWND wnd = ::CreateWindowW(wc.lpszClassName, L"", 0, 0, 0, 0, 0,
                                   HWND_MESSAGE, nullptr, instance, nullptr);
  ASSERT_TRUE(wnd);
  auto cleanup = MakeScopeExit([&] {
    ::DestroyWindow(wnd);
    ::UnregisterClassW(wc.lpszClassName, instance);
  });

  uint32_t raced = 0;
  Atomic<uint32_t> finished{0};
  TimeDuration longest;
  std::thread thread([&] {
    std::minstd_rand random(1);
    for (uint32_t i = 0; i < kRounds; i++) {
      ::Sleep(random() % 3);
      const auto race = [&] { Dispatch([&] { raced++; }); };
      const bool dispatchFirst = random() % 2;
      if (dispatchFirst) {
        race();
        SpinFor(random() % 5000);
      }
      ::PostMessageW(wnd, WM_USER, 0, 0);
      if (!dispatchFirst) {
        SpinFor(random() % 5000);
        race();
      }
      while (!sInNativeLoop) {
        ::SwitchToThread();
      }
      // The first callback in a native loop doesn't run anything, see
      // nsBaseAppShell::NativeEventCallback.
      const TimeStamp start = TimeStamp::Now();
      while (sInNativeLoop) {
        Dispatch([] { sEndNativeLoop = sInNativeLoop; });
        ::Sleep(1);
      }
      Dispatch([&, duration = TimeStamp::Now() - start] {
        longest = std::max(longest, duration);
        sEndNativeLoop = false;
        finished++;
      });
      while (finished == i) {
        ::SwitchToThread();
      }
    }
  });
  SpinEventLoopUntil("DispatchesRunInNativeLoops"_ns,
                     [&] { return finished == kRounds; });
  thread.join();

  EXPECT_EQ(raced, kRounds);
  EXPECT_LT(longest.ToMilliseconds(), kLostMs / 2);
}
