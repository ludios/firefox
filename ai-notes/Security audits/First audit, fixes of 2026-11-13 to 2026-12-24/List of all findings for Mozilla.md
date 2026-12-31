**Second list: more unfixed security bugs, `mozilla-firefox/firefox` main at 878c1c96d855**

Continues the first list (1 to 75), with the same groups and tags. Unlike there, most of these aren't variants of one recent fix; they came from reading the code around the fixes.
- **[CP]**: needs a compromised content process. **[EP]**: needs code running in the extension process. **[EXT]**: any extension. Otherwise web content can reach it.
- **[R]** reproduced, **[P]** partly reproduced, no tag: from reading the code. For [CP] and [EP] entries, that means that a test script in that process sent the forged message.

## A. Memory disclosure
76. `SharedContextWebgl::UploadSurface`: 2- and 3-byte formats (R8G8, A16, ...) upload from a pixel buffer with a row length for 4 bytes, so up to 512 KiB of never-written GPU memory lands in a readable canvas. Same function as 1991040. [CP]
77. `SharedContextWebgl::ReadInto`: `ReadPixelsPbo` returns void, so a failed readback counts as success and the unwritten buffer becomes the snapshot. From 1999048. [CP]
78. `WebGLContext::ValidateInvalidateFramebuffer`: checks the attachment list in memory shared with the content process, then gives the same memory to the driver. Pref `webgl.allow-fb-invalidation`, off. [CP]

## B. A compromised content process gets the user's secrets
79. `LoadInfoArgsToLoadInfo`, `HttpChannelParent::DoAsyncOpen`, `WebSocketChannelParent::RecvAsyncOpen`: the child's principals, origin attributes, tainting, security mode and result principal URI are used unchecked, so it can read authenticated responses of any site and open sockets with any `Origin`. [CP] [R; tainting, security mode and origin attributes only from reading]
80. `HttpChannelParent::RecvRedirect2Verify`: takes `LOAD_DOCUMENT_URI | LOAD_DOCUMENT_NEEDS_COOKIE` from the child, so the parent sends it all cookies of the redirect target and lets that site's service worker answer. [CP] [P: the parent takes the flags]
81. `HttpChannelParent::RecvOpenOriginalCacheInputStream`: gives out the cache entry of opaque responses. [CP] [R]
82. `ValidatePrincipalCouldPotentiallyBeLoadedBy`: accepts every `moz-extension:` principal from every process, so any site's process can open any extension's `storage.local`. [CP] [P: the principal is accepted]
83. `ParentAPIManager.recvCreateProxyContext`, `Hub.verifyEnv`: any web process can pose as a content script of any extension; reads `storage.session` too, reloads the extension, receives its `tabs.sendMessage`. `allowedContexts` is only enforced in the child. [CP] [R]
84. `SessionStorageManagerParent::AllocPBackgroundSessionStorageCacheParent`: no check of principal or origin key; reads and writes every site's session storage in every tab. Known in part (2043810). [CP]
85. `LoginManagerParent.fillForm`, `nsContextMenu` `initPasswordManagerItems`: "Use Saved Password" goes by `currentURI`, which the child sets; the other site's password is sent before the child compares origins. Two clicks. [CP] [R]
86. `SlicedInputStream::Serialize`: the receiver of `file.slice(0, 100)`, in another site's process, gets a descriptor of the whole file, or all of the data if it is small and in memory. [CP]
87. `ext-identity.js` `launchWebAuthFlowInParent`: redirect and start URL are only checked in the child; returns OAuth codes of any site, and opens `file:` and `about:` pages as system. [EP] [R]
88. `FormAutofillParent.searchAutoCompleteEntries`: trusts the child's `isSecure`, so an http: page gets saved cards. [CP] [R]
89. `CookieStoreParent::RecvGetRequest`: `aPartitionedOriginAttributes` is unchecked; a site's process reads that site's cookies in other containers, partitions and private browsing (not HttpOnly ones). [CP]
90. `AllocPBackgroundLSObserverParent`: observer IDs are a counter and the process isn't compared, so another process can take an origin's observer and get its storage events. [CP]
91. `BrowserParent::RecvOnLocationChange`: passes the child's content principals to the frontend, which uses them for permissions and as the triggering principal of what the user starts from the page. [CP]

