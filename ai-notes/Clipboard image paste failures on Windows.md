# Clipboard image paste failures on Windows

In December 2026 the user's ShareX screenshots often didn't paste into x.com's composer in their Windows build of `prime`. In winvm, the same build with ShareX 22.5 always pasted. In the failing case, a page-side probe showed `clipboardData.types` = `["Files"]` while every `DataTransferItem.getAsFile()` returned null.

- X (Draft.js `editOnPaste`) always calls `preventDefault()` and inserts only the files that `getAsFile()` returns, so a failed read means nothing happens.
- Read path: `DataTransferItem::FillInExternalData` → `ClipboardDataSnapshotProxy::GetDataSync` → `ClipboardReadRequestParent::RecvGetDataSync` → `nsBaseClipboard::ClipboardDataSnapshot::GetDataSync` → `nsClipboard::GetNativeClipboardData` (widget/windows).
- Flavors come from `IsClipboardFormatAvailable`, which doesn't open the clipboard, so a type can be listed and still fail to read.
- The read fails in any of these cases:
	- `GetClipboardSequenceNumber()` changed after the snapshot (`ClipboardDataSnapshot::IsValid`). The snapshot then stays invalid and the parent deletes its actor.
	- Another process holds the clipboard open for longer than `RepeatedlyTry` waits: 3 tries, 3 ms apart, around `OleGetClipboard` and `GetData`.
	- Neither the "PNG" format (decoded, then re-encoded) nor `CF_DIBV5` decodes.
- `WidgetClipboard:5` logs the second case (with the app that has the clipboard open) and the third. It logs nothing for the first: its only sign is that no read follows the snapshot.
- ShareX 22.5 writes `CF_DIB` (24-bit) and "PNG" (and optionally "HTML Format") with plain Win32 calls. Windows adds `CF_BITMAP` and `CF_DIBV5`.

Cause, from a `WidgetClipboard:5` log and a PowerShell watcher (it polls `GetClipboardSequenceNumber`, `GetClipboardOwner` and `GetOpenClipboardWindow`): about 80 ms after each ShareX capture, the user's Remote Desktop client (`mstsc`) takes the clipboard over. It did not do so after a VS Code text copy. It replaces ShareX's formats with `Native`, `CF_METAFILEPICT`, `CF_DIB` and `CF_DIBV5`, with no "PNG" and no `CF_BITMAP`. Every `GetData(CF_DIBV5)` then fails with `CLIPBRD_E_BAD_DATA` (0x800401D3).

In winvm, an owner that promises `CF_DIB` (delayed rendering) and renders it on request gives a working `CF_DIBV5`. One that fails to render makes every image format fail. So a `CF_DIB` fallback in Firefox helps only if mstsc offers `CF_DIBV5` itself and fails just that one. Open questions: what the RDP session connects to, and what a `GetClipboardData` probe of each format shows on the user's machine.
