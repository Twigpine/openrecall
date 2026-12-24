# Connecting agents to OpenRecall

Every agent you connect shares **one encrypted memory**. What Claude Code saves,
Zero and OpenClaude can recall, and the reverse.

Each agent registers the same command, and that command contains no secrets.
Your passphrase lives in one place, `~/.openrecall/config.json`, which is
readable only by you.

## Quick setup

```bash
npm i -g @twigpine/openrecall   # or prefix each command with: npx -y @twigpine/openrecall
openrecall init                 # creates ~/.openrecall/config.json with a fresh passphrase
openrecall setup                # lists the agents found on this machine
openrecall setup all            # dry run: prints exactly what would change
openrecall setup all --write    # applies it
```

Restart each agent, or start a new session, afterwards.

**Details:**
- **Rerunning is safe.** `setup` replaces its own `openrecall` entry and leaves
  everything else alone.
- **Backups.** Any JSON config it edits is backed up next to the original as
  `*.openrecall-bak`.
- **Pick agents by name** instead of `all`:
  `openrecall setup claude-code zero --write`.
- **Which command gets registered.** The dry run prints it as `MCP command:`
  with the reason. `setup` prefers an absolute path: it starts in about 50 ms,
  works offline, in GUI apps with a minimal `PATH`, and in sandboxes without
  network. In order:
  1. `--launcher npx` or `--launcher /abs/path/to/openrecall`, if given.
  2. A standalone binary pins itself.
  3. An installed copy or a checkout pins the runtime and script that ran
     `setup`. If that Node is below the `engines` floor, `setup` says so;
     upgrade Node and rerun.
  4. When `setup` itself runs through `npx` or `bunx`, a global `openrecall`
     on `PATH` is pinned if there is one.
  5. Otherwise the portable `npx -y @twigpine/openrecall@<version> mcp`, with
     a warning: every agent start then pays about a second of npx resolution
     and needs network the first time. Install once
     (`npm i -g @twigpine/openrecall`) and rerun `setup` to pin a path.

  Rerun `setup` after upgrading: a pinned path names one install, and the
  portable form one version. `--npx` is the older spelling of `--launcher npx`.

`openrecall status` shows the active config and checks that the store
responds.

## Project memory and shared preferences

An agent that knows the registered project ID can call `memory_recall` with
`query` and `project` to search shared and project memory together. To discover
an ID, call `memory_projects`. To register one, call `memory_project`. Use a stable repository identity
such as `github.com/twigpine/openrecall`, including host and owner. Avoid local
paths and branch names, which vary across machines and sessions.

The project tool returns two namespaces. Save project decisions, architecture,
and references in the project namespace; save user preferences and feedback
that applies everywhere in the shared namespace. `memory_recall` can take both
as `namespaces: [shared, project]`, producing one ranked, bounded answer with
the namespace attached to each hit. Follow-up reads and all writes should pass
their namespace explicitly. Opening a project does not change defaults.

With remote caching enabled, project-ID recall warms an encrypted snapshot of the
directory and the selected namespaces. If connectivity drops after the MCP server
has started, recall can use those snapshots, and the result reports the age of the
oldest snapshot it used. Startup itself needs a reachable remote server, so a
session cannot begin offline. A directory record that your passphrase cannot
decrypt does not block recall of other projects while you are online, but the
directory snapshot is not refreshed until every record is readable.

The directory is encrypted and paginated (`limit` defaults to 20, maximum 50;
`offset` selects the next page). Other agents see it through the same store and
passphrase. Local stores on different machines remain separate until synced
to the same remote store. Existing entries are left in their original scopes.

## Memory at session start

For Claude Code, OpenClaude and Codex, `setup` also adds a session-start hook,
so the agent begins with your memory instead of having to ask for it. The hook
runs `openrecall hook session-start`, which prints:

- the memory index of the current project, found from the repository's `origin`
  remote. An SSH alias such as `git@work-github:owner/repo` is looked up in your
  own ssh config, or matched on `owner/repo` when exactly one registered project
  fits;
- the index of your shared memory, plus short shared notes in full while there
  is room.

**Details:**
- **Size.** At most 7,000 bytes, under the limits Claude Code and Codex set for
  hook output. The rest is counted, and the agent is told how to read it.
