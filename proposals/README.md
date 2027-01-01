# StatPilot data storage review (T-1178, 1 Jan 2027): needs Marc

Read-only review. Only files in `proposals/` were added. No live store was opened, listed or written.
Code read: `main` at e5b1bf6, plus the unmerged paid plan (`backlog/T1125`, PR #6).

| File | Topic | Worst finding |
|---|---|---|
| 01-engine-and-hosting.md | What the "database" is | Medium: deploy previews share the live store |
| 02-tenant-isolation.md | Can one user see another's data | No cross-user leak found on `main` |
| 03-indexes.md | Indexes | None needed |
| 04-backups.md | Backup and restore | Medium: no backup; matters once people pay |

Decisions for Marc (each yes/no): see "Proposal" in 01 and 04.
