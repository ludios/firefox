# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

## Toolbar button that records the traffic of the current tab's website, so
## that other programs can read it later.
##
## Variables:
##   $site (String) - The website's domain, e.g. "example.com"

trafficlog-button =
    .label = Record traffic
    .tooltiptext = Record the traffic of a website
trafficlog-button-off =
    .label = Record traffic
    .tooltiptext = Record the traffic of { $site }
trafficlog-button-on =
    .label = Stop recording traffic
    .tooltiptext = Recording the traffic of { $site }. Click to stop
trafficlog-reload-message = Recording the traffic of { $site }. What its tabs loaded before is missing until they are reloaded.
trafficlog-reload-button = Reload its tabs
    .accesskey = R
trafficlog-failed-message = The traffic of { $site } is no longer recorded, because writing to the disk failed.
