/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

#include "IPCTestUtils.h"
#include "gtest/gtest.h"
#include "mozilla/dom/SessionHistoryEntry.h"
#include "nsILayoutHistoryState.h"

using mozilla::dom::SessionHistoryInfo;

// A content process may name the state that the parent process has for the
// document of an entry, but not change it by that.
TEST(TestSessionHistoryInfo, ReadKeepsSharedState)
{
  SessionHistoryInfo info;
  info.SetCacheKey(1);

  IPC::Message msg(MSG_ROUTING_NONE, 0);
  {
    IPC::MessageWriter writer(msg);
    IPC::WriteParam(&writer, info);
  }

  nsCOMPtr<nsILayoutHistoryState> state = NS_NewLayoutHistoryState();
  info.SetCacheKey(2);
  info.SetLayoutHistoryState(state);

  SessionHistoryInfo received;
  mozilla::ipc::MockActor actor;
  IPC::MessageReader reader(msg, &actor);
  ASSERT_TRUE(IPC::ReadParam(&reader, &received));

  EXPECT_TRUE(received.SharesDocumentWith(info));
  EXPECT_EQ(info.GetCacheKey(), 2u);
  EXPECT_EQ(info.GetLayoutHistoryState(), state);
}