## C. Location, permissions or local network without permission
92. `nsHttpChannel::UpdateCurrentIpAddressSpace`: the address space is stored on the browsing context, before commit. An empty iframe whose load of `http://127.0.0.1/` is blocked counts as local afterwards, so its `fetch()` gets through. Also: a 204 navigation, back/forward, a popup set back to about:blank, a `noopener` blob: popup, a page made by a service worker, Early Hints preloads. **Defeats Local Network Access from plain web content.** [R]
93. `ContentParent::RecvAddGeolocationListener`: no window, principal or permission; the position goes to any process that asks. [CP] [R]
94. `ContentParent::AllocPContentPermissionRequestParent`: the child names the site in the prompt, and gets its stored answer. Known in part (1501072). [CP] [R]
95. `pageInfo.js` `onNonMediaPageInfoLoad`: permissions go to the principal the child sent, not to the site shown. [CP] [R]
96. `HasCameraPermission` in `CamerasParent.cpp`: doesn't ask for what kind of device. **On a site that may always use the camera, its process can record the screen and all windows without a prompt.** `IsWindowCapturing` also takes a captured window for the screen with the same number. [CP] [P: the permission is stored]
97. `NetAddr::GetIpAddressSpace`, `IsIPAddrLocal`: `64:ff9b::192.168.1.1` (NAT64), `2002:c0a8:101::` (6to4), 64:ff9b:1::/48 and the NAT64 prefix that a network uses itself count as public. On such a network, a site reaches local devices without the prompt; behind DNS64, a domain with an A record for 192.168.1.1 is enough. [P: classification, in gtests]
98. `WebRTCParent` `prompt`: looks for blocked permissions in the child's `requestTypes`, not in the devices; and the child says whether an http: frame in an https: page is secure. [CP] [R]

## D. Cross-site leaks and tracking
99. `CacheOpParent::ProcessCrossOriginResourcePolicyHeader`: `caches.match()`, `cache.matchAll()` without a request, requests from `cache.keys()` and, for `credentialless`, every response after the first uncredentialed one skip CORP. [R]
100. A service worker without COEP can give a `credentialless` page opaque responses that it fetched with cookies. [R]
101. `Document::InitCOEP`: a cross-origin isolated page that navigates itself or a popup to a blob: URL, or a popup to about:blank, gets a document with `SharedArrayBuffer` but without COEP. [R]
102. IndexedDB `Database::GetBlob`: looks a blob up by its stream ID and ignores the range. A page that stores `blob.slice(2, 5)` of a blob from IndexedDB reads back a `Blob` of size 3 with the data of the whole original, and a cross-site frame that it posts this to gets the whole original too. [R]
103. `ContentParent::RecvStorageAccessPermissionGrantedForOrigin`, `RecvCompleteAllowAccessFor`: store a storage access grant for any pair of sites. Known in part (2014105). [CP] [R]
104. `NetErrorParent`: `Browser:AddTRRExcludedDomain` takes any host off DoH for good; `IPP:ContinueWithoutVPN` (from reading) drops the VPN for the tab; both without a click. [CP] [R]
105. `HttpBaseChannel::ProcessCrossOriginResourcePolicyHeader`: with COEP, any invalid `Cross-Origin-Resource-Policy` value, such as a misspelled one, lets the response load. [R]
106. `CacheFileContextEvictor::LoadEvictInfoFromDisk`: swaps origin and site, so a "clear site data" that was still running at shutdown is never finished. `CacheStorageService::ClearOriginInternal` stops at the first entry without a usable URL (from reading). [R]
107. `GeckoMediaPluginServiceParent::GetNodeId`: only recognises opaque origins as `null`, but gets `moz-nullprincipal:{...}`. Each sandboxed document with a CDM leaves a permanent store that clearing the site doesn't find. The salt is also written before the origin, so a crash in between has the same effect. [R, in gtests]
108. `ReaderMode.sys.mjs`: if the page redirects to another site, the first site's process gets that document, loaded as system. [CP]
109. `BlockedSiteParent`: takes the site from the location that the child reported, so a process can turn off Safe Browsing for any site until restart. [CP] [R]
110. `WindowGlobalParent::RecvReloadWithHttpsOnlyException`: the same for HTTPS-Only. Same function as 45. [CP] [R]

