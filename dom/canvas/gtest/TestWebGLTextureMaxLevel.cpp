/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at http://mozilla.org/MPL/2.0/. */

#include <bit>
#include <vector>

#include "GLContext.h"
#include "WebGLContext.h"
#include "WebGLTexture.h"
#include "gfxPlatform.h"
#include "gtest/gtest.h"

namespace mozilla {

class WebGLTextureMaxLevel : public ::testing::Test {
 protected:
  void SetUp() override {
    gfxPlatform::GetPlatform();

    webgl::InitContextDesc desc;
    desc.isWebgl2 = true;
    desc.size = {512, 512};

    webgl::InitContextResult initResult;
    mWebGL = WebGLContext::Create(nullptr, desc, &initResult);
    if (!mWebGL) {
      GTEST_SKIP() << "No usable WebGL context in this environment: "
                   << initResult.error->c_str();
    }

    mTex = mWebGL->CreateTexture();
    ASSERT_TRUE(mTex);
  }

  GLint GetDriverTexParameteri(GLenum target, GLenum pname) {
    GLint value = 0;
    mWebGL->GL()->fGetTexParameteriv(target, pname, &value);
    EXPECT_EQ(mWebGL->GetError(), GLenum(LOCAL_GL_NO_ERROR));
    return value;
  }

  void SetLevel(GLenum target, uint32_t level, const uvec3& size) {
    webgl::PackingInfo pi = {LOCAL_GL_RGBA, LOCAL_GL_UNSIGNED_BYTE};
    webgl::TexUnpackBlobDesc blob = {target, size};
    mWebGL->TexImage(level, LOCAL_GL_RGBA8, {0, 0, 0}, pi, blob);
    EXPECT_EQ(mWebGL->GetError(), GLenum(LOCAL_GL_NO_ERROR));
  }

  // WebGLTexture::TexParameter refuses other base levels with these renderers.
  GLint BaseLevel() const {
    const auto renderer = mWebGL->GL()->Renderer();
    return renderer == gl::GLRenderer::GalliumLlvmpipe ||
                   renderer == gl::GLRenderer::GalliumSoftpipe
               ? 0
               : 2;
  }

  void ExpectDriverMaxLevel(GLint expected) {
    EXPECT_EQ(mWebGL->GetError(), GLenum(LOCAL_GL_NO_ERROR));
    EXPECT_EQ(
        GetDriverTexParameteri(LOCAL_GL_TEXTURE_2D, LOCAL_GL_TEXTURE_MAX_LEVEL),
        expected);
  }

