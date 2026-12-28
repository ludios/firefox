/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at http://mozilla.org/MPL/2.0/. */

#include "HostWebGLContext.h"
#include "WebGLContext.h"
#include "WebGLParent.h"
#include "WebGLTexture.h"
#include "gfxPlatform.h"
#include "gtest/gtest.h"
#include "mozilla/layers/LayersSurfaces.h"
#include "mozilla/layers/SharedSurfacesParent.h"

namespace mozilla {

using layers::SurfaceDescriptor;

class WebGLTexImageDescriptors : public ::testing::Test {
 protected:
  void SetUp() override {
    gfxPlatform::GetPlatform();

    webgl::InitContextDesc desc;
    desc.isWebgl2 = true;
    desc.size = {kSize, kSize};
    mParent = new dom::WebGLParent(nullptr, dom::ContentParentId(), 0);
    mHost = HostWebGLContext::Create(mParent, desc, &mInitResult);
    if (!mHost) {
      GTEST_SKIP() << "No usable WebGL context in this environment: "
                   << mInitResult.error->c_str();
    }
    mWebGL = mHost->GetWebGLContext();
    mTex = mWebGL->CreateTexture();
    mWebGL->BindTexture(LOCAL_GL_TEXTURE_2D, mTex);
  }

  GLenum UploadError(const SurfaceDescriptor& aSd) {
    webgl::TexUnpackBlobDesc desc = {LOCAL_GL_TEXTURE_2D, {kSize, kSize, 1}};
    desc.sd = Some(aSd);
    desc.structuredSrcSize = Some(uvec2{kSize, kSize});
    desc.unpacking.rowLength = kSize;
    desc.unpacking.imageHeight = kSize;
    mWebGL->TexImage(0, LOCAL_GL_RGBA8, {0, 0, 0},
                     {LOCAL_GL_RGBA, LOCAL_GL_UNSIGNED_BYTE}, desc);
    return mWebGL->GetError();
  }

  static constexpr uint32_t kSize = 16;

  RefPtr<dom::WebGLParent> mParent;
  webgl::InitContextResult mInitResult;
  std::unique_ptr<HostWebGLContext> mHost;
  RefPtr<WebGLContext> mWebGL;
  RefPtr<WebGLTexture> mTex;
};

TEST_F(WebGLTexImageDescriptors, RefusesTypesThatNoClientSends) {
  for (const auto type : {SurfaceDescriptor::TSurfaceDescriptorD3D10,
                          SurfaceDescriptor::TSurfaceDescriptorDXGIYCbCr,
                          SurfaceDescriptor::TAndroidImageReaderImageDescriptor,
                          SurfaceDescriptor::TSurfaceDescriptorDMABuf}) {
    EXPECT_FALSE(mInitResult.uploadableSdTypes[type]) << int(type);
  }

  EXPECT_EQ(UploadError(layers::SurfaceDescriptorDXGIYCbCr()),
            GLenum(LOCAL_GL_INVALID_OPERATION));
  EXPECT_EQ(UploadError(layers::SurfaceDescriptorDMABuf()),
            GLenum(LOCAL_GL_INVALID_OPERATION));
}

TEST_F(WebGLTexImageDescriptors, RefusesBufferAtAnAddress) {
  const layers::RGBDescriptor rgb({kSize, kSize}, gfx::SurfaceFormat::B8G8R8A8,
                                  gfx::ColorSpace2::SRGB,
                                  gfx::TransferFunction::SRGB);
  EXPECT_EQ(UploadError(layers::SurfaceDescriptorBuffer(rgb, uintptr_t(0))),
            GLenum(LOCAL_GL_INVALID_OPERATION));
}

TEST_F(WebGLTexImageDescriptors, AcceptsImageOfTheClient) {
  if (!mInitResult.uploadableSdTypes
           [SurfaceDescriptor::TSurfaceDescriptorExternalImage]) {
    GTEST_SKIP() << "Images aren't uploaded by descriptor here.";
  }
  // There is no such image, but that is found out only when it's looked up.
  EXPECT_EQ(
      UploadError(layers::SurfaceDescriptorExternalImage(
          wr::ExternalImageSource::SharedSurfaces, wr::ToExternalImageId(1))),
      GLenum(LOCAL_GL_NO_ERROR));
}

}  // namespace mozilla
