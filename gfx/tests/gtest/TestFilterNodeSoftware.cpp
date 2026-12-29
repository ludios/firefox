/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

#include <cstring>
#include <iterator>
#include <limits>
#include <utility>
#include <vector>

#include "2D.h"
#include "FilterNodeSoftware.h"
#include "gtest/gtest.h"
#include "mozilla/SyncRunnable.h"
#include "nsThreadUtils.h"

using namespace mozilla;
using namespace mozilla::gfx;

namespace {

class TileTestInput final : public FilterNodeSoftware {
 public:
  MOZ_DECLARE_REFCOUNTED_VIRTUAL_TYPENAME(TileTestInput, override)

  std::vector<IntRect> mRects;

 protected:
  IntRect GetOutputRectInRect(const IntRect& aRect) override { return aRect; }

  already_AddRefed<DataSourceSurface> GetOutput(const IntRect& aRect) override {
    return Render(aRect);
  }

  already_AddRefed<DataSourceSurface> Render(const IntRect& aRect) override {
    mRects.push_back(aRect);
    RefPtr<DataSourceSurface> surface =
        Factory::CreateDataSourceSurface(aRect.Size(), SurfaceFormat::A8, true);
    if (!surface) {
      return nullptr;
    }
    DataSourceSurface::ScopedMap map(surface, DataSourceSurface::WRITE);
    if (!map.IsMapped()) {
      return nullptr;
    }
    for (int32_t y = 0; y < aRect.Height(); ++y) {
      std::memset(map.GetData() + y * map.GetStride(), 0x7f, aRect.Width());
    }
    return surface.forget();
  }
};

class TileTestNode final : public FilterNodeTileSoftware {
 public:
  MOZ_DECLARE_REFCOUNTED_VIRTUAL_TYPENAME(TileTestNode, override)
  using FilterNodeTileSoftware::Render;
};

class CompositeTestNode final : public FilterNodeCompositeSoftware {
 public:
  MOZ_DECLARE_REFCOUNTED_VIRTUAL_TYPENAME(CompositeTestNode, override)
  using FilterNodeCompositeSoftware::InputIndex;
  using FilterNodeCompositeSoftware::kMaxDepth;
  using FilterNodeCompositeSoftware::mInputFilters;
  using FilterNodeCompositeSoftware::NumberOfSetInputs;
};

}  // namespace

TEST(Moz2D, TileAcrossCoordinateLimits)
{
  constexpr int32_t extent = std::numeric_limits<int32_t>::max() - 1;
  constexpr int32_t last = extent - 6;
  RefPtr<TileTestInput> input = MakeRefPtr<TileTestInput>();
  RefPtr<TileTestNode> tile = MakeRefPtr<TileTestNode>();
  tile->SetInput(IN_TILE_IN, input.get());
  tile->SetAttribute(ATT_TILE_SOURCE_RECT, IntRect(-4, -4, extent, extent));

  RefPtr<DataSourceSurface> output = tile->Render(IntRect(-6, -6, 4, 4));
  ASSERT_TRUE(output);
  const IntRect expected[] = {IntRect(last, last, 2, 2),
                              IntRect(last, -4, 2, 2), IntRect(-4, last, 2, 2),
                              IntRect(-4, -4, 2, 2)};
  ASSERT_EQ(input->mRects.size(), std::size(expected));
  for (size_t i = 0; i < std::size(expected); ++i) {
    EXPECT_EQ(input->mRects[i], expected[i]);
  }

  DataSourceSurface::ScopedMap map(output, DataSourceSurface::READ);
  ASSERT_TRUE(map.IsMapped());
  for (int32_t y = 0; y < 4; ++y) {
    for (int32_t x = 0; x < 4; ++x) {
      EXPECT_EQ(map.GetData()[y * map.GetStride() + x], 0x7f);
    }
  }
}

