/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

#include "CookieStoreNotifier.h"

#include "CookieChangeEvent.h"
#include "CookieStore.h"
#include "ThirdPartyUtil.h"
#include "mozilla/StaticPrefs_network.h"
#include "mozilla/dom/Document.h"
#include "mozilla/dom/WorkerPrivate.h"
#include "mozilla/net/Cookie.h"
#include "mozilla/net/CookieCommons.h"
#include "nsContentUtils.h"
#include "nsGlobalWindowInner.h"
#include "nsICookie.h"
#include "nsICookieNotification.h"
#include "nsISerialEventTarget.h"
#include "nsPIDOMWindowInlines.h"

namespace mozilla::dom {

NS_IMPL_ISUPPORTS(CookieStoreNotifier, nsIObserver);

// static
already_AddRefed<CookieStoreNotifier> CookieStoreNotifier::Create(
    CookieStore* aCookieStore) {
  MOZ_ASSERT(NS_IsMainThread());

  nsCOMPtr<nsPIDOMWindowInner> window = aCookieStore->GetOwnerWindow();
  MOZ_ASSERT(window);

  nsCOMPtr<Document> document = window->GetExtantDoc();
  if (NS_WARN_IF(!document)) {
    return nullptr;
  }

  nsIPrincipal* principal = document->NodePrincipal();
  if (NS_WARN_IF(!principal)) {
    return nullptr;
  }

  nsCString baseDomain;
  if (NS_WARN_IF(NS_FAILED(
          net::CookieCommons::GetBaseDomain(principal, baseDomain)))) {
    return nullptr;
  }

  if (baseDomain.IsEmpty()) {
    return nullptr;
  }

  nsCString host;
  if (NS_WARN_IF(NS_FAILED(
          nsContentUtils::GetHostOrIPv6WithBrackets(principal, host))) ||
      host.IsEmpty()) {
    return nullptr;
  }

  nsCOMPtr<nsIObserverService> os = mozilla::services::GetObserverService();
  if (NS_WARN_IF(!os)) {
    return nullptr;
  }

  bool isPrivate = principal->OriginAttributesRef().IsPrivateBrowsing();
  RefPtr<CookieStoreNotifier> notifier =
      new CookieStoreNotifier(aCookieStore, baseDomain, host, isPrivate);

  nsresult rv = os->AddObserver(
      notifier, isPrivate ? "private-cookie-changed" : "cookie-changed", false);
  (void)NS_WARN_IF(NS_FAILED(rv));

  return notifier.forget();
}

CookieStoreNotifier::CookieStoreNotifier(CookieStore* aCookieStore,
                                         const nsACString& aBaseDomain,
                                         const nsACString& aHost,
                                         bool aIsPrivateBrowsing)
    : mCookieStore(aCookieStore),
      mBaseDomain(aBaseDomain),
      mHost(aHost),
      mIsPrivateBrowsing(aIsPrivateBrowsing) {
  MOZ_ASSERT(NS_IsMainThread());
  MOZ_ASSERT(aCookieStore);
}

CookieStoreNotifier::~CookieStoreNotifier() = default;

void CookieStoreNotifier::Disentangle() {
  MOZ_ASSERT(NS_IsMainThread());

  mCookieStore = nullptr;
  mDelayedDOMEvents.Clear();

  nsCOMPtr<nsIObserverService> os = mozilla::services::GetObserverService();
  if (NS_WARN_IF(!os)) {
    return;
  }

  nsresult rv = os->RemoveObserver(
      this, mIsPrivateBrowsing ? "private-cookie-changed" : "cookie-changed");
  (void)NS_WARN_IF(NS_FAILED(rv));
}

NS_IMETHODIMP
CookieStoreNotifier::Observe(nsISupports* aSubject, const char* aTopic,
                             const char16_t* aData) {
  MOZ_ASSERT(NS_IsMainThread());

  nsCOMPtr<nsICookieNotification> notification = do_QueryInterface(aSubject);
  NS_ENSURE_TRUE(notification, NS_ERROR_FAILURE);

  auto action = notification->GetAction();
  if (action != nsICookieNotification::COOKIE_DELETED &&
      action != nsICookieNotification::COOKIE_ADDED &&
      action != nsICookieNotification::COOKIE_CHANGED) {
    return NS_OK;
  }

  nsAutoCString baseDomain;
  nsresult rv = notification->GetBaseDomain(baseDomain);
  if (NS_WARN_IF(NS_FAILED(rv)) || baseDomain.IsEmpty()) {
    return rv;
  }

  if (baseDomain != mBaseDomain) {
    return NS_OK;
  }

  nsCOMPtr<nsICookie> cookie;
  rv = notification->GetCookie(getter_AddRefs(cookie));
  if (NS_WARN_IF(NS_FAILED(rv))) {
    return rv;
  }

  if (!CanReadCookie(net::Cookie::Cast(cookie))) {
    return NS_OK;
  }

  CookieListItem item;
  CookieStore::CookieStructToItem(net::Cookie::Cast(cookie)->ToIPC(), &item);

  if (action == nsICookieNotification::COOKIE_DELETED) {
    item.mValue.Reset();
  }

  bool deletedEvent = action == nsICookieNotification::COOKIE_DELETED;

  GetCurrentSerialEventTarget()->Dispatch(NS_NewRunnableFunction(
      __func__, [self = RefPtr(this), item = std::move(item), deletedEvent] {
        self->DispatchEvent(item, deletedEvent);
      }));

  return NS_OK;
}

bool CookieStoreNotifier::CanReadCookie(net::Cookie* aCookie) const {
  if (!net::CookieCommons::DomainMatches(aCookie, mHost) ||
      aCookie->IsHttpOnly()) {
    return false;
  }

  nsCOMPtr<nsPIDOMWindowInner> window =
      mCookieStore ? mCookieStore->GetOwnerWindow() : nullptr;
  RefPtr<Document> document = window ? window->GetExtantDoc() : nullptr;

  nsCOMPtr<nsIPrincipal> principal;
  nsCOMPtr<nsIPrincipal> partitionedPrincipal;
  if (net::CookieCommons::CheckGlobalAndRetrieveCookiePrincipals(
          document, getter_AddRefs(principal),
          getter_AddRefs(partitionedPrincipal)) !=
      net::CookieCommons::SecurityChecksResult::eContinue) {
    return false;
  }

  const OriginAttributes& attrs = aCookie->OriginAttributesRef();
  if (attrs != principal->OriginAttributesRef() &&
      (!partitionedPrincipal ||
       attrs != partitionedPrincipal->OriginAttributesRef())) {
    return false;
  }

  if (!StaticPrefs::network_cookie_CHIPS_affectsTCP() && partitionedPrincipal &&
      !attrs.mPartitionKey.IsEmpty() && !aCookie->RawIsPartitioned()) {
    return false;
  }

  bool isThirdParty = true;
  if (ThirdPartyUtil* thirdPartyUtil = ThirdPartyUtil::GetInstance()) {
    (void)thirdPartyUtil->IsThirdPartyWindow(window->GetOuterWindow(), nullptr,
                                             &isThirdParty);
  }

  nsCOMPtr<nsIURI> uri = principal->GetURI();
  if (isThirdParty &&
      !net::CookieCommons::ShouldIncludeCrossSiteCookie(
          aCookie, uri, document->CookieJarSettings()->GetPartitionForeign(),
          attrs.IsPrivateBrowsing(), document->UsingStorageAccess(),
          document->IsOn3PCBExceptionList())) {
    return false;
  }

  nsAutoCString path;
  return NS_SUCCEEDED(principal->GetFilePath(path)) &&
         net::CookieCommons::PathMatches(aCookie->Path(), path);
}

void CookieStoreNotifier::DispatchEvent(const CookieListItem& aItem,
                                        bool aDeletedEvent) {
  MOZ_ASSERT(NS_IsMainThread());

  if (!mCookieStore) {
    return;
  }

  RefPtr<Event> event =
      aDeletedEvent
          ? CookieChangeEvent::CreateForDeletedCookie(mCookieStore, aItem)
          : CookieChangeEvent::CreateForChangedCookie(mCookieStore, aItem);

  if (!event) {
    return;
  }

  nsCOMPtr<nsPIDOMWindowInner> window = mCookieStore->GetOwnerWindow();
  if (!window) {
    return;
  }

  RefPtr<BrowsingContext> bc = window->GetBrowsingContext();
  if (!bc) {
    return;
  }

  if (bc->IsInBFCache() ||
      (window->GetExtantDoc() && window->GetExtantDoc()->GetBFCacheEntry())) {
    mDelayedDOMEvents.AppendElement(event);
    return;
  }

  mCookieStore->DispatchEvent(*event);
}

void CookieStoreNotifier::FireDelayedDOMEvents() {
  MOZ_ASSERT(NS_IsMainThread());

  RefPtr<CookieStoreNotifier> kungFuDeathGrip(this);

  nsTArray<RefPtr<Event>> delayedDOMEvents;
  delayedDOMEvents.SwapElements(mDelayedDOMEvents);

  for (Event* event : delayedDOMEvents) {
    // mCookieStore is a raw pointer cleared by Disentangle().
    if (!mCookieStore) {
      break;
    }

    mCookieStore->DispatchEvent(*event);
  }
}

}  // namespace mozilla::dom
