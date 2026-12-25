/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at http://mozilla.org/MPL/2.0/. */

#include "WebGLBuffer.h"
#include "WebGLContext.h"
#include "gfxPlatform.h"
#include "gtest/gtest.h"
#include "mozilla/Preferences.h"

namespace mozilla {

TEST(WebGLReadPixelsPbo, ReportsWhatWasRead)
{
  gfxPlatform::GetPlatform();

  webgl::InitContextDesc contextDesc;
  contextDesc.isWebgl2 = true;
  contextDesc.size = {16, 16};
  webgl::InitContextResult initResult;
  Preferences::SetBool("webgl.force-enabled", true);
  RefPtr<WebGLContext> webgl =
      WebGLContext::Create(nullptr, contextDesc, &initResult);
  Preferences::ClearUser("webgl.force-enabled");
  if (!webgl) {
    GTEST_SKIP() << "No usable WebGL context in this environment: "
                 << initResult.error->c_str();
  }

  webgl::ReadPixelsDesc desc;
  desc.size = {16, 16};
  constexpr uint64_t kBytesNeeded = 16 * 16 * 4;

  RefPtr<WebGLBuffer> buffer = webgl->CreateBuffer();
  ASSERT_TRUE(buffer);
  webgl->BindBuffer(LOCAL_GL_PIXEL_PACK_BUFFER, buffer);

  webgl->BufferData(LOCAL_GL_PIXEL_PACK_BUFFER, kBytesNeeded - 1, nullptr,
                    LOCAL_GL_STREAM_READ);
  EXPECT_TRUE(webgl->ReadPixelsPbo(desc, 0).subrect.IsEmpty());

  webgl->BufferData(LOCAL_GL_PIXEL_PACK_BUFFER, kBytesNeeded, nullptr,
                    LOCAL_GL_STREAM_READ);
  EXPECT_EQ(webgl->ReadPixelsPbo(desc, 0).subrect, gfx::IntRect(0, 0, 16, 16));

  desc.srcOffset = {8, 8};
  EXPECT_EQ(webgl->ReadPixelsPbo(desc, 0).subrect, gfx::IntRect(0, 0, 8, 8));

  webgl->BindBuffer(LOCAL_GL_PIXEL_PACK_BUFFER, nullptr);
  EXPECT_TRUE(webgl->ReadPixelsPbo(desc, 0).subrect.IsEmpty());
}

}  // namespace mozilla
