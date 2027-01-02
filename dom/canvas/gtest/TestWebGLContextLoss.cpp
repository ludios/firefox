/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at http://mozilla.org/MPL/2.0/. */

#include <algorithm>

#include "GLContext.h"
#include "WebGLContext.h"
#include "gfxPlatform.h"
#include "gtest/gtest.h"
#include "mozilla/Preferences.h"
#include "mozilla/SpinEventLoopUntil.h"
#include "mozilla/gfx/2D.h"
#include "nsThreadUtils.h"

namespace mozilla {

namespace {

struct LosableGLContext : gl::GLContext {
  static void Lose(const gl::GLContext& gl) {
    (gl.*&LosableGLContext::OnContextLostError)();
  }
};

class WebGLContextLoss : public ::testing::Test {
 protected:
  void SetUp() override {
    gfxPlatform::GetPlatform();

    webgl::InitContextDesc desc;
    desc.isWebgl2 = true;
    desc.size = {16, 16};
    webgl::InitContextResult result;
    Preferences::SetBool("webgl.force-enabled", true);
    mWebGL = WebGLContext::Create(nullptr, desc, &result);
    Preferences::ClearUser("webgl.force-enabled");
    if (!mWebGL) {
      GTEST_SKIP() << "No usable WebGL context in this environment: "
                   << result.error->c_str();
    }
  }

  void RunCheck() {
    mWebGL->RunContextLossTimer();
    bool done = false;
    NS_DelayedDispatchToCurrentThread(
        NS_NewRunnableFunction("WebGLContextLoss", [&] { done = true; }), 1500);
    SpinEventLoopUntil("WebGLContextLoss"_ns, [&] { return done; });
  }

  RefPtr<WebGLContext> mWebGL;
};

}  // namespace

TEST_F(WebGLContextLoss, SnapshotIsClear) {
  constexpr size_t kBytes = 16 * 16 * 4;

  // This creates the framebuffers, which fails after the loss.
  RefPtr<gfx::SourceSurface> snapshot = mWebGL->GetBackBufferSnapshot(false);
  ASSERT_TRUE(snapshot);

  // Leave something in the memory that the snapshot is likely to get.
  void* blocks[200];
  for (auto& block : blocks) {
    block = memset(moz_xmalloc(kBytes + 16), 0xff, kBytes + 16);
  }
  for (auto* block : blocks) {
    free(block);
  }

  LosableGLContext::Lose(*mWebGL->GL());
  snapshot = mWebGL->GetBackBufferSnapshot(false);
  ASSERT_TRUE(snapshot);
  RefPtr<gfx::DataSourceSurface> data = snapshot->GetDataSurface();
  gfx::DataSourceSurface::ScopedMap map(data, gfx::DataSourceSurface::READ);
  ASSERT_EQ(map.GetStride(), 16 * 4);
  EXPECT_TRUE(std::all_of(map.GetData(), map.GetData() + kBytes,
                          [](uint8_t b) { return !b; }));
}

TEST_F(WebGLContextLoss, GetErrorReportsIt) {
  EXPECT_EQ(mWebGL->GetError(), GLenum(LOCAL_GL_NO_ERROR));
  LosableGLContext::Lose(*mWebGL->GL());
  EXPECT_EQ(mWebGL->GetError(), GLenum(LOCAL_GL_CONTEXT_LOST));
  EXPECT_TRUE(mWebGL->IsContextLost());
}

TEST_F(WebGLContextLoss, IsCheckedForAgain) {
  RunCheck();
  EXPECT_FALSE(mWebGL->IsContextLost());
  LosableGLContext::Lose(*mWebGL->GL());
  RunCheck();
  EXPECT_TRUE(mWebGL->IsContextLost());
}

}  // namespace mozilla