  RefPtr<WebGLContext> mWebGL;
  RefPtr<WebGLTexture> mTex;
};

TEST_F(WebGLTextureMaxLevel, MutableStorage2D) {
  constexpr GLenum kTexTarget = LOCAL_GL_TEXTURE_2D;

  constexpr uint32_t kWidth = 560;
  constexpr uint32_t kHeight = 160;

  const GLint kBaseLevel = BaseLevel();
  constexpr GLint kMaxLevel = 9;
  constexpr uint32_t kMaxDefinedLevel = 5;

  mWebGL->BindTexture(kTexTarget, mTex);

  mWebGL->TexParameter_base(kTexTarget, LOCAL_GL_TEXTURE_BASE_LEVEL,
                            FloatOrInt{kBaseLevel});
  EXPECT_EQ(mTex->Es3_level_base(), uint32_t(kBaseLevel));
  EXPECT_EQ(GetDriverTexParameteri(kTexTarget, LOCAL_GL_TEXTURE_BASE_LEVEL),
            kBaseLevel);

  mWebGL->TexParameter_base(kTexTarget, LOCAL_GL_TEXTURE_MAX_LEVEL,
                            FloatOrInt{kMaxLevel});
  EXPECT_EQ(mTex->Es3_level_max(), uint32_t(kMaxLevel));
  EXPECT_EQ(GetDriverTexParameteri(kTexTarget, LOCAL_GL_TEXTURE_MAX_LEVEL),
            GLint(kBaseLevel));

  uint32_t width = kWidth;
  uint32_t height = kHeight;
  for (uint32_t level = kBaseLevel; level <= kMaxDefinedLevel; ++level) {
    SetLevel(kTexTarget, level, {width, height, 1});

    EXPECT_EQ(mTex->Es3_level_max(), uint32_t(kMaxLevel));
    EXPECT_EQ(GetDriverTexParameteri(kTexTarget, LOCAL_GL_TEXTURE_MAX_LEVEL),
              GLint(level));

    const auto& imageInfo = mTex->ImageInfoAtFace(0, level);
    EXPECT_TRUE(imageInfo.IsDefined());
    EXPECT_EQ(imageInfo.mWidth, width);
    EXPECT_EQ(imageInfo.mHeight, height);

    width /= 2;
    height /= 2;
  }
}

TEST_F(WebGLTextureMaxLevel, MutableStorage2DGenerateMipmap) {
  constexpr GLenum kTexTarget = LOCAL_GL_TEXTURE_2D;

  constexpr uint32_t kSize = 16;
  const GLint kBaseLevel = BaseLevel();

  mWebGL->BindTexture(kTexTarget, mTex);

  mWebGL->TexParameter_base(kTexTarget, LOCAL_GL_TEXTURE_BASE_LEVEL,
                            FloatOrInt{kBaseLevel});
  EXPECT_EQ(mTex->Es3_level_base(), uint32_t(kBaseLevel));
  EXPECT_EQ(GetDriverTexParameteri(kTexTarget, LOCAL_GL_TEXTURE_BASE_LEVEL),
            kBaseLevel);

  SetLevel(kTexTarget, kBaseLevel, {kSize, kSize, 1});

  EXPECT_EQ(mTex->Es3_level_max(), uint32_t(1000));
  EXPECT_EQ(GetDriverTexParameteri(kTexTarget, LOCAL_GL_TEXTURE_MAX_LEVEL),
            GLint(kBaseLevel));

  mWebGL->GenerateMipmap(kTexTarget);
  EXPECT_EQ(mWebGL->GetError(), GLenum(LOCAL_GL_NO_ERROR));

  EXPECT_EQ(mTex->Es3_level_max(), uint32_t(1000));
  EXPECT_EQ(GetDriverTexParameteri(kTexTarget, LOCAL_GL_TEXTURE_MAX_LEVEL),
            GLint(kBaseLevel + std::bit_width(kSize) - 1));
}

TEST_F(WebGLTextureMaxLevel, MutableStorage2DCompressedTexImage) {
  constexpr auto kExtension = WebGLExtensionID::WEBGL_compressed_texture_s3tc;
  if (!mWebGL->IsExtensionSupported(kExtension)) {
    GTEST_SKIP() << "No S3TC support.";
  }
  mWebGL->RequestExtension(kExtension);

  mWebGL->BindTexture(LOCAL_GL_TEXTURE_2D, mTex);
  mWebGL->TexParameter_base(LOCAL_GL_TEXTURE_2D, LOCAL_GL_TEXTURE_MAX_LEVEL,
                            FloatOrInt{1});
  ExpectDriverMaxLevel(0);

  for (const uint32_t level : {0u, 1u}) {
    const uint32_t size = 8 >> level;
    const std::vector<uint8_t> bytes(size * size);
    mWebGL->CompressedTexImage(
        false, LOCAL_GL_TEXTURE_2D, level,
        LOCAL_GL_COMPRESSED_RGBA_S3TC_DXT5_EXT, {0, 0, 0}, {size, size, 1},
        Range<const uint8_t>(bytes.data(), bytes.size()), 0, Nothing());
    ExpectDriverMaxLevel(GLint(level));
  }
}

TEST_F(WebGLTextureMaxLevel, MutableStorage2DCopyTexImage) {
  mWebGL->BindTexture(LOCAL_GL_TEXTURE_2D, mTex);
  mWebGL->TexParameter_base(LOCAL_GL_TEXTURE_2D, LOCAL_GL_TEXTURE_MAX_LEVEL,
                            FloatOrInt{1});
  ExpectDriverMaxLevel(0);

  for (const uint32_t level : {0u, 1u}) {
    const uint32_t size = 8 >> level;
    mWebGL->CopyTexImage(LOCAL_GL_TEXTURE_2D, level, LOCAL_GL_RGBA, {0, 0, 0},
                         {0, 0}, {size, size});
    ExpectDriverMaxLevel(GLint(level));
  }
}

TEST_F(WebGLTextureMaxLevel, MutableStorage2DEmptyLevel) {
  mWebGL->BindTexture(LOCAL_GL_TEXTURE_2D, mTex);
  SetLevel(LOCAL_GL_TEXTURE_2D, 0, {8, 8, 1});
  SetLevel(LOCAL_GL_TEXTURE_2D, 1, {4, 4, 1});
  ExpectDriverMaxLevel(1);
  SetLevel(LOCAL_GL_TEXTURE_2D, 1, {0, 0, 1});
  ExpectDriverMaxLevel(0);
}

TEST_F(WebGLTextureMaxLevel, MutableStorage2DBaseLevelAboveMaxLevel) {
  if (!BaseLevel()) {
    GTEST_SKIP() << "Other base levels than 0 are not supported.";
  }
  mWebGL->BindTexture(LOCAL_GL_TEXTURE_2D, mTex);
  mWebGL->TexParameter_base(LOCAL_GL_TEXTURE_2D, LOCAL_GL_TEXTURE_BASE_LEVEL,
                            FloatOrInt{BaseLevel()});
  mWebGL->TexParameter_base(LOCAL_GL_TEXTURE_2D, LOCAL_GL_TEXTURE_MAX_LEVEL,
                            FloatOrInt{1});
  ExpectDriverMaxLevel(1);
}

TEST_F(WebGLTextureMaxLevel, ImmutableStorage2D) {
  mWebGL->BindTexture(LOCAL_GL_TEXTURE_2D, mTex);
  mWebGL->TexParameter_base(LOCAL_GL_TEXTURE_2D, LOCAL_GL_TEXTURE_MAX_LEVEL,
                            FloatOrInt{2});
  ExpectDriverMaxLevel(0);

  mWebGL->TexStorage(LOCAL_GL_TEXTURE_2D, 4, LOCAL_GL_RGBA8, {8, 8, 1});
  ExpectDriverMaxLevel(2);
}

}  // namespace mozilla
