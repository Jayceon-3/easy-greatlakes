# Easy Great Lakes

Connect to the University of Michigan Great Lakes cluster from VS Code, or manage development allocations from a WSL terminal.

Choose [VS Code extension installation](#vs-code-extension-installation) for guided setup, or [standalone CLI installation](#standalone-cli-installation) for terminal use. Both use version **0.6.5**; the extension includes its matching CLI, so no source checkout or separate CLI installation is needed.

## Connection workflow

```text
Local Windows / WSL
        |
        | SSH login with password / Okta
        v
Great Lakes login node: gl-login
        |
        | Submit sbatch and wait for Slurm resources
        v
Receive a JobID and compute node (for example, gl1504)
        |
        | Point gl-compute to the allocated node
        | Connect through gl-login
        v
Compute-node SSH connection ready
        |
        | VS Code Remote SSH
        v
Start VS Code Server and open the remote project directory
```

The compute node changes with each allocation. Connect can reuse an existing allocation managed by Easy Great Lakes; manually submitted jobs are not adopted.

## VS Code extension installation

Requires Windows, WSL, VS Code with **Remote - SSH**, and Node.js 20+, OpenSSH and `flock` in WSL. You need Great Lakes access, a valid Slurm account, and VPN access when required by your network.

1. Download `easy-greatlakes-0.6.5.vsix` from [Releases](https://github.com/Jayceon-3/easy-greatlakes/releases).
2. In Windows VS Code, select **Extensions → … → Install from VSIX…**, choose the file, and reload the window.
3. Run **Great Lakes: Configure** from the command palette:
   - Select your WSL environment and enter your Slurm account, resource defaults and remote project directory.
   - Generate SSH entries with your Great Lakes username, or import your existing WSL SSH configuration.
   - Review the changes, then select **Apply and Test Login**. Existing files and settings are backed up before modification.
   - Complete password / Okta authentication in the login-test terminal. This test does not request a Slurm job.
4. Run **Great Lakes: Connect and Open Project**, review the resources and complete any authentication prompts. The project opens after an allocation and compute-node SSH connection are ready.

The wizard also creates the Windows-to-WSL SSH wrapper and configures Remote SSH for the current VS Code Profile.

| Command | Purpose |
| --- | --- |
| **Configure** | Set up the connection and save resource/project defaults. |
| **Connect and Open Project** | Request or reuse a managed allocation, prepare SSH and open the project. |
| **Show Job Status** | Show the managed job, queue state, node and requested resources. |
| **Release Resources** | Confirm and cancel the managed job, then close its shared SSH connections. |
| **Stop Waiting for Connect** | Stop local monitoring; the job and terminal remain active. |
| **Open gl-compute Project** | Open the current SSH target without requesting resources. |

All commands are under **Great Lakes** in the command palette. For diagnostics, check **Output → Great Lakes**, the connection terminal, and **Output → Remote - SSH**.

## Standalone CLI installation

Run these commands in a local WSL terminal with Node.js 20+ and npm installed. OpenSSH and `flock` are also required.

Download `easy-greatlakes-0.6.5.tgz` from [Releases](https://github.com/Jayceon-3/easy-greatlakes/releases), then run from its download directory:

```bash
npm install --global ./easy-greatlakes-0.6.5.tgz
gl-dev --version
gl-dev --help
```

The CLI uses your WSL SSH configuration. If you have already completed the extension wizard, reuse those SSH entries. Otherwise, append the following to `~/.ssh/config`, replacing `YOUR_USERNAME` with your Great Lakes login. Keep any existing entries; if `gl-login` or `gl-compute` already exists, edit that entry instead of adding a duplicate.

```sshconfig
Host gl-login
    HostName greatlakes.arc-ts.umich.edu
    User YOUR_USERNAME

Host gl-compute
    HostName unallocated.invalid
    User YOUR_USERNAME
    ProxyJump gl-login

Host gl-login gl-compute
    ControlMaster auto
    ControlPath ~/.ssh/cm-%C
    ControlPersist 30m
    ServerAliveInterval 15
    ServerAliveCountMax 2
```

`gl-compute` is updated when an allocation is ready. Configure your resource defaults and remote project directory, then connect:

```bash
gl-dev configure
gl-dev connect --dry-run       # Preview resources without contacting the cluster
gl-dev connect --prepare-ssh   # Allocate/reuse resources and verify compute SSH
gl-dev status                 # Inspect the managed job
gl-dev stop --exit-ssh         # Release the managed allocation and close SSH masters
```

Use `gl-dev connect --open` to also open the project in VS Code; this requires `code` in PATH and working Remote SSH settings. CLI `configure` saves resource/project defaults; the extension wizard handles Windows wrapper and Remote SSH setup.

## Configuration and job lifecycle

No personal username, Slurm account or project path is supplied. Default resources are **1 GPU, 4 CPUs, 24G CPU memory and 3 hours**; choose values permitted by your account.

Resource/project defaults are stored in `~/.config/easy-greatlakes/config.json`, with job records under `~/.local/state/easy-greatlakes/`. The extension and CLI share these defaults when using the same WSL environment. For isolated testing, set `greatLakes.dataDirectory` in VS Code or `EASY_GREATLAKES_DATA_DIR` in the terminal to a separate absolute WSL directory. This isolates configuration and job records; SSH files and connections are still shared.

A job showing `PENDING (Resources)` or `PENDING (Priority)` is waiting in the Slurm queue. Closing VS Code or interrupting queue waiting retains the allocation. Use **Release Resources** or `gl-dev stop` when finished; releasing also stops work running in that allocation. Closing shared SSH connections can disconnect other sessions using them.

## Release notes and support

See the [changelog](CHANGELOG.md) and [known limitations](docs/known-limitations.md). Report bugs or request features on [GitHub Issues](https://github.com/Jayceon-3/easy-greatlakes/issues/new/choose); include your versions, reproduction steps and relevant logs as described in the [reporting guide](docs/known-limitations.md#report-a-problem-or-request-a-feature).

## Development

```bash
npm test
```

Tests simulate SSH, Slurm and VS Code behavior. Real login and Remote SSH integration require a Windows / WSL environment with Great Lakes access.

## License

Released under the [MIT License](LICENSE).
