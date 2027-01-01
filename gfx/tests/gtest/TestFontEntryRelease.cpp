/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

#include "gfxFontEntry.h"
#include "gtest/gtest.h"
#include "mozilla/RefPtr.h"
#include "mozilla/SyncRunnable.h"
#include "nsThreadUtils.h"

using namespace mozilla;

namespace {

struct Destroyed {
  Atomic<uint32_t> mOnMainThread{0};
  Atomic<uint32_t> mOnOtherThreads{0};
};

class TestFontEntry final : public gfxFontEntry {
 public:
  explicit TestFontEntry(Destroyed& aDestroyed)
      : gfxFontEntry("TestFontEntry"_ns), mDestroyed(aDestroyed) {
    mIsDataUserFont = true;
  }

  gfxFontEntry* Clone() const override { return nullptr; }

 protected:
  ~TestFontEntry() override {
    NS_IsMainThread() ? ++mDestroyed.mOnMainThread
                      : ++mDestroyed.mOnOtherThreads;
  }

  gfxFont* CreateFontInstance(const gfxFontStyle*) override { return nullptr; }
  FontTableCache* GetFontTableCache(bool) override { return nullptr; }

 private:
  Destroyed& mDestroyed;
};

// Doesn't run events of the main thread.
void ReleaseOnOtherThread(RefPtr<gfxFontEntry>&& aEntry) {
  nsCOMPtr<nsIThread> thread;
  ASSERT_TRUE(
      NS_SUCCEEDED(NS_NewNamedThread("FontEntryTest", getter_AddRefs(thread))));
  SyncRunnable::DispatchToThread(
      thread, NS_NewRunnableFunction(
                  "ReleaseFontEntry",
                  [entry = std::move(aEntry)]() mutable { entry = nullptr; }));
  thread->AsyncShutdown();
}

}  // namespace

TEST(FontEntryRelease, LastReferenceOnOtherThread)
{
  Destroyed destroyed;
  ReleaseOnOtherThread(MakeRefPtr<TestFontEntry>(destroyed));
  EXPECT_EQ(destroyed.mOnOtherThreads, 0u);
  EXPECT_EQ(destroyed.mOnMainThread, 0u);

  NS_ProcessPendingEvents(nullptr);
  EXPECT_EQ(destroyed.mOnOtherThreads, 0u);
  EXPECT_EQ(destroyed.mOnMainThread, 1u);
}

// UserFontCache::GetFont can return an entry after another thread has given up
// the last reference.
TEST(FontEntryRelease, NewReferenceBeforeDestruction)
{
  Destroyed destroyed;
  RefPtr<gfxFontEntry> entry = MakeRefPtr<TestFontEntry>(destroyed);
  gfxFontEntry* raw = entry;
  ReleaseOnOtherThread(std::move(entry));
  ASSERT_EQ(destroyed.mOnOtherThreads, 0u);
  ASSERT_EQ(destroyed.mOnMainThread, 0u);

  entry = raw;
  NS_ProcessPendingEvents(nullptr);
  EXPECT_EQ(destroyed.mOnMainThread, 0u);

  entry = nullptr;
  EXPECT_EQ(destroyed.mOnMainThread, 1u);
  EXPECT_EQ(destroyed.mOnOtherThreads, 0u);
}
