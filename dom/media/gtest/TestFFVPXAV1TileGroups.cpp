/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

#include <dlfcn.h>

#include <initializer_list>

#include "FFVPXRuntimeLinker.h"
#include "gtest/gtest.h"
#include "mozilla/ScopeExit.h"
#include "nsTArray.h"

extern "C" {
#include "libavcodec/avcodec.h"
}

using namespace mozilla;

// Sends a key frame of 128x64 pixels in two tiles to ffvpx's AV1 decoder.
// aTileGroups is the first tile group without an OBU header of its own, and any
// further OBUs.
static int SendTwoTileFrame(uint8_t aFrameObuSize,
                            std::initializer_list<uint8_t> aTileGroups) {
  void* lib = dlopen("libmozavcodec.so", RTLD_NOW | RTLD_NOLOAD);
  if (!lib) {
    ADD_FAILURE() << "libmozavcodec.so should be loaded";
    return 0;
  }
  auto closeLib = MakeScopeExit([&] { dlclose(lib); });

#define GET_FUNC(name) \
  auto* name##_ = reinterpret_cast<decltype(&name)>(dlsym(lib, #name))
  GET_FUNC(avcodec_find_decoder_by_name);
  GET_FUNC(avcodec_alloc_context3);
  GET_FUNC(avcodec_open2);
  GET_FUNC(avcodec_send_packet);
  GET_FUNC(avcodec_free_context);
  GET_FUNC(av_packet_alloc);
  GET_FUNC(av_packet_free);
#undef GET_FUNC

  const AVCodec* codec = avcodec_find_decoder_by_name_("av1");
  if (!codec) {
    ADD_FAILURE() << "ffvpx should have its AV1 decoder";
    return 0;
  }
  AVCodecContext* context = avcodec_alloc_context3_(codec);
  // The decoder then parses and checks frames, but needs no hardware.
  context->skip_frame = AVDISCARD_ALL;
  EXPECT_EQ(avcodec_open2_(context, codec, nullptr), 0);

  // Temporal delimiter, sequence header and frame header
  nsTArray<uint8_t> data = {0x12, 0x00,          0x0a, 0x0a, 0x00, 0x00, 0x00,
                            0x03, 0x2f,          0xff, 0xcd, 0xaf, 0x90, 0x04,
                            0x32, aFrameObuSize, 0x10, 0x00, 0xc4, 0x00, 0x00,
                            0x00, 0x28,          0x00, 0x00};
  data.AppendElements(aTileGroups.begin(), aTileGroups.size());

  AVPacket* packet = av_packet_alloc_();
  packet->size = static_cast<int>(data.Length());
  data.AppendElements(AV_INPUT_BUFFER_PADDING_SIZE);
  packet->data = data.Elements();
  int result = avcodec_send_packet_(context, packet);

  av_packet_free_(&packet);
  avcodec_free_context_(&context);
  return result;
}

TEST(FFVPXAV1TileGroups, RefusesMissingTiles)
{
  ASSERT_TRUE(FFVPXRuntimeLinker::Init());

  // Both tiles in one group
  EXPECT_EQ(SendTwoTileFrame(15, {0x00, 0x01, 0x09, 0xac, 0x09, 0xac}), 0);
  // One group for each tile
  EXPECT_EQ(
      SendTwoTileFrame(12, {0x80, 0x09, 0xac, 0x22, 0x03, 0xe0, 0x09, 0xac}),
      0);
  // Only the second tile
  EXPECT_EQ(SendTwoTileFrame(12, {0xe0, 0x09, 0xac}), AVERROR_INVALIDDATA);
}
