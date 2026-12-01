# Great Lakes 0.6.5 — first-install wizard

Install `easy-greatlakes-0.6.5.vsix` locally in Windows VS Code and reload the window. Configure now selects the WSL environment, edits resource/project defaults, generates or imports SSH config, creates the Windows WSL SSH wrapper, configures Remote SSH and tests login. No source checkout is required.

Existing users should choose **Import existing SSH configuration** once, using their WSL `~/.ssh/config`, and confirm their Great Lakes SSH username. New users can choose **Generate Great Lakes SSH configuration**, enter their remote username. There is no private-key prompt. The local WSL username, remote SSH username and Slurm account are separate inputs. Generation preserves the existing config and appends new entries at the end. If both dedicated Great Lakes aliases already exist, it offers Import or Cancel. If one is missing, Generate appends the missing entry and shared defaults; compute starts at `unallocated.invalid` until Connect assigns it.

Review the scrollable before/after preview. The **Apply and Test Login** and **Cancel** buttons remain at the top of the preview tab until you choose. Switching tabs preserves the review; closing the preview cancels it. Existing changed files and Profile settings are backed up; the output channel lists their paths. The wizard validates offline SSH settings and the Windows wrapper, then opens an interactive **Great Lakes Login Test** terminal for fingerprint/password/Okta. It only checks the authenticated username and requests no Slurm job. Connection setup is recorded as ready after successful authentication. Existing resource defaults alone do not bypass first-use verification.

Cancelling or closing the preview saves no target SSH/settings changes. A failure after applying changes leaves those changes with backups and reports possible partial completion; it does not automatically roll back or retry authentication. Rerun Configure to inspect/reapply and test. Setup checks for stale files/settings and conflicting workspace overrides. Private key files/passwords/Okta codes are never copied or stored.

The resource `dataDirectory` setting does not isolate SSH files; those remain shared by the WSL user. Generated wrappers are held in the extension's Windows global-storage connections directory, and Remote SSH is pointed at that wrapper and the WSL SSH config. Node.js >=20, SSH, flock, a running WSL environment, VPN when required and a valid Great Lakes account remain prerequisites. Dependency installation and automatic key creation are not included.

See the root README section “First-install connection wizard (0.6.5)” for the full workflow, backup/restore instructions and manual validation. Real Windows/Remote SSH/Okta integration requires manual verification. The following notes describe earlier versions.

# Great Lakes 0.5.0

The extension includes its matching CLI. Install `easy-greatlakes-0.5.0.vsix` locally in Windows VS Code and reload the window; no source clone or repository-path setting is needed. Keep the working Remote SSH wrapper/settings.

Empty WSL distribution/user settings discover the default local environment. Configure still distinguishes the local WSL user, the SSH login in WSL SSH config, and the Slurm account. Existing user defaults and managed jobs remain at their previous locations. `greatLakes.dataDirectory` continues to select isolated configuration/state. The obsolete `greatLakes.wslRepositoryPath` setting is ignored and can be removed.

Commands check Node.js >=20, SSH and flock in the selected user's interactive WSL bash, then copy and verify the bundled runtime under `~/.local/share/easy-greatlakes/cli/<version>-<SHA-256>/`. Missing dependencies stop with a diagnostic; they are not installed automatically. The Output → Great Lakes channel shows the managed CLI path. Interrupted or modified installations are never executed. Different versions coexist.

To test without a checkout, run Configure and Show Job Status from a Windows VS Code window with no repository open, then complete a test Connect and Release. If old defaults existed only in the repository JSON, save your own user defaults with Configure first. WSL discovery and real SSH/Okta still need Windows-side verification.

The following versioned notes document earlier releases; checkout-based installation instructions below apply only to versions up to 0.4.3.

## Earlier implementation notes

Version 0.4.3 provides six commands:

