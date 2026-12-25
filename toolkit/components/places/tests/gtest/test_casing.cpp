/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

#include "gtest/gtest.h"
#include "mozilla/intl/UnicodeProperties.h"

// Verify the assumption of goToNextSearchCandidate() in SQLFunctions.cpp that
// the lower-case form of an ASCII character differs at most in the bit 0x20.
TEST(MatchAutocompleteCasing, CaseAssumption)
{
  for (uint32_t c = 0; c < 128; c++) {
    ASSERT_EQ(mozilla::intl::UnicodeProperties::ToLower(c) | 0x20, c | 0x20);
  }
}