TEST(Moz2D, FilterGraphHasNoCycles)
{
  RefPtr<CompositeTestNode> first = MakeRefPtr<CompositeTestNode>();
  RefPtr<CompositeTestNode> second = MakeRefPtr<CompositeTestNode>();

  first->SetInput(IN_COMPOSITE_IN_START, first.get());
  EXPECT_FALSE(first->mInputFilters[0]);
  second->SetInput(IN_COMPOSITE_IN_START, first.get());
  EXPECT_EQ(second->mInputFilters[0], first);
  first->SetInput(IN_COMPOSITE_IN_START, second.get());
  EXPECT_FALSE(first->mInputFilters[0]);

  // This goes through all filters that depend on this one.
  first->SetAttribute(ATT_COMPOSITE_OPERATOR,
                      uint32_t(COMPOSITE_OPERATOR_OVER));
}

static already_AddRefed<DataSourceSurface> CreateSolidSurface(
    const DeviceColor& aColor) {
  RefPtr<DrawTarget> dt = Factory::CreateDrawTarget(
      BackendType::SKIA, IntSize(4, 4), SurfaceFormat::B8G8R8A8);
  dt->FillRect(Rect(0, 0, 4, 4), ColorPattern(aColor));
  RefPtr<SourceSurface> snapshot = dt->Snapshot();
  return snapshot->GetDataSurface();
}

static uint32_t LastPixel(DrawTarget* aDT) {
  RefPtr<SourceSurface> snapshot = aDT->Snapshot();
  RefPtr<DataSourceSurface> data = snapshot->GetDataSurface();
  DataSourceSurface::ScopedMap map(data, DataSourceSurface::READ);
  return *reinterpret_cast<const uint32_t*>(map.GetData() +
                                            3 * map.GetStride() + 3 * 4);
}

TEST(Moz2D, FloodCanBecomeAnInputLate)
{
  RefPtr<DrawTarget> dt = Factory::CreateDrawTarget(
      BackendType::SKIA, IntSize(4, 4), SurfaceFormat::B8G8R8A8);
  RefPtr<FilterNode> source = FilterNodeSoftware::Create(FilterType::TRANSFORM);
  RefPtr<FilterNode> last = FilterNodeSoftware::Create(FilterType::OPACITY);
  last->SetAttribute(ATT_OPACITY_VALUE, 1.0f);
  last->SetInput(IN_OPACITY_IN, source.get());

  for (const auto& [color, pixel] :
       {std::pair(DeviceColor(1, 0, 0, 1), 0xffff0000),
        std::pair(DeviceColor(0, 1, 0, 1), 0xff00ff00)}) {
    RefPtr<FilterNode> flood = FilterNodeSoftware::Create(FilterType::FLOOD);
    flood->SetAttribute(ATT_FLOOD_COLOR, color);
    source->SetInput(IN_TRANSFORM_IN, flood.get());
    dt->DrawFilter(last, Rect(0, 0, 4, 4), Point());
    EXPECT_EQ(LastPixel(dt), pixel);
  }
}

// Each filter uses the previous one twice, so there are 2^60 paths.
TEST(Moz2D, FilterGraphWithManyPaths)
{
  RefPtr<DrawTarget> dt = Factory::CreateDrawTarget(
      BackendType::SKIA, IntSize(4, 4), SurfaceFormat::B8G8R8A8);
  RefPtr<FilterNode> source = FilterNodeSoftware::Create(FilterType::TRANSFORM);
  RefPtr<FilterNode> last = source;
  for (int i = 0; i < 60; i++) {
    RefPtr<FilterNode> node = FilterNodeSoftware::Create(FilterType::COMPOSITE);
    node->SetInput(IN_COMPOSITE_IN_START, last.get());
    node->SetInput(IN_COMPOSITE_IN_START + 1, last.get());
    last = std::move(node);
  }

  const IntRect rect(0, 0, 4, 4);
  EXPECT_TRUE(last->MapRectToSource(rect, IntRect(-10, -10, 20, 20), source)
                  .Contains(rect));
  for (const auto& [color, pixel] :
       {std::pair(DeviceColor(1, 0, 0, 1), 0xffff0000),
        std::pair(DeviceColor(0, 1, 0, 1), 0xff00ff00)}) {
    RefPtr<DataSourceSurface> surface = CreateSolidSurface(color);
    source->SetInput(IN_TRANSFORM_IN, surface.get());
    dt->DrawFilter(last, Rect(rect), Point());
    EXPECT_EQ(LastPixel(dt), pixel);
  }
}

