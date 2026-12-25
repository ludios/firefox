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

  // This walks through all inputs recursively. Debug builds assert that no
  // input is missing.
#ifndef DEBUG
  mDT->DrawFilter(second, Rect(0, 0, 64, 64), Point());
#endif
}

}  // namespace mozilla
