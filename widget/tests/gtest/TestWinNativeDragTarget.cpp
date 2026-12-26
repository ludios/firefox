/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

#include <shlobj.h>

#include "MockWinWidget.h"
#include "gtest/gtest.h"
#include "mozilla/Attributes.h"
#include "mozilla/RefPtr.h"
#include "nsCOMPtr.h"
#include "nsIDragService.h"
#include "nsIDragSession.h"
#include "nsServiceManagerUtils.h"
#include "windows/nsNativeDragTarget.h"

namespace {

class WinNativeDragTarget : public ::testing::Test {
 protected:
  static constexpr DWORD kSourceEffects = DROPEFFECT_COPY | DROPEFFECT_MOVE;

  static ULONG RefCount(IUnknown* aObject) {
    aObject->AddRef();
    return aObject->Release();
  }

  void SetUp() override {
    mService = do_GetService("@mozilla.org/widget/dragservice;1");
    ASSERT_NE(mService, nullptr);
    ASSERT_FALSE(HasSession());
    mWidget = MockWinWidget::Create(
        WS_OVERLAPPEDWINDOW, 0, mozilla::LayoutDeviceIntRect(0, 0, 100, 100));
    ASSERT_NE(mWidget, nullptr);
    mTarget = new nsNativeDragTarget(mWidget);
    ASSERT_HRESULT_SUCCEEDED(SHCreateDataObject(
        nullptr, 0, nullptr, nullptr, IID_IDataObject, getter_AddRefs(mData)));
  }

  // Undoes whatever a failed expectation left behind, so that it can't affect
  // the gtests that run after this one in the same process.
  void TearDown() override {
    if (RefPtr<nsNativeDragTarget> target = mTarget) {
      target->DragCancel();
    }
    EndLeftOverSession();
  }

  MOZ_CAN_RUN_SCRIPT_BOUNDARY void SuppressDrags() {
    nsCOMPtr<nsIDragService> service = mService;
    service->Suppress();
  }

  MOZ_CAN_RUN_SCRIPT_BOUNDARY void EndLeftOverSession() {
    nsCOMPtr<nsIDragSession> session;
    mService->GetCurrentSession(nullptr, getter_AddRefs(session));
    if (session) {
      session->EndDragSession(false, 0);
    }
  }

  bool HasSession() {
    nsCOMPtr<nsIDragSession> session;
    mService->GetCurrentSession(nullptr, getter_AddRefs(session));
    return session != nullptr;
  }

  nsCOMPtr<nsIDragService> mService;
  RefPtr<MockWinWidget> mWidget;
  RefPtr<nsNativeDragTarget> mTarget;
  RefPtr<IDataObject> mData;
};

}  // namespace

// OLE doesn't call DragLeave after Drop, so Drop has to release the reference
// that DragEnter took, also when it finds no drag session. Without a session
// nothing handles the drop, so the target has to refuse it.
TEST_F(WinNativeDragTarget, RefusesDropWithoutSession) {
  const ULONG refCount = RefCount(mTarget);

  // GetCurrentSession() returns null while dragging is suppressed.
  SuppressDrags();
  DWORD effect = kSourceEffects;
  EXPECT_EQ(mTarget->DragEnter(mData, MK_LBUTTON, {0, 0}, &effect), S_OK);
  EXPECT_EQ(effect, DWORD(DROPEFFECT_NONE));

  effect = kSourceEffects;
  EXPECT_EQ(mTarget->DragOver(MK_LBUTTON, {0, 0}, &effect), S_OK);
  EXPECT_EQ(effect, DWORD(DROPEFFECT_NONE));

  effect = kSourceEffects;
  EXPECT_EQ(mTarget->Drop(mData, 0, {0, 0}, &effect), S_OK);
  EXPECT_EQ(effect, DWORD(DROPEFFECT_NONE));
  mService->Unsuppress();

  EXPECT_EQ(RefCount(mTarget), refCount);
}

// A drag that enters one of our windows while dragging is suppressed is
// refused, and leaves no session behind once the suppression is lifted.
TEST_F(WinNativeDragTarget, RefusesDragWhileSuppressed) {
  SuppressDrags();
  DWORD effect = kSourceEffects;
  EXPECT_EQ(mTarget->DragEnter(mData, MK_LBUTTON, {0, 0}, &effect), S_OK);
  EXPECT_EQ(effect, DWORD(DROPEFFECT_NONE));
  mService->Unsuppress();

  EXPECT_FALSE(HasSession());
}
