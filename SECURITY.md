# Security Policy

OpenRecall is security software — a zero-knowledge memory backend. We take reports
seriously and appreciate responsible disclosure.

## Reporting a vulnerability

**Do not open a public issue, PR, or discussion for a security vulnerability.**

Report privately via **GitHub Private Vulnerability Reporting**:

1. Go to the repository's **Security** tab.
2. Click **Report a vulnerability** (under "Advisories").
3. Describe the issue, the impact, and a reproduction if you have one.

This opens a private advisory only you and the maintainers can see. We aim to
acknowledge within **72 hours** and to keep you updated as we triage, fix, and
coordinate disclosure. With your agreement we'll credit you in the advisory.

If you cannot use GitHub advisories, note that in any channel you can reach the
maintainers and we'll arrange a private path.

## Supported versions

OpenRecall is pre-1.0 and ships from `main`. Security fixes land on the latest
`0.x` minor and are released promptly. Older `0.x` lines are not maintained —
please track the latest release.

| Version | Supported |
| ------- | --------- |
| latest `0.x` | ✅ |
| older   | ❌ |

## Threat model & scope

OpenRecall's core guarantee is that **the store is crypto-blind**: clients encrypt
every entry before it is stored (AES-256-GCM, key derived from a passphrase that
never leaves the client), so a server — or the local store in
`~/.openrecall/data` — holds only ciphertext.

The passphrase lives in `~/.openrecall/config.json` (created owner-only, 0600)
or the environment, and is read only by the local CLI / MCP server process.
Agent configs written by `openrecall setup` never contain it.

In remote mode the client also keeps a cache under `~/.openrecall/cache`. Each
combination of remote endpoint and API key selects its own directory. Within it are the
ciphertext blobs it has already fetched, named by their own hash, plus one
`ns/<namespace-slug>/mirror.json` holding entry keys, ciphertext hashes, sizes and
timestamps. That is exactly the metadata the server sees and nothing more:
no plaintext and no search index is ever written there, and decrypted entries
live only in the memory of the running process. The directory is created
0700 and its files 0600, the same custody model as `config.json`, so it is
as exposed as the passphrase already is and no more. It lets a recall against
an unchanged namespace cost one bodyless request, and lets a recall be
answered from disk when the server cannot be reached (the result says so).
The server still sees only ciphertext. `OPENRECALL_CACHE=off` turns it off.

With `openrecall semantic on`, the client also computes meaning vectors from
decrypted notes. They stay in the process's memory and are never stored or sent.
Turning it on downloads a public model from huggingface.co once, at a pinned
revision and verified by SHA-256; the request carries no memory content.

**The server can see:** namespace ids, entry keys (paths), ciphertext blobs,
ciphertext byte sizes and hashes, and timestamps. **The server cannot see:**
memory plaintext, your passphrase, or the derived key.

We're especially interested in reports that break these properties:

- Any way the **server** could recover plaintext, the passphrase, or a data key.
- **Cross-tenant access** — one owner reading or writing another's namespace
  (namespace authorization is in `src/auth.ts`).
- **Crypto weaknesses** — nonce reuse beyond the documented deterministic design,
  AEAD/AAD binding bypass, key-derivation issues (`client/crypto.ts`).
- **Path traversal** via namespace or entry keys (`src/namespace.ts`).
- **Quota / rate-limit bypass** enabling resource exhaustion
  (`src/quota.ts`, `src/ratelimit.ts`).
- Secret-scanner bypasses that let obvious credentials upload unflagged
  (`client/secretscan.ts`) — defense-in-depth, but still worth reporting.

### Known and accepted properties (not vulnerabilities)

- **No passphrase recovery.** Zero-knowledge means if you lose your passphrase,
  the host cannot recover your data. This is by design.
- **Byte-identical entries are detectable.** The deterministic nonce that enables
  delta sync reveals whether two ciphertext entries are identical. Documented
  trade-off in `client/crypto.ts`.
- **Ciphertext is collected after its last manifest reference is removed.**
  A write that removes the last reference to a blob also removes that blob (both shipped drivers,
  `fs` and `s3`, report `erasure: 'erases'`). If that removal fails, or a
  crashed write left a blob no entry names, a sweep of the namespace's blob
  prefix is attempted within 32 further writes to that namespace or on its
  first write after restart. Removal depends on successful storage operations.
  On the filesystem backend, this sweep covers blobs renamed to their final
  paths. A crash before rename can leave a temporary file on disk.
- **Metadata is visible to the host** (namespace ids, entry keys, sizes,
  timestamps) — see scope above. A future tier may hash entry keys.
- **Single-instance hosted beta.** The hosted deployment runs one instance on
  purpose; in-process locks/limits assume that (see [ROADMAP.md](./ROADMAP.md#scale)).
  Self-hosters should not run multiple instances against shared storage until
  the Postgres index lands.
- **Local key custody is user-level.** Any process running as your OS user can
  read `~/.openrecall/config.json`, as with any local credential. OpenRecall
  protects memory from the host and the network, not from malware on your
  machine.

Thank you for helping keep OpenRecall and its users safe.
