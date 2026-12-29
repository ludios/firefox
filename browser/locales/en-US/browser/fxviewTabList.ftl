# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

# Variables:
#   $date (string) - Date to be formatted based on locale
fxviewtabrow-date = { DATETIME($date, dateStyle: "short") }

# Variables:
#   $time (string) - Time to be formatted based on locale
fxviewtabrow-time = { DATETIME($time, timeStyle: "short") }

# Variables:
#   $targetURI (string) - URL of tab that will be opened in the new tab
fxviewtabrow-tabs-list-tab =
  .title = Open { $targetURI } in a new tab

# Variables:
#   $containerName (string) - Name of the container of the visit or tab
fxviewtabrow-container-indicator =
  .aria-label = Container: { $containerName }

# Variables:
#   $tabTitle (string) - Title of tab being closed
fxviewtabrow-close-tab-button =
  .title = Close { $tabTitle }

# Variables:
#   $tabTitle (string) - Title of tab being dismissed
fxviewtabrow-dismiss-tab-button =
  .title = Dismiss { $tabTitle }

# Used instead of the localized relative time when a timestamp is within a minute or so of now
fxviewtabrow-just-now-timestamp = Just now

# Strings below are used for context menu options within panel-list.
# For developers, this duplicates command because the label attribute is required.

fxviewtabrow-delete = Delete
    .accesskey = D
fxviewtabrow-forget-about-this-site = Forget about this site…
    .accesskey = F
fxviewtabrow-open-in-window = Open in new window
    .accesskey = N
fxviewtabrow-open-in-private-window = Open in new private window
    .accesskey = P
# “Bookmark” is a verb, as in "Bookmark this page" (add to bookmarks).
fxviewtabrow-add-bookmark = Bookmark…
    .accesskey = B
fxviewtabrow-copy-link = Copy link
    .accesskey = L
fxviewtabrow-close-tab = Close tab
    .accesskey = C
fxviewtabrow-move-tab = Move tab
    .accesskey = v
fxviewtabrow-move-tab-start = Move to start
    .accesskey = S
fxviewtabrow-move-tab-end = Move to end
    .accesskey = E
fxviewtabrow-move-tab-window = Move to new window
    .accesskey = W
fxviewtabrow-send-to-device = Send to device
    .accesskey = n
fxviewtabrow-send-to-mobile = Send to mobile
    .accesskey = n
fxviewtabrow-pin-tab = Pin tab
    .accesskey = P
fxviewtabrow-unpin-tab = Unpin tab
    .accesskey = p
fxviewtabrow-mute-tab = Mute tab
    .accesskey = M
fxviewtabrow-unmute-tab = Unmute tab
    .accesskey = m

# Variables:
#   $tabTitle (string) - Title of the tab to which the context menu is associated
fxviewtabrow-options-menu-button =
  .title = Options for { $tabTitle }

## Strings below are to be used without context (tab title/URL) on mute/unmute buttons

fxviewtabrow-mute-tab-button-no-context =
  .title = Mute tab
fxviewtabrow-unmute-tab-button-no-context =
  .title = Unmute tab

## The following strings are for displaying elements in Firefox View to prompt users to sign in, enable sync, pair a device, or troubleshoot device issues.

fxviewtabrow-send-to-mobile-sign-in = Sign in to send tabs
fxviewtabrow-send-to-mobile-turn-on-sync = Turn on sync to send tabs
fxviewtabrow-send-to-mobile-connect-device = Connect a device to send tabs
fxviewtabrow-send-to-mobile-device-missing2 = Don’t see your device?
fxviewtabrow-send-to-mobile-not-verified = Account not verified
fxviewtabrow-send-to-mobile-verify-account = Verify your account