static void TestDeepestFilterChain(already_AddRefed<FilterNode> (*aCreate)(),
                                   uint32_t aExpectedPixel) {
  RefPtr<DrawTarget> dt = Factory::CreateDrawTarget(
      BackendType::SKIA, IntSize(4, 4), SurfaceFormat::B8G8R8A8);
  RefPtr<DataSourceSurface> surface =
      CreateSolidSurface(DeviceColor(0, 0, 1, 1));
  RefPtr<FilterNode> first = aCreate();
  first->SetInput(0, surface.get());
  RefPtr<FilterNode> last = first;
  for (uint32_t i = 0; i < CompositeTestNode::kMaxDepth; i++) {
    RefPtr<FilterNode> node = aCreate();
    node->SetInput(0, last.get());
    last = std::move(node);
  }
  RefPtr<CompositeTestNode> tooDeep = MakeRefPtr<CompositeTestNode>();
  tooDeep->SetInput(IN_COMPOSITE_IN_START, last.get());
  EXPECT_FALSE(tooDeep->mInputFilters[0]);

  // DOM workers have a stack of 2 MB, and JS can use half of it.
  nsCOMPtr<nsIThread> thread;
  ASSERT_EQ(NS_NewNamedThread("FilterStack", getter_AddRefs(thread), nullptr,
                              {.stackSize = 1024 * 1024}),
            NS_OK);
  SyncRunnable::DispatchToThread(
      thread, NS_NewRunnableFunction("TestDeepestFilterChain", [&] {
        const IntRect rect(0, 0, 4, 4);
        last->MapRectToSource(rect, rect, first);
        dt->DrawFilter(last, Rect(rect), Point());
        // This invalidates all filters.
        first->SetInput(0, surface.get());
        last = nullptr;
      }));
  thread->Shutdown();
  EXPECT_EQ(LastPixel(dt), aExpectedPixel);
}

TEST(Moz2D, DeepestFilterChainFitsOnTheStack)
{
  TestDeepestFilterChain(
      [] {
        RefPtr<FilterNode> node =
            FilterNodeSoftware::Create(FilterType::TABLE_TRANSFER);
        const Float invert[] = {1.0f, 0.0f};
        node->SetAttribute(ATT_TABLE_TRANSFER_DISABLE_R, false);
        node->SetAttribute(ATT_TABLE_TRANSFER_TABLE_R, invert, 2);
        return node.forget();
      },
      0xffff00ff);
}

TEST(Moz2D, DeepestChainOfTilesFitsOnTheStack)
{
  TestDeepestFilterChain(
      [] {
        RefPtr<FilterNode> node = FilterNodeSoftware::Create(FilterType::TILE);
        node->SetAttribute(ATT_TILE_SOURCE_RECT, IntRect(1, 1, 2, 2));
        return node.forget();
      },
      0xff0000ff);
}

