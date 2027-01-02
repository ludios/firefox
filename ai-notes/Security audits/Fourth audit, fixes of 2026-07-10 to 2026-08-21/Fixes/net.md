# Fixes: net (branch `sec` in ~/tmp/ffperf-wk/s4-net, base e2b1800c89f8)

Numbers are those of the findings files: N = `network-storage.md`, P = `platform-os-mobile.md`, D = `dom-core.md`.

## Fixed

| Finding | Commit | Test |
|---|---|---|
| N1: 205 desynchronizes a proxy connection | e7b2a792cd3a | `test_http1_framing.js` |
| N2: a multipart part loosens CSP and X-Frame-Options | 40fecb6b2604 | `test_multipartchannel.html`, `test_x-frame-options.html` |
| D-C1, N lead 15: cache of IPv6 sites | 6e042a712ad3 | `test_cache2-33-…`, `test_cache2-45-…` |
| the question left open in D-C1: `SSLTokensCache` has the same mismatch | c11cbdd55e1b | `test_ssl_token_cache_load_removal.js` |
| P1: empty entry in the path whitelists | 48be4d7d3250 | gtest `SandboxBrokerPolicyLookup.Empty` |
| P2: `file:` processes read the parent's /proc | 02a42651b9ae | gtests `SandboxBrokerPolicyLookup.FileProcess`, `SandboxBrokerTest.OpenSymlink` |
| P3: file picker and a held Enter | 5a2b6a662a36 | none (needs a real dialog) |
| P4: Android, load info of `content:` channels | 0d255a9cd83b | none (can't build Android here) |
| P5: Windows clipboard flavor "PNG" | dee84540f9c2 | none (object compiled only) |
| N lead 1: `nsJARURI::ReadPrivate` | 0faa126016cd | none |
| N lead 13: `Http3WebTransportStream::Reset` | 099a86f935c5 | none (race) |
| P lead: `AccessAt2Trap` returns +38 | b9093bfd175a | none |
| N lead 16, first half: certificate exceptions of private windows | 03e222e30715 | `test_certs.js` |

Details worth knowing:

- N1: a 205 is framed like a 200 (RFC 9112 section 6.3), unlike 1xx, 204, 304, HEAD and CONNECT. The connection is reused after a 205 only with `Content-Length: 0` and no Transfer-Encoding; 204 and 304 are as before.
- N2: the part's policy is now joined with a comma, i.e. as a policy of its own. Of a part's other headers, only Content-Type, Content-Length, Content-Disposition and (Content-)Range are read, none of which touches a policy.
- P2: denying /proc in the policy isn't enough, because a symlink that the user has (or one in /dev, /etc) can lead there. The broker opens with `openat2(RESOLVE_NO_MAGICLINKS)` and refuses a descriptor on a procfs unless the path itself is in /proc and allowed.
- P4 goes further than the finding: `AsyncOpen` in the parent skips its check for every load info of a child, because that says `initialSecurityCheckDone`. A forged system principal wasn't needed.
- N lead 16 was worse than written: clearing the private exception deleted the one of normal windows and kept the private one.

## Left out

- N lead 10 (FETCH part of the cache key for preloads): low, only the reading direction, needs CORS and the same top-level site.
- N2, rest: a part without a CSP keeps the CSP of the part before it. Resetting it could take the policy from part 1 if both parts arrive in one buffer.
- N lead 16, second half: `CertCleaner.deleteByHost` clears only port 443. The interface has no "all ports".
- N leads 2-9, 11, 12, 14, 17 and the other P leads: no known path to harm, or crash or leak only, or could break honest servers (11).

## Doubts

- P2: where openat2 is missing (kernels before 5.6, some containers) magic links behind symlinks still work, except those that end on a procfs file.
- P3: if the key's repetition starts only after the 500 ms, its first repetition still confirms. The portal's file dialog on GTK has no delay at all (unchanged).
- N2: a framing that frame-ancestors forbids can be reported twice for a multipart response.
- The macOS part of P3 and P4 weren't compiled.

## Behaviour that changes

- A 205 without `Content-Length: 0` costs a new HTTP/1 connection.
- `file:` processes (and all content processes at sandbox levels up to 2) no longer read /proc apart from the few files that all content processes may read. No allowed path can lead to a procfs file any more, so /etc/mtab doesn't open through the broker.
- A confirmation that comes too early restarts the file picker's 500 ms; canceling always works.
- An empty entry in the sandbox's path whitelists now does nothing. Who has relied on it for "all files" has to write `/`.

## Tests

Fixed build (`s4-net` on aclank, optimized):

- xpcshell, 153 tests (all `test_cache2-*`, `test_multipart*`, `test_ssl_token*`, chunked, dictionary and 304 tests, `test_http1_framing.js`, `cleardata`, `libjar`): pass. `test_certs.js` failed in that run, because my first version of its new test was wrong; corrected, it passes.
- mochitest, 139 files (all of `dom/security/test/csp`, X-Frame-Options, multipart, webcam): pass.
- browser tests (`security/sandbox/test`, XFO for embed/object, multipart in the PDF viewer and in view-source): pass, except `browser_content_sandbox_syscalls.js`, which needs `/usr/include/linux/version.h`; NixOS has none.
- gtests: the sandbox broker's, `TestTokensCache`, `FilePickerInputProtection` and `HttpTransactionRestart` pass.
- Windows: the objects with `nsClipboard.cpp` and `WinFileDialogCommands.cpp` compile with clang-cl.

The unfixed build (`rb1231` with only the new tests) fails each new xpcshell test, mochitest and gtest at the new assertion.

Reproducers, all of which worked with the unfixed browser and no longer do (copies in `~/tmp/secaudit4/work/net-fix/`): `t205.py`, `multicsp.py`, `multixfo.py`, `t-cache6.py`, `t-cache6p.py`, `t1.py` (read and write whitelist), `t2.py`, `t3.py`, `t4.py`. In `t4.py`, a `file:` page still opens the user's files, also through links to files and directories, /etc/passwd, /proc/cpuinfo, /proc/meminfo, /proc/self/maps and /proc/self/stat.
