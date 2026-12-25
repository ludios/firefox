/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

#include "nsAHttpConnection.h"

#include "mozilla/Components.h"
#include "nsSocketTransportService2.h"
#include "nsThreadUtils.h"

namespace mozilla::net {

NS_IMPL_ADDREF(nsAHttpConnection)

// Sessions have weak references, which the socket thread can upgrade as long as
// the last strong reference isn't gone. So only the socket thread may drop
// that.
bool nsAHttpConnection::DispatchRelease() {
  if (OnSocketThread()) {
    return false;
  }

  nsCOMPtr<nsIEventTarget> sts =
      mozilla::components::SocketTransport::Service();
  // Without the socket thread, at shutdown, leak the connection instead.
  if (sts) {
    (void)NS_WARN_IF(NS_FAILED(sts->Dispatch(
        NewNonOwningRunnableMethod("net::nsAHttpConnection::Release", this,
                                   &nsAHttpConnection::Release),
        NS_DISPATCH_NORMAL)));
  }
  return true;
}

NS_IMETHODIMP_(MozExternalRefCountType)
nsAHttpConnection::Release() {
  nsrefcnt count = mRefCnt - 1;
  if (DispatchRelease()) {
    return count;
  }

  MOZ_ASSERT(0 != mRefCnt, "dup release");
  count = --mRefCnt;
  NS_LOG_RELEASE(this, count, "nsAHttpConnection");
  if (0 == count) {
    mRefCnt = 1; /* stablize */
    delete this;
    return 0;
  }
  return count;
}

NS_IMPL_QUERY_INTERFACE0(nsAHttpConnection)

nsAHttpConnection::~nsAHttpConnection() = default;

}  // namespace mozilla::net
