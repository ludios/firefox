/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

#ifndef WIDGET_WINDOWS_NSWINDOWTASKBARCONCEALER_H_
#define WIDGET_WINDOWS_NSWINDOWTASKBARCONCEALER_H_

#include "mozilla/Maybe.h"
#include "nsTArray.h"
#include "nsWindow.h"

class TaskbarConcealerTest;

/**
 * nsWindow::TaskbarConcealer
 *
 * Fullscreen-state (and, thus, taskbar-occlusion) manager.
 */
class nsWindow::TaskbarConcealer {
 public:
  // To be called when a window acquires focus. (Note that no action need be
  // taken when focus is lost.)
  static void OnFocusAcquired(nsWindow* aWin);

  // To be called during or after a window's destruction. The corresponding
  // nsWindow pointer is not needed, and will not be acquired or accessed.
  static void OnWindowDestroyed(HWND aWnd);

  // To be called when a window is maximized. Harmlessly redundant with
  // OnFullscreenChanged.
  static void OnWindowMaximized(nsWindow* aWin, bool aForce = false);

  // To be called when a window becomes visible. Windows decides whether a
  // window is fullscreen when it is shown, so a maximized window needs its
  // state re-asserted at that point.
  static void OnWindowShown(nsWindow* aWin);

  // To be called immediately before a window is resized to cover its monitor
  // on entering Gecko-fullscreen. Windows decides whether a window is
  // fullscreen at that resize, so any not-fullscreen marking has to be gone
  // beforehand.
  static void OnFullscreenWillBeEntered(nsWindow* aWin);

  // To be called when the Gecko-fullscreen state of a window changes.
  static void OnFullscreenChanged(nsWindow* aWin, bool enteredFullscreen);

  // To be called when the position of a window changes. (Performs its own
  // batching; irrelevant movements will be cheap.)
  static void OnWindowPosChanged(nsWindow* aWin);

  // To be called when the cloaking state of any window changes. (Expects that
  // all windows' internal cloaking-state mirror variables are up-to-date.)
  static void OnCloakChanged();

  // To be called upon receipt of MOZ_WM_FULLSCREEN_STATE_UPDATE.
  static void OnAsyncStateUpdateRequest(HWND);

 private:
  friend class ::TaskbarConcealerTest;

  static void UpdateAllState(HWND destroyedHwnd = nullptr);

  struct WindowState {
    HMONITOR monitor;
    bool isGkFullscreen;
  };
  static mozilla::Maybe<WindowState> GetWindowState(HWND);

  struct WindowInfo {
    HWND hwnd;
    HMONITOR monitor;
    bool isGkFullscreen;
    bool isAlwaysOnTop;
  };

  // Given all relevant windows in Z-order (topmost first), returns the windows
  // that should be marked as hiding the taskbar: on each monitor, the uppermost
  // window that is not a non-fullscreen always-on-top window, if that window is
  // fullscreen.
  static nsTArray<HWND> GetWindowsHidingTaskbar(
      const nsTArray<WindowInfo>& aWindows);

  struct KnownWindow {
    HMONITOR monitor = nullptr;
    // Nothing if the Shell may not have heard about the current mark.
    mozilla::Maybe<bool> hidesTaskbar;

    bool operator==(const KnownWindow&) const = default;
  };
  using KnownWindows = nsTHashMap<HWND, KnownWindow>;

  // Given all relevant windows in Z-order, returns those whose mark the Shell
  // has to hear about. The Shell only looks at the top window of each monitor,
  // so there's no need to repeat the mark of a window below it.
  static nsTArray<HWND> GetWindowsToTellShellAbout(
      const nsTArray<WindowInfo>& aWindows, const KnownWindows& aKnownWindows);

  static KnownWindows sKnownWindows;
};

#endif  // WIDGET_WINDOWS_NSWINDOWTASKBARCONCEALER_H_
