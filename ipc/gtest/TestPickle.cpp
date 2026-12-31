/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at http://mozilla.org/MPL/2.0/. */

#include "chrome/common/ipc_message.h"
#include "gtest/gtest.h"

namespace mozilla::ipc {

TEST(Pickle, RefusesLengthsNearTheMaximum)
{
  IPC::Message msg(MSG_ROUTING_NONE, 0);
  msg.WriteUInt32(1);

  for (uint32_t length : {UINT32_MAX, UINT32_MAX - 1, UINT32_MAX - 2}) {
    PickleIterator iter(msg);
    char byte = 0;
    EXPECT_FALSE(msg.ReadBytesInto(&iter, &byte, length));
    EXPECT_FALSE(msg.IgnoreBytes(&iter, length));
  }

  PickleIterator iter(msg);
  uint32_t value = 0;
  EXPECT_TRUE(msg.ReadBytesInto(&iter, &value, sizeof(value)));
  EXPECT_EQ(value, 1u);
}

}  // namespace mozilla::ipc
