# ADR-0009: Secrets, export, deletion and budgets (M7)

Status: accepted (M7).

## Decisions
- **Encryption at rest**: AES-256-GCM, random 96-bit nonce per value, versioned envelope
  `v1:<keyId>:<nonce>:<ciphertext>:<tag>`, AAD bound to the owning row, master key from `ENCRYPTION_KEY` (outside the
  database), rotation through `ENCRYPTION_KEY_ID` plus `ENCRYPTION_KEYS_PREVIOUS`. Credentials are never returned by the
  API, only a masked hint.
- **Export**: a JSON bundle or ZIP of one candidate's rows plus the job postings their applications reference.
- **Deletion**: two steps. The dry run returns row counts and a 15-minute single-use token stored hashed in
  `deletion_jobs`. The delete call needs the token and the candidate's exact name and runs in one transaction that removes
  rows without a foreign key to the candidate, deletes the candidate (foreign-key cascade removes every owned row),
  scrubs audit metadata and revokes MCP tokens that only covered that candidate. Stored files are removed after the commit
  and retried if storage fails. A test compares the table registry with the live schema so a new candidate-owned table
  cannot be forgotten. Demo candidates cannot be deleted.
- **Budgets**: caps live in `workspaces.settings.budget`; usage is the append-only `model.usage` audit trail (no extra
  table). Soft cap, UTC windows, defaults 300 calls per day and 3000 per month, token caps optional.
- **Logging**: errors are logged through `safeErrorMessage`, because ORM errors embed bound parameters.

## Consequences
Backups and provider-side retention are outside the deletion guarantee and are documented as such. There is no per-record
retention policy or 30-day trash yet.