- **Great Lakes: Configure**: review the WSL environment and edit shared resource/project defaults through the CLI configuration saver.
- **Great Lakes: Show Job Status**: refresh the managed job status and view its node, timing and saved resource configuration.
- **Great Lakes: Open gl-compute Project**: open the existing host and saved directory without invoking the CLI or changing SSH settings.
- **Great Lakes: Release Resources** queries the managed job, confirms its JobID/node, then runs `stop --job-id` in WSL and reports release status.
- **Great Lakes: Stop Waiting for Connect**: clear the local pending operation without stopping the CLI terminal or cancelling any Slurm job.
- **Great Lakes: Connect and Open Project**: run the existing WSL CLI, prepare or reuse an allocation, update gl-compute, then open the project in a new Remote SSH window.

## Installation and settings

Install `easy-greatlakes-0.4.3.vsix` locally in Windows VS Code using **Extensions → … → Install from VSIX…**. Install/enable Remote - SSH locally as well. Commands can be invoked from a WSL workspace window: the extension itself runs on the local UI side.

Keep the working `remote.SSH.path` and `remote.SSH.configFile` settings and Windows → WSL wrapper. The extension does not generate or change those settings. Use the WSL file share for the distribution/user owning your checkout.

The Connect command reads these **local User settings** (empty values discover your WSL environment):

```jsonc
"greatLakes.wslDistribution": "",
"greatLakes.wslUser": "",
"greatLakes.wslRepositoryPath": "",
"greatLakes.projectPath": ""
```

Use your actual remote project directory; if projectPath is empty, either command asks for it and saves it. Dismissing this prompt does not submit a resource request. The WSL distribution/user must be the same ones owning your working SSH configuration and previous CLI state. The Windows WSL file share must be able to read this user's temporary files.

## Connect and open

1. Keep this repository at the configured WSL path with Node.js 20+ available in that user's interactive bash shell. This development version calls the checkout directly; it does not bundle a second copy of the CLI.
2. Run Configure to save your own Slurm account and defaults. The example file is not automatically loaded; there is no shipped account.
3. Run **Great Lakes: Connect and Open Project** from `Ctrl+Shift+P`.
4. A new **Great Lakes Connect** terminal starts `wsl.exe` with the configured distribution/user, then interactive bash runs `node bin/gl-dev.js connect --json --prepare-ssh` from the repository.
5. Complete any SSH password/Okta prompts in that terminal. Progress remains visible there. The CLI uses its normal host, default WSL SSH config, and existing state directory, so it can recover its own allocations.
6. Only a successful, ready CLI result with a confirmed SSH update opens the new gl-compute project window. Complete any Remote SSH authentication in that new window.

Before compute authentication, the CLI checks any existing `gl-compute` control socket. It removes that specific socket only when it belongs to the current WSL user and `ssh -O check` explicitly reports connection refused, then establishes the connection again. Live sockets are preserved. Timeouts, permission errors, non-socket files, symlinks, or a changed socket stop recovery without deletion. This CLI update takes effect on the next Connect without reinstalling the VSIX. It does not cancel jobs or terminate existing SSH masters.

If compute authentication exits with SSH status 255 (which includes transport failures such as Broken pipe as well as authentication failures), the CLI checks for a stale socket again and retries authentication once with the same allocation. Prompts remain interactive, and password/Okta may be requested again. Timeouts and process interruption are not retried. A second failure preserves the allocation and reports the error; recovery never runs `ssh -O exit` against an active master. This is a bounded retry, not a diagnosis or guaranteed fix for the underlying network failure.

Existing manually submitted jobs are not adopted. This command can allocate new resources and change gl-compute's target via the CLI. It never runs stop, scancel, connection cleanup, or window closing. Existing sessions are left open. Use the original Open command when you only want another window on the existing host.

If the CLI returns a pending job after its wait limit, no remote window opens. Run Connect again to resume. Failures do not automatically submit a replacement or release resources. To interrupt queue waiting, press Ctrl+C in the new Connect terminal; the CLI keeps the allocation. If a terminal is forcibly closed, inspect its saved job state before retrying. Crash-created PID locks are automatically recovered by the current CLI only after confirming the owner has exited. Saved job state is preserved.

