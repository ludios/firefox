/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

#include "gtest/gtest.h"
#include "mozilla/SpinEventLoopUntil.h"
#include "mozilla/dom/BlobImpl.h"
#include "mozilla/dom/MutableBlobStorage.h"

using namespace mozilla;
using namespace mozilla::dom;

namespace {

class Callback final : public MutableBlobStorageCallback {
 public:
  NS_INLINE_DECL_THREADSAFE_REFCOUNTING(Callback, override)

  void BlobStoreCompleted(MutableBlobStorage*, BlobImpl* aBlob,
                          nsresult aRv) override {
    mDone = true;
    mBlob = aBlob;
    mRv = aRv;
  }

  bool mDone = false;
  RefPtr<BlobImpl> mBlob;
  nsresult mRv = NS_OK;

 private:
  ~Callback() = default;
};

}  // namespace

TEST(MutableBlobStorage, NoBlobAfterFailedAppend)
{
  auto storage =
      MakeRefPtr<MutableBlobStorage>(MutableBlobStorage::eOnlyInMemory);
  EXPECT_EQ(storage->Append("a", 1), NS_OK);
  // No buffer can be that large, so this fails before it reads the data.
  EXPECT_EQ(storage->Append("b", UINT32_MAX), NS_ERROR_OUT_OF_MEMORY);
  // This one would fit, but there would be a gap before it.
  EXPECT_EQ(storage->Append("c", 1), NS_ERROR_OUT_OF_MEMORY);

  auto callback = MakeRefPtr<Callback>();
  storage->GetBlobImplWhenReady(""_ns, callback);
  MOZ_ALWAYS_TRUE(SpinEventLoopUntil("NoBlobAfterFailedAppend"_ns,
                                     [&] { return callback->mDone; }));
  EXPECT_EQ(callback->mRv, NS_ERROR_OUT_OF_MEMORY);
  EXPECT_FALSE(callback->mBlob);
}
