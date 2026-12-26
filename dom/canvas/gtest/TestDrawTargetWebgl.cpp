/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at http://mozilla.org/MPL/2.0/. */

#include <algorithm>

#include "gfxPlatform.h"
#include "gtest/gtest.h"
#include "mozilla/Preferences.h"
#include "mozilla/gfx/2D.h"
#include "mozilla/gfx/DrawTargetWebgl.h"
#include "mozilla/gfx/Filters.h"
#include "mozilla/gfx/gfxVars.h"

namespace mozilla {

using namespace gfx;

class DrawTargetWebglTester : public ::testing::Test {
 protected:
  void SetUp() override {
    gfxPlatform::GetPlatform();
    mWasEnabled = gfxVars::UseAcceleratedCanvas2D();
    gfxVars::SetUseAcceleratedCanvas2D(true);

    Preferences::SetBool("webgl.force-enabled", true);
    RefPtr<SharedContextWebgl> context = SharedContextWebgl::Create();
    Preferences::ClearUser("webgl.force-enabled");
    if (!context) {
      GTEST_SKIP() << "No usable WebGL context in this environment.";
    }
    mDT = DrawTargetWebgl::Create(mSize, SurfaceFormat::B8G8R8A8, context,
                                  dom::ContentParentId(),
                                  /* aPreferAcceleration */ true);
    ASSERT_TRUE(mDT);
  }

  void TearDown() override {
    mDT = nullptr;
    gfxVars::SetUseAcceleratedCanvas2D(mWasEnabled);
  }

  size_t CountPixelsOtherThan(uint32_t aPixel) {
    RefPtr<SourceSurface> snapshot = mDT->Snapshot();
    RefPtr<DataSourceSurface> data = snapshot->GetDataSurface();
    DataSourceSurface::ScopedMap map(data, DataSourceSurface::READ);
    size_t count = 0;
    for (int32_t y = 0; y < mSize.height; y++) {
      const auto* row = reinterpret_cast<const uint32_t*>(map.GetData() +
                                                          y * map.GetStride());
      count += mSize.width - std::count(row, row + mSize.width, aPixel);
    }
    return count;
  }

  const IntSize mSize{64, 64};
  RefPtr<DrawTargetWebgl> mDT;
  bool mWasEnabled = false;
};

TEST_F(DrawTargetWebglTester, SourceWithTwoBytesPerPixel) {
  RefPtr<DataSourceSurface> source =
      Factory::CreateDataSourceSurface(mSize, SurfaceFormat::R5G6B5_UINT16);
  ASSERT_TRUE(source);
  {
    DataSourceSurface::ScopedMap map(source, DataSourceSurface::WRITE);
    ASSERT_TRUE(map.IsMapped());
    for (int32_t y = 0; y < mSize.height; y++) {
      auto* row =
          reinterpret_cast<uint16_t*>(map.GetData() + y * map.GetStride());
      std::fill_n(row, mSize.width, 0x07e0);
    }
  }

  const Rect rect(0, 0, mSize.width, mSize.height);
  mDT->DrawSurface(source, rect, rect);

  EXPECT_EQ(CountPixelsOtherThan(0xff00ff00), 0u);
}

TEST_F(DrawTargetWebglTester, FilterGraphHasNoCycles) {
  RefPtr<FilterNode> first = mDT->CreateFilter(FilterType::COMPOSITE);
  RefPtr<FilterNode> second = mDT->CreateFilter(FilterType::COMPOSITE);
  ASSERT_TRUE(first);
  ASSERT_TRUE(second);
  second->SetInput(IN_COMPOSITE_IN_START, first);
  first->SetInput(IN_COMPOSITE_IN_START, second);
  first->SetInput(IN_COMPOSITE_IN_START, first);

  // This walks through all inputs.
  mDT->DrawFilter(second, Rect(0, 0, 64, 64), Point());
}

// Each filter uses the previous one twice, so there are 2^60 paths.
TEST_F(DrawTargetWebglTester, FilterGraphWithManyPaths) {
  RefPtr<FilterNode> source = mDT->CreateFilter(FilterType::FLOOD);
  ASSERT_TRUE(source);
  source->SetAttribute(ATT_FLOOD_COLOR, DeviceColor(1.0f, 0.0f, 0.0f, 1.0f));
  RefPtr<FilterNode> last = source;
  for (int i = 0; i < 60; i++) {
    RefPtr<FilterNode> node = mDT->CreateFilter(FilterType::COMPOSITE);
    node->SetInput(IN_COMPOSITE_IN_START, last);
    node->SetInput(IN_COMPOSITE_IN_START + 1, last);
    last = std::move(node);
  }
  mDT->DrawFilter(last, Rect(0, 0, mSize.width, mSize.height), Point());
  EXPECT_EQ(CountPixelsOtherThan(0xffff0000), 0u);
}

TEST_F(DrawTargetWebglTester, TableTransferWithThreeValues) {
  RefPtr<DrawTarget> black =
      mDT->CreateSimilarDrawTarget(mSize, SurfaceFormat::B8G8R8A8);
  ASSERT_TRUE(black);
  const Rect rect(0, 0, mSize.width, mSize.height);
  black->FillRect(rect, ColorPattern(DeviceColor(0.0f, 0.0f, 0.0f, 1.0f)));
  RefPtr<SourceSurface> source = black->Snapshot();

  // Transfers are drawn with a color matrix between these two filters.
  RefPtr<FilterNode> unpremultiply =
      mDT->CreateFilter(FilterType::UNPREMULTIPLY);
  RefPtr<FilterNode> transfer = mDT->CreateFilter(FilterType::TABLE_TRANSFER);
  RefPtr<FilterNode> premultiply = mDT->CreateFilter(FilterType::PREMULTIPLY);
  ASSERT_TRUE(unpremultiply && transfer && premultiply);
  const Float table[] = {1.0f, 0.0f, 1.0f};
  unpremultiply->SetInput(IN_UNPREMULTIPLY_IN, source);
  transfer->SetInput(IN_TABLE_TRANSFER_IN, unpremultiply);
  transfer->SetAttribute(ATT_TABLE_TRANSFER_DISABLE_R, false);
  transfer->SetAttribute(ATT_TABLE_TRANSFER_TABLE_R, table, 3);
  premultiply->SetInput(IN_PREMULTIPLY_IN, transfer);
  mDT->DrawFilter(premultiply, rect, Point());

  EXPECT_EQ(CountPixelsOtherThan(0xffff0000), 0u);
}

}  // namespace mozilla
