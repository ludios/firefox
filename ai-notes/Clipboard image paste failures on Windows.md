# Clipboard image paste failures on Windows

In December 2026 the user's ShareX screenshots often didn't paste into x.com's composer in their Windows build of `prime`: the paste event listed `Files`, but every `DataTransferItem.getAsFile()` returned null. X (Draft.js `editOnPaste`) calls `preventDefault()` and, for this files-only paste, inserts only what `getAsFile()` returns, so nothing happened. In winvm, without Remote Desktop, every paste worked.

## Cause: Remote Desktop to xrdp

The user had an mstsc session open to xrdp 0.10.7 on NixOS. Steps 2 and 3 are inferred from xrdp's source (chansrv announces formats to the client only after another X program takes the selection); the rest was observed:

1. ShareX 22.5 put `CF_DIB` and "PNG" on the clipboard.
2. mstsc announced them to xrdp. `xrdp-chansrv` took the X CLIPBOARD selection, offering `image/bmp`.
3. Some program in the X session (unidentified) then took the selection with the image. After one VS Code text copy, mstsc didn't take over.
4. chansrv announced its canned image list to mstsc: "Native", `CF_METAFILEPICT`, `CF_DIB`, `CF_DIBV5`. mstsc took the Windows clipboard with them (delayed rendering), about 80 ms after the capture.
5. Firefox asked for "PNG" (gone), then `CF_DIBV5`. chansrv's data handler serves only `CF_DIB` among image formats, so both of Firefox's image reads failed.

Evidence:

- The `WidgetClipboard:5` log showed `IDataObject::QueryGetData result : DV_E_CLIPFORMAT` for "PNG", then `IDataObject::GetData result : 800401d3` (`CLIPBRD_E_BAD_DATA`) three times for `CF_DIBV5`.
- In xrdp 0.10.7 (and `devel` in December 2026), `sesman/chansrv/clipboard.c` has the canned list in `clipboard_send_format_announce` and the `CF_DIB`-only handler in `clipboard_process_data_request`. xrdp issue 3937 has an unmerged branch that drops the list.
- In winvm, a program that promised the same formats and rendered only `CF_DIB` reproduced it: `CF_DIBV5` failed and `CF_DIB` worked. Windows forwards a request for an announced format to its owner instead of converting. A program that promised only `CF_DIB` gave a working `CF_DIBV5`, and one that promised only `CF_UNICODETEXT` gave working `CF_TEXT`, `CF_OEMTEXT` and `CF_LOCALE`: Windows synthesizes formats from delay-rendered ones.
- The user's own `GetClipboardData` probe run failed for an unrelated reason (error 1418, see below), so `CF_DIB` through mstsc wasn't read on their machine.

The user chose to make xrdp share only text, over a Firefox fallback to `CF_DIB` when `CF_DIBV5` fails. Their nixpkgs fork (`~/code/system/nixpkgs` on xclank, branch `prime`, December 2026) sets xrdp's `RestrictOutboundClipboard` and `RestrictInboundClipboard` to `file,image` and patches chansrv; its ai-notes, "Prime's upstream branches and user decisions.md", list the patches, and `nixosTests.xrdp-clipboard` checks them.

## Firefox's read path

- `DataTransferItem::FillInExternalData` → `ClipboardDataSnapshotProxy::GetDataSync` → `ClipboardReadRequestParent::RecvGetDataSync` → `nsBaseClipboard::ClipboardDataSnapshot::GetDataSync` → `nsClipboard::GetNativeClipboardData` (widget/windows). That is the usual content-process path; Content Analysis and Firefox's own clipboard cache take others.
- Flavors come from `IsClipboardFormatAvailable`, which doesn't open the clipboard, so `image/png` can be listed when no read succeeds. For `image/png` Firefox reads "PNG", then `CF_DIBV5` (`GetSecondaryFormat`), never `CF_DIB`; both are decoded and re-encoded to PNG.
- Unlogged failures: the sequence number changed since the snapshot (`ClipboardDataSnapshot::IsValid`; `ClipboardReadRequestParent::RecvGetDataSync` then deletes its actor, so later reads in that paste fail in the content process without reaching the parent), and decoding or encoding failed (the log shows no error; a failed "PNG" decode shows only as a `CF_DIBV5` attempt after a successful "PNG" `GetData`).
- Logged: `OleGetClipboard`, `QueryGetData` and `GetData` results. `IDataObjectMethodResultToString` names only the `DV_E_*` codes, so `GetData` prints e.g. `800401d0` (`CLIPBRD_E_CANT_OPEN`) or `800401d3` (`CLIPBRD_E_BAD_DATA`) in hex. For `CLIPBRD_E_CANT_OPEN`, `MaybeLogClipboardCurrentOwner` names the app only if `GetOpenClipboardWindow` returns a window and its process name resolves. `QueryGetData` isn't retried; `OleGetClipboard` and `GetData` get 3 tries with nominal 3 ms sleeps.

## Diagnostics that worked

- A page-side probe that wraps `DataTransferItem.prototype.getAsFile` and logs each result during `paste`.
- `about:logging?modules=timestamp,WidgetClipboard:5&output=file`, then Start Logging; the clipboard lines are in the `-main` log. Without `timestamp`, the lines can't be matched to the watcher's times.
- A PowerShell watcher polling `GetClipboardSequenceNumber`, `GetClipboardOwner` and `GetOpenClipboardWindow` (owner process names, UTC times). It found mstsc.
- A PowerShell probe calling `OpenClipboard`, `EnumClipboardFormats` and `GetClipboardData` per format. Pasted into an interactive PowerShell, wrap it in `& { … }`: otherwise statements can run on different threads and every read fails with error 1418 (clipboard not open).
