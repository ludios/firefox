# Testing a Windows build in winvm

The user may drop a Windows installer in `~/trash/` and suggest testing it in winvm (`~/code/system/winvm/result/bin/winvm`; README in `~/code/system/winvm/`). Other sessions share the VM, so don't change Windows settings or reset it.

- Unpack the full installer on the host into an empty directory with `nix shell nixpkgs#p7zip -c 7z x installer.exe` (gives `core/`), then copy it into a new guest directory with `rsync -a -e "ssh -F $HOME/vm/winvm/ssh_config" core/ winvm:ffNNN/`.
- Run `chmod -R a+x ~/ffNNN` in the guest, or Cygwin refuses to start `firefox.exe`, without any error from `winvm gui`.
- Use a profile of its own with a `user.js` (e.g. `layout.css.devPixelsPerPx` emulates display scaling): `winvm gui ffNNN/firefox.exe -profile 'C:\cygwin64\home\at\ffprofNNN' --new-instance --kiosk URL` (`-no-remote` is ignored now). Later `winvm gui` calls with the same `-profile` and without `--new-instance` open more URLs in that instance.
- The guest reaches the host's IPv4 loopback at `10.0.2.2`, so a server listening only on `[::1]` is out of reach: start pdf.js's server with `gulp server --host 127.0.0.1`.
- `winvm screenshot` captures the guest's framebuffer (1920x1080 so far), good for pixel measurements.
