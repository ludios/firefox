/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

#include "gtest/gtest.h"
#include "nsWindowTaskbarConcealer.h"

class TaskbarConcealerTest : public ::testing::Test {
 protected:
  using WindowInfo = nsWindow::TaskbarConcealer::WindowInfo;

  static nsTArray<HWND> GetWindowsHidingTaskbar(
      const nsTArray<WindowInfo>& aWindows) {
    return nsWindow::TaskbarConcealer::GetWindowsHidingTaskbar(aWindows);
  }

  // The windows that the Shell hears about when aBefore changes to aAfter,
  // after it didn't hear about aFailed in the update for aBefore.
  static nsTArray<HWND> GetWindowsToTellShellAbout(
      const nsTArray<WindowInfo>& aBefore, const nsTArray<WindowInfo>& aAfter,
      uintptr_t aFailed = 0) {
    const nsTArray<HWND> hiding = GetWindowsHidingTaskbar(aBefore);
    nsWindow::TaskbarConcealer::KnownWindows known;
    for (const auto& window : aBefore) {
      known.InsertOrUpdate(
          window.hwnd, nsWindow::TaskbarConcealer::KnownWindow{
                           window.monitor,
                           window.hwnd == FakeHwnd(aFailed)
                               ? mozilla::Nothing()
                               : mozilla::Some(hiding.Contains(window.hwnd))});
    }
    return nsWindow::TaskbarConcealer::GetWindowsToTellShellAbout(aAfter,
                                                                  known);
  }

  // The handles are never dereferenced, so arbitrary distinct values suffice.
  static HWND FakeHwnd(uintptr_t aId) { return reinterpret_cast<HWND>(aId); }
  static HMONITOR FakeMonitor(uintptr_t aId) {
    return reinterpret_cast<HMONITOR>(aId);
  }

  static WindowInfo NormalWin(uintptr_t aWindow, uintptr_t aMonitor = 1) {
    return {FakeHwnd(aWindow), FakeMonitor(aMonitor), false, false};
  }

  static WindowInfo FullscreenWin(uintptr_t aWindow, uintptr_t aMonitor = 1) {
    return {FakeHwnd(aWindow), FakeMonitor(aMonitor), true, false};
  }

  static WindowInfo AlwaysOnTopWin(uintptr_t aWindow, uintptr_t aMonitor = 1) {
    return {FakeHwnd(aWindow), FakeMonitor(aMonitor), false, true};
  }

  static WindowInfo FullscreenAlwaysOnTopWin(uintptr_t aWindow,
                                             uintptr_t aMonitor = 1) {
    return {FakeHwnd(aWindow), FakeMonitor(aMonitor), true, true};
  }

  static nsTArray<HWND> Hwnds(std::initializer_list<uintptr_t> aIds) {
    nsTArray<HWND> windows;
    for (uintptr_t id : aIds) {
      windows.AppendElement(FakeHwnd(id));
    }
    return windows;
  }
};

TEST_F(TaskbarConcealerTest, NoWindows) {
  EXPECT_EQ(GetWindowsHidingTaskbar({}), Hwnds({}));
}

TEST_F(TaskbarConcealerTest, SingleNormalWindow) {
  EXPECT_EQ(GetWindowsHidingTaskbar({NormalWin(1)}), Hwnds({}));
}

TEST_F(TaskbarConcealerTest, SingleFullscreenWindow) {
  EXPECT_EQ(GetWindowsHidingTaskbar({FullscreenWin(1)}), Hwnds({1}));
}

TEST_F(TaskbarConcealerTest, FullscreenAboveNormal) {
  EXPECT_EQ(GetWindowsHidingTaskbar({FullscreenWin(1), NormalWin(2)}),
            Hwnds({1}));
}

// Bug 2064173: a normal window brought in front of a fullscreen window should
// reveal the taskbar.
TEST_F(TaskbarConcealerTest, NormalAboveFullscreen) {
  EXPECT_EQ(GetWindowsHidingTaskbar({NormalWin(1), FullscreenWin(2)}),
            Hwnds({}));
}

// Bug 2085170 and bug 2065905: only the uppermost of several fullscreen
// windows should hide the taskbar.
TEST_F(TaskbarConcealerTest, TwoFullscreenWindows) {
  EXPECT_EQ(GetWindowsHidingTaskbar({FullscreenWin(1), FullscreenWin(2)}),
            Hwnds({1}));
}

