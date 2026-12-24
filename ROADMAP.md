# OpenRecall roadmap

OpenRecall by Twigpine: one end-to-end-encrypted memory for every agent and
every session. This page covers what works today, what comes next and why, and
what is waiting. Open an issue or discussion to weigh in.

**The goal:** a new session, in any agent, should learn what is true now and what
still needs checking from its first memory call, and be able to correct a note
cheaply. The server never gets to read what a note says.

Items are in priority order, without dates or version numbers.

## Works today (0.3.2)

- **Private by design.** Note contents are encrypted before they leave the
  client, and a secret scanner runs first. The server does see entry names, sizes
  and times; [SECURITY.md](./SECURITY.md) has the details.
- **Local or self-hosted.** Local mode needs no server. `openrecall serve` runs
  your own, on disk or S3-compatible storage.
- **Ten agents, one memory.** `openrecall setup` connects Claude Code, Zero,
  OpenClaude, Codex, Cursor, Gemini CLI, opencode, Windsurf, Claude Desktop and
  VS Code. See [docs/agents.md](./docs/agents.md).
- **Loads itself.** In Claude Code, OpenClaude and Codex, a hook brings in
  memory when a session starts.
- **Shared and project memory**, recalled together with one project ID.
- **Fast recall** in many languages, with optional matching by meaning that runs
  on your machine. See [docs/performance.md](./docs/performance.md).
- **Directory sync** in both directions with `openrecall sync`.
- **Published** to npm, as standalone binaries and as a Docker image, with a
  benchmark against earlier versions attached to each release.

## Next: make the first answer right

An agent can find the right note and still act on the wrong part of it.

- [ ] **Current note first.** When two notes have the same name apart from a
      date, the newer one leads. In our fixture the outdated note came first in
      65 of 120 cases without this change and in none with it.
- [ ] **Show the match in search results.** `memory_search` shows the first 200
      characters of a note even when the match is further down. Show the text
      around the match.
- [ ] **Bounded search and list results.** One broad search over 2,000 notes
      returned 439 KB. Add pages with a size limit and a way to reach the rest.
- [ ] **Answer and open question together.** Recall shows one passage per note, so
      "it shipped" can appear without "field check still pending". Show a second
      passage when it adds something the question asked for. Ship it only if it
      helps on questions it was not tuned on.
- [ ] **Teach agents to write notes that recall well.** Update the skill: one
      current note per decision, with the conclusion and next check in the first
      paragraph.
- [ ] **Project notes first at session start**, most recent first.
- [ ] **`openrecall status` checks every agent.** Report out-of-date installs,
      broken paths and hooks waiting for approval, with the command to fix each.

## Then: make corrections safe and cheap

Fixing one sentence today means reading and rewriting the whole note.

- [ ] **Read and replace one section.** An edit is refused if the note changed
      since it was read, and nothing outside the section moves.
- [ ] **Explicit replacement.** A note can say it replaces another. Recall leads
      with the current one, and the old one stays readable as history.
- [ ] **Duplicate check on save** that suggests the existing note.
- [ ] **History and undo**, after deciding what deleting a note must erase from
      history, mirrors and synced directories.
- [ ] **Read-only memory review.** List duplicates, broken links, expired notes and
      notes missing from the index. Change nothing without approval.

## After that: prove it and make switching easy

- [ ] **Public benchmark** against other memory tools on a public dataset, with the
      scripts and the results we lose.
- [ ] **Multi-session agent test.** Measure whether agents finish work better with
      memory, including the times memory misleads them.
- [ ] **Importers** for Claude Code memory, Basic Memory and engram, with a preview.
- [ ] **Local viewer** to browse, search and correct notes, decrypted only on your
      machine.

## Hosted beta (separate track)

Not live yet. Local and self-hosted use do not depend on it.

- [ ] Hosted service at `memory.twigpine.com`: database, storage, TLS and DNS.
- [ ] Production smoke test: a real API key saves and recalls a note, and the
      stored objects are confirmed to be ciphertext.
- [ ] Self-service console to sign in and issue an API key.
- [ ] Tested backup and restore before inviting users.

## Every release must

- pass the packaged comparison with earlier releases;
- lose no edits and never return another project's notes;
- keep warm local recall within the
  [latency targets](./docs/performance.md#latency-targets);
- keep the server unable to read note contents;
- add no runtime dependency.

Recall changes are chosen on one set of questions and confirmed on another, and
their costs are published with their gains.

## Waiting on evidence

- **Matching by meaning stays off by default.** It finds far more reworded
  questions, but recall then almost never says "nothing found". It can become the
  default once agents reliably decline to answer from weak matches.
- **Automatic merging of conflicting notes.** Two edits can merge cleanly and still
  disagree, so the conflict goes back to the author.

## Agent integrations

Every MCP client works today. These items deepen specific integrations.

- **Zero.** These changes belong in Twigpine/zero:
  - Pass MCP server `instructions` to the model. Today the skill carries the
    guidance instead.
  - Let users trust a server's tools, so memory is usable in Auto mode.
  - Make the MCP connect timeout configurable (currently 8 s).
  - Allow per-server sandbox network grants, so a remote store works without
    opening the network to every command.
- **OpenClaude native memory backend.** OpenClaude's built-in team-memory sync
  only works with Anthropic OAuth and a github.com remote, and it uploads
  plaintext. A native OpenRecall backend would encrypt in-process and sync the
  memory directory to OpenRecall. This is the deepest integration for our own
  agent, and it belongs in Twigpine/openclaude.
- **Memory-directory sync.** Shipped as `openrecall sync` — see the README's
  [Mirror a memory directory](./README.md#mirror-a-memory-directory). What
  remains is background/watch integrations per agent host, where a watcher is
  installed and started for you rather than run by hand.

## Scale

The server guards each namespace's manifest read-modify-write with an
**in-process** lock (`src/lock.ts`). Per-owner quotas and rate limits are also
in memory. That is correct for one server process and wrong for several, so
the hosted beta will run exactly one machine (`min_machines_running = 1`).

- **Do not run multiple server instances against shared storage** until the
  Postgres metadata index lands. Doing so can corrupt manifests.
- The next step is moving manifests and versions into Postgres with row-level
  version checks. That enables horizontal scale and high availability.
- Local mode is unaffected. It serializes writes across processes with a
  lock file on disk (`<data>/.lock`, created with `O_EXCL`) and locks writes
  only: reads take no lock and re-read the manifest when a blob has moved
  under them.
- Latency targets for the memory tools, and how to measure them, are in
  [docs/performance.md](docs/performance.md); `openrecall status --timings`
  prints the per-stage breakdown.

## Later

- OS-keychain passphrase custody and an optional recovery blob.
- A git-backed, signed BlobStore on the Twigpine Network, for audit history
  and a versioning UI.
- Namespace sharing and forking, by re-wrapping keys to another user's public
  key.
- A searchable-encrypted tier.
- Paid tiers above the free quota, billed through OpenGateway credits.
- A crypto upgrade to XChaCha20-Poly1305 and Argon2id. Every blob carries a
  version byte for this.

## Open questions

- How to recover keys for non-technical users without weakening
  zero-knowledge.
- How to resolve conflicts between concurrent writes from several devices.
  Today a save based on an outdated copy is refused and the agent must reread;
  memory may want a merge strategy.
