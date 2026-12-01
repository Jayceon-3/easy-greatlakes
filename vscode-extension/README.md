# Easy Great Lakes

Set up Great Lakes SSH access, manage Slurm development allocations and open remote projects from Windows VS Code through WSL.

The extension includes its matching CLI. No source checkout or separate CLI installation is required. For terminal-only use, see [standalone CLI installation](https://github.com/Jayceon-3/easy-greatlakes#standalone-cli-installation).

## Requirements

- Windows with WSL and VS Code with **Remote - SSH**.
- Node.js 20+, OpenSSH and `flock` available in WSL.
- Great Lakes access, a Slurm account and VPN access when required by your network.

## Install and connect

1. Download `easy-greatlakes-0.6.5.vsix` from [Releases](https://github.com/Jayceon-3/easy-greatlakes/releases).
2. In Windows VS Code, select **Extensions → … → Install from VSIX…**, choose the file and reload the window.
3. Run **Great Lakes: Configure**:
   - Select your WSL environment and enter your Slurm account, resource defaults and remote project directory.
   - Generate SSH entries with your Great Lakes username, or import your existing WSL SSH configuration.
   - Review the changes in the preview tab, then select **Apply and Test Login**. The preview remains open until you apply, cancel or close it.
   - Complete password / Okta authentication in the login-test terminal. The test does not request a Slurm job.
4. Run **Great Lakes: Connect and Open Project**, confirm the resources and complete any authentication prompts.

Configure creates the Windows-to-WSL SSH wrapper and sets up Remote SSH for the current Profile. Generated SSH entries are appended while preserving existing entries; existing Great Lakes entries can be imported. Changed files and settings are backed up, with backup paths shown in **Output → Great Lakes**.

## Commands

| Command | Purpose |
| --- | --- |
| **Great Lakes: Configure** | Set up the connection and save resource/project defaults. |
| **Great Lakes: Connect and Open Project** | Request or reuse a managed allocation, prepare SSH and open the project. |
| **Great Lakes: Show Job Status** | Show the managed job, queue state, node and requested resources. |
| **Great Lakes: Release Resources** | Confirm and cancel the managed job, then close its shared SSH connections. |
| **Great Lakes: Stop Waiting for Connect** | Stop local monitoring; the job and terminal remain active. |
| **Great Lakes: Open gl-compute Project** | Open the current SSH target without requesting resources. |

## Settings and allocation behavior

Empty `greatLakes.wslDistribution` and `greatLakes.wslUser` settings use your default WSL environment. Configure saves resource/project defaults in WSL for both the extension and CLI. No personal Slurm account or project path is supplied.

For isolated testing, `greatLakes.dataDirectory` selects a separate WSL directory for configuration and job records. SSH files and connections remain shared by the WSL user.

Connect can reuse an allocation managed by Easy Great Lakes. It does not adopt manually submitted jobs. A job showing `PENDING (Resources)` or `PENDING (Priority)` is waiting in the Slurm queue.

Closing a window or stopping local monitoring retains the allocation. Use **Release Resources** when finished; this stops work in that allocation and may disconnect other sessions sharing the SSH connections.

## Troubleshooting

Check **Output → Great Lakes** for setup and orchestration details, the **Great Lakes Connect** terminal for authentication and queue progress, and **Output → Remote - SSH** for remote-window connection errors.

If setup fails after applying changes, inspect the reported backup paths and rerun Configure. Changes are not automatically rolled back.

See the [changelog](CHANGELOG.md), [known limitations and reporting guide](https://github.com/Jayceon-3/easy-greatlakes/blob/main/docs/known-limitations.md), and [project README](https://github.com/Jayceon-3/easy-greatlakes#readme) for details. Report bugs or request features on [GitHub Issues](https://github.com/Jayceon-3/easy-greatlakes/issues/new/choose), including your versions, reproduction steps and relevant logs.

## License

Released under the [MIT License](LICENSE).
