/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

#include "gtest/gtest.h"
#include "mozilla/Attributes.h"
#include "nsCOMPtr.h"
#include "nsIDragService.h"
#include "nsIDragSession.h"
#include "nsServiceManagerUtils.h"

namespace {

class DragSessionSuppression : public ::testing::Test {
 protected:
  void SetUp() override {
    mService = do_GetService("@mozilla.org/widget/dragservice;1");
    ASSERT_NE(mService, nullptr);
    ASSERT_FALSE(HasSession());
  }

  void TearDown() override { EndLeftOverSession(); }

  // This is what a platform drop target does when a drag enters one of our
  // windows. StartDragSession only checks that it was given a widget provider,
  // so the service itself works as a stand-in here.
  already_AddRefed<nsIDragSession> StartSession() {
    nsCOMPtr<nsIDragSession> session = mService->StartDragSession(mService);
    return session.forget();
  }

  already_AddRefed<nsIDragSession> CurrentSession() {
    nsCOMPtr<nsIDragSession> session;
    mService->GetCurrentSession(nullptr, getter_AddRefs(session));
    return session.forget();
  }

  bool HasSession() {
    nsCOMPtr<nsIDragSession> session = CurrentSession();
    return session != nullptr;
  }

  MOZ_CAN_RUN_SCRIPT_BOUNDARY void SuppressDrags() {
    nsCOMPtr<nsIDragService> service = mService;
    service->Suppress();
  }

  MOZ_CAN_RUN_SCRIPT_BOUNDARY void EndSession(nsIDragSession* aSession) {
    nsCOMPtr<nsIDragSession> session = aSession;
    session->EndDragSession(false, 0);
  }

  // Ends whatever session a failed expectation left behind, so that it can't
  // affect the gtests that run after this one in the same process.
  void EndLeftOverSession() {
    if (nsCOMPtr<nsIDragSession> session = CurrentSession()) {
      EndSession(session);
    }
  }

  nsCOMPtr<nsIDragService> mService;
};

}  // namespace

// GetCurrentSession() hides every session while dragging is suppressed, so the
// platform's drag-leave and drop handlers can't end a session started then.
// Once the suppression is lifted, such a session would be current although no
// drag is in progress.
TEST_F(DragSessionSuppression, NoSessionStartsWhileSuppressed) {
  SuppressDrags();
  nsCOMPtr<nsIDragSession> started = StartSession();
  EXPECT_EQ(started, nullptr);
  mService->Unsuppress();

  EXPECT_FALSE(HasSession())
      << "A session started while dragging was suppressed is now current";
}

// Suppression nests: a session only starts once every Suppress() call has been
// matched by an Unsuppress() call.
TEST_F(DragSessionSuppression, SessionStartsOnceFullyUnsuppressed) {
  SuppressDrags();
  SuppressDrags();
  mService->Unsuppress();
  nsCOMPtr<nsIDragSession> started = StartSession();
  EXPECT_EQ(started, nullptr);
  mService->Unsuppress();
  EndLeftOverSession();

  started = StartSession();
  ASSERT_NE(started, nullptr);
  EXPECT_EQ(nsCOMPtr<nsIDragSession>(CurrentSession()), started);

  EndSession(started);
  EXPECT_FALSE(HasSession());
}