## E. Sandbox bypass
111. `nsWindowWatcher::OpenWindowInternal`: sets the sandbox flags after the popup's initial about:blank exists. A frame with `allow-scripts allow-same-origin allow-popups` calls `window.open()` and works through that document, without a sandbox. Undoes 1744352; regression from 543435. **Plain web content**, one click. [R]
112. `nsWindowWatcher::CreateLoadState`: uses the browsing context's flags as triggering flags, which lack those of a `CSP: sandbox`, so a CSP-sandboxed page whose popups may escape can start downloads. [R]
113. `Clients::OpenWindow`, `ClientOpenWindow`: a blob: page that a service worker opens in a new tab loses the worker's CSP. [R]
114. `nsFileChannel::Init`: puts the target of a link in place of its URL before the `/proc` check, so `file:///proc/self/exe`, `cwd`, `root` and `fd/N` load. Belongs to 39. [R]

## F. Spoofing
115. `link-preview-card.mjs` `render`: shows the page's own `og:site_name` instead of the domain. On by default. [R]
116. `WebRenderBridgeParent::SanitizeScrollData`: doesn't check the animation ids of scrollbars and of fixed, sticky and zoomed content; a process that guesses an id moves another process's scrollbar or parts of the browser UI. [CP]
117. `TaskbarTabsRegistry.findOrCreateTaskbarTab`: checks the start URL of the child's manifest but not its scope, so another site opens in the attacker's taskbar tab. [CP] [R, in a unit test]

## G. Request smuggling
118. `HttpChannelParent::DoAsyncOpen`, `RecvRedirect2Verify`: take a `Host` header from the child, so the parent caches another virtual host's response under the victim's URL. DevTools "Edit and Resend" sends `Host` too. [CP]
119. `nsHttpTransaction::ParseHead`: drops a carriage return at the end of a read, so `5\r` and then `0\r\n` give `Content-Length: 50`. Sibling of 2061501. [R]

## H. Files
120. `Factory::ValidateUnscaledFontDescriptor`: accepts any path on Windows and macOS, on Windows perhaps UNC paths too (not tried). 2086014 incomplete. [CP]
121. `ext-downloads.js` `download`: `file:` is only refused in the child; copies any file the user can read to the download folder. [EP] [R]
122. `curl.js` `generateCommand`: a header name from a multipart body can start with `@`, and curl takes `-H '@/path: x'` as a file whose content it sends to the site. The site chooses the body; the user must use "Copy as cURL" and run it. [R: the command]
123. `GeckoViewPdfJsParent`: no check of the sender; any process has the app load any URL with the parent's rights. Android. Sibling of 13. [CP]
124. `FileSystemWritableFileStreamParent`: a second `Close` releases the lock that another tab of the origin holds. [CP]

## J. Extensions
125. `ext-search.js` `getTarget`: no `canAccessTab`; navigates private tabs for extensions without private browsing access. [EXT] [R]
126. `AITabParent` `#currentPage`: takes the page from the child's `currentURI`. Pref off. [CP]
127. `ProxyMessenger` in `ExtensionParent.sys.mjs`: `sender.url` is that of the document that sent the message, but `sender.origin` and `documentId` come from the one that the frame shows when it arrives. An extension that trusts `sender.origin` can be fooled during a navigation.

