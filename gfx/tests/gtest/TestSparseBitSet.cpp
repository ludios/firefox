/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

#include "SharedFontList-impl.h"
#include "gfxPlatform.h"
#include "gfxPlatformFontList.h"
#include "gfxSparseBitSet.h"
#include "gtest/gtest.h"

namespace {

class TestBitSet : public gfxSparseBitSet {
 public:
  using gfxSparseBitSet::mBlockIndex;
  using gfxSparseBitSet::mBlocks;
};

}  // namespace

TEST(SparseBitSet, IsValid)
{
  TestBitSet bitset;
  EXPECT_TRUE(bitset.IsValid());

  bitset.set('a');
  bitset.set(0x10ffff);
  EXPECT_TRUE(bitset.IsValid());
  EXPECT_LE(SharedBitSet::RequiredSize(bitset), size_t(SharedBitSet::kMaxSize));

  bitset.mBlockIndex[1].mIndex = bitset.mBlocks.Length() - 1;
  EXPECT_TRUE(bitset.IsValid());
  bitset.mBlockIndex[1].mIndex = bitset.mBlocks.Length();
  EXPECT_FALSE(bitset.IsValid());

  TestBitSet tooLong;
  tooLong.set(0x110000);
  EXPECT_FALSE(tooLong.IsValid());
}

TEST(SparseBitSet, SetCharacterMapIgnoresInvalid)
{
  gfxPlatform::GetPlatform();
  auto* fontList = gfxPlatformFontList::PlatformFontList();
  auto* sharedList = fontList->SharedFontList();
  if (!sharedList) {
    GTEST_SKIP() << "No shared font list";
  }

  uint32_t index = 0;
  while (index < sharedList->NumFamilies() &&
         !fontList->InitializeFamily(sharedList->Families() + index)) {
    ++index;
  }
  ASSERT_LT(index, sharedList->NumFamilies());

  TestBitSet bitset;
  bitset.set('a');
  bitset.mBlockIndex[0].mIndex = 1;
  fontList->SetCharacterMap(fontList->GetGeneration(), index,
                            /* aAlias */ false, 0, bitset);
}
