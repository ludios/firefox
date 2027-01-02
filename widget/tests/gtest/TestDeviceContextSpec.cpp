/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

#include "gtest/gtest.h"
#include "mozilla/gfx/PrintPromise.h"
#include "mozilla/gfx/PrintTargetSkPDF.h"
#include "nsDeviceContext.h"
#include "nsIDeviceContextSpec.h"
#include "nsIOutputStream.h"
#include "nsIStorageStream.h"
#include "nsPrintSettingsImpl.h"

using mozilla::gfx::PrintEndDocumentPromise;
using mozilla::gfx::PrintTarget;
using mozilla::gfx::PrintTargetSkPDF;

namespace {

class MockDeviceContextSpec final : public nsIDeviceContextSpec {
 public:
  NS_DECL_ISUPPORTS

  MockDeviceContextSpec() { mPrintSettings = new nsPrintSettings(); }

  NS_IMETHOD Init(nsIPrintSettings*, bool) override { return NS_OK; }

  already_AddRefed<PrintTarget> MakePrintTarget() override {
    nsCOMPtr<nsIStorageStream> storage;
    nsCOMPtr<nsIOutputStream> stream;
    MOZ_ALWAYS_SUCCEEDS(
        NS_NewStorageStream(4096, UINT32_MAX, getter_AddRefs(storage)));
    MOZ_ALWAYS_SUCCEEDS(storage->GetOutputStream(0, getter_AddRefs(stream)));
    return PrintTargetSkPDF::CreateOrNull(stream);
  }

  NS_IMETHOD BeginDocument(const nsAString&, const nsAString&,
                           mozilla::dom::WindowContext*, int32_t,
                           int32_t) override {
    return NS_OK;
  }

  RefPtr<PrintEndDocumentPromise> EndDocument() override {
    mEnded++;
    return PrintEndDocumentPromise::CreateAndResolve(true, __func__);
  }

  void AbortDocument() override { mAborted++; }

  int mEnded = 0;
  int mAborted = 0;

 private:
  ~MockDeviceContextSpec() = default;
};

NS_IMPL_ISUPPORTS(MockDeviceContextSpec, nsIDeviceContextSpec)

}  // namespace

// EndDocument() sends the job to the printer, so it must not be called for one
// that was aborted.
TEST(DeviceContextSpec, AbortDocument)
{
  for (bool abort : {false, true}) {
    RefPtr<MockDeviceContextSpec> spec = new MockDeviceContextSpec();
    RefPtr<nsDeviceContext> context = new nsDeviceContext();
    ASSERT_TRUE(NS_SUCCEEDED(context->InitForPrinting(spec)));
    ASSERT_TRUE(NS_SUCCEEDED(
        context->BeginDocument(u"title"_ns, u""_ns, nullptr, 1, 1)));
    if (abort) {
      EXPECT_TRUE(NS_SUCCEEDED(context->AbortDocument()));
    } else {
      (void)context->EndDocument();
    }
    EXPECT_FALSE(context->IsCurrentlyPrintingDocument());
    EXPECT_EQ(spec->mEnded, abort ? 0 : 1);
    EXPECT_EQ(spec->mAborted, abort ? 1 : 0);
  }
}
