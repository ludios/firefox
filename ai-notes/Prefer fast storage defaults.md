# Prefer fast storage defaults

For storage performance work on `prime`, the user prefers fast defaults over conservative limits. A `wal_autocheckpoint = 128` setting for the OPFS metadata database, meant to keep its WAL near 4 MiB, was rejected as "tiny"; the WAL was left out of the quota instead, accepting that a site at full quota can grow it without anything counting it. Default to SQLite/mozStorage defaults rather than tighter settings, and present quota and disk trade-offs as notes rather than building in restrictive limits; still surface correctness and security trade-offs explicitly.