// Like a table without values, it doesn't change anything.
TEST(Moz2D, TableTransferWithOneValue)
{
  RefPtr<DrawTarget> dt = Factory::CreateDrawTarget(
      BackendType::SKIA, IntSize(4, 4), SurfaceFormat::B8G8R8A8);
  RefPtr<DataSourceSurface> surface =
      CreateSolidSurface(DeviceColor(1, 0, 0, 1));
  RefPtr<FilterNode> node =
      FilterNodeSoftware::Create(FilterType::TABLE_TRANSFER);
  const Float table[] = {0.5f};
  node->SetAttribute(ATT_TABLE_TRANSFER_DISABLE_R, false);
  node->SetAttribute(ATT_TABLE_TRANSFER_TABLE_R, table, 1);
  node->SetInput(IN_TABLE_TRANSFER_IN, surface.get());
  dt->DrawFilter(node, Rect(0, 0, 4, 4), Point());
  EXPECT_EQ(LastPixel(dt), 0xffff0000);
}

TEST(Moz2D, LongChainOfConvolutions)
{
  RefPtr<DataSourceSurface> surface =
      CreateSolidSurface(DeviceColor(0, 0, 1, 1));
  RefPtr<FilterNode> last;
  for (int i = 0; i < 150; i++) {
    RefPtr<FilterNode> node =
        FilterNodeSoftware::Create(FilterType::CONVOLVE_MATRIX);
    const Float same[] = {1.0f};
    node->SetAttribute(ATT_CONVOLVE_MATRIX_KERNEL_SIZE, IntSize(1, 1));
    node->SetAttribute(ATT_CONVOLVE_MATRIX_KERNEL_MATRIX, same, 1);
    node->SetAttribute(ATT_CONVOLVE_MATRIX_DIVISOR, 1.0f);
    node->SetAttribute(ATT_CONVOLVE_MATRIX_RENDER_RECT, IntRect(0, 0, 4, 4));
    if (last) {
      node->SetInput(IN_CONVOLVE_MATRIX_IN, last.get());
    } else {
      node->SetInput(IN_CONVOLVE_MATRIX_IN, surface.get());
    }
    last = std::move(node);
  }
  RefPtr<DrawTarget> dt = Factory::CreateDrawTarget(
      BackendType::SKIA, IntSize(4, 4), SurfaceFormat::B8G8R8A8);
  dt->DrawFilter(last, Rect(0, 0, 4, 4), Point());
  EXPECT_EQ(LastPixel(dt), 0xff0000ff);
}

TEST(Moz2D, LightingRendersItsInputOnce)
{
  RefPtr<TileTestInput> input = MakeRefPtr<TileTestInput>();
  RefPtr<FilterNode> last = input;
  for (int i = 0; i < 3; i++) {
    RefPtr<FilterNode> node =
        FilterNodeSoftware::Create(FilterType::POINT_DIFFUSE);
    node->SetAttribute(ATT_LIGHTING_RENDER_RECT, IntRect(0, 0, 4, 4));
    node->SetInput(IN_LIGHTING_IN, last.get());
    last = std::move(node);
  }
  RefPtr<DrawTarget> dt = Factory::CreateDrawTarget(
      BackendType::SKIA, IntSize(4, 4), SurfaceFormat::B8G8R8A8);
  dt->DrawFilter(last, Rect(0, 0, 4, 4), Point());
  EXPECT_EQ(input->mRects.size(), 1u);
}

TEST(Moz2D, CompositeInputsAreSetInOrder)
{
  RefPtr<DataSourceSurface> surface =
      Factory::CreateDataSourceSurface(IntSize(1, 1), SurfaceFormat::B8G8R8A8);
  ASSERT_TRUE(surface);
  RefPtr<CompositeTestNode> node = MakeRefPtr<CompositeTestNode>();

  for (uint32_t i = 0; i < 3; i++) {
    EXPECT_EQ(node->InputIndex(IN_COMPOSITE_IN_START + i), int32_t(i));
    EXPECT_EQ(node->InputIndex(IN_COMPOSITE_IN_START + i + 1), -1);
    EXPECT_EQ(node->InputIndex(0x7fffffff), -1);
    node->SetInput(IN_COMPOSITE_IN_START + i, surface.get());
    EXPECT_EQ(node->NumberOfSetInputs(), i + 1);
  }
}
