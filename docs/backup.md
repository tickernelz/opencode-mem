# Backup and restore

Configure backups only in the [global JSONC file](configuration.md#backup--sync-backup). No web server or GitHub API token is needed. Use the `memory` tool in OpenCode for manual operations. Automatic runs are off by default and run only while the plugin is active.

## Local backups without Git

```jsonc
{
  "backup": {
    "enabled": true,
    "provider": "local",
    "intervalMinutes": 15,
    "local": { "path": "~/.opencode-mem/backups", "retentionDays": 30 },
  },
}
```

`memory({ mode: "backup", local: true })` writes a versioned JSON snapshot to the configured local directory even with automatic backups off or Git selected. Identical snapshots are reused. Keep a separate copy on another disk. To move a snapshot, copy its original `snapshot-…json` file, including its checksum-bearing name, into the destination backup directory. Use only trusted files. Project-specific storage overrides must match global storage for manual operations.

## Private GitHub or another Git remote

1. Create a dedicated, private, empty repository without a README. Check visibility yourself: Git does not report it. Do not use the project repo, `storagePath` or an existing Markdown vault. The service stores a manifest and one JSON file per entry, never a live database. Do not edit the branch or rewrite its history.
2. Install Git outside the project on a trusted `PATH`. Add the **public** key to the repository as a deploy key with write access. For SSH remotes, set `backup.git.sshKeyPath` to the corresponding **private key file** on this device (absolute path or `~/`, not the `.pub` file). Never paste key contents into JSON. Leave the field empty or omit it to use the usual SSH identities and agent. With a path set, SSH uses `IdentitiesOnly=yes`; an unencrypted key works without an agent. For a passphrase-protected key, load it into an agent reachable via `SSH_AUTH_SOCK` before launching OpenCode. Independently verify the host key before adding it to `known_hosts`. SSH uses batch mode, strict host checking and no config aliases or agent forwarding. GitHub also supports `ssh://git@ssh.github.com:443/OWNER/REPOSITORY.git`. HTTPS cannot prompt or use global credential helpers. Never embed credentials in URLs. A dedicated absolute local bare repository also works.
3. Set `~/.config/opencode/opencode-mem.jsonc` and restart OpenCode:

```jsonc
{
  "backup": {
    "enabled": true,
    "provider": "git",
    "intervalMinutes": 15,
    "git": {
      "mode": "sync",
      "remote": "git@github.com:YOUR_ACCOUNT/private-backup.git",
      "sshKeyPath": "~/.ssh/opencode-mem",
      "branch": "main",
      "autoApprove": false,
      "syncOnStartup": true,
    },
  },
}
```

Use `backup` mode for **one writer** or `sync` for **multiple devices**. In sync mode use the same filters and repository on each device. Project IDs use a normalized Git origin when available, otherwise a stored ID or local scope hash. Verify projects without a shared origin manually. Automatic dreaming is disabled during two-way sync; manual Dream changes can propagate.

For manual approval, run `memory({ mode: "sync" })`. Check the destination with `backup-status`, inspect incoming and outgoing counts, deletion keys and conflicts. Only after confirmation, repeat the sync with `token` from the preview. If the state changes, preview again. Approval is specific to the source, destination, branch, mode and filters. Later scheduled runs can apply changes without prompting.

**Optional unattended setup:** Set `git.autoApprove: true` globally to initialize an empty remote, or to receive data into an empty device from an existing sync branch. This permits plaintext transfer without a prompt. Two populated stores and adoption of an existing one-way backup require manual review. Stop the old writer before replacing it. Restore the latest branch revision with matching filters, then preview and confirm sync to adopt the matching backup without rewriting history.

## Commands and recovery

| `memory` mode    | Behavior                                                                                                                    |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `backup-status`  | Destination, approval, last successful run and conflict keys/tokens.                                                        |
| `backup-history` | Local snapshots, safety copies and enabled Git history. `limit` defaults to 20, maximum 50.                                 |
| `backup`         | Run local backup, or the Git preview/approval flow if Git is enabled. `local: true` always saves locally.                   |
| `sync`           | Preview Git changes; repeat with the preview `token` to apply.                                                              |
| `restore`        | Preview a `revision` from history; repeat with identical options and `token` to apply.                                      |
| `backup-resolve` | Use a conflict `key` and `token` from status and a `choice`: `local`, `remote`, or `both` for two existing memory versions. |

Writes require OpenCode's `memory.backup` permission. A token binds a request to a preview, not to user consent. Confirm before applying. Tool output summarizes changes without returning stored memory bodies. History messages and identifiers may still reveal sensitive information.

```ts
memory({ mode: "backup-history" });
memory({ mode: "restore", revision: "REVISION_FROM_HISTORY" });
// After checking the preview and obtaining confirmation:
memory({ mode: "restore", revision: "REVISION_FROM_HISTORY", token: "PREVIEW_TOKEN" });
```

By default, restore adds missing records and overwrites matching kind/ID pairs. Use `keys: ["memory:ID"]` to select entries. `replace: true` cannot be combined with selection and **deletes included local entries absent from the filtered snapshot**, even an entire class. Before overwrites or deletions the service saves included local data to `~/.opencode-mem/backup-state/safety`. Writes are guarded per entry, not atomic across databases. If interrupted, inspect the current state and preview again. Restores do not rewrite Git history; later sync can publish the result.

Sync compares both sides with their common base. Unrelated edits can merge despite conflicts. Choosing a deleted side removes that entry. Choosing both copies the local version to a new ID. Sync after resolution. Scheduled deletion of the last entry of a project or category stops for manual review. After approval, changed included data is checkpointed locally even offline. On reconnect the current state is merged. Local checkpoints are not published as separate commits. Keep `~/.opencode-mem/backup-state/` private and device-local.

## Scope and privacy

**Backups, Git history, local checkpoints, conflict data and safety copies are plaintext**, even with database encryption. Redaction is best effort. Use encrypted storage and a trusted private remote. Git deletions do not erase history. Retention applies to local JSON and safety snapshots, not Git. Snapshot size limit: 128 MiB; Git also limits command output and uses a 30-second timeout per command.

By default only active project and user memories are included, with tags, pins, timestamps and portable metadata. Markdown mode includes only plugin-owned notes. Imported notes, trash, indexes, configuration and encryption keys need separate handling. Restore regenerates embeddings and may send text to a configured remote embedding provider.

Opt into `backup.include.profile`, `skills` or `prompts` individually. Profiles map to the local user. Restored skill definitions are disabled; no skill directories are copied. Prompt text is restored as processed, not as full sessions. `exclude.projects` and `exclude.tags` are exact, case-sensitive **memory-only** filters. Changing filters never erases old copies. Practice recovery with disposable data before relying on backups.
