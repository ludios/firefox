# Fourth scan: incompletely fixed security bugs

On 2026-12-31 the user decided to publish these reports with the fork. Still don't file bugs or search the web for them without asking.

Scans so far, by the date on which upstream landed the fixes:

| Scan | Range | Directory |
|---|---|---|
| 1 | 2026-11-13 to 12-24 | ~/tmp/secvar-2026-12-25 |
| 2 | 2026-10-02 to 11-13 | ~/tmp/secvar2-2026-12-26 |
| 3 | 2026-08-21 to 10-02 | ~/tmp/secaudit3 |
| 4 | 2026-07-10 14:22 UTC to 2026-08-21 14:22 UTC | ~/tmp/secaudit4 (this one) |

Later audits: [Overview](<../Overview.md>).

384 security bugs in 13 groups, checked against `prime` 15afc8cb2a25 (from before the rebase of 2026-12-31). 50 findings, 30 reproduced. All but M2 are also in upstream main e98bc733c15b; no commit on upstream autoland up to 61ad9dbcb059 (2026-12-31) fixes one. Details, suggested fixes and a verdict for each bug that was looked at: `Findings/GROUP.md`; its IDs may differ. Reproducers: `~/tmp/secaudit4/work/GROUP/`.

Fixed on 2026-12-31 in 93816e8f6fed^..bf882804a214, except E4 and the WebRender part of F3; where a report was wrong about something, `Fixes/` says so. The endless pagination at the end of this page is still open.

Tested: yes = reproduced; part = only the last step was run; no = read only. [CP] needs a compromised content process, [PA] a compromised privilegedabout process.

