# No local build

On xclank, this checkout isn't built: `obj-x86_64-pc-linux-gnu/` holds only test manifests (no `dist/bin`), mach's bootstrapped toolchains (e.g. `~/.mozbuild/clang/bin/clang`) would each need patching because NixOS there has no `/lib64/ld-linux-x86-64.so.2`, and the user chose to build `prime` elsewhere.

- Don't start `./mach build` or `./mach test` without asking; commit and list the tests for the user to run.
- `./mach lint` needs `~/.mozbuild/mozcheck/mozcheck` (behind file-whitespace, file-perm and similar linters) patched with `patchelf --set-interpreter`, again whenever mach downloads a new one. mach can't set up eslint and stylelint, because it does that with npm, which `~/bin/npm` refuses. Before committing, check C++ formatting with `git clang-format --diff` (or `git clang-format --diff HEAD~1` after), and JS with the system `prettier --check FILES`, which may be a newer version than the one `package.json` pins.
