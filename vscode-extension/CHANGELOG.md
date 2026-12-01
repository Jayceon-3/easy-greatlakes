# Changelog

The VS Code extension and standalone CLI share the same version.

## 0.6.5 — Unreleased

Initial public release preparation.

### Added

- First-install wizard for WSL selection, Great Lakes login, Slurm account and project/resource defaults.
- SSH configuration generation or import, Windows-to-WSL wrapper creation, and Remote SSH setup for the current VS Code Profile.
- Persistent change preview, backups of changed files/settings, and an interactive password / Okta login test without requesting a job.
- A matching CLI bundled with the extension; no source checkout is required. WSL commands check Node.js 20+, OpenSSH and `flock` before use.
- Managed Slurm allocation submission and reuse, queue waiting, compute-node SSH preparation and remote project opening.
- Job status with saved resource details, confirmed resource release, and local connection-wait cancellation.
- Standalone CLI installation from a `.tgz` package, with `gl-dev --version` and `gl-dev --help`.
- MIT licensing, release notes, known limitations and GitHub issue templates.
- User-owned configuration with no personal account or project defaults, plus optional isolated configuration and job-state directories.

### Fixed

- Unresponsive SSH connections after sleep or VPN interruptions are checked before remote operations and reconnected when needed.
- SSH generation preserves existing entries and appends missing Great Lakes entries; shared alias settings alone do not prevent generation.
- The setup preview remains available until applied, cancelled or closed.

### Release notes

- The supported extension environment is Windows VS Code with WSL. Standalone CLI instructions target local WSL terminals.
- See [known limitations and issue reporting](https://github.com/Jayceon-3/easy-greatlakes/blob/main/docs/known-limitations.md) before filing a report.
