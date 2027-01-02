# Security fixes that upstream lacks

On 2026-12-25, agents read upstream's security fixes of the previous six weeks (base 878c1c96d855) and the code around them. About 240 commits on `prime` came from that, between f93b998537ac (2026-12-25) and a9a40a3bffb3 (2026-12-26), mixed with some of other work. A review of these commits led to another 212 on 2026-12-26 (f75e34fb2c23^..2b8d579ab792), which repair mistakes in them and close more holes. Two more audits, of older security fixes and of code that no fix had touched, led to the commits 57075de25391^..f67752d53df5. Each message says what was wrong and how web content or a compromised content process could use it.

OpenAI refused many of the reviews on those days. GPT did them on 2026-12-29, which led to 2db5f6ed8487 and 298ad8c5a630, and then those of the 212 repairs and of 28 commits of the audits (03cd4c4d24a1^..7e08e9e7847a), which led to 8d10b2d25183^..44f77479a8d2.

A fourth audit led to the 75 commits 60352e16e314^..b420de317683 of 2026-12-31 and their follow-ups acbb6a07a4d4^..4a6c34557715, a fifth to the 65 commits 58335805ca36^..3435a3cac1c9 of 2027-01-01. A sixth and a seventh led to the 96 commits 9c7ed01d2fc7^..20ea65d1cf8a of 2027-01-02, some of them for holes that turned up while fixing, and their follow-ups 751898fcf834^..e0b204a13e2c. An eighth found [17 more](<Security audits/Eighth audit, fixes of 2026-01-23 to 2026-03-06/All findings.md>), which aren't fixed yet.

The reports of the audits, with ways to use the holes: [Security audits](<Security audits/Overview.md>).

## For a rebase

- These upstream commits had been backed out and are relanded here, with repairs in commits of their own. Drop both when upstream lands them again, but compare first, because the repairs may still be needed: bugs 2054725, 2056124, 2072541, 2087711, 2094595, 2096565, 2097985, 2105883 and 2105889. Their subjects start with the bug number; a repair's message names the bug. Upstream landed bug 2103842 again on 2026-12-28, but with the condition that loses rows of floated tables in print, so de0c225a901d keeps the fork's.
- Upstream will fix many of the other holes in its own way. When a rebase conflicts in such a place, prefer upstream's version if it covers the case in the commit message, and keep the fork's test.
- Fields of `BrowsingContext` and `WindowContext`: the fork replaced most `CanSet::Unrestricted` with an owner, embedder or parent check. A new upstream field or a new sender needs the same thought.
- The parent process now validates the principals, the origin attributes and the `Origin` header of requests from content processes, and keeps back responses that the principal may not read. New upstream code that requests with a foreign principal from a content process gets NS_ERROR_CONTENT_BLOCKED; so far these were honest: style sheets of users and extensions, XSLT, developer tools (the checks are off only for processes of a tab that they debug), PDF viewer, reader mode.
- Images of websites in the browser's own interface go through `moz-remote-image:`, which requests them with a null principal. (The trust panel's icon doesn't yet: 8A1 of the eighth audit.) A new upstream user of it that names another principal still works, but an image with `Cross-Origin-Resource-Policy: same-origin` doesn't show.
- `HttpChannelOpenArgs` has no `thirdPartyFlags`, and responses sent to a content process have no `Authorization` headers. A conflict there most likely means that upstream code reads them in the content process.
- The `documentURI` of a `WindowGlobalParent` is whatever the content process says; only the principal is validated. `E10SUtils.mayLoadInRemoteType()` tells whether the process could have loaded such a URL.

## Changed on purpose

For when something seems broken. The commit messages have the details.

Privacy and network:

- A cross-origin frame reaches local addresses only with `allow="local-network"` or `allow="loopback-network"`, even if its own site has the permission. The Local Network Access prompt also covers popups, frames, pages of service workers, Early Hints, Reader View, WebSockets over an HTTP/2 connection that is already open, and private IPv4 addresses inside NAT64 and 6to4 ones; DNS over HTTPS answers with those are refused. Violation reports from workers and the Reporting API, and imported scripts in the update check of a service worker, are refused without a prompt. A preconnect hint does nothing for 100.64.0.0/10 (Tailscale, carrier-grade NAT), as for other local addresses.
- Cookies: requests of documents without a window carry no SameSite cookies to other sites; workers in third-party frames don't use first-party cookies; cookie extensions don't see or delete cookies of restricted and quarantined domains; `cookieStore` tells a page only of changes to cookies that it can read, now also to partitioned ones of a third-party frame; a script can't set a `Partitioned` cookie beside an HttpOnly one of the same name; Reader View sends no cookies after a redirect to another site if first-party isolation is on.
- "Exclude from DNS over HTTPS" and "Continue" for HTTPS-Only work only on real error pages of the tab itself, the former only after a failed name lookup.
- HTTPS-First and HTTPS-Only look up the HTTPS record of a host only once its proxy is known, so never around a proxy.
- DRM licenses of sandboxed documents aren't kept, and a site whose salt file is damaged gets a new ID and loses its licenses.
- Icons of declarative push messages from a public site don't load from the local network.
- Requests through a proxy never join a direct HTTP/2 connection.
- WebRTC: `getStats()` gives `null` as the address of a local candidate until it has its mDNS name. With `media.peerconnection.ice.no_host`, host addresses stay hidden, also from sites that may use the camera; with a relay-only policy, `icecandidateerror` has no address. A TURN server can't redirect to loopback or link-local addresses.
- Connections are closed after unknown transfer codings and after data beyond the end of a response. So are those of a 205 response, unless it says `Content-Length: 0`. Extensions can't send `Transfer-Encoding` or an invalid `Content-Length`.
- With the VPN, or with an extension that sets the WebRTC policy `disable_non_proxied_udp`, WebRTC also keeps to the proxy in pages from the cache or a service worker and in `about:blank`, `srcdoc` and `blob:` frames of pages that came through a proxy, and always in extension pages and local files. All this doesn't apply if the user has changed `media.peerconnection.ice.proxy_only_if_behind_proxy`.
- The VPN goes by the address of a request, not by the page: what local pages and extensions load goes through it, also the pictures in Reader View. Requests to addresses in the local network, including 100.64.0.0/10, don't, whichever page makes them; those to names such as `nas.local` do. Pages that came through the VPN count as public, so they get the Local Network Access prompt. The VPN's own exceptions for sites still go by the page.
- MLS (needs an origin trial token): a third-party frame starts with new keys in each top-level site, and needs access to storage. Once the site has been granted storage access there, the frame has the keys that the site uses as a page.
- Remote Settings ignores bundles that aren't newer than what is there, and keeps the local data when its certificate has expired.

Pages:

- Pages with `Cross-Origin-Embedder-Policy`: opaque responses from the Cache API need a valid `Cross-Origin-Resource-Policy` header, and a misspelled value of that header counts as missing. `credentialless` pages must fetch entries again that were cached with cookies. A `blob:` link opened in a new tab gives a page that isn't isolated.
- Popups of sandboxed frames are sandboxed from the start. A cross-origin `<frame>` can't use the camera or microphone.
- Text directives (`:~:text=`) don't show up in `hashchange` events or in URLs of service workers.
- `history.replaceState()` in a frame isn't undone when another frame goes back.
- `file:///dev/fd`, `/dev/std*`, `/etc/mtab`, links in `/proc` and most files there don't load.
- Documents with a different embedder, integrity or style policy don't share cached style sheets, scripts and images. The same style sheet with and without `integrity` is loaded twice.
- Shared scripts, style sheets and images are revalidated if the response has a `Vary` header that names more than the usual ones (`Accept-Encoding`, `Origin`, `Accept`, `Sec-Fetch-Dest`, `Sec-Fetch-Mode`).
- Media without `crossorigin` that another site redirected can't be captured or read, even if it ends at the page's own site.
- `<svg:use>` doesn't run handlers or `javascript:` links of what it clones.
- OPFS: a directory can't be moved while a file in it is open for writing, and nothing can be moved onto a directory that contains it. `createWritable({ keepExistingData: true })` counts the copy against the quota.
- Script in a `srcdoc` or similar document can't read the CSP nonces either.
- A `<select>` opened by script has no saved row selected, and a click on an autofill row does nothing in the first half second after the row replaced another one.
- A camera or screen permission that the page doesn't use within a minute expires. Prompts don't name a frame that an outer page may have named.
- Restoring a tab fills in a form only if its document has the same origin as the one that was saved. Sandboxed `srcdoc` and `about:blank` frames get nothing back, and neither do `about:blank`, `srcdoc` and `data:` frames in sessions that an older version saved.
- `Response.formData()` is as strict as the specification: it refuses names with an unclosed quote or with text after the closing one, keeps repeated spaces and decodes `%22`, `%0A` and `%0D`.
- `response.body` from before a `clone()` is locked afterwards, as the specification says.
- A worker's `font-src` also applies to cached and `data:` fonts.
- `form.submit()` in a click does nothing if the form then moves to another document.
- A policy in a part of a `multipart/x-mixed-replace` response only adds to the policy of the response.
- Workers in third-party frames get "denied" from `pushManager.permissionState()`.
- A page leaves fullscreen when its Picture-in-Picture window opens a popup.
- Repeated hashes in an `integrity` attribute count once.
- A value of a registered custom property that is computed in a transition or animation can't be used in `url()` or `image-set()` if either end comes from `attr()`.
- With `privacy.resistFingerprinting`, `devicePixelContentBoxSize` goes with the spoofed `devicePixelRatio`.