| ID | Severity | Problem | Where | Related | Tested |
|---|---|---|---|---|---|
| **frontend-extensions-devtools** | | | | | |
| A1 | moderate | U+FEFF before `searchbar-history` gets past the form history check | toolkit/components/satchel/FormHistory.sys.mjs `isAllowedFieldname` | 2054776 | yes |
| A2 | moderate, Android, mostly [CP] | the child names the site for the password manager | mobile/shared/actors/GeckoViewAutoFillParent.sys.mjs | 2054687 | no |
| A3 | low-moderate, Android [CP] | any app dialog can be opened and its answer read | mobile/shared/actors/GeckoViewPrompterParent.sys.mjs | fork 4eaf80f76cc4 | no |
| A4 | low-moderate, Android, extension | `getTabOrActive` lacks `canAccessTab` | mobile/shared/components/extensions/ext-tabs.js | 1699444 | no |
| A5 | low, BiDi client | preload scripts run in about:home and about:newtab | remote/shared/BrowsingContextUtils.sys.mjs | 2055034 | yes |
| A6 | low [PA] | migration wizard imports logins from any path | browser/components/migration/MigrationWizardParent.sys.mjs | 2058085 | no |
| **platform-os-mobile** | | | | | |
| B1 | [CP], needs a mistyped pref | empty entry in the sandbox path whitelist prefs matches every path | security/sandbox/linux/broker/SandboxBrokerPolicyFactory.cpp | 2041758 | yes |
| B2 | low-moderate, Linux [CP], `file:` process | parent's memory and descriptors readable through /proc and /dev/fd | same file | 2048797 | yes |
| B3 | low | file picker's delay ends after 500 ms even while Enter is held | widget/gtk/nsFilePicker.cpp, WinFileDialogCommands.cpp | 2036097 | no |
| B4 | moderate, Android [CP] | forged principal for `content:` channels | mobile/android/components/geckoview/GeckoViewContentChannelParent.cpp | 2055683 | no |
| B5 | very low, Windows [CP] | clipboard flavor "PNG" treats a stream as text | widget/windows/nsClipboard.cpp | 2057990 | no |
| **network-storage** | | | | | |
| C1 | moderate, HTTP proxy | a 205 response desynchronizes the proxy connection | netwerk/protocol/http/nsHttpTransaction.cpp | 2059199 | yes |
| C2 | low-moderate | a multipart/x-mixed-replace part widens the site's CSP | netwerk/streamconv/converters/nsMultiMixedConv.cpp | 1918301 | yes |
| C3 | low, privacy | swapped arguments: "Allow for Session" clears the wrong domains | browser/modules/Sanitizer.sys.mjs `extractMatchingPrincipals` | 2061521 | yes |
| **js-gc-vm** | | | | | |
| D1 | moderate, needs a Debugger | use after free: local of a dead wasm continuation | js/src/wasm/WasmDebugFrame.cpp `getLocal` | 2056781 | yes |
| D2 | moderate, needs two Debuggers | `if (terminatedFrames > 0)` skips the purge | js/src/debugger/Debugger.cpp | 2056781 | yes |
| **origin-policy-ipc** | | | | | |
| E1 | **moderate-high, web** | session restore puts one site's form data and HTML into another site's frame; runs script there | docshell/base/CanonicalBrowsingContext.cpp `RequestRestoreTabContent` | 2054670 | yes |
| E2 | moderate, web | `cookieStore` events leak unpartitioned cookies to third-party frames | dom/cookiestore/CookieStoreNotifier.cpp | 2050482 | yes |
| E3 | moderate [CP] | cookie for any domain without a cookie service actor | dom/cookiestore/CookieStoreParent.cpp | 2050425 | no |
| E4 | low-moderate, web | header size of opaque responses measurable | dom/cache/FileUtils.cpp `BodyGeneratePadding` | 2025732 | yes |
| E5 | low-moderate [CP] | SimpleDB persistence type and pref unchecked | dom/simpledb/ActorsParent.cpp | 2059185 | no |
| E6 | low [CP] | the triggering window is the child's claim | toolkit/components/antitracking/AntiTrackingUtils.cpp | 2061799 | no |
| **gfx-layers-webrender** | | | | | |
| F1 | low-moderate, Wayland [CP] | plane offsets of 2 GiB or more turn negative | widget/gtk/SHMBufSurface.cpp | 2028440 | no |
| F2 | low, web and printing | more than 8192 glyphs for one character crash the parent | gfx/2d/DrawTargetSkia.cpp `DrawGlyphs` | 2055405 | yes |
| F3 | low [CP] | repeated frame references: denial of service | gfx/layers/wr/WebRenderBridgeParent.cpp `ClearUnconfirmedReferentIds` | 2059190, backed out | no |
| **dom-markup-workers** | | | | | |
| G1 | low-moderate, web | deferred form submission skips CSP `form-action` | dom/html/HTMLFormElement.cpp `SubmitSubmission` | 2054643 | yes |
| G2 | low, web | push permission revealed to third-party workers | dom/push/PushManager.cpp `PermissionStateRunnable` | 2059053 | yes |
| G3 | low, web | `formData()` splits quoted names at semicolons | dom/base/BodyUtil.cpp `ParseHeader` | 2063814 | yes |
| G4 | low, extension | cancelled `import()` resumed: content process crash | dom/script/ScriptLoader.cpp `CancelAndClearScriptLoadRequests` | 2058615 | yes, debug |
| **dom-core** | | | | | |
| H1 | moderate [CP] | "Save Page As" copies a local file through the JSON viewer exception | toolkit/content/contentAreaUtils.js `onDocumentReady` | 2054631 | part |
| H2 | low-moderate [CP] | caret event for a non-HyperText: stale offsets, out-of-bounds read in the parent | accessible/ipc/DocAccessibleParent.cpp `RecvCaretMoveEvent` | 2053637 | part |
| H3 | low-moderate [CP] | negative offsets in text selections, same effect | same file, `SelectionRanges` | 2053635 | part |
| H4 | low-moderate, macOS and Android | a screen reader's old text offset isn't clamped | accessible/mac/GeckoTextMarker.mm, accessible/android/AccessibleWrap.cpp | 2053635 | no |
| H5 | low, web | popup from a PiP document covers its opener's fullscreen | toolkit/components/windowwatcher/nsWindowWatcher.cpp | 2051146 | yes |
| H6 | low, web | `moveTo()` overflow puts a popup off the screen | dom/base/nsGlobalWindowOuter.cpp `CheckSecurityLeftAndTop` | 2051788 | yes |
| H7 | low, resistFingerprinting | `devicePixelContentBoxSize` gives the real pixel ratio | dom/base/ResizeObserver.cpp | 2039206 | yes |
| H8 | very low, privacy | cache of IPv6 sites not fully cleared | netwerk/cache2/CacheFileIOManager.cpp | 2063618 | yes |
| **gfx-canvas-image** | | | | | |
| I1 | low, but any page | index range with only restart indices crashes the browser on Mesa | dom/canvas/WebGLContextDraw.cpp `DrawElementsInstanced` | 2053260, 2059997 | yes |
| I2 | low-moderate, web | rejected `drawBuffers()` turns off the undefined-output check | dom/canvas/WebGLFramebuffer.cpp `DrawBuffers` | 2050584 | yes, no leak seen |
| I3 | low, needs a GPU process restart | pooled texture read while it is freed | gfx/layers/client/TextureClientRecycleAllocator.cpp | 2053159 | no |
| **media-codecs** | | | | | |
| J1 | unclear, macOS | sample may be freed while VideoToolbox decodes it | dom/media/platforms/apple/AppleVTDecoder.cpp `ProcessDecode` | 2059965 | no |
| J2 | low, VA-API | short VP8 header gives the driver wrapped sizes | media/ffvpx/libavcodec/vaapi_vp8.c, vp8.c | 2058048 | part |
| J3 | low, Android | subsample check runs before the conversion that shrinks the sample | dom/media/platforms/android/RemoteDataDecoder.cpp | 2047221 | no |
| J4 | low, web | AV1 encoder with L1T2, constant mode and no bitrate aborts the content process | media/ffvpx/libavcodec/libaomenc.c | none | yes |
| **media-system** | | | | | |
| K1 | **moderate-high, web**, video must fail to decode | next `<source>` keeps the old picture: cross-origin frame readable | dom/media/mediaelement/HTMLMediaElement.cpp `QueueLoadFromSourceTask` | 2054640 | yes |
| K2 | low-moderate, web | `mozGetMetadata()` gives the tags of cross-origin files | same file | 2055697 | yes |
| K3 | low-moderate, web | Vorbis codebook of dimension 0 stops audio for all sites | media/libvorbis/lib/vorbis_codebook.c | 2029070 | yes |
| **js-jit-wasm** | | | | | |
| L1 | low-moderate, extension | dead expando wrapper taken for the expando object | js/xpconnect/wrappers/XrayWrapper.cpp `getExpandoObjectInternal` | fork 81df9af915fa | yes |
| **layout-style** | | | | | |
| M1 | moderate, web (CSS injection) | `attr()` taint lost when a property is registered during a transition | servo/components/style/substitution/mod.rs `substitute_chunk`, properties_and_values/value.rs `from_declaration` | 2059168 | yes |
| M2 | low, **fork only** | duplicate `integrity` hashes crash the content process | layout/style/SharedSubResourceCache.h `LoadStarted`, dom/security/SRIMetadata.cpp | fork e183dbe0274c | yes |

Still open from the third scan: `nsHtml5TreeOperation::CanInsert` lets an element be inserted into itself; the content process runs out of stack. (Fixed since: f08a89b5f2d4.)

## Not security, but wrong

- Copying a profile seems to lose logins and cookies: `SelectableProfile.copyProfile` doesn't pass `wasEncrypted` (since d42b5220fa3d). Not run.
- An async generator hangs after a failed `return()`: js/src/vm/AsyncIteration.cpp. Reproduced.
- `createImageBitmap` with `premultiplyAlpha: 'none'` and a resize loses the resize: dom/canvas/ImageBitmap.cpp. Reproduced.
- The caret stays inside a pasted link: the `IsInclusiveDescendantOf` check of 1fab04c3f9fe in editor/libeditor/HTMLEditorDataTransfer.cpp looks inverted. Not run.
- A print job hangs forever if cloning a frame fails: `CrossProcessPaint::QueuePaint`. Not run.
- Some paged documents with table headers and footers paginate forever. Reproduced by fuzzing, not reduced.
- media/ffvpx/README_MOZILLA doesn't list five local patches.
