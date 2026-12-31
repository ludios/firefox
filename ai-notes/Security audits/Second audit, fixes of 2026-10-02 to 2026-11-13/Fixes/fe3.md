# fe3: frontend, extensions, DevTools

Working copy `~/tmp/ffperf-wk/sec-fe3`, branch `sec`, base 3e6740940888. Checks and pictures: `~/tmp/secvar2-2026-12-26/work/fe3-check/` (`run.sh COPY SCRIPT` runs a reproducer on aclank, where the scripts are in `~/tmp/ffperf-wk/sec-fe3-check/`). `sec-fe3-old` was the base with only the new tests, to show that they fail without the fixes; its last state has the first 13 commits and the tests of the second round. It can be deleted, here and on aclank.

## Findings

1. Storage access prompt: fixed (7e9797259842). All of the message and the hint wrap; the hint shows again.
2. External protocol dialog: fixed (f9afb3681471). With a host of 247 characters the dialog was 2313px wide in a window of 1366px, now it is 544px as for short hosts. The warning for wallet schemes already wrapped.
3. Private clipboard: fixed (4fbb9617afaf) in `nsTransferable::Init`, so for every caller without a context. It goes by the active window.
4. Link preview image: fixed (c8e06bff66a5, 51748ca27119) in the handler of `moz-remote-image:`, so also for callers that name no principal: they get the private state of the document. If a caller names a principal, its attributes count, also in a private window. In the base, the image isn't requested at all, see "Found on the way".
5. Smart Window links: fixed (2e284d6a6078). The label must be the target, letter by letter (a missing last slash is fine).
6. chrome: URLs of blocked pages: fixed (3e0f7d5f3eb6). Not only escapes: a user name in the URL and doubled slashes also got around the policy.
7. DevTools WebSocket server: fixed (245073b4401b) with the `Origin` header. Firefox's own client sends `Origin: null` with `Sec-Fetch-Site: none`; a sandboxed page sends `null` with another `Sec-Fetch-Site`. `addBlockedLocalPort` isn't used: it blocks every connection of that process, so also its own DevTools client, and does nothing against pages in other browsers. A check of `Host` adds nothing: a page that rebinds its DNS name still sends its own `Origin`.
8. Origin line: fixed (29aa2822ac3e).

## Weak leads

- Old identity panel shows EV/QWAC owners with mixed content: fixed (a2dd3eaea90e).
- Links of a link preview open without the tab's container: fixed (ca348b2047d6).
- Suggestions and searches of the new tab page without the container: fixed (0c387f060e50).
- Local Mode and invalid escapes: fixed (40533bc27d42).
- `chat.js` `openLink`: left, these are the chat's own links (help, provider's terms), not of the page.
- `tryPingSecureWWWLink`: left. The pref is off by default, and `fetch` in the parent can't take origin attributes, so it needs a rewrite with a channel.
- IdentityCredential provider name instead of its domain: left. The feature is off, and it's upstream's design.
- Extensions named like a host: left, a matter of design.
- Extension names as unescaped l10n arguments: left, visual only.
- Cookies.Block and the trailing dot: left, negligible.
- Source label of XUL alerts: left. Only without native notifications; the window grows with the label, and the registrable domain stays visible.
- `contentaccessible=yes` packages: left, static files only.

## Found on the way

- 0cea85156d1d and d89245c5551c (pending commits of the fork) broke `moz-remote-image:` for web images: they are fetched in the extension process, which may load neither as the system nor as the site. The icons of address bar results, of handlers in the application chooser and the settings, of web push notifications and of managed bookmarks were missing. Fixed together with finding 4. My commit message names both hashes, so they must be updated when the hashes change.
- A limit that remains: an image that is served with `Cross-Origin-Resource-Policy: same-origin` doesn't show, because the request has a null principal.
- `mach mochitest --timeout-as-pass` hangs for 370 seconds per manifest of chrome mochitests: `runtests.py` appends `&timeoutAsPass=true` to a URL without a `?`. Upstream's bug, not fixed. Run chrome mochitests without that option.

## Tests

Logs are in `~/tmp/ffperf-wk/sec-all-out/` on aclank.

- New and changed tests on `sec-fe3`: all pass (`fe3-new4`, `fe3-new5`, `fe3-new6`). On the base, each fails at the check it is meant for (`fe3-old4`, `fe3-old2`, `fe3-old5`). For ca348b2047d6, a build with every other change fails with "The link opens in the tab's container - 0 == 1" (`fe3-var`).
- The existing `browser_remote_image_size.js` (261 failures) and `browser_remote_image_svg.js` fail on the base and pass now.
- Neighbours on the final build: `fe3-new-a1`, `fe3-new-a2`, `fe3-new-chr`, `fe3-new-pb`, `fe3-new6`. They have the same failures as the unfixed build (`fe3-fin1`, `fe3-fin2`, `fe3-fin3`, `fe3-old5`). The clipboard groups include the "Paste" popup of pages, which closes at once in Xvfb with and without the change.
- `browser_privatebrowsing_clipboard.js` needs a real clipboard: `X=1`, without `--headless`.

## Reproducers

- On the final build: pages blocked by policy (`t2.py`), chat links (`t3.py`), preview image in a private window (`t5.py`), images for the UI (`t11.py`: all load, and those of a private window without a principal stay out of the disk cache).
- On the build before the last changes to finding 4, which didn't touch the code concerned: page to DevTools WebSocket (`t10.py`, refused now) and the layout measurements (`layout.py`). A repeat was cancelled because aclank was overloaded.

## Not checked

- The plain mochitests of `uriloader/exthandler`, whose run I stopped; only the dialog's CSS changed there.

- Windows, macOS and Android: the private flag of a transferable is read there (seen in the code), but only GTK's mark was tested.
- about:debugging in a second Firefox over the network with a WebSocket: only the handshake headers and the clients on the same machine were tested.

## Second round (on top of a2dd3eaea90e)

All four claims were right.

- 576aafc0cae0: a link that is previewed again from a tab in another container gets a new card.
- a44c4e71f702: a raw URL in a chat message is one link in every spelling. Condition: the text parses to exactly the link's URL. The text stays if its host is the real one (any letter case, ASCII) and it has no spaces, control or bidi characters; percent-encoding, a missing slash and the like are harmless. In the other cases (host that isn't ASCII, user name, spaces, bidi), the link shows the URL itself. This also concerned `<https://...>` links with escapes, which the markdown library decodes. Its message names 2e284d6a6078.
- 361399e424c7: a search in the same tab has a principal of its tab's container.
- 82484d2151d3: the DevTools WebSocket server accepts an `Origin` that is `http://` + `Host` with localhost, 127.0.0.1 or [::1] and a port. It compares with `Host` instead of the server's port, because pages can't change that header and it's also right for forwarded ports. Read in the source of Python's websocket-client 1.9.2: it sends exactly this. With `Sec-Fetch-Site`, such a request is still refused, so a page in Firefox can't connect even if another server on that port served it earlier. Clients that send another origin (Go's x/net/websocket lets the caller choose) must use the server's address or none. Its message names 245073b4401b.

Tests: `fe3-r2-new1`, `fe3-r2-new2`, `fe3-r2-new3` all pass. With only the new tests (`sec-fe3-old`), each of the four new checks fails: `fe3-r2-old1`, `fe3-r2-old2`.
