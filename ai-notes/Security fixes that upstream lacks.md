# Security fixes that upstream lacks

On 2026-12-25, agents read upstream's security fixes of the previous six weeks (base 878c1c96d855) and the code around them. About 240 commits on `prime` came from that, between a421f14353f5 (2026-12-25) and 91e2658f62fd (2026-12-26), mixed with some of other work. Each message says what was wrong and how web content or a compromised content process could use it.

## For a rebase

- These upstream commits had been backed out and are relanded here, with repairs in commits of their own. Drop both when upstream lands them again, but compare first, because the repairs may still be needed: bugs 2054725, 2056124, 2072541, 2087711, 2094595, 2096565, 2097985, 2103842, 2105883 and 2105889. Their subjects start with the bug number; a repair's message names the bug.
- Upstream will fix many of the other holes in its own way. When a rebase conflicts in such a place, prefer upstream's version if it covers the case in the commit message, and keep the fork's test.
- Fields of `BrowsingContext` and `WindowContext`: the fork replaced most `CanSet::Unrestricted` with an owner, embedder or parent check. A new upstream field or a new sender needs the same thought.
- The parent process now validates the principals, the origin attributes and the `Origin` header of requests from content processes, and keeps back responses that the principal may not read. New upstream code that requests with a foreign principal from a content process gets NS_ERROR_CONTENT_BLOCKED; so far these were honest: style sheets, developer tools (all checks are off while they are open), PDF viewer, reader mode.

## Known holes that are left

A compromised content process can still:

- fake the address bar (`BrowserParent::RecvOnLocationChange`);
- act as a content script of an extension that runs on all sites, e.g. uBlock Origin, including its cross-origin requests;
- set `Host` and `Cookie` headers, decide whether a request needs a CORS preflight, and read the headers of responses that fail CORS;
- name the same site in another container (upstream bug 2064204);
- read the clipboard without a user gesture, and use WebRTC sockets without a Local Network Access prompt.

Others:

- `Unknown` as the IP address space still allows everything. It is left for documents that came through a proxy or from outside the web.
- The macOS root updater takes any directory from a caller that has a valid MAR file.
- A sandboxed popup loses its sandbox flags after it has shown an `about:` page.

## Not tested

- Never compiled here: macOS, Kotlin and Java code. Compiled but never run: Windows code.
- Never run: real cameras, screen sharing on Wayland, encrypted MP4, GTK drags from other programs.
