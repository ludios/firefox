# Prefer fast storage defaults

For storage performance work on `prime`, the user prefers fast defaults over conservative caps: bounding the OPFS metadata WAL at 4 MiB (`wal_autocheckpoint = 128`) was rejected as "tiny", and the WAL was left untracked by quota instead, accepting a quota bypass bounded by operations. Default to SQLite/mozStorage defaults (or larger), and present quota and disk trade-offs as notes rather than building in restrictive limits; still surface correctness and security trade-offs explicitly.