// Bug 2048501: a PIP window above a fullscreen window should not stop it
// from hiding the taskbar.
TEST_F(TaskbarConcealerTest, AlwaysOnTopAboveFullscreen) {
  EXPECT_EQ(GetWindowsHidingTaskbar({AlwaysOnTopWin(1), FullscreenWin(2)}),
            Hwnds({2}));
}

TEST_F(TaskbarConcealerTest, AlwaysOnTopAboveNormalAboveFullscreen) {
  EXPECT_EQ(GetWindowsHidingTaskbar(
                {AlwaysOnTopWin(1), NormalWin(2), FullscreenWin(3)}),
            Hwnds({}));
}

TEST_F(TaskbarConcealerTest, FullscreenAlwaysOnTopWindow) {
  EXPECT_EQ(
      GetWindowsHidingTaskbar({FullscreenAlwaysOnTopWin(1), FullscreenWin(2)}),
      Hwnds({1}));
}

TEST_F(TaskbarConcealerTest, OnlyAlwaysOnTopWindows) {
  EXPECT_EQ(GetWindowsHidingTaskbar({AlwaysOnTopWin(1), AlwaysOnTopWin(2)}),
            Hwnds({}));
}

TEST_F(TaskbarConcealerTest, FullscreenOnEachMonitor) {
  EXPECT_EQ(GetWindowsHidingTaskbar({FullscreenWin(1, 1), FullscreenWin(2, 2)}),
            Hwnds({1, 2}));
}

TEST_F(TaskbarConcealerTest, MonitorsAreIndependent) {
  EXPECT_EQ(GetWindowsHidingTaskbar({NormalWin(1, 1), FullscreenWin(2, 2),
                                     FullscreenWin(3, 1), NormalWin(4, 2)}),
            Hwnds({2}));
}

TEST_F(TaskbarConcealerTest, TellShellAboutNewWindows) {
  EXPECT_EQ(GetWindowsToTellShellAbout(
                {}, {NormalWin(1), NormalWin(2), FullscreenWin(3)}),
            Hwnds({1, 2, 3}));
  EXPECT_EQ(
      GetWindowsToTellShellAbout({NormalWin(1), NormalWin(2)},
                                 {NormalWin(1), NormalWin(2), NormalWin(3)}),
      Hwnds({1, 3}));
}

TEST_F(TaskbarConcealerTest, TellShellAboutUppermostWindows) {
  EXPECT_EQ(GetWindowsToTellShellAbout(
                {NormalWin(1), NormalWin(2), NormalWin(3, 2), NormalWin(4, 2)},
                {NormalWin(2), NormalWin(1), NormalWin(3, 2), NormalWin(4, 2)}),
            Hwnds({2, 3}));
  EXPECT_EQ(GetWindowsToTellShellAbout({FullscreenWin(1), NormalWin(2)},
                                       {FullscreenWin(1), NormalWin(2)}),
            Hwnds({1}));
}

TEST_F(TaskbarConcealerTest, TellShellAboutWindowsBelowAlwaysOnTop) {
  EXPECT_EQ(GetWindowsToTellShellAbout(
                {AlwaysOnTopWin(1), NormalWin(2), NormalWin(3)},
                {AlwaysOnTopWin(1), NormalWin(2), NormalWin(3)}),
            Hwnds({1, 2}));
}

TEST_F(TaskbarConcealerTest, TellShellAgainAfterFailure) {
  EXPECT_EQ(
      GetWindowsToTellShellAbout({FullscreenWin(1), NormalWin(2), NormalWin(3)},
                                 {FullscreenWin(1), NormalWin(2), NormalWin(3)},
                                 /* aFailed = */ 3),
      Hwnds({1, 3}));
}

TEST_F(TaskbarConcealerTest, TellShellAboutChangedMarks) {
  EXPECT_EQ(GetWindowsToTellShellAbout(
                {FullscreenWin(1), NormalWin(2), NormalWin(3)},
                {NormalWin(2), FullscreenWin(1), NormalWin(3)}),
            Hwnds({2, 1}));
}

TEST_F(TaskbarConcealerTest, TellShellAboutWindowsOnOtherMonitor) {
  EXPECT_EQ(
      GetWindowsToTellShellAbout({NormalWin(1), NormalWin(2), NormalWin(3)},
                                 {NormalWin(1), NormalWin(2, 2), NormalWin(3)}),
      Hwnds({1, 2}));
  EXPECT_EQ(GetWindowsToTellShellAbout(
                {NormalWin(1), NormalWin(2), NormalWin(3, 2)},
                {NormalWin(1), NormalWin(3, 2), NormalWin(2, 2)}),
            Hwnds({1, 3, 2}));
}
