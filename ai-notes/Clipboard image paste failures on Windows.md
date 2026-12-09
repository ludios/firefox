# Clipboard image paste failures on Windows

In December 2026 the user's ShareX screenshots often didn't paste into x.com's composer in their Windows build of `prime`: the paste event listed `Files`, but every `DataTransferItem.getAsFile()` returned null. X (Draft.js `editOnPaste`) calls `preventDefault()` and, for this files-only paste, inserts only what `getAsFile()` returns, so nothing happened. In winvm, without Remote Desktop, every paste worked.

## Cause: Remote Desktop to xrdp

The user had an mstsc session open to xrdp on NixOS:

1. ShareX put `CF_DIB` and "PNG" on the clipboard.
2. mstsc announced them to xrdp. `xrdp-chansrv` took the X CLIPBOARD selection, offering `image/bmp`.
3. Some program in the X session (unidentified) then took the selection with the image. Text copies didn't trigger this.
4. chansrv announced its canned image list to mstsc: "Native", `CF_METAFILEPICT`, `CF_DIB`, `CF_DIBV5`. mstsc took the Windows clipboard with them (delayed rendering), about 80 ms after the capture.
5. Firefox asked for "PNG" (gone), then `CF_DIBV5`. chansrv serves only `CF_DIB` (plus text and files), so every read failed.

Evidence:

- The `WidgetClipboard:5` log showed `IDataObject::QueryGetData result : DV_E_CLIPFORMAT` for "PNG", then `IDataObject::GetData result : 800401d3` (`CLIPBRD_E_BAD_DATA`) three times for `CF_DIBV5`.
- In xrdp 0.10.7 (and `devel` in December 2026), `sesman/chansrv/clipboard.c` has the canned list in `clipboard_send_format_announce` and the `CF_DIB`-only handler in `clipboard_process_data_request`. xrdp issue 3937 has an unmerged branch that drops the list.
- In winvm, a program that promised the same formats and rendered only `CF_DIB` reproduced it: `CF_DIBV5` failed and `CF_DIB` worked. Windows forwards a request for an announced format to its owner instead of converting.

The user chose to make xrdp share only text, in their nixpkgs fork (`~/code/system/nixpkgs`, xrdp package and `nixosTests.xrdp-clipboard`), over a Firefox fallback to `CF_DIB` when `CF_DIBV5` fails.

## Firefox's read path

- `DataTransferItem::FillInExternalData` → `ClipboardDataSnapshotProxy::GetDataSync` → `ClipboardReadRequestParent::RecvGetDataSync` → `nsBaseClipboard::ClipboardDataSnapshot::GetDataSync` → `nsClipboard::GetNativeClipboardData` (widget/windows). That is the usual content-process path; Content Analysis and Firefox's own clipboard cache take others.
- Flavors come from `IsClipboardFormatAvailable`, which doesn't open the clipboard, so `image/png` can be listed when no read succeeds. For `image/png` Firefox reads "PNG", then `CF_DIBV5` (`GetSecondaryFormat`), never `CF_DIB`; both are decoded and re-encoded to PNG.
- Silent failures: the sequence number changed since the snapshot (`ClipboardDataSnapshot::IsValid`), and decoding or encoding failed (the log shows `GetData result : S_OK` and nothing after). Logged: `CLIPBRD_E_CANT_OPEN` (the app holding the clipboard is named only if `GetOpenClipboardWindow` returns a window) and failed `QueryGetData`/`GetData`. `QueryGetData` isn't retried; `OleGetClipboard` and `GetData` get 3 tries with nominal 3 ms sleeps.

## Diagnostics that worked

- A page-side probe that wraps `DataTransferItem.prototype.getAsFile` and logs each result during `paste`.
- `about:logging?modules=WidgetClipboard:5&output=file`; the clipboard lines are in the `-main` log.
- A PowerShell watcher polling `GetClipboardSequenceNumber`, `GetClipboardOwner` and `GetOpenClipboardWindow` (owner process names, UTC times). It found mstsc.
- A PowerShell probe calling `OpenClipboard`, `EnumClipboardFormats` and `GetClipboardData` per format. Pasted into an interactive PowerShell, wrap it in `& { … }`: otherwise statements can run on different threads and every read fails with error 1418 (clipboard not open).
