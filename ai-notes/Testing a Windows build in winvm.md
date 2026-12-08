# Testing a Windows build in winvm

The user may drop a Windows installer in `~/trash/` and suggest testing it in winvm (`~/code/system/winvm/result/bin/winvm`; README in `~/code/system/winvm/`). Other sessions share the VM, so don't change Windows settings or reset it.

- Unpack on the host with `nix shell nixpkgs#p7zip -c 7z x installer.exe` (gives `core/`), then `rsync -a -e "ssh -F ~/vm/winvm/ssh_config" core/ winvm:ffNNN/`.
- Run `chmod -R a+x ~/ffNNN` in the guest: 7z/rsync drop the execute bit, and Cygwin then refuses to start `firefox.exe` without any error from `winvm gui`.
- Use a separate profile with a `user.js` (e.g. `layout.css.devPixelsPerPx` emulates display scaling): `winvm gui ffNNN/firefox.exe -profile 'C:\cygwin64\home\at\ffprof' -no-remote --kiosk URL`. Later `winvm gui` calls without `-no-remote` open more URLs in the same instance.
- The guest reaches host servers at `10.0.2.2`, but only ones bound to 127.0.0.1. pdf.js's `gulp server` binds `[::1]`, so start `test/webserver.mjs`'s `WebServer` with `host: "127.0.0.1"` instead.
- `winvm screenshot` captures the real framebuffer (1920x1080), good for pixel measurements.