Graphics and media:

- A frame draws at most 131072 pieces of repeated images; see below. Filter chains end at 4096 nodes. An SVG image or a gradient border of more than 2 GB of pixels isn't drawn.
- Fonts with extremely long outlines or deeply nested glyphs are refused, and so are CFF fonts that leave open which subroutines a glyph uses.
- WebGL 2 doesn't copy between integer and other formats, as the specification demands.
- AV1 frames with missing tiles are refused. WebCodecs no longer reports errors from before a `reset()`.
- When a `<source>` of a video fails to decode, the video is blank until the next one has a frame. `mozGetMetadata()` gives no tags of files from other sites. WebCodecs refuses AV1 with temporal layers but without a bitrate.
- `createImageBitmap()` scales an SVG image from its natural size if it is cropped, too, so the result is less sharp than without a crop.
- An Ogg file with several audio streams plays the first one. WebRTC sends only the visible part of cropped video frames.
- Windows: fonts on network shares are sent as data; playback fails at the start if the media source can't be created.

Browser and desktop:

- What the UI copies in a private window has the mark that clipboard managers use to skip it.
- Copying a profile copies the logins too, but not the cookies: upstream leaves these out of backups since bug 1994875, and copying uses the same code.
- "Allow for session" for a site and "clear on shutdown" also clear its subdomains, except those with an "allow" of their own.
- Text typed after a pasted link isn't part of the link.
- An empty entry in `security.sandbox.content.read_path_whitelist` or `write_path_whitelist` does nothing; for all files, write `/`.
- A file picker that a page opened can be confirmed 500 ms after the last Enter that came too early, so holding the key usually doesn't confirm it (see the known holes).
- A WebDriver BiDi client without system access gets no console messages, debugger data, preload scripts or geolocation override in privileged pages, e.g. `about:home`, and no screenshots in its profiles. Marionette's `system` sandbox and its reftest commands need system access too.
- After a save, the Style Editor watches only `.css` files for changes.
- Linux: processes of web pages can't read the profile (except `chrome` and `extensions` in it), wherever it is, even if `security.sandbox.content.read_path_whitelist` has a directory above it; a directory in the profile has to be named itself. They can't follow a symlink in `~/.config`, `~/.local/share` and other readable directories that leads to the home directory or above it, as Wine's `z:` does. Other symlinks work.
- The DevTools WebSocket server refuses connections from web pages. Tools may send no `Origin` or the server's own address.
- If an extension adds an `Authorization` header to the load of a PDF, the viewer's range requests lack it, so a jump to the end of a big file waits for the rest. The JSON viewer doesn't show that header.
- Policies such as `BlockAboutConfig` cover every spelling of the `chrome:` URL.
- Windows: images dragged to a folder and files saved from DevTools are marked as coming from the internet.
- Windows: the file picker doesn't open in the last directory if that is on a network path without a drive letter. The profiler has no symbols for libraries that only a child process loads from a network share.
- Save Page As leaves everything in `NAME_files` that it didn't write itself, so the files of an earlier save stay there too. Text hidden with `-webkit-text-security` can't be copied from a PDF made by printing. A print job that was cancelled or failed, also because the page takes more than ten seconds to draw a canvas, isn't sent to the printer.
- The icon of a search engine that comes from a website or a `data:` URL is stored as a PNG of at most 64×64 pixels, so an SVG one doesn't adapt to dark mode any more, and one that can't be decoded isn't stored.
- DevTools previews show only the first frame of an animated image. When debugging an older Firefox, the icons of a page's manifest aren't shown.
- The menu for selected text, link previews and the share dialog open only for the page in front of the user. A link preview closes when the user leaves the page.
- Right after the pop-up of an extension closes, clicks on the dialogs of a tab and on the notification bars of a split view are ignored for a moment, as they are for other notifications.
- If the stronger of two sources of policies (`policies.json` and the group policy or, on macOS, the configuration profile) sets any of `ExtensionSettings`, `ExtensionInstallAllowlist`, `ExtensionInstallBlocklist` and `ExtensionInstallForcelist`, all four of the weaker one are ignored.
- Android: format characters in file names, e.g. joiners in emoji, become `_`. The camera needs an answer from the app each time, and the page that asked must still be shown.
- GTK: pages can't start a drag of `file:` URLs; of several URLs only the first reaches other programs; `about:` and `chrome:` links can't be dragged to another Firefox process. `.desktop` files of web apps have other names.
- Link previews show the domain, not the site's own name for itself. In chat messages of the AI window, a link shows its target if its text is another URL, and an ambiguous URL in its encoded form.
- Saving a PDF always saves the open document. The spell-checking language and the last upload directory are kept per site in about:blank and srcdoc frames too; all PDFs share one.
- "Copy as cURL (cmd)" says so in its label, because PowerShell reads quotes differently. `about:devtools-toolbox` with a port asks each time.
- A forged or impossible request ends the tab's process in more places than before, e.g. a bad text offset.

