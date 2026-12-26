/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

#include <vector>

#include "gfxPlatform.h"
#include "gtest/gtest.h"
#include "mozilla/SyncRunnable.h"
#include "mozilla/webrender/RenderTextureHostSWGL.h"
#include "mozilla/webrender/RenderThread.h"
#include "mozilla/webrender/webrender_ffi.h"

namespace mozilla::wr {

class FakeTextureHostSWGL final : public RenderTextureHostSWGL {
 public:
  static constexpr int32_t kWidth = 16;
  static constexpr int32_t kHeight = 4;

  FakeTextureHostSWGL(gfx::SurfaceFormat aFormat, gfx::ColorDepth aColorDepth,
                      const std::vector<int32_t>& aStrides, int32_t aWidth)
      : mFormat(aFormat),
        mColorDepth(aColorDepth),
        mStrides(aStrides),
        mWidth(aWidth) {}

  size_t Bytes() override { return sizeof(mData); }
  size_t GetPlaneCount() const override { return mStrides.size(); }
  gfx::SurfaceFormat GetFormat() const override { return mFormat; }
  gfx::ColorDepth GetColorDepth() const override { return mColorDepth; }

  bool MapPlane(RenderCompositor* aCompositor, uint8_t aChannelIndex,
                PlaneInfo& aPlaneInfo) override {
    mMapped = true;
    aPlaneInfo.mData = mData;
    aPlaneInfo.mStride = mStrides[aChannelIndex];
    aPlaneInfo.mSize =
        gfx::IntSize(aChannelIndex ? mWidth / 2 : mWidth, kHeight);
    return true;
  }

  void UnmapPlanes() override { mMapped = false; }

  bool mMapped = false;

 private:
  const gfx::SurfaceFormat mFormat;
  const gfx::ColorDepth mColorDepth;
  const std::vector<int32_t> mStrides;
  const int32_t mWidth;
  uint32_t mData[kWidth * kHeight] = {};
};

static void TestStrides() {
  const struct {
    gfx::SurfaceFormat mFormat;
    gfx::ColorDepth mColorDepth;
    std::vector<int32_t> mMinStrides;
  } kCases[] = {
      {gfx::SurfaceFormat::B8G8R8A8, gfx::ColorDepth::COLOR_8, {64}},
      {gfx::SurfaceFormat::YUY2, gfx::ColorDepth::COLOR_8, {32}},
      {gfx::SurfaceFormat::YUV420, gfx::ColorDepth::COLOR_8, {16, 8, 8}},
      {gfx::SurfaceFormat::YUV420, gfx::ColorDepth::COLOR_10, {32, 16, 16}},
      {gfx::SurfaceFormat::NV12, gfx::ColorDepth::COLOR_8, {16, 16}},
      {gfx::SurfaceFormat::NV16, gfx::ColorDepth::COLOR_8, {16, 16}},
      {gfx::SurfaceFormat::P010, gfx::ColorDepth::COLOR_10, {32, 32}},
      {gfx::SurfaceFormat::P210, gfx::ColorDepth::COLOR_10, {32, 32}},
  };

  void* context = wr_swgl_create_context();

  const auto canLock = [&](gfx::SurfaceFormat aFormat,
                           gfx::ColorDepth aColorDepth,
                           const std::vector<int32_t>& aStrides,
                           int32_t aWidth = FakeTextureHostSWGL::kWidth) {
    RefPtr host =
        MakeRefPtr<FakeTextureHostSWGL>(aFormat, aColorDepth, aStrides, aWidth);
    SWGLCompositeSurfaceInfo info{};
    const bool locked = host->LockSWGLCompositeSurface(context, &info);
    EXPECT_EQ(host->mMapped, locked);
    if (locked) {
      host->UnlockSWGLCompositeSurface();
      EXPECT_FALSE(host->mMapped);
    }
    return locked;
  };

  for (const auto& test : kCases) {
    SCOPED_TRACE(testing::Message() << "format " << int(test.mFormat));
    EXPECT_TRUE(canLock(test.mFormat, test.mColorDepth, test.mMinStrides));
    for (size_t i = 0; i < test.mMinStrides.size(); i++) {
      auto strides = test.mMinStrides;
      strides[i]--;
      EXPECT_FALSE(canLock(test.mFormat, test.mColorDepth, strides));
    }
  }

  // Rows must consist of whole samples, or pairs of pixels for YUY2.
  using gfx::ColorDepth;
  using gfx::SurfaceFormat;
  EXPECT_FALSE(canLock(SurfaceFormat::B8G8R8A8, ColorDepth::COLOR_8, {66}));
  EXPECT_FALSE(canLock(SurfaceFormat::NV12, ColorDepth::COLOR_8, {16, 17}));
  EXPECT_TRUE(canLock(SurfaceFormat::NV12, ColorDepth::COLOR_8, {17, 16}));
  EXPECT_FALSE(canLock(SurfaceFormat::YUY2, ColorDepth::COLOR_8, {34}));
  EXPECT_FALSE(canLock(SurfaceFormat::YUY2, ColorDepth::COLOR_8, {30}, 15));
  EXPECT_TRUE(canLock(SurfaceFormat::YUY2, ColorDepth::COLOR_8, {32}, 15));

  for (const int32_t width : {0, -16}) {
    EXPECT_FALSE(
        canLock(SurfaceFormat::B8G8R8A8, ColorDepth::COLOR_8, {64}, width));
  }

  wr_swgl_destroy_context(context);
}

// SWGL reads whole rows, so a stride must not be smaller than a row. Strides
// come from other processes for some kinds of surfaces.
TEST(RenderTextureHostSWGL, RejectsBadStrides)
{
  gfxPlatform::GetPlatform();
  if (!RenderThread::Get()) {
    GTEST_SKIP() << "No render thread";
  }
  // Texture hosts can only be destroyed on the render thread.
  nsCOMPtr<nsIThread> thread = RenderThread::GetRenderThread();
  EXPECT_EQ(SyncRunnable::DispatchToThread(
                thread, NS_NewRunnableFunction("RejectsBadStrides",
                                               [] { TestStrides(); })),
            NS_OK);
}

}  // namespace mozilla::wr