The bridge uses a private, uniquely named `/tmp/gl-dev-extension-UUID` directory to transfer final JSON and exit status to the Windows local extension through the WSL file share. Authentication data is not stored there. Successful results are cleaned up. Failed or interrupted requests may leave small diagnostic files in WSL /tmp. It does not modify the CLI's persistent job state format.

This prototype uses the CLI's default SSH configuration and state scope. CLI jobs previously created with custom --host, --ssh-config or --state-dir flags are outside this bridge's scope and are not automatically adopted.

## Diagnostics and testing

Inspect **Output → Great Lakes** for orchestration messages, the **Great Lakes Connect** terminal for CLI/SSH errors, and **Output → Remote - SSH** in the new window for actual connection errors. A window-open request is not proof of a completed remote connection.

Run `npm test` from the repository root. Tests use mocked VS Code APIs, simulated bridge results, and a temporary local CLI fixture to verify the shell/result exchange. They do not start WSL, access Great Lakes, modify the real SSH configuration, or stop existing tasks. Actual Windows + WSL + Remote SSH integration still needs manual verification.

## Build

From this directory:

```bash
npx @vscode/vsce package --no-dependencies --allow-missing-repository --skip-license
```

This builds a local VSIX; it does not publish or install it. No runtime npm dependencies are needed by the extension.