- **When.** On a new session and after a clear or a compaction. Resumed
  sessions already hold the text.
- **It only reads.** An unregistered repository is named so the agent can
  register it; nothing is written. It is not named when your shared memory is
  empty or unreadable, or when its host is an alias without a dot that can't be
  resolved. A dotted alias that can't be resolved is named as written, so check
  the ID before you register it.
- **It can't block a session.** A failure such as a wrong passphrase prints
  nothing, and it gives up after 5 seconds. Run
  `echo '{}' | openrecall hook session-start` to see the reason.
- **Offline.** With a remote store, a server that is unreachable or takes longer
  than about 2 seconds is answered from the encrypted local cache, and the text
  says how old it is. Without a cached copy nothing is printed.
- **Privacy.** Notes are decrypted on your machine and go to the agent's model,
  as they do when the agent calls `memory_recall`. The difference is that this
  happens in every session.
- **Codex asks first.** It runs a new or changed hook only after you approve it
  under `/hooks`.
- **Turning it off.** `openrecall setup <agent> --write --no-hooks` removes it
  and keeps the MCP server. Pass `--no-hooks` on every later `setup --write` too,
  or setup adds the hook again.

The [plugin](#claude-code-and-openclaude-plugin) does not include the hook.

## Matching by meaning

Recall matches words. A question worded differently from the note, such as
"split work into smaller pieces" for a note about keeping pull requests under
150 lines, can miss it. To match by meaning as well:

```bash
openrecall semantic on    # downloads a 30 MB model once, then restart your agents
openrecall semantic off
```

**Details:**
- **It runs on your machine.** The model is a lookup table read by OpenRecall
  itself, with no extra runtime. The one download comes from huggingface.co, is
  pinned to a revision and checked against a SHA-256. It contains nothing about
  you or your memory.
- **Vectors stay in memory.** They can reveal what a note says, so they are
  never written to disk or sent to a server.
- **Weaker hits are labelled.** There is always a nearest note, so recall no
  longer comes back empty when nothing fits. Notes found by meaning alone are
  marked `[possible match]`.
- **English only.** A question containing letters from another script uses
  keywords, as before.
- **If the model is missing,** recall uses keywords and the server log says so.

See [performance](performance.md#matching-by-meaning) for measurements.

## What `setup` does for each agent

| Agent | Registers the MCP server | Teaches the memory discipline |
|---|---|---|
| Claude Code | `claude mcp add --scope user` | skill in `~/.claude/skills`, MCP instructions, session-start hook |
| Zero | `zero mcp add` | skill in `~/.agents/skills` |
| OpenClaude | `openclaude mcp add -s user` | skill in `~/.agents/skills`, MCP instructions, session-start hook |
| Codex | `codex mcp add`; later runs update that entry and keep your tool approvals | skill in `~/.codex/skills`, session-start hook |
| Cursor | `~/.cursor/mcp.json` | MCP instructions and the `memory_guide` prompt |
| Gemini CLI | `~/.gemini/settings.json` | MCP instructions |
| opencode | `~/.config/opencode/opencode.json` (`mcp`, `type: local`) | MCP instructions |
| Windsurf | `~/.codeium/windsurf/mcp_config.json` | MCP instructions |
| Claude Desktop | `claude_desktop_config.json` | MCP instructions |
| VS Code | prints a `.vscode/mcp.json` block for your workspace | MCP instructions |

**Any other MCP client:** register a stdio server that runs
`npx -y @twigpine/openrecall mcp`, or `openrecall mcp` after a global install.
It needs no environment variables.

## Claude Code and OpenClaude plugin

Instead of `setup`, you can install OpenRecall as a plugin. The plugin bundles
the MCP server and the memory skill.

```text
# Claude Code 2.1.275+
/plugin install openrecall --marketplace Twigpine/openrecall

# Older Claude Code, or OpenClaude
/plugin marketplace add Twigpine/openrecall
/plugin install openrecall@openrecall
```

From a shell, OpenClaude uses
`openclaude plugin marketplace add Twigpine/openrecall`, then
`openclaude plugin install openrecall@openrecall`.

**Use the plugin or `setup` for a given agent, not both.** Using both
registers two copies of the same tools.

You still need to run `openrecall init` once, since that is where the
passphrase lives.

## Zero

Zero is the strictest client, so it needs a few extra steps. `setup` handles
the first two.

- **Instructions come from the skill.** Zero doesn't pass MCP server
  instructions or prompts to the model. The `openrecall-memory` skill in
  `~/.agents/skills` provides the guidance instead.
- **Sandbox write access.** Zero runs MCP servers inside its sandbox, which
  only allows writes to the workspace. For local mode, `setup` adds your
  OpenRecall home (`~/.openrecall`) to `sandbox.additionalWriteRoots` in
  `~/.config/zero/config.json`. That grant covers only OpenRecall's own
  directory.
- **Network is denied in the sandbox.** Two things follow:
  - Zero has to launch OpenRecall from an absolute path, not download it with
    `npx`; a download would also risk Zero's 8-second MCP connect timeout.
    `setup` pins a path on its own from a global install, a checkout or the
    standalone binary. If it printed the portable `npx` form instead, install
    globally (`npm i -g @twigpine/openrecall`) and rerun
    `openrecall setup zero --write`, or name a binary with
    `--launcher /path/to/openrecall`.
  - A **remote** store additionally needs `"sandbox": {"network": "allow"}` in
    your Zero config. `setup` points this out but never changes it for you.
    Startup preflight needs a reachable remote server. If connectivity drops
    after startup, recall can use a complete local ciphertext snapshot and
    reports its age. For remote mode, add the OpenRecall home directory to
    Zero’s `sandbox.additionalWriteRoots` if it is outside the workspace. A
    successful online pull with cache write access creates the snapshot. Saves
    require connectivity.
- **Use Ask mode.** Zero hides tools that need approval in Auto mode, and
  every MCP tool needs approval. Approve the memory tools when Zero asks.
- **Tool names.** Tools appear as `mcp_openrecall_memory_recall` and so on.
  Zero lists MCP tools by name only until the model looks them up with
  `tool_search`. The skill tells the model to do that.

## Sharing memory across machines

Local mode (`url: "local"`, the default) keeps memory on one machine. To share
it between machines, point every machine at the same server and use the same
passphrase:

```bash
openrecall init --url https://memory.twigpine.com --api-key mk_live_…
# copy "passphrase" from the first machine's ~/.openrecall/config.json
```

Switching an existing install from local to remote doesn't move your memory
automatically:

1. Run `openrecall pull ./backup` while still in local mode.
2. Switch to the remote URL with `openrecall init --url …`.
3. Run `openrecall push ./backup`.

## Keeping a memory directory mirrored

Some agents read memory files rather than call MCP tools. `openrecall sync`
mirrors a directory and a namespace in both directions, so edits made in the
file and saves made through the tools converge instead of overwriting each
other:

```bash
openrecall sync ~/memories                 # one round trip
openrecall sync ~/memories --watch         # watch local changes
openrecall sync ~/memories --watch --interval 30  # also poll for remote changes
openrecall sync ~/memories --prune --watch # also propagate local deletions
```

Per entry the newest write wins, decided by the server's per-entry write times
against the file's mtime; unchanged entries transfer nothing, and the state
file's last-synced hash keeps clock skew from looking like a new edit. `--prune` only
deletes a remote entry when a previous sync of the same directory recorded its
file AND the remote hash still matches that recording, so another agent's
concurrent saves are downloaded, never destroyed. A remote deletion is
reported and the local file is kept; `--prefer remote` applies the deletion
while `--prefer local` restores the file. `--watch` reacts only to local
filesystem events; use `--watch --interval <sec>` when you also need periodic
polling for remote-only changes (`--interval` alone performs one sync and
exits). See
[README](../README.md#mirror-a-memory-directory) for the full contract.

## Troubleshooting

| Symptom | Fix |
|---|---|
| A tool returns "OpenRecall is not set up" | Run `openrecall init`, then restart the agent. |
| The agent can't start `npx` (GUI apps) | Run `npm i -g @twigpine/openrecall`, then `openrecall setup <agent> --write`. |
| Zero says "MCP server openrecall unavailable, skipped" | Install globally and rerun setup; see [Zero](#zero). |
| The memory tools don't appear in Zero | Switch from Auto mode to Ask mode. |
| You want to check which config is active | `openrecall status`. Environment variables (`OPENRECALL_*`) override the file. |