## L. Crashes and hangs
128. `APZCTreeManager::BuildOverscrollHandoffChain`, `FindDoubleTapHandlerFor`: scroll parents or fixed targets that refer to each other loop forever, freezing the UI. Sibling of 71. [CP]
129. `DecoderTemplate::ProcessFlushMessage`, and the error tasks there and in `EncoderTemplate`: an error from before `reset()` closes the new configuration; null dereference. 2087196 incomplete. [R]
130. `VideoEncoder.configure()` a second time with only `displayWidth`: release assert in `Maybe::value()`. [R]
131. `ImageDecoder` on a GIF with a broken second frame in a stream that stays open: endless loop. [R]
132. `nsHtml5TreeOperation::AppendChildrenToNewParent` and the fallback of `opGetShadowRootFromHost`: miss cycles through shadow roots and template contents; stack overflow. 2091646 and 2055869 incomplete. [R]
133. `nsFirstLetterFrame::Reflow`: null child after a bidi split in a `<ruby>`. [R]
134. `nsBlockFrame::ApplyLineClamp`: writes float edges into a block line's union; wrong margins, no out-of-bounds access found. From 2104729. [R]
135. `nsBlockFrame::Reflow` `getClampPosition`: steps an exhausted iterator with `text-wrap: balance`. 2093675 incomplete. [R]
136. `CacheOpChild` (Cache API): a missing `return` after rejecting `caches.open()` for an actor that is gone; null dereference. From 1967540.
137. `FilterNodeSoftware`: evaluated recursively without a limit; `ctx.filter = "invert(1) ".repeat(20000)` overflows the stack. [R]
138. `Translator::DrawDependentSurface`: a recording for a cross-process paint can draw itself, which overflows the parent's stack. Recorded filter graphs with a cycle do the same. [CP] [R, in gtests]
139. `box-decoration-break: clone` with border and padding that fill the column or page: endless layout. [R]
140. `nsDocShell::ConfigureChannel`: for a history load, the entry's empty result principal URI replaces the one that `nsFileChannel::Init` set. Going back to a `file:` page that is a symlink kills the tab, since the parent registered the link's origin, not the target's. Not a security bug. [R]
141. `RemoteLazyInputStream::IPCWrite`: writes the start as 32 bits, `IPCRead` reads 64, so the receiver gets a closed stream. Hits slices that the parent process sends; not a security bug. [R, in a gtest]
142. 8000x8000 one-color GIF as a background with `background-size: 4px; image-rendering: pixelated`: `image_tiling.rs` makes a quad per repetition and tile; the process with WebRender used over 12 GB. [R]
143. One message crashes the parent process: Cache operations sent to `CacheStorageParent` and the other way round; `CamerasParent::RecvReleaseFrame` too often [R, in a gtest]; `IPCBlob` without a stream [R, in a gtest]; `DecryptingInputStream` with a bad block size or a stream that can't seek [R, in a gtest]; `continuePrimaryKey` on a unique cursor; `NeckoParent` alternative data for nothing; `DocumentLoadListener` object load for a window that is gone. [CP]
144. One message crashes the GPU process, or the parent process if there is none: `CanvasTranslator` before `InitTranslator`; external image ids in `CompositorManagerParent` and `RenderThread`; `TextureHost::Create`; `VideoBridgeParent::GetSingleton`; `SharedSurfacesParent::Add` with a small handle; WebGL command sizes in `WebGLQueueParamTraits.h`; blob, font and image updates for missing keys in `api_resources.rs` and `resource_cache.rs`; recorded events with operator `OP_COUNT` or a null path [R, in gtests]. [CP]
145. `JSStructuredCloneReader::readSavedFrameFields`: a saved frame can become its own parent through a back reference; walking the stack never ends. [CP] [R]
