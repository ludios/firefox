/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Bug 2096288: files dropped from a source that offers a portal flavor must be
// exported one URL per item when the drop asks for text/x-moz-url.

#include <gtk/gtk.h>

#include "gtest/gtest.h"
#include "nsComponentManagerUtils.h"
#include "nsDragService.h"
#include "nsDragServiceGtk.h"
#include "nsISupportsPrimitives.h"
#include "nsITransferable.h"
#include "nsString.h"

using namespace mozilla;
using mozilla::widget::nsDragSessionGtk;

static nsString GetExportedURL(DragData* aData, uint32_t aItemIndex) {
  nsCOMPtr<nsITransferable> transferable =
      do_CreateInstance("@mozilla.org/widget/transferable;1");
  transferable->Init(nullptr);
  transferable->AddDataFlavor(kURLMime);
  if (!aData->Export(transferable, aItemIndex)) {
    return u"(not exported)"_ns;
  }
  nsCOMPtr<nsISupports> data;
  if (NS_FAILED(
          transferable->GetTransferData(kURLMime, getter_AddRefs(data)))) {
    return u"(no data)"_ns;
  }
  nsCOMPtr<nsISupportsString> string = do_QueryInterface(data);
  nsString url;
  if (string) {
    string->GetData(url);
  }
  return url;
}

static void CheckPortalFlavor(GdkAtom aFlavor) {
  const char* list[] = {"file:///tmp/one.txt", "file:///tmp/two.txt", nullptr};
  GUniquePtr<char*> uris(g_strdupv(const_cast<char**>(list)));
  RefPtr<DragData> portalData = new DragData(aFlavor, std::move(uris));

  RefPtr<DragData> urlData = portalData->ConvertToMozURL();
  ASSERT_TRUE(urlData);
  EXPECT_EQ(urlData->GetFlavor(), nsDragSession::sURLMimeAtom);
  EXPECT_EQ(urlData->GetURIsNum(), 2);
  EXPECT_TRUE(GetExportedURL(urlData, 0).EqualsLiteral("file:///tmp/one.txt"));
  EXPECT_TRUE(GetExportedURL(urlData, 1).EqualsLiteral("file:///tmp/two.txt"));
}

TEST(GtkDragPortal, PortalFilesConvertToMozURL)
{
  if (!gtk_init_check(nullptr, nullptr)) {
    GTEST_SKIP() << "No GTK display";
  }
  // The flavor atoms are set up by the first drag session.
  RefPtr<nsDragSessionGtk> session = new nsDragSessionGtk();
  ASSERT_NE(nsDragSession::sPortalFileAtom, nsDragSession::sURLMimeAtom);
  CheckPortalFlavor(nsDragSession::sPortalFileAtom);
  CheckPortalFlavor(nsDragSession::sPortalFileTransferAtom);
}
