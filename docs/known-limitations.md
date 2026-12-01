# Known limitations and issue reporting

## Current scope

- The extension targets Windows VS Code with WSL and Remote - SSH. Native Windows CLI execution, macOS and other extension host environments are outside the initial release scope. CLI installation instructions and manual checks target WSL.
- Node.js 20+, OpenSSH and `flock` must be installed in WSL. The extension checks these dependencies but does not install them.
- Authentication remains interactive. Password / Okta requirements follow the cluster's policy; the tool does not bypass them or store credentials.
- Allocations are single-node development jobs. Manually submitted jobs are not adopted; array and heterogeneous job status queries are not supported.
- Slurm controls queue priority and resource availability. Pending jobs can wait indefinitely; reconnecting does not extend an allocation's runtime.
- SSH generation and updates use dedicated `Host gl-login` and `Host gl-compute` entries. Complex Include, wildcard or duplicate-host arrangements may require manual adjustment.
- A separate data directory isolates configuration and local job records, while SSH files, connections and the remote account remain shared. Profiles are not independent SSH environments.
- Closing VS Code or stopping local waiting retains the job. Explicitly release resources when finished. Releasing an allocation stops its processes; closing shared SSH masters can disconnect other sessions.
- Setup backs up changed files and settings but does not automatically roll back a partially applied setup. Check the reported backup paths before rerunning Configure.
- Automated tests simulate remote operations. Windows / WSL, SSH / Okta and Remote SSH integration still require manual checks on the user's environment.

## Report a problem or request a feature

Open a [GitHub issue](https://github.com/Jayceon-3/easy-greatlakes/issues/new/choose). For a bug, include:

1. Extension version and, when using the standalone CLI, `gl-dev --version`.
2. Windows, VS Code, WSL distribution and WSL `node --version` details.
3. The command or wizard step, reproduction steps, and expected versus actual behavior.
4. Relevant excerpts from **Output → Great Lakes**, the connection terminal, or **Output → Remote - SSH**. For CLI failures, include the command and error output.
5. Whether the job is pending/running and whether the problem followed sleep, a VPN interruption or a configuration change.

Remove passwords, Okta codes, private key contents and other private information before posting. Small relevant excerpts are preferable to a complete SSH configuration or terminal history.

For a feature request, describe the workflow you want to complete and what is currently missing.
