/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at http://mozilla.org/MPL/2.0/. */

#include "gtest/gtest.h"

#include "IPCTestUtils.h"
#include "mozilla/ErrorResult.h"
#include "mozilla/RemoteLazyInputStream.h"
#include "mozilla/RemoteLazyInputStreamStorage.h"
#include "mozilla/SlicedInputStream.h"
#include "mozilla/dom/BlobImpl.h"
#include "mozilla/dom/IPCBlob.h"
#include "mozilla/dom/IPCBlobUtils.h"
#include "mozilla/gtest/MozAssertions.h"
#include "mozilla/ipc/IPCStreamUtils.h"
#include "nsStringStream.h"
#include "nsThreadUtils.h"

namespace mozilla::ipc {

static already_AddRefed<nsIInputStream> DigitStream() {
  nsCOMPtr<nsIInputStream> stream;
  MOZ_ALWAYS_SUCCEEDS(
      NS_NewCStringInputStream(getter_AddRefs(stream), "0123456789"_ns));
  return stream.forget();
}

static nsCString ReadAll(nsIInputStream* aStream) {
  nsCString result;
  while (true) {
    char buffer[16];
    uint32_t read = 0;
    nsresult rv = aStream->Read(buffer, sizeof(buffer), &read);
    result.Append(buffer, read);
    if (rv == NS_BASE_STREAM_WOULD_BLOCK) {
      PR_Sleep(PR_MillisecondsToInterval(1));
      NS_ProcessPendingEvents(nullptr);
    } else if (read == 0) {
      return result;
    }
  }
}

static RefPtr<RemoteLazyInputStream> Transfer(RemoteLazyInputStream* aStream,
                                              uint64_t aStart,
                                              uint64_t aLength) {
  nsCOMPtr<nsIInputStream> clone;
  MOZ_ALWAYS_SUCCEEDS(
      aStream->CloneWithRange(aStart, aLength, getter_AddRefs(clone)));
  nsCOMPtr<mozIRemoteLazyInputStream> lazy = do_QueryInterface(clone);
  RefPtr<RemoteLazyInputStream> sent =
      static_cast<RemoteLazyInputStream*>(lazy.get());
  RefPtr<RemoteLazyInputStream> received;
  MOZ_ALWAYS_TRUE(SerializeAndDeserialize(std::move(sent), &received));
  return received;
}

static nsCString ReadByID(const RefPtr<RemoteLazyInputStream>& aStream,
                          uint64_t aStart, uint64_t aLength) {
  nsID id{};
  MOZ_ALWAYS_SUCCEEDS(aStream->GetInternalStreamID(id));
  nsCOMPtr<nsIInputStream> stream;
  RemoteLazyInputStreamStorage::Get().unwrap()->GetStream(
      id, aStart, aLength, getter_AddRefs(stream));
  return stream ? ReadAll(stream) : "no stream"_ns;
}

TEST(RemoteLazyInputStream, StreamWithoutActor)
{
  nsCOMPtr<nsIInputStream> digits = DigitStream();
  RefPtr<RemoteLazyInputStream> whole =
      RemoteLazyInputStream::WrapStream(digits);
  // An empty clone has a stream of its own, but no actor.
  EXPECT_EQ(ReadByID(Transfer(whole, 3, 0), 0, UINT64_MAX), ""_ns);
}

TEST(RemoteLazyInputStream, SliceCannotReachRestOfStream)
{
  nsCOMPtr<nsIInputStream> digits = DigitStream();
  RefPtr<RemoteLazyInputStream> whole =
      RemoteLazyInputStream::WrapStream(digits);
  EXPECT_EQ(ReadByID(Transfer(whole, 0, UINT64_MAX), 0, UINT64_MAX),
            "0123456789"_ns);

  RefPtr<RemoteLazyInputStream> slice = Transfer(whole, 2, 5);
  EXPECT_EQ(ReadByID(slice, 0, UINT64_MAX), "23456"_ns);
  EXPECT_EQ(ReadByID(slice, 1, 3), "345"_ns);
  EXPECT_EQ(ReadByID(slice, 5, 1), ""_ns);

  RefPtr<RemoteLazyInputStream> inner = Transfer(slice, 1, 3);
  whole = nullptr;
  slice = nullptr;
  EXPECT_EQ(ReadByID(inner, 0, UINT64_MAX), "345"_ns);
}

TEST(RemoteLazyInputStream, CloneSliceAfterReading)
{
  nsCOMPtr<nsIInputStream> digits = DigitStream();
  RefPtr<RemoteLazyInputStream> whole =
      RemoteLazyInputStream::WrapStream(digits);
  nsCOMPtr<nsIInputStream> slice;
  ASSERT_NS_SUCCEEDED(whole->CloneWithRange(2, 5, getter_AddRefs(slice)));

  char digit = 0;
  uint32_t read = 0;
  ASSERT_NS_SUCCEEDED(slice->Read(&digit, 1, &read));
  ASSERT_EQ(read, 1u);
  EXPECT_EQ(digit, '2');

  nsCOMPtr<nsICloneableInputStreamWithRange> cloneable =
      do_QueryInterface(slice);
  nsCOMPtr<nsIInputStream> clone;
  ASSERT_NS_SUCCEEDED(cloneable->Clone(getter_AddRefs(clone)));
  EXPECT_EQ(ReadAll(clone), "3456"_ns);
  ASSERT_NS_SUCCEEDED(cloneable->CloneWithRange(0, 2, getter_AddRefs(clone)));
  EXPECT_EQ(ReadAll(clone), "34"_ns);
}

TEST(SlicedInputStream, SerializesOnlyTheSlice)
{
  nsCOMPtr<nsIInputStream> slice = new SlicedInputStream(DigitStream(), 2, 5);
  IPCStream params;
  ASSERT_TRUE(
      SerializeIPCStream(slice.forget(), params, /* aAllowLazy */ false));
  EXPECT_NE(params.stream().type(),
            InputStreamParams::TSlicedInputStreamParams);
  nsCOMPtr<nsIInputStream> received = DeserializeIPCStream(params);
  ASSERT_TRUE(received);
  EXPECT_EQ(ReadAll(received), "23456"_ns);
}

TEST(IPCBlobUtils, BlobWithoutStreamIsEmpty)
{
  dom::IPCBlob blob;
  blob.size() = 10;
  blob.inputStream() = RefPtr<RemoteLazyInputStream>();

  RefPtr<dom::BlobImpl> impl = dom::IPCBlobUtils::Deserialize(blob);
  ASSERT_TRUE(impl);
  IgnoredErrorResult rv;
  EXPECT_EQ(impl->GetSize(rv), 0u);
  nsCOMPtr<nsIInputStream> stream;
  impl->CreateInputStream(getter_AddRefs(stream), rv);
  ASSERT_FALSE(rv.Failed());
  EXPECT_EQ(ReadAll(stream), ""_ns);
}

}  // namespace mozilla::ipc
