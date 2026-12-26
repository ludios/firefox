/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

#include <initializer_list>

#include "gtest/gtest.h"
#include "mozilla/NullPrincipal.h"
#include "mozilla/dom/DataTransfer.h"
#include "nsContentUtils.h"
#include "nsIObjectOutputStream.h"
#include "nsIStorageStream.h"
#include "nsITransferable.h"
#include "nsStreamUtils.h"
#include "nsVariant.h"

using namespace mozilla;
using namespace mozilla::dom;

// Returns the data of a kCustomTypesMime item that contains aFormats.
static already_AddRefed<nsIVariant> CustomTypes(
    std::initializer_list<nsLiteralString> aFormats) {
  nsCOMPtr<nsIStorageStream> storage;
  NS_NewStorageStream(4096, UINT32_MAX, getter_AddRefs(storage));
  nsCOMPtr<nsIOutputStream> output;
  storage->GetOutputStream(0, getter_AddRefs(output));
  nsCOMPtr<nsIObjectOutputStream> stream = NS_NewObjectOutputStream(output);

  auto write = [&](const nsAString& aString) {
    stream->Write32(aString.Length() * sizeof(char16_t));
    stream->WriteBytes(
        Span(reinterpret_cast<const uint8_t*>(aString.BeginReading()),
             aString.Length() * sizeof(char16_t)));
  };
  for (const auto& format : aFormats) {
    stream->Write32(1);  // eCustomClipboardTypeId_String
    write(format);
    write(u"data"_ns);
  }
  stream->Write32(0);  // eCustomClipboardTypeId_None
  output->Close();

  nsCOMPtr<nsIInputStream> input;
  storage->NewInputStream(0, getter_AddRefs(input));
  nsAutoCString bytes;
  NS_ConsumeStream(input, UINT32_MAX, bytes);

  RefPtr<nsVariantCC> variant = new nsVariantCC();
  variant->SetAsACString(bytes);
  return variant.forget();
}

static nsTArray<nsString> TypesFromOtherProcess(nsIPrincipal* aPrincipal) {
  RefPtr<DataTransfer> dataTransfer =
      new DataTransfer(nullptr, eDragStart, /* aIsExternal */ false, Nothing());
  nsCOMPtr<nsIVariant> data =
      CustomTypes({u"text/x-moz-place"_ns, u"TEXT/X-MOZ-PLACE"_ns,
                   u"application/x-moz-tabbrowser-tab"_ns, u"x-custom"_ns});
  dataTransfer->SetDataWithPrincipalFromOtherProcess(
      NS_LITERAL_STRING_FROM_CSTRING(kCustomTypesMime), data, 0, aPrincipal,
      /* aHidden */ false);

  nsTArray<nsString> types;
  dataTransfer->GetTypes(types, CallerType::System);
  return types;
}

TEST(DataTransferTest, InternalTypesFromContentProcess)
{
  RefPtr<NullPrincipal> principal =
      NullPrincipal::CreateWithoutOriginAttributes();
  nsTArray<nsString> types = TypesFromOtherProcess(principal);
  ASSERT_EQ(types.Length(), 1u);
  EXPECT_TRUE(types[0].EqualsLiteral("x-custom"));

  types = TypesFromOtherProcess(nsContentUtils::GetSystemPrincipal());
  EXPECT_EQ(types.Length(), 3u);
}
