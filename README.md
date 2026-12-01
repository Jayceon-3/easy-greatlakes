# easy-greatlakes

A VS Code extension project that automates the Great Lakes development connection workflow using Windows, WSL, SSH, and Slurm. The CLI prototype supports `gl-dev status`, `gl-dev connect`, and `gl-dev stop` for querying, preparing, and releasing a managed GPU allocation.

## Connection workflow

```text
本地 Windows / WSL
        │
        │ SSH 登录、密码 / Okta
        ▼
Great Lakes 登录节点：gl-login
        │
        │ 提交 sbatch，等待 Slurm 分配资源
        ▼
得到 JobID 和计算节点，例如 gl1504
        │
        │ 更新 gl-compute → gl1504
        │ 经 gl-login 跳转，建立计算节点 SSH
        ▼
计算节点连接准备完成
        │
        │ VS Code Remote SSH
        ▼
启动 VS Code Server，打开远程项目目录
```

`gl-dev connect --prepare-ssh` prepares the allocation and authenticates/verifies the compute-node SSH connection. Add `--open` to also request a VS Code window, or run `gl-dev open` to open the current target. **Connect and Open Project** in the extension completes the full workflow above; **Open gl-compute Project** opens the configured target without requesting resources. The node name `gl1504` is illustrative and changes with the allocation.

## VS Code extension

Install `vscode-extension/easy-greatlakes-0.6.5.vsix` locally in Windows VS Code via **Extensions → … → Install from VSIX…**. It can be used from a WSL workspace window, while its UI-side code runs locally. Run **Great Lakes: Configure** to review your WSL environment and save shared CLI/extension defaults.

- **Great Lakes: Show Job Status** manually queries the managed allocation and displays job, node, timing and saved resources. Click the GL status bar item to refresh and view details.
- **Great Lakes: Release Resources** queries the managed job, confirms its JobID/node, then runs `stop --job-id` in WSL and reports release status.
- **Great Lakes: Stop Waiting for Connect** clears a stuck local wait without cancelling jobs.
- **Great Lakes: Open gl-compute Project** only opens the configured host and remote directory.
- **Great Lakes: Connect and Open Project** runs this checkout's WSL CLI in an interactive terminal, waits for a ready allocation and successful gl-compute update, then opens the project in a new Remote SSH window.

Empty WSL settings discover the default distribution, its local user and home. The extension includes its matching CLI and installs it automatically under `<WSL home>/.local/share/easy-greatlakes/cli/<extension version>-<content hash>/`. No checkout path is required. The old `greatLakes.wslRepositoryPath` setting is ignored. No personal username or Slurm account is shipped. Configure your own defaults before connecting. Preserve your working Remote SSH wrapper/settings. Existing manually submitted allocations are not adopted; Connect may request new resources.

See [extension instructions](vscode-extension/README.md) for setup, cancellation, diagnostics, and bridge limitations. Version 0.5.0 bundles the CLI; the source checkout is needed only for CLI development. Tests cover the bridge without running WSL or contacting the cluster. Real Windows/WSL integration remains to be verified.

## Running the CLI

Run from a **local WSL terminal** in this repository. Requires Node.js 20 or newer and an SSH configuration that can already connect to `gl-login`. There are no third-party dependencies, so `npm install` is not required.

```bash
node bin/gl-dev.js --help
node bin/gl-dev.js status            # Inspect the saved managed job
node bin/gl-dev.js status YOUR_JOB_ID
```

Replace `YOUR_JOB_ID` with the integer ID of your current job. You can also run it through npm:

```bash
npm run gl-dev -- status YOUR_JOB_ID
```

Follow the normal SSH prompts when Okta authentication is required. To authenticate separately first, run `ssh gl-login`, complete login, then `exit` back to local WSL before running the query.

Before remote operations and compute SSH preparation, the CLI checks an existing SSH master with a noninteractive round trip capped at 10 seconds. This catches connections left unresponsive by suspend or a VPN interruption, even when `ssh -O check` still reports a running process. A timed-out or failed transport is closed with `ssh -O exit` for that host, then normal interactive login proceeds. Sessions sharing that master disconnect; Slurm allocations are retained. Healthy masters remain open. New connections use `ServerAliveInterval=15` and `ServerAliveCountMax=2`. Recovery occurs before the requested operation: submission/cancellation commands are never replayed after a timeout. The extension uses these CLI sources from its configured WSL repository, so this fix requires no VSIX reinstall.

Example output (illustrative only):

```text
Job ID: 66262642
State: RUNNING
Node: gl1504
Elapsed: 12:34
Time limit: 3:00:00
Time left: 2:47:26
Reason: None
```

Options:

```bash
node bin/gl-dev.js status YOUR_JOB_ID --json
node bin/gl-dev.js status YOUR_JOB_ID --timeout 180
node bin/gl-dev.js status YOUR_JOB_ID --host gl-login --ssh-config /home/YOUR_WSL_USER/.ssh/config
```

The status command uses local SSH settings by default, without hardcoding the account, node, or project path. It queries only the current user's queue on the current cluster. Historical, array, and heterogeneous jobs are not supported yet.

Omit the JobID to inspect the allocation recorded by `connect` (including one created through the VS Code extension):

```bash
node bin/gl-dev.js status
node bin/gl-dev.js status --json
```

The result includes JobID, managed job name, state, node, elapsed time, time limit, time left, and queue reason. It verifies both the saved JobID (when available) and managed job name against one queue snapshot. It does not select unrelated or manually submitted jobs. If Connect used a different `--host`, `--ssh-config`, or `--state-dir`, supply the same options for managed status.