Extensions:

- `search` in a private tab that the extension may not access gives "Invalid tab ID"; `pageAction.openPopup()` fails if such a window is on top.
- A web process can open the pages of an extension only if they are web-accessible or the extension already runs in that process.
- Restricted, quarantined and policy-blocked hosts also match with a trailing dot.
- `inspectedWindow.eval("0n")` gives an error, as `1n` does. A discarded tab that `tabs.update` sends to about:blank ends up in the extension process.
- A content script can get "can't access dead object" for a window that is going away.

## Known holes that are left

A compromised content process can still:

- fake the address bar (`BrowserParent::RecvOnLocationChange`);
- act as a content script of an extension that runs on all sites, e.g. uBlock Origin, including its cross-origin requests;
- set `Host` and `Cookie` headers, decide whether a request needs a CORS preflight, and read the headers of responses that fail CORS;
- open the pages of an extension that has a content script in it, and use such a page's address as `sender.url` in messages to an extension that runs on all sites (extension frames in web pages run in the page's process, so the parent can't refuse it);
- set the `window.name` that the previous site of a tab gets back;
- name the same frame in WebRender's display lists many times, which takes the compositor long;
- set the title of an app prompt on Android;
- send any `cookieJarSettings`, third-party state and browsing context with a `fetch()` of a worker;
- choose the IP address space of its documents and requests, which decides about the Local Network Access prompt, and the partition of its DNS lookups and connections;
- name the same site in another container (upstream bug 2064204);
- lower the number of serial ports that the tab's next page is shown to use, by closing its own late (rest of 6H3);
- read the rest of `~/.config` and `~/.local/share` on Linux, for example the profiles of other browsers;
- capture the pointer for a frame of another site in the visible tab without a pressed button;
- put its visible tab into fullscreen without a click (rest of 7E2; the warning does appear), keep the toolbars hidden after its page has left fullscreen, and lock the pointer without the warning;
- use MLS without an origin trial token and in private windows;
- read the clipboard without a user gesture, and use WebRTC sockets without a Local Network Access prompt;
- capture another camera, screen or window than the one the user allowed, or from another frame of the page (the prompt's list comes from the process, so binding the permission to a device wouldn't be enough);
- go on reading the location after the user has withdrawn the permission, until the page closes;
- open the DRM storage that its site has under another top-level site;
- load `text/css` of any site with its cookies, by claiming that a style sheet of the user or of an extension imports it (923c209ea0ac weighs this);
- have a saved address previewed or filled in by a key or click that the user meant for something else (Left and Right count as keys of the popup, and a popup that opens again has no delay), and offer a forged row of Smart Form Fill.

Others:

- A page can estimate the size of the headers of another site's response: it puts the response in the Cache API and looks at the storage usage. Padding doesn't help, because the database keeps its size when the entries are gone; the usage would have to be reported in coarser steps.
- With `browser.sessionstore.privacy_level` = 1, form data of `about:blank`, `srcdoc` and `data:` frames in encrypted pages is still saved.
- A service worker sees the requests for the images and fonts of a style sheet that another site sent for a no-cors request, so it learns their URLs (5G2 of the fifth audit). Chromium does the same. If it didn't, sites couldn't serve such files offline.
- An extension with only the "menus" permission learns from `menus.onShown` which of its URL patterns match the page (5A7). `menuIds` is documented like that.
- Classic WebDriver commands aren't restricted to the container of a restricted session (5A4; the pref is off by default). `moz:profiler.stop` still saves recordings that others started, with their screenshots.
- In an embedded site, a script can still set a `Partitioned` cookie beside an HttpOnly one, before the site gets storage access or with `cookieStore.set()` (rest of 5C8). That needs an XSS in the site.
- After a save in the Style Editor, the page can name a second local `.css` file near the saved one and read it (rest of 5A2).
- Local Network Access doesn't check the imported scripts in updates of a service worker that was registered by an older version of the fork, until its page registers it again. Probably the same happens if a page registers one before Firefox knows where the page came from.
- Clearing data by origin or host leaves the MLS keys, because `ClearMessagingLayerSecurityStateByPrincipal` looks for their files under a name that isn't encoded, and the header `Clear-Site-Data` doesn't include them. Clearing everything or a whole site works.
- The parent process still decodes the icons of search engines that were stored before 2027-01-02, until the engine is updated, and those with a `moz-extension:` URL (rest of 6A2), about:debugging the icons of another device's tabs, and the font previews of the Inspector, which the content process draws.
- Pages that were open before the VPN started keep WebRTC around it until they are reloaded.
- With an accelerated 2D canvas, a WebGL canvas is copied into it on the GPU. If the GPU is reset during the copy, the page might still see old video memory. Checking for an error after each copy would cost one more wait per `drawImage()`. Never tried (rest of 6I1).
- Android: 5B2, 5B3, 5B5 to 5B8, 5K3 and 5K4 of the fifth audit, because nobody builds this fork for Android.
- Low impact, left on purpose: a page can crash its own tab with a second percentage in `linear()`, or by removing nodes from a selection across a slot; a color string that is too short from a compromised content process crashes the browser on macOS (`nsColorPicker::GetNSColorFromHexString`).
- A key that is held down can still confirm a page's file picker if it repeats for the first time only after 500 ms, as it does with the default of X11 and with slow keyboard settings of Windows. The picker of the desktop portal, the default on Linux, has no delay at all: it's another program, and nothing tells us when it appeared.
- Linux before 5.6, and containers without `openat2`: a symlink that the user has can still lead a compromised `file:` process to what the browser has open, except files in `/proc` itself.
- Android and macOS: a compromised content process can guess the number of another process's video surface (`SurfaceTextureDescriptor`, `SurfaceDescriptorMacIOSurface`). Clients there really send these, so they need an owner check.
- `FT_Load_Sfnt_Table` runs without the lock of the shared font face; a lock there would deadlock with `gfxFT2FontBase::GetFTGlyphExtents`.
- `Unknown` as the IP address space still allows everything. It is left for documents that came through a proxy other than the VPN's or from outside the web.
- The macOS root updater takes any directory from a caller that has a valid MAR file.
- A sandboxed popup loses its sandbox flags after it has shown an `about:` page.
- Linux: only the bundled `ffvpx` refuses AV1 frames with missing tiles, not a system FFmpeg with hardware decoding.
- A private IPv4 address behind a NAT64 gateway counts as public if the network's own prefix isn't a /96 or hasn't been looked up yet, or if the gateway uses a /56 or /64 of 64:ff9b:1::/48 and the address ends in .0.
- `AlphaBatchList::set_params_and_get_batch` in WebRender takes quadratic time for tiled images. A frame gets 131072 quads for them at most, so a repeated image that is larger than a texture can end early on a 4K screen.

## Not tested

- Never compiled here: macOS, Kotlin and Java code.
- Windows: the gtests and about a hundred checks of the browser ran in a virtual machine without a GPU, but no mochitests. The updater, the maintenance service and the file picker on a network path were only compiled, and so were the fixes of 2027-01-02, as single objects with clang-cl on Linux (`win.sh` in `~/tmp/secaudit7/combine/`; the audit's reports are older than that): LazyInstantiator (accessibility), drags of several links, `cubeb_wasapi`, sRGB video in WebGL and the clearkey library.
- Never run: the jest snapshot of `ManifestIconItem` (edited by hand), the DMABUF fixes of 2027-01-02, `cubeb_jack` (only in a test program), video decoding with Vulkan, gamepads on Windows and macOS, real cameras, PipeWire cameras, screen sharing on Wayland, encrypted MP4, VP8 decoding with VA-API, GTK drags from other programs and to them on Wayland.
- Fixes against a compromised content process mostly have no test, because that needs a patched process. Many were shown once with one.