References: [VS Code terminal APIs](https://code.visualstudio.com/api/references/vscode-api#TerminalOptions), [openFolder](https://code.visualstudio.com/api/references/commands), [Remote SSH URI](https://code.visualstudio.com/docs/remote/troubleshooting#_connect-to-a-remote-host-from-the-terminal).

## Recovery after an interrupted Connect

The “already running” message refers to a pending local extension command, not the Slurm queue. Version 0.2.1 writes a completion marker from shell EXIT/INT/TERM traps, releases the command guard without waiting for notifications to be dismissed, normalizes Windows result paths, and bounds file access and overall monitoring time.

If the local command still needs recovery, run **Great Lakes: Stop Waiting for Connect**, or click **Stop Waiting** on the already-running notification. This only stops local monitoring; it does not terminate a shell, run scancel, close windows, or delete CLI state. If the CLI is genuinely still running, use Ctrl+C in its Great Lakes Connect terminal first. Then retry Connect. Late results from cancelled monitoring cannot open an extra project window.

When updating from 0.2.0 with a stuck operation, install the new VSIX and reload the window when ready. Closing only the old Great Lakes Connect terminal may also unblock the old version. Do not remove CLI lock files just because the Slurm queue is empty; first verify the local CLI process has exited.

New regression tests cover shell SIGINT/EXIT status, interrupted results, blocked file access, monitoring cancellation, and retry while prior notifications remain visible. These tests do not contact the cluster.

## Launcher fix in 0.2.2

Failed user attempts produced empty exit/result files. The previous Windows-to-WSL launch placed a multiline script containing shell variables inside command-line arguments; that route depends on quoting across multiple parsers. Version 0.2.2 writes run.sh as literal UTF-8 through the WSL file share first, then starts `wsl.exe --distribution DISTRO --user USER --exec bash -i /tmp/gl-dev-extension-UUID/run.sh`. Command-line arguments contain only the file path, not shell code or variables.

If the launcher reaches the CLI and it fails, the terminal prints its error and waits for Enter before closing. Exit-status parsing tolerates trailing whitespace. Launcher/share failures include the request path and available terminal exit code. The Great Lakes output channel records the launcher path; failed request directories remain available for diagnosis. No cluster resources are requested during development tests. Real Windows execution remains a user-side verification step.

## CLI lock recovery update

The CLI in the configured repository now uses a kernel-backed flock guard to serialize connect/stop and safely recover dead-owner PID lock markers. This is a CLI source update, not a new extension version: retry the same Connect command with the existing 0.2.2 VSIX. No reinstall or window reload is required. A .lock.guard file may remain permanently and is not itself an active lock; do not delete it during normal use. Invalid/live/permission-denied PID owners continue to block instead of risking duplicate submission.

## Interactive compute authentication in 0.2.3

After allocation and SSH configuration updates, the CLI now completes compute-node host-key/password/Okta authentication in the Great Lakes Connect WSL terminal. It requires an enabled persistent SSH master, checks that the master is running, and verifies the actual compute hostname before opening Remote SSH. The plugin requires this authentication result before requesting a new window.

This targets the case where the Remote SSH installation terminal displays a yes/no host-key prompt but keyboard input is not forwarded correctly through the WSL wrapper. The exact Remote SSH input failure has not been independently reproduced; moving authentication to the actual WSL terminal avoids depending on that input path. Existing host verification stays enabled, and existing sessions are not closed.

For an immediate workaround with a valid existing allocation, run `ssh -MNf gl-compute` in a normal local WSL terminal, finish fingerprint verification and authentication there, and use Open gl-compute Project. This does not submit a new job. The new Connect command reuses its existing managed allocation if still valid.

## Release Resources in 0.2.4

Install the new VSIX locally in Windows VS Code and reload the initiating window when ready. Run **Great Lakes: Release Resources** from the command palette. A Great Lakes Status terminal runs `status --json` using the same WSL identity and repository as Connect. No project path is required. With a confirmed managed job, a modal shows its JobID, node, state, and the effect of cancellation. Dismissing the modal sends no cancellation. Query errors stop the operation.

After confirmation, a Great Lakes Release terminal runs `stop --json --job-id CONFIRMED_ID --exit-ssh`. The CLI rechecks job identity/name/owner under the existing connect/stop lock; a changed JobID is rejected. The result reports either confirmed release or cancellation still pending. Pending jobs can also be released. Authentication remains interactive, and a timeout/interruption after cancellation does not imply the job was retained: query its status before retrying. There is no automatic cancellation retry.

Connect and Release cannot run concurrently in the same extension instance. CLI locks protect state operations across windows, and the confirmed JobID protects against a changed allocation during the confirmation dialog. Release cancels processes in the target allocation. Starting with 0.4.2, confirmed release also requests exit of the `gl-compute` SSH master followed by `gl-login`; all sessions sharing those connections disconnect. VS Code windows are left open. **Stop Waiting for Connect** continues to affect only Connect monitoring.

The CLI now also accepts `node bin/gl-dev.js status --json` without a JobID to inspect the saved managed allocation. Explicit `status JOB_ID` remains supported. Tests cover confirmed/cancelled release, missing and pending jobs, query errors, mismatched results, frozen WSL settings, and strict bridge JSON validation. Real cancellation via this new UI remains a user-side integration check.

### SSH connection cleanup in 0.4.2

Install `easy-greatlakes-0.4.2.vsix` locally in Windows VS Code and reload the initiating window. Release confirmation includes the SSH disconnection effect. The CLI holds its state lock through both exit requests, each bounded to five seconds, so a new Connect in the same scope cannot race cleanup. Absent/refused control sockets are harmless and are not deleted. If an exit request fails, the notification still reports the job as released and directs you to **Output → Great Lakes** for cleanup details. Cancellation dismissal, failed queries, unconfirmed release, unresolved submission and missing managed state do not exit connections. CLI users can request the same behavior with `node bin/gl-dev.js stop --exit-ssh`. Tests simulate release and SSH control commands; they do not cancel real jobs or close real SSH connections.

## Prefer the current allocation in 0.2.5

In version 0.2.5, **Connect and Open Project** called `connect --json --prepare-ssh --reuse-managed`. Version 0.3.0 replaces that implicit preference with explicit resource selection and confirmation. The CLI checks the managed job under its existing state lock and uses its saved resources when the job is valid. This supports allocations created with custom CLI flags even when the repository defaults differ. Existing pending jobs are retained and waited on; running jobs have SSH prepared and verified before the project opens. A healthy shared SSH connection can be reused during preparation without fresh authentication.

If there is no valid allocation, the CLI uses the configured defaults for a new request, subject to its existing recently-invisible-job and unresolved-submission safeguards. A definite rejection also permits a new request with defaults. Unresolved requests recover using their saved configuration and the remote receipt protocol. Failed queries, invalid saved resources and jobs that are stopping never trigger a new allocation. This command does not cancel jobs, resize them or extend their runtime. The original Open command remains unchanged.

Install the 0.2.5 VSIX locally in Windows VS Code and reload the initiating window when ready. Tests simulate custom-allocation reuse, pending jobs, absent/ended allocations and query failures; actual Windows/WSL/Remote SSH validation remains a user-side check.

## Resource editor implementation

`resource-editor.cjs` provides `loadDefaultResources` and `editResourceConfig` for the planned single Connect entry point. Defaults come from this checkout's CLI via `connect --dry-run --json` in the configured WSL environment. The bridge supports a configuration action with resource JSON validation; successful reads do not reveal the terminal, and failed reads expose its diagnostics. No SSH authentication, Slurm submission or persistent configuration writes are involved.

The Quick Pick editor starts with Connect selected and lists GPU count, CPU cores, CPU memory, runtime, account and partition. Each field opens a prefilled input; cancelling an input preserves edits and returns to the list. Cancelling the list returns no selection. Restore defaults reloads the CLI configuration and discards edits. The WSL distribution, user and repository are fixed for the editing session. The result contains `config`, `defaults` and `modified`, with no resource allocation side effects. Input feedback validates syntax only; CLI validation remains authoritative for eventual connection.

In 0.3.0 the existing Connect command consumes the editor selection as described below. There is no separate custom-connect command. Editor behavior and the real CLI dry-run launcher are covered by local tests; the picker still requires verification in a real VS Code window.

## Single Connect resource flow in 0.3.0

1. Run **Connect and Open Project**. After resolving the project directory, a resource editor loads the CLI defaults. Leave them unchanged or edit any of the six fields. Restore defaults reloads the JSON configuration. Closing the summary cancels without submitting resources.
2. Choose Connect. The CLI validates all six selected values with `connect --dry-run --json`, then managed status is queried. Query/validation failures stop the operation. An unresolved submission also stops with its recovery message rather than requesting another allocation.
3. With no active job, a modal lists the requested resources and asks for confirmation. With a matching job, it confirms reuse. With different resources, it shows the differences and offers **Connect Existing Job** or **Back to Resources**. Returning preserves edits; closing the modal cancels. Reuse does not resize or extend the allocation. Releasing a job remains a separate explicit action.
4. After confirmation, the CLI receives all six resource flags plus `--prepare-ssh --json`. Existing-job reuse also passes `--expected-job-id ID`; the CLI checks this identity under its state lock. If that job ended or changed after confirmation, the command fails without submitting a replacement. The project opens only after ready allocation and SSH verification.

The WSL identity/repository are fixed across editing, validation, lookup and connection. Changes apply only to this invocation and never rewrite JSON defaults. New commands were not added. Install `easy-greatlakes-0.3.3.vsix` locally in Windows VS Code and reload the initiating window when ready. Local tests cover parameter transfer through the launcher, confirmation/cancellation, configuration conflicts, returning to editing, query failures and stale JobIDs. Real cluster authentication and the VS Code UI require manual verification.

## Show Job Status and status bar in 0.3.1

Run **Great Lakes: Show Job Status** or click the **GL** item on the left side of the status bar. The command calls `status --json` in the configured WSL environment, using the same managed state scope as Connect and Release. No remote project path is required. Password/Okta prompts, when needed, remain in the Great Lakes Status terminal. It does not submit/cancel jobs, edit SSH configuration or open a remote window.

The details dialog and status bar tooltip show JobID, queue state, node, elapsed time, time limit, remaining time, reason and saved requested resources, plus the query timestamp and WSL environment. Requested resources are the submission snapshot, not live resource utilization. Pending, no-managed-job, not-in-queue, rejected and unresolved submissions are displayed separately. If a query fails, status becomes **Unknown**, retaining the previous successful snapshot and timestamp as stale information; failure is never interpreted as job completion.

The bar initially says **Not checked**. There are no startup SSH calls, timers or automatic polling. Refresh manually; the displayed remaining time belongs to the last snapshot and is not a live countdown. Connect's status lookup and final result, and Release's lookup/final result, update the bar without additional queries. A Connect result alone has no timing details; refresh to obtain them. A release request is not displayed as released until the CLI confirms it. Each window has its own in-memory snapshot, so CLI changes or changes made in another window require refresh. Restarting the window resets the snapshot.

Status shares the extension's Connect/Release operation guard. Repeated queries do not run in parallel. Changing the WSL distribution, user or repository invalidates cached status; late results for the old environment and results after disposal cannot repopulate the bar. Local tests cover startup behavior, rendering, failures, coalescing, invalidation, lifecycle and command registration. Real VS Code rendering and cluster authentication remain a user-side integration check.

## Shared project path and CLI window opening in 0.3.2

Set `projectPath` in the repository's `gl-dev.config.json` to share the remote directory between CLI and extension. Both extension Open and Connect read it through the local-only `open --dry-run --json` bridge before opening. If absent/empty, the existing `greatLakes.projectPath` setting and first-use prompt remain available. A malformed JSON/path reports an error rather than silently opening another directory. Read failures do not mark the allocation status unknown, because this preview does not contact Slurm.

CLI equivalents are `connect --open [--project-path PATH]` and `open [--project-path PATH]`. The former includes compute SSH preparation; the latter only requests a new window for the current target. `--project-path` temporarily overrides JSON. If no shared JSON path is set, CLI callers must supply it explicitly. Install `easy-greatlakes-0.3.3.vsix` for shared-path behavior; the CLI additions use the repository sources directly. Local tests exercise launcher arguments and URI encoding without opening real windows or modifying live jobs. Real WSL-to-Windows VS Code launching remains to be verified manually.

## Unified configuration lookup in 0.3.3

Configuration and project-path previews now use the CLI's unified loader. With no explicit config file, the WSL user's `~/.config/easy-greatlakes/config.json` takes precedence over the checkout's `gl-dev.config.json`; only one file is selected, then built-in defaults fill missing resource fields. If no user file exists, repository behavior is unchanged. The resource editor and Open/Connect paths consequently share the same source as terminal commands. A missing shared project path still permits the existing `greatLakes.projectPath` setting/prompt fallback. Restore defaults reloads the effective source, not necessarily the repository JSON.

Use `node bin/gl-dev.js config --json` in the same WSL identity/repository to inspect `source` and effective values. Configuration reads do not create personal config files, modify SSH or change job-state scopes. Configuration save APIs back both the terminal CLI wizard and the extension Configure command described below. Tests run in isolated homes and repositories and verify precedence, legacy fallback, CLI/extension agreement, backups, permissions and failed-save preservation.

## Configure defaults from the terminal

The repository CLI provides `node bin/gl-dev.js configure` and read-only `configure --show [--json]`. Interactive editing saves to the WSL user config after explicit confirmation; it does not change repository defaults unless `--config` explicitly targets that file. After saving, the existing resource/project previews pick up the user defaults on the next invocation. Cancelling the wizard does not persist edits. The CLI command uses the checkout directly; the extension Configure UI requires the 0.4.0 VSIX.

## Configure in 0.4.0

Run **Great Lakes: Configure** from the command palette. First review/edit the WSL distribution, local WSL username and absolute CLI checkout path. Continue to load the CLI configuration and edit the six resource fields and optional remote project directory. Input boxes start with the values returned by the CLI; no second set of resource defaults is maintained in the extension. Reload saved defaults re-reads them. Input cancellation returns to the editor with previous edits preserved; closing the editor cancels all unsaved changes.

Choose **Save default configuration** to validate through the CLI. A modal shows the WSL environment, configuration source, user-config destination and complete values. **Back to Editing** retains edits; closing the modal saves nothing. **Save Defaults** invokes the same atomic saver as terminal `configure`. The destination is `~/.config/easy-greatlakes/config.json` in the selected WSL user's home, even when initial values came from the repository. The repository file is unchanged. Changed WSL startup settings are persisted to local VS Code User settings only after that save succeeds. If updating those settings fails, the error explicitly reports that defaults were already saved.

On the next Connect, the resource editor starts with these saved values. Edits made in Connect still apply only to that connection. Open/Connect also use the shared project path. Saving defaults does not resize, cancel or replace a current job. Configure sends no SSH/Slurm requests, creates no SSH wrapper/configuration, and performs only local path/value validation. It requires an existing CLI checkout with Node.js and working Windows WSL file-share access. No setup prompt runs at extension startup.

The bridge invokes CLI `configure --snapshot --json`, `--validate-file INPUT --json` and `--apply-file INPUT --json`. Private JSON payload files carry configuration and the original destination revision. The CLI checks this revision under its save lock, refusing to overwrite intervening edits; reload or rerun Configure after that error. Existing contents are backed up and replacement is atomic. Successful local operations leave the terminal hidden; failures expose its diagnostics. A timeout or lost result after Save may mean the save completed: inspect `node bin/gl-dev.js configure --show --json` in the selected WSL environment before retrying. Save is never automatically retried.

To verify, save a different GPU count/runtime/project path, check `configure --show --json` from WSL, and reopen Configure/Connect to confirm matching defaults. Then edit and cancel; the file should remain unchanged. Test concurrent edits by leaving Configure open while changing/saving the user file from CLI: the stale extension save must fail. The automated suite covers these persistence boundaries and executes the actual CLI launcher in isolated homes; actual Windows/WSL UI validation remains manual.

## Automatic first-use configuration in 0.4.1

**Connect and Open Project** first reads `configure --snapshot --json` in the selected WSL environment. This detects missing configuration without requiring a valid account or contacting SSH. When both user and repository config are absent, Connect opens the same Configure defaults editor before folder prompts, resource selection or job queries. The environment remains fixed for this connection; use standalone Configure to change the WSL distribution/user/checkout.

Choose **Save default configuration**, review the values and destination, then **Save Defaults**. The existing CLI saver writes the WSL user config. Connect re-reads the saved user file, resolves its project path (with the legacy setting/prompt fallback), and opens the usual connection resource editor. The ordinary validation, existing-job checks and explicit connection confirmation still apply. Saving defaults alone does not submit resources. Cancelling the resource editor after saving retains those defaults for next time.

Existing user or repository configurations skip automatic setup. A malformed/unreadable file reports an error and is never treated as a missing file. Closing the setup editor/confirmation or a failed save stops Connect before job queries. Stop Waiting during setup prevents late input from starting a save or proceeding to connection. If saving was already started, it may finish; inspect CLI configuration before retrying. Open-only, Status and Release do not launch Configure, and no setup/cluster checks run on activation.

Install `easy-greatlakes-0.4.1.vsix` locally and reload the initiating window. Local tests simulate first-use saving, cancellation, existing configurations, failures, fixed WSL settings, re-reading the saved user file and late confirmations after Stop Waiting. No real cluster jobs are submitted or cancelled during these tests; actual Windows UI verification remains manual.

## Portable defaults and isolated testing (0.4.3)

WSL distribution/user settings now default to empty, which discovers WSL's default distribution and local user. An empty repository setting uses `<discovered WSL home>/easy-greatlakes`; set an explicit path for any other existing checkout. Configure permits editing these fields before reading defaults. The Great Lakes SSH username stays in WSL SSH configuration and is not inferred from either the local WSL user or Slurm account.

`greatLakes.dataDirectory` is an optional absolute WSL directory. Leave it empty for normal use; in a test VS Code Profile set it to an unused path such as `/tmp/easy-greatlakes-test/new-user`. All operations then use its `config.json` and `state/`, ignoring normal user/repository configuration and the legacy project-path fallback. No config means first-use Configure; no saved job means status/release cannot select your daily managed job. Clear the setting to restore daily configuration. SSH and real remote allocations remain shared. The repository root README contains the complete test procedure under “Independent local configuration and testing”.

Install the 0.4.3 VSIX and reload the window to use discovery and the new setting. CLI configuration/state isolation also works directly through `EASY_GREATLAKES_DATA_DIR`.