Managed status also displays the six requested resources saved at submission: account, partition, GPU count, CPU count, CPU memory, and requested runtime. `--json` includes these under `requestedConfig`. This snapshot includes that invocation's CLI overrides; it is not read from the current configuration file and does not describe live allocated resources. If an older record lacks a complete valid snapshot, status reports the resources as unavailable (`requestedConfig: null`) rather than filling in defaults. Saved resources remain visible for a recorded job that is no longer in the queue or whose submission is unresolved. Explicit `status JOB_ID` continues to query queue status only, without attaching another job's saved resources.

`NO_MANAGED_JOB` means there is no saved allocation; it does not mean the user's entire queue is empty. `NOT_IN_QUEUE` means the saved job is absent, without inferring whether it completed, expired, or was cancelled. `SUBMISSION_UNKNOWN` means a previous submission is unresolved. All three include an explanatory note. Failed queries produce errors rather than an ended status. Managed status preserves the saved job record and SSH settings, and never submits or cancels jobs. It shares the connect/stop state lock, so an operation already in progress can temporarily block it.

## Status and errors

- `PENDING`: queued; the node may be empty.
- `RUNNING`: running; shows the allocated node.
- `NOT_IN_QUEUE`: the ID is absent from the current user's queue. No end reason is inferred; log in and use `sacct -j YOUR_JOB_ID` to investigate.
- SSH, authentication, timeout, Slurm command, or output format errors: reported as query failures, never as evidence that a job has ended.

Other Slurm states are displayed as returned. Exit code `0` means the query succeeded (including absent jobs), `1` means the query failed, and `2` means invalid arguments. With `--json`, successful results go to stdout and query error objects go to stderr. SSH authentication prompts and diagnostics also use stderr, so it may contain additional text. The total timeout defaults to 120 seconds, including manual authentication.

The `status` command only queries jobs. The `connect` command submits or reuses an allocation using `sbatch + sleep infinity`, Okta, and default resources of 1 GPU, 4 CPUs, `24G` CPU memory, and 3 hours. The stop command releases only its saved managed allocation. On a ready allocation, connect updates the dedicated gl-compute HostName; status and stop leave SSH settings unchanged.

## Validation

```bash
npm test
```

Automated checks use simulated remote output to cover pending and running jobs, empty queues, login banners, query failures, timeouts, malformed output, and argument validation. Real SSH/Okta and Slurm behavior must also be verified in the actual environment.

On 2026-11-17, real queries through the existing SSH connection returned `RUNNING`, node `gl1504`, and time limit `3:00:00` for job `66280825`, and `NOT_IN_QUEUE` for the old example job `66262642`. These checks reused existing authentication. Fresh Okta authentication, real queueing, and disconnect recovery have not yet been verified.

