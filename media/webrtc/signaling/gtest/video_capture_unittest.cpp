/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at http://mozilla.org/MPL/2.0/. */

#include <vector>

#include "api/make_ref_counted.h"
#include "api/video/video_frame.h"
#include "gtest/gtest.h"
#include "modules/video_capture/video_capture_impl.h"
#include "system_wrappers/include/clock.h"

namespace {

class TestCapture : public webrtc::videocapturemodule::VideoCaptureImpl {
 public:
  TestCapture()
      : VideoCaptureImpl(
            webrtc::Clock::GetRealTimeClockOnlyUseForRelativeTime()) {}
};

class FrameCounter : public webrtc::VideoSinkInterface<webrtc::VideoFrame> {
 public:
  void OnFrame(const webrtc::VideoFrame&) override { mFrames++; }
  int mFrames = 0;
};

TEST(VideoCaptureTest, IncomingFrameChecksLengthWithStride)
{
  using webrtc::VideoType;

  FrameCounter sink;
  auto capture = webrtc::make_ref_counted<TestCapture>();
  capture->RegisterCaptureDataCallback(&sink);

  // The frame is in the middle, so that a failure doesn't read elsewhere.
  std::vector<uint8_t> memory(64 * 1024);
  uint8_t* frame = memory.data() + memory.size() / 2;

  auto accepts = [&](VideoType aType, int32_t aWidth, int32_t aStride,
                     size_t aLength) {
    webrtc::VideoCaptureCapability capability;
    capability.width = aWidth;
    capability.height = 16;
    capability.videoType = aType;
    capture->SetStride(aStride);
    const int before = sink.mFrames;
    const bool accepted =
        capture->IncomingFrame(frame, aLength, capability) == 0;
    EXPECT_EQ(sink.mFrames - before, accepted ? 1 : 0);
    return accepted;
  };

  for (VideoType type : {VideoType::kI420, VideoType::kYV12, VideoType::kNV12,
                         VideoType::kNV21}) {
    EXPECT_TRUE(accepts(type, 32, 0, 32 * 24));
    EXPECT_TRUE(accepts(type, 32, 32, 32 * 24));
    // The last row needs no padding.
    const size_t padding =
        type == VideoType::kNV12 || type == VideoType::kNV21 ? 32 : 16;
    EXPECT_TRUE(accepts(type, 32, 64, 64 * 24 - padding));
    EXPECT_FALSE(accepts(type, 32, 0, 32 * 24 - 1));
    EXPECT_FALSE(accepts(type, 32, 64, 32 * 24));
    EXPECT_FALSE(accepts(type, 32, 64, 64 * 24 - padding - 1));
    EXPECT_FALSE(accepts(type, 32, 30, 32 * 24));
    EXPECT_FALSE(accepts(type, 32, -32, 32 * 24));
    // The rows of an odd width are rounded up.
    EXPECT_TRUE(accepts(type, 31, 0, 32 * 24));
    EXPECT_FALSE(accepts(type, 31, 0, 32 * 24 - 1));
  }

  EXPECT_TRUE(accepts(VideoType::kYUY2, 32, 0, 64 * 16));
  EXPECT_TRUE(accepts(VideoType::kYUY2, 32, 128, 128 * 15 + 64));
  EXPECT_FALSE(accepts(VideoType::kYUY2, 32, 128, 128 * 15 + 63));
  EXPECT_FALSE(accepts(VideoType::kYUY2, 32, 32, 64 * 16));
  EXPECT_FALSE(accepts(VideoType::kYUY2, 32, -64, 64 * 16));

  EXPECT_TRUE(accepts(VideoType::kRGB24, 31, 0, 93 * 16));
  EXPECT_TRUE(accepts(VideoType::kRGB24, 31, 96, 96 * 15 + 93));
  EXPECT_FALSE(accepts(VideoType::kRGB24, 31, 96, 96 * 15 + 92));

  capture->DeRegisterCaptureDataCallback();
}

}  // namespace