Query fields and options follow the [official Slurm squeue documentation](https://slurm.schedmd.com/squeue.html).

## Development baseline

- [Actual configuration and open questions](docs/current-workflow.md)
- [Manual workflow guide](GreatLakes_VSCode_WSL_Guide.md)
- [Extension plan](GreatLakes_VSCode_Plugin_Plan.md)

Still to confirm for automatic Remote SSH opening: the Windows SSH wrapper contents and the project subdirectory. The default runtime is confirmed as 3 hours.

## Preparing an allocation with connect

From a local WSL terminal in the repository root:

```bash
node bin/gl-dev.js connect
# Equivalent npm command:
npm run gl-dev -- connect
```

The command reads your saved user configuration, then an optional local `gl-dev.config.json`. The repository ships only `gl-dev.config.example.json`, with an empty required account; it is never loaded automatically. Run `node bin/gl-dev.js configure` to save your own defaults. Alternatively copy the example to a local `gl-dev.config.json` and fill in your account; this local file is ignored by Git. Use `--config PATH` to select another JSON file. This implementation generates its own sbatch request using `--wrap='sleep infinity'`; it does not modify or execute an existing allocation script.

Override resources for a single invocation without editing the config file:

```bash
node bin/gl-dev.js connect --gpus 2 --cpus 8 --memory 48G --time 06:00:00
# Account/partition can also be overridden with values permitted by your cluster:
node bin/gl-dev.js connect --account YOUR_ACCOUNT --partition YOUR_PARTITION --time 02:00:00

# Preview the effective resources; no SSH, allocation, state changes or SSH updates:
node bin/gl-dev.js connect --dry-run
node bin/gl-dev.js connect --gpus 2 --memory 48G --dry-run --json
```

Precedence is **built-in defaults < configuration file < explicitly supplied resource flags**. Omitting resource flags preserves the existing behavior. An explicit `--config` file must exist and contain a JSON object. Without that option, the CLI selects the user file, then the repository file, then built-in defaults; a valid account must come from the selected file or `--account`. Only the merged configuration is validated. Overrides never rewrite the file and are not automatically remembered for later connections.

Normal `connect` displays the requested resource summary on stderr before proceeding. This also keeps stdout machine-readable with `--json`. Use `--dry-run` to preview only and exit; it does not contact SSH/Slurm, inspect existing allocations or modify job state. The former `--print-config` option has been replaced by `--dry-run`.

| Resource flag | Format |
| --- | --- |
| `--account`, `--partition` | Nonempty names starting with a letter or digit, followed by letters, digits, `_`, `.` or `-` |
| `--gpus`, `--cpus` | Positive integers; the allocation remains single-node |
| `--memory` | Positive integer followed by uppercase `M` or `G`, e.g. `48G`; this is CPU memory |
| `--time` | Positive `HH:MM:SS` (two or three hour digits), e.g. `06:00:00`; allocation runtime, not SSH timeout |

These flags and `--dry-run` are supported only by `connect`. Local format validation does not establish cluster quotas, permissions or resource availability; Slurm still validates those when submitting. Preview reports the requested configuration, not whether a live allocation can be reused. If an existing managed job has different resources, Connect refuses without cancelling it or submitting a replacement. Repeat the same overrides when reconnecting to a custom allocation, or explicitly release it before requesting a different configuration. Reconnecting does not restart or extend its runtime.

The extension's **Connect and Open Project** starts with an editable resource summary loaded from the CLI defaults. After dry-run validation it checks the managed job. Matching resources are reused after confirmation; differing resources show a comparison with options to connect to the existing job or return to editing. Choosing the existing job keeps its original resources and runtime. The final CLI invocation passes explicit resources and the confirmed JobID, which is checked under the state lock before reuse. No job is cancelled automatically.

For terminal users who want to prefer saved managed resources without an editor, this behavior remains available:

```bash
node bin/gl-dev.js connect --reuse-managed --prepare-ssh
```

Selection happens under the state lock. If no valid job exists, defaults apply; query failures and unresolved submissions retain the existing recovery safeguards. This option cannot be combined with explicit resource overrides or `--dry-run`. Ordinary CLI Connect without this option keeps strict resource matching.

`connect` tracks one allocation per SSH host/config scope in `~/.local/state/easy-greatlakes`. It reuses its own pending or running job. Existing manually submitted jobs are not adopted; running connect for the first time may therefore create an additional allocation. Use the same host, SSH config, and state directory on subsequent runs to recover the same job.

Before creating a new submission record, Connect checks the login connection with a harmless remote `true` command so VPN/login/Okta failures or interruptions during that check do not leave an uncertain submission behind. After connectivity is restored, rerun Connect normally. A failure during the actual `sbatch` call still retains uncertain state because the cluster may already have accepted the job.

New requests also keep a remote receipt under the login user's `~/.local/state/easy-greatlakes/requests/REQUEST_NAME/`. The remote shell requires Bash and `flock`; failure to acquire the request lock prevents submission. Each receipt stores the resource fingerprint and a `submitting` or `accepted JOB_ID` status. Acceptance is written by atomic rename before the JobID is returned over SSH. Requests are tagged locally so old unrecorded submissions are not mistaken for new requests that have never reached the remote shell.

After interruption, rerun **the same Connect command with the same resource parameters**. Connect checks the queue first. If the new request is absent from the queue, it replays the recorded submission under the same remote lock: an accepted receipt returns the original JobID without invoking `sbatch`; no submission status yet means it can safely proceed for that same request. An active remote lock means the original operation is still running, so retry later. The request name is preserved rather than generating a new allocation on each network retry. If a recovered accepted job is absent from the queue, its ID is saved and reported for inspection without submitting a replacement in that invocation.

A receipt left at `submitting` is still ambiguous: a process may have died between writing intent and executing `sbatch`, or after Slurm acceptance but before recording the ID. If the queue also cannot resolve it, Connect retains the record and stops. This prevents duplicate submission but is not an exactly-once guarantee across cluster/storage failures. Do not remove remote receipts or their lock files during recovery. Receipts are retained after release. Older unresolved requests have no trustworthy remote receipt and still require explicit confirmation as described below; the new protocol cannot reconstruct missing evidence from earlier versions.

Explicit controller rejections are handled separately. When `sbatch` fails without returning a JobID and reports a recognized policy/account/partition/time/resource rejection, the remote receipt stores `rejected` plus the original error. Connect reports `SUBMISSION_REJECTED`, and managed status displays the rejection reason and saved request configuration. A subsequent ordinary Connect may use different resource parameters: it checks the queue, archives the rejected local record and creates a new request. It never retries a rejected request automatically within the same invocation. If the rejection response was lost over SSH, Connect inspects the remote receipt before comparing resource parameters, so a confirmed rejection does not trap the user in an unresolved-config mismatch. Transport timeouts, malformed responses and unrecognized errors remain unresolved rather than being treated as confirmed rejections.

For an older unresolved request that you have independently confirmed was **never submitted**, use its exact saved request name:

```bash
node bin/gl-dev.js connect --gpus 2 --retry-unsubmitted gldev-0123456789abcdef01234567
```

Replace the example with the actual `gldev-` name shown in the error, including its 24 hexadecimal characters. This option is your explicit confirmation that the old submission never happened, not an automatic inference from an empty queue. Connect first queries the queue: a matching job is reused, a query failure stops recovery, and a mismatched local request is rejected. If no match exists, it saves a `.bak` copy of the original state alongside the state file and prepares a new request. Queue absence alone is insufficient confirmation, since jobs can disappear from the queue or finish before recovery. This option does not cancel jobs or terminate SSH connections. `--dry-run` continues to preview resources only, including when this option is supplied.

The command polls every 30 seconds, for up to 30 minutes by default. When RUNNING with a single assigned node, it prints the JobID and node. If the waiting limit is reached, it returns the pending job with `ready: false`; run connect again to continue. `--timeout` limits each SSH operation, including authentication; `--wait-timeout` limits the polling period, checked between SSH operations.

```bash
# Submit/reuse and report current state without polling:
node bin/gl-dev.js connect --no-wait

# Machine-readable final output, progress and SSH messages on stderr:
node bin/gl-dev.js connect --json

# Poll every 60 seconds for up to one hour:
node bin/gl-dev.js connect --poll-interval 60 --wait-timeout 3600
```

Ctrl+C stops local waiting and retains the Slurm job. Restarting connect recovers the saved JobID. State is written atomically, and a shared local lock prevents connect and stop from acting concurrently using the same scope and state directory. After a crash, the next command automatically reclaims a lock only when its recorded PID is confirmed to have exited. Live or unreadable owners remain protected.

If submission times out or the response is lost, the saved unique job name is used to reconcile against squeue on the next invocation. If no job is found and the original submission result remains unknown, connect refuses to submit again. Inspect `squeue` and `sacct` for the reported name before removing the corresponding state JSON to permit a new request. Never clear uncertain state without checking for an existing allocation. A corrupt state file also stops the command rather than triggering a fresh request.

Changing the preset while a managed job is still present is rejected. Release that job before requesting different resources. Logs are written in the remote home directory as `slurm-JOBID.out`.

After allocation, connect updates `gl-compute`. Open Remote SSH using the [manual guide](GreatLakes_VSCode_WSL_Guide.md). Automatic VS Code opening is not implemented yet. Release the managed allocation from local WSL when finished:

```bash
node bin/gl-dev.js stop
```

Manual `scancel YOUR_JOB_ID` on the login node remains available for jobs outside this tool. Closing the CLI or VS Code does not release the allocation.

Connect tests simulate submission, reuse, recovery, timeouts, locking, and cancellation of local waiting. The generated remote shell command is tested with a fake sbatch executable. Real allocation submission and a fresh Okta login still require an end-to-end check on Great Lakes.

Submission options follow the [Slurm sbatch documentation](https://slurm.schedmd.com/sbatch.html).

## Releasing an allocation with stop

Run in local WSL, with the same `--host`, `--ssh-config`, and `--state-dir` scope used by connect:

```bash
node bin/gl-dev.js stop
# Optional: require the saved job to match the ID of your test allocation:
node bin/gl-dev.js stop --job-id YOUR_MANAGED_JOB_ID
# Equivalent npm command:
npm run gl-dev -- stop
```

Stop reads the persisted job record and queries the current remote user's queue. It checks both the exact JobID and unique `gldev-...` job name, prints the target, then invokes scancel restricted by ID, name, and remote owner. It does not adopt or cancel manually submitted jobs. `--job-id` is only a guard against selecting an unexpected saved job; it does not authorize cancelling an arbitrary job. Stop does not require the resource configuration file.

By default, stop checks every 15 seconds for up to 120 seconds after requesting cancellation. Only a successful query showing the job absent clears saved state. An already absent older job is also cleared without sending scancel; no historical end reason is inferred. A recent invisible job or an unresolved submission remains recorded for investigation. If an uncertain submission is found by its unique name, stop can recover its ID and cancel it.

```bash
node bin/gl-dev.js stop --json
node bin/gl-dev.js stop --no-wait
node bin/gl-dev.js stop --poll-interval 30 --wait-timeout 300
# Also exit the compute and login SSH masters after confirmed release:
node bin/gl-dev.js stop --exit-ssh
```

A successful command can return `released: false` if the job remains in the queue after `--no-wait` or the wait limit. `cancellationRequested: true` means the request was sent, not that resources have been released. Rerun stop to check again. Query errors, cancellation failures, lost responses, and Ctrl+C preserve saved state. Connect refuses to reuse a job marked as stopping while it remains in the queue.

The extension's **Release Resources** command enables `--exit-ssh`. After confirming the managed job has left the queue, stop runs `ssh -O exit gl-compute`, then `ssh -O exit` for the login host (normally `gl-login`), using the same SSH configuration. All sessions sharing those masters disconnect. The state lock remains held until cleanup finishes, preventing a concurrent Connect in the same state scope from establishing a replacement connection during cleanup. Missing or refused control sockets are skipped; no socket files are deleted. Each exit request has a five-second timeout. Cleanup failures are reported separately in `sshCleanup` and the extension notification while `released` remains true. Unconfirmed releases, unresolved submissions and missing managed state do not close connections. Ordinary CLI stop leaves connections open unless `--exit-ssh` is supplied.

Connect and stop share a lock. If connect is currently polling, press Ctrl+C in that terminal first; then run stop. Closing VS Code or the CLI does not automatically release resources. A crash may leave a PID marker; the next command safely recovers it after confirming the owner has exited.

Stop was validated with simulated queues and a fake scancel executable. No real cluster jobs were cancelled during development. Verify the real flow using a disposable tool-managed allocation when convenient.

Cancellation options and filtering follow the [Slurm scancel documentation](https://slurm.schedmd.com/scancel.html).

## Automatic gl-compute configuration updates

When connect returns a RUNNING allocation with a node, it updates `HostName` in the existing dedicated `Host gl-compute` block in local WSL. The default file is `~/.ssh/config`. With `--ssh-config PATH`, that file is used both for remote commands and for the update. Keep the same option across connect/stop calls because it is part of the managed job's state scope.

```bash
node bin/gl-dev.js connect
# Keep the allocation-only behavior when needed:
node bin/gl-dev.js connect --skip-ssh-update
```

Pending allocations do not change SSH settings. Existing usernames, keys, ProxyJump, shared connection reuse settings, comments, and other host blocks are preserved. Missing HostName is inserted into the dedicated block. A missing/duplicate dedicated block, duplicate HostName, or conflicting earlier rules produces an error instead of guessing. Configurations where the dedicated block exists only in an Include need manual setup in the main file before using this version.

A candidate is checked using local `ssh -G -T -F CANDIDATE gl-compute` before replacement. The effective hostname must match the allocated node. A backup is written as `config.gl-dev-backup-UUID` beside the actual configuration file, then the candidate replaces the file atomically. File permissions are preserved. Symbolic links are resolved and the real target is updated, leaving the symlink intact. Repeating an unchanged update creates no new backup.

The CLI prints the config and backup paths; JSON includes them under `sshConfigUpdate`. To roll back, copy the printed backup contents to the printed configuration target path, after checking that you want to restore that version. The updater uses a separate `.gl-dev.lock` file to prevent simultaneous tool writes. After a crash, confirm its recorded process has exited before removing the lock.

If validation or writing fails, the job remains allocated and the error reports its JobID and node. Fix the configuration and rerun connect to reuse the allocation, or run stop to release it. Updating the file does not close existing SSH or VS Code sessions. Reopen the Remote SSH connection when switching nodes. Automatic authentication, connection termination, and VS Code launching are not part of this step.

The tests exercise actual local SSH configuration evaluation against temporary files; they do not modify the real `~/.ssh/config` or contact compute nodes. Syntax and precedence follow the [OpenSSH configuration manual](https://man.openbsd.org/ssh_config).

## Local lock recovery

The WSL CLI uses `flock` from util-linux (normally included in Ubuntu) to hold a kernel-backed guard for the full connect/stop operation. That guard is released by the OS even after SIGKILL. A persistent `.lock.guard` file is normal: its presence alone does not mean a process is running, and it must not be removed during normal operation.

Legacy `.json.lock` PID markers are recovered under the guard only when `process.kill(pid, 0)` reports that the owner no longer exists. Live PIDs, permission-denied checks, and malformed or incomplete PID records remain protected. Saved job JSON is never removed by lock recovery. Existing Slurm allocations are always reconciled by connect/stop afterward.

This CLI fix is read directly from the configured WSL repository. Users of the 0.2.2 extension do not need a new VSIX or window reload for this change. Regression tests cover live owners, dead legacy owners, abrupt process death, concurrent recovery, and action failure cleanup.

## Compute authentication before Remote SSH

The extension now invokes `connect --json --prepare-ssh`. Once the allocation and gl-compute configuration are ready, the CLI inspects connection reuse settings, runs `ssh -o StrictHostKeyChecking=ask -MNf gl-compute` in the interactive WSL terminal, checks the master with `ssh -O check gl-compute`, and verifies the remote hostname. Only then is the Remote SSH window requested. This avoids relying on the Remote SSH install terminal to handle WSL interactive prompts.

The CLI can also be invoked directly with `node bin/gl-dev.js connect --prepare-ssh`. Normal CLI connect without the flag retains its existing behavior. For an already configured valid allocation, manually running `ssh -MNf gl-compute` in local WSL can prepare authentication without invoking resource allocation at all. Verify new host key fingerprints against a trusted cluster record; host verification is not disabled.

This requires the existing ControlMaster/ControlPath/ControlPersist configuration. It does not terminate master connections or cancel jobs. Authentication/master/hostname failures preserve the allocated job and prevent automatic window opening. Tests use simulated SSH processes; real Windows/WSL authentication remains to be validated locally.

## Opening VS Code from the CLI

Run from the local WSL terminal with the VS Code `code` command available:

```bash
# Allocate/reuse, verify compute SSH and request a new remote project window:
node bin/gl-dev.js connect --gpus 1 --time 01:00:00 --open --project-path /home/YOUR_USER/YOUR_PROJECT

# Only open the configured gl-compute target; no allocation or SSH changes:
node bin/gl-dev.js open --project-path /home/YOUR_USER/YOUR_PROJECT
```

`--open` automatically enables compute SSH preparation; `--prepare-ssh` alone continues to prepare SSH without opening the editor. A pending allocation does not open a window. Missing/invalid project paths fail before submission. A VS Code launch failure preserves the job and reports `VSCODE_OPEN_FAILED`; retry `open`, not a new allocation. A successful launch only confirms a window request, not that Remote SSH has finished connecting or that the remote folder exists.

For a persistent shared project directory, add a `projectPath` property to the existing `gl-dev.config.json`, leaving its resource fields intact:

```json
"projectPath": "/home/YOUR_USER/YOUR_PROJECT"
```

Replace the example with an existing absolute remote Linux directory. Both CLI commands can then omit `--project-path`. An explicit CLI path overrides JSON for that invocation without writing it. The 0.3.2 extension also reads this JSON field first; when absent/empty it keeps the existing `greatLakes.projectPath` setting and prompt fallback. CLI does not read VS Code's personal settings. Resource previews remain six resource fields only; `open --dry-run --json` inspects the project path without launching VS Code. The extension uses that local preview to obtain the shared path without contacting SSH or Slurm.

The launcher uses a new window and a remote folder URI as documented by [VS Code Remote SSH](https://code.visualstudio.com/docs/remote/troubleshooting#_connect-to-a-remote-host-from-the-terminal). Paths are URI encoded and passed as process arguments without a shell, preserving spaces and URI-sensitive characters. The CLI's `--ssh-config` configures its SSH preparation; Remote SSH still uses its own configured SSH executable and config, which must target the same `gl-compute` host.

## Unified configuration foundation

Resource defaults and the shared project path now use the same loader in `src/config.js`. It selects exactly one file:

1. An explicit `--config PATH` (relative to the invoking directory, or absolute).
2. `~/.config/easy-greatlakes/config.json` in the WSL user's home.
3. `gl-dev.config.json` in the invoking directory (the configured repository for extension calls).
4. Built-in resource defaults if neither implicit file exists. Account has no built-in default and is required to connect.

An existing user file is not merged with repository values. Missing resource fields use built-in defaults; a missing project path does not inherit the repository path. A malformed or unreadable higher-priority file reports its path and stops; it never silently switches account. Explicit missing paths also fail. Session resource flags and `--project-path` keep their overriding behavior. State/status continue using saved job records rather than the current defaults.

Inspect the effective defaults and their source without SSH, job changes or config writes:

```bash
node bin/gl-dev.js config
node bin/gl-dev.js config --json
node bin/gl-dev.js config --config ./gl-dev.config.json --json
```

JSON contains `source.kind`, `source.path` and `config`. Existing `connect --dry-run --json` still emits only the six resource fields, and `open --dry-run --json` emits the project path. Both extension previews call these CLI paths, so they resolve the same user config. Existing installations without a user config continue using their repository file. No user config is created by this update.

The exported `saveConfiguration` API is shared by the CLI configure wizard and the extension Configure UI. It validates the six resource fields and optional project path, rejects unsupported fields, defaults to the user config destination, and never edits the repository implicitly. It serializes writers with a kernel lock, checks the original editing text or revision, writes a private temporary file and atomically replaces the target. Existing contents are backed up with private permissions. Invalid values, stale edits and write/rename failures preserve the previous target. Configurations do not store passwords, Okta codes or keys. WSL startup settings remain VS Code settings.

## CLI configuration wizard

Run from a local WSL terminal:

```bash
# Edit defaults interactively; normally saves to ~/.config/easy-greatlakes/config.json:
node bin/gl-dev.js configure

# Read-only: display the effective config, source and default save destination:
node bin/gl-dev.js configure --show
node bin/gl-dev.js configure --show --json

# Create or edit a specific file instead of the normal user destination:
node bin/gl-dev.js configure --config /absolute/path/to/custom.json
```

On first use, running `node bin/gl-dev.js connect` in an interactive terminal automatically opens this wizard if neither the WSL user's config nor the current directory's `gl-dev.config.json` exists. Set the defaults, choose `s` and confirm saving; the wizard saves the user file, then connect re-reads it and continues the original invocation. Subsequent connects skip setup. Existing repository configurations continue to work without prompting. Command-line resource overrides remain temporary and are applied after the saved defaults; they are not silently stored as defaults. Cancelling or interrupting setup stops the connection before SSH or job operations. A save failure also prevents connection.

Read-only commands and `connect --dry-run` do not trigger setup or write configuration. Non-interactive or `--json` connect with neither config file fails with a `CONFIGURATION_REQUIRED` message directing the user to run `configure` in a terminal first; the extension continues to use its own Configure UI. An explicitly selected missing config file or an existing malformed/unreadable config reports an error rather than silently starting setup or replacing the file. First-use setup saves resource/project defaults only; existing SSH configuration and authentication remain required for the following connection.

The wizard starts with the effective user/repository configuration, or built-in defaults for first use without any file. Choose fields 1–7 to edit account, partition, GPUs, CPUs, CPU memory, allocation runtime and the optional remote project directory. Invalid input is rejected and prompted again. Enter keeps the existing value; `/clear` clears the optional project path; `/cancel` cancels at a field or confirmation prompt. Choose `s` to validate and preview the complete config, then explicitly answer `y` or `yes` to save. Any other confirmation returns to editing. Choose `q` to quit without saving. Ctrl+C or terminal closure cancels without saving and exits with code 130. Interactive mode requires a terminal; `--show` works without one.

Without `--config`, repository values are only initial values: saving creates/updates the WSL user's config, not the repository file. An explicit `--config` saves only to that exact destination; a missing explicit file may be created by the wizard. A malformed existing file reports an error rather than being silently discarded. The account must be set before saving; projectPath may remain unset, in which case CLI window opening needs `--project-path` and the extension retains its legacy path-setting fallback.

The source and destination are displayed before editing. No configuration directory or lock is created on cancellation or `--show`. Saves use the shared validated/atomic save interface, keep backups of replaced files and refuse a concurrent change to the destination made while editing. A failed save exits with an error and leaves the previous configuration intact. `--json` keeps final results on stdout and interactive prompts on stderr. A declined save or `q` returns a cancelled result with exit code 0; a save failure exits 1. Configuration performs no SSH checks, Slurm operations, editor launches or task-state changes. Automatic SSH/bootstrap file generation remains a later step.

## Extension configuration wizard

With the 0.4.1 extension installed locally in Windows VS Code, run **Great Lakes: Configure** from the command palette:

1. Review or edit the WSL distribution, WSL username and CLI checkout path. These identify the local environment; the remote Slurm account is edited separately.
2. Continue to default configuration. The extension reads the effective values from the CLI and lists GPU count, CPU cores, CPU memory, runtime, account, partition and optional remote project directory. It has no separate resource defaults. Choose a field to edit, or Reload saved defaults to discard edits and re-read the CLI.
3. Choose **Save default configuration**. The CLI validates the draft, then a confirmation shows the source, destination and complete values. **Back to Editing** retains edits. Dismissing the editor or confirmation saves nothing.
4. Choose **Save Defaults** to save `~/.config/easy-greatlakes/config.json` in the selected WSL user's home. Repository defaults are left intact. Any changed WSL startup settings are then saved to VS Code User settings. CLI and extension Connect/Open read the saved defaults on their next invocation; existing allocations are unchanged.

Verify from the same WSL user and checkout with `node bin/gl-dev.js configure --show --json`. The result should report a `user` source and the edited values. Reopen Configure to check repeat editing; edit a field and cancel to verify that the file stays unchanged. Configure performs no SSH authentication or Slurm operations and does not check whether a remote project directory exists. Existing Remote SSH settings/wrapper and the CLI checkout must already work. No setup prompt or cluster connection runs automatically on startup.

The extension uses `configure --snapshot --json` to read initial values and a destination revision, `configure --validate-file INPUT --json` for authoritative validation, and `configure --apply-file INPUT --json` to save. INPUT is a private temporary JSON file containing `{ "config": { ... }, "revision": "sha256-..." }`, staged through the existing WSL bridge without shell interpolation. The shared saver checks that the destination still matches the editing revision while holding its lock. A stale save requires reloading. Failed saves retain the old file. If monitoring is interrupted after a save starts, it may already have completed: inspect `configure --show` before retrying. Local tests cover the wizard, cancellation, environment edits, stale revisions and the real CLI bridge in isolated temporary homes; Windows VS Code UI integration requires manual verification.

In 0.4.1, **Connect and Open Project** checks the CLI configuration snapshot before asking for a folder or connection resources. If neither user nor repository config exists (`source.kind` is `defaults`), it automatically opens the same Configure resource editor in the WSL environment selected for that connection. Save creates the shared WSL user config, then Connect re-reads it and continues to the normal resource editor and job confirmation. Existing user/repository configurations skip setup. Malformed/unreadable files fail without being replaced. Closing setup or a failed save ends Connect without querying/submitting jobs. Cancelling later at connection resources keeps the defaults already saved. Stop Waiting prevents late setup replies from continuing or starting a new save; an already-started save may finish and is not rolled back. The standalone Configure command still allows editing the WSL environment. Open-only, Status and Release do not trigger setup, and activation makes no configuration/SSH calls.

## Independent local configuration and testing

Three identities are separate: the **WSL user** owns local files and runs the CLI; the **Great Lakes SSH user** comes from the `User` directives in WSL SSH configuration; the **Slurm account** selects the allocation/billing account. Never substitute one for another. Configure does not generate SSH entries or the Windows SSH wrapper in this release.

Existing user configuration (`~/.config/easy-greatlakes/config.json`) and normal job state (`~/.local/state/easy-greatlakes/`) retain their locations. The extension no longer supplies a personal WSL username, repository path or course account. Existing explicit VS Code machine settings take precedence over discovery. With empty settings, WSL's default distribution/user and home are queried locally; CLI installation is managed by the extension. Node.js >=20, SSH, flock and working SSH setup must already exist; no source checkout is required for the extension.

To simulate a new user in VS Code, create a separate test Profile, install extension version 0.5.0 there, and set this machine setting (the path is in WSL):

```json
{
  "greatLakes.dataDirectory": "/tmp/easy-greatlakes-test/new-user"
}
```

Run **Great Lakes: Connect and Open Project**. An empty directory must trigger Configure with an empty Slurm account. Close the wizard to verify that no job is requested; then repeat, enter your own valid account/project and save. Subsequent attempts load the test configuration. To repeat first-use testing, select another empty directory. Clear `greatLakes.dataDirectory` or return to your normal Profile to resume normal configuration/state; no real user files need to be removed. Install the new VSIX and reload the window because this change includes extension code and settings.

When set, this directory contains `config.json` and `state/`. The CLI ignores normal user and repository configuration, and the extension also ignores its legacy project-path fallback. Configuration reads, edits, resource previews, status, connect and release all use the same selected directory. Changing the directory invalidates the status bar snapshot. It does not isolate SSH configuration, SSH masters or the remote account; a real test Connect may create a separate allocation, which must be released from the same test environment. Windows/WSL discovery still needs verification on a real Windows machine.

For CLI-only tests, set the same root on each command without changing HOME:

```bash
EASY_GREATLAKES_DATA_DIR=/tmp/easy-greatlakes-test/cli node bin/gl-dev.js configure --snapshot --json
EASY_GREATLAKES_DATA_DIR=/tmp/easy-greatlakes-test/cli node bin/gl-dev.js configure
EASY_GREATLAKES_DATA_DIR=/tmp/easy-greatlakes-test/cli node bin/gl-dev.js connect --dry-run --json
EASY_GREATLAKES_DATA_DIR=/tmp/easy-greatlakes-test/cli node bin/gl-dev.js status --json
```

The snapshot, configuration editor and dry-run make no remote requests. A fresh status with no saved managed job returns locally. Explicit CLI `--config` and `--state-dir` still override the corresponding default paths, so omit them when checking isolation. The extension explicitly clears an inherited `EASY_GREATLAKES_DATA_DIR` when its data-directory setting is empty; select isolation through the setting for extension use.

## Bundled CLI runtime (0.5.0)

Install the 0.5.0 VSIX in Windows local VS Code and reload the window. Configure, status, connect and release all use the bundled CLI from a versioned directory under the selected WSL user's `~/.local/share/easy-greatlakes/cli/`. The extension no longer reads a source checkout or the legacy `greatLakes.wslRepositoryPath` setting. Existing user configuration, job state, project-path fallback and `greatLakes.dataDirectory` isolation keep their previous locations and behavior. A configuration kept only inside an old checkout is not automatically imported: save it as user defaults with Configure before connecting.

Before staging a command, an interactive WSL bash checks `node`, `ssh`, and `flock`, and requires Node.js >=20. Node installed through nvm is supported when available from that user's interactive bash startup. Missing dependencies, an old Node version, or failed WSL startup stop before the requested CLI action and display a diagnostic. This release checks dependencies; it does not install them or create SSH config/wrappers.

The VSIX contains the CLI entrypoint, all src modules, an ESM package.json and a SHA-256 manifest. Packaging generates this bundle from the same source tree, using the extension's version. Installation copies into a temporary sibling, verifies file hashes, then atomically activates the directory. Concurrent installers reuse a complete matching copy. An incomplete or modified version is rejected without executing it. Versions with different hashes use separate directories; previous versions are retained so another window can keep using its matching CLI. The Output → Great Lakes channel shows the selected runtime path.

Developer packaging from `vscode-extension/` uses the existing vsce package command; its `vscode:prepublish` hook runs `scripts/bundle-cli.cjs` automatically. For source-level tests run `node scripts/bundle-cli.cjs` before `npm test` (or use `npm test`, which now builds the bundle first). No network download is needed at runtime.

Manual acceptance: install the new VSIX, leave/remove the obsolete checkout setting, and run Configure then Show Job Status from a normal Windows window with no repository folder open. Confirm the output points to `.local/share/easy-greatlakes/cli/0.5.0-...`. Test an empty isolated data directory for first-use setup, then return to the normal profile to verify existing config and managed state. Finally connect and release a test allocation. Real Windows/WSL behavior remains a manual check; automated tests run the installed CLI from temporary directories without a checkout.

## First-install connection wizard (0.6.5)

Configure now covers the complete connection setup in addition to resource defaults. No setup writes run on extension startup. Existing users perform a one-time import/verification of their connection setup; saved resource defaults alone no longer count as a verified connection. The six commands remain unchanged.

1. Run **Great Lakes: Configure**. Choose the local WSL environment; the distribution field lists installed distributions and can use the default. The local WSL username owns the SSH files. Choose an optional separate data directory for resource configuration/job-state testing.
2. Fill your Slurm account, resources and remote project directory in the defaults editor. The account is an allocation/billing account, not an SSH username. The **Set up SSH and Remote SSH / Test Login** entry can also run connection setup directly.
3. When saving an uninitialized environment, choose **Import existing SSH configuration** or **Generate Great Lakes SSH configuration**. Import reads an absolute WSL config file, requires dedicated `gl-login`/`gl-compute` aliases and verifies the selected username, endpoint, ProxyJump and connection reuse. For Include/shared-only layouts, choose the file containing a dedicated compute entry or adjust the layout before importing. Symlink configuration targets are refused by the setup writer.
4. Enter the **Great Lakes SSH username**. The wizard uses your normal SSH/password/Okta login flow and does not ask for a private-key path.
5. Read the opened change preview. It shows before/after SSH config, helper script, Windows wrapper and Remote SSH settings. Generate preserves the original file byte-for-byte and appends the new Great Lakes block at the end. If both dedicated aliases already exist, it offers Import or Cancel. If only one exists, Generate appends the missing alias and shared defaults while preserving the existing entry and node. Leftover shared reuse blocks and marker comments do not force Import. New compute entries start at `unallocated.invalid` until Connect assigns a node. The preview page has fixed **Apply and Test Login** and **Cancel** buttons above a scrollable change view. The controls remain available while you review or switch tabs. No target files/settings change until Apply is chosen.
6. After confirmation, the wizard validates the candidate with offline `ssh -G`, backs up existing changed files and previous Profile settings, and saves the changes. It checks the Windows wrapper via `cmd.exe` and offline `ssh -G`, then opens **Great Lakes Login Test**. Complete host-key confirmation, password and Okta there. Host verification remains enabled. The command runs only `id -un` and requires the selected Great Lakes username; it does not query Slurm or allocate resources.
7. Once login succeeds, setup readiness is recorded and resource defaults are saved. Connect can then continue to resource selection/confirmation and allocation. Closing or declining a preview sends no login or allocation request. If authentication fails after applying changes, those changes remain saved with backups; setup is not marked ready. Rerun Configure after fixing VPN/authentication.

SSH config lives at the selected WSL user's `~/.ssh/config`. Its forwarding helper is `~/.ssh/easy-greatlakes-vscode-ssh.sh`. The Windows wrapper and settings backups live under the extension's local global-storage `connections/<environment-id>/` directory. `remote.SSH.path`, `remote.SSH.configFile`, `remote.SSH.useLocalServer` and `remote.SSH.showLoginTerminal` are set for the current Profile. A conflicting workspace/remote setting causes a diagnostic instead of silently claiming success. Explicitly changed Great Lakes environment settings are also previewed and backed up before update.

Backups are listed in **Output → Great Lakes**. Existing changed files receive sibling `.backup-<id>` copies. `settings.backup-<id>.json` records each Remote SSH key's old global value and whether it existed; `environment-settings.backup-<id>.json` records changed Great Lakes environment settings. To restore, close active setup/connection operations, copy the relevant file backup to its original path, and restore the recorded global setting values (remove keys that had no previous global value). Newly created files have no prior file backup. There is no automatic rollback/retry after a partial save; failures identify the backups and preserve submitted jobs. The setup writer refuses intervening file/setting changes and shares the SSH updater's lock for the main config.

Isolation note: `greatLakes.dataDirectory` still isolates resource defaults and managed job state only. SSH files and reusable connections belong to the WSL user and are shared across Profiles using that user. Setup explicitly previews those shared file changes even when testing with a separate data directory.

Validation covers generated/imported configurations, real local `ssh -G` evaluation, wrapper argv forwarding, cancellation, backups, stale writes, partial failures, authentication-only CLI/bridge behavior and first-use gating. Real Windows `.bat` execution, Remote SSH and Okta must be verified with the packaged extension; automated tests do not log in or modify your real SSH/Windows settings.

### SSH preview updates in 0.6.3

The optional private-key step has been removed. The change preview uses a non-modal notification, so you can scroll and inspect the document before clicking Apply. Generate now appends new aliases after the original config, keeping all existing bytes, comments and line endings. Existing Great Lakes aliases (including grouped entries or detected Include-based aliases) lead to Import/Cancel. Importing the current config keeps its current node. Earlier wildcard/global SSH settings can take precedence over appended values; offline validation rejects incompatible effective settings instead of rewriting earlier content.

### Partial SSH configuration recovery in 0.6.4

Generate now distinguishes dedicated aliases from shared defaults. A remaining gl-login or gl-compute entry no longer forces Import, which would reject a missing compute entry. Generation appends only the missing dedicated alias plus shared reuse defaults. Existing identity, node, key settings, comments and bytes remain intact; incompatible earlier settings are still caught by offline validation. Leftover `Host gl-login gl-compute` control settings or managed-marker comments alone are not treated as a complete setup. Complete existing configurations continue to use Import. Regression tests evaluate partial and leftover configurations with real local `ssh -G` without logging in.

### Persistent setup review in 0.6.5

The temporary notification has been replaced with a dedicated preview tab. Apply/Cancel controls stay at the top while the full changes scroll below. Switching tabs or moving focus preserves the pending review; no timeout dismisses it. Only explicit Apply starts the save/login sequence. Cancel, closing the tab, or Stop Waiting cancels the review. Preview content is rendered as escaped, read-only text in a webview with a restrictive content security policy.
