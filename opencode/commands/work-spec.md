---
description: Unify discovery, Socratic interview, Devil's Advocate critique and OpenSpec specification. Spec → Gate 1 → synthesis → validate → Gate 2.
---

# /work-spec $ARGUMENTS

Orchestrator: this session. Every phase runs **in-session — never dispatch subagents** (no `task` tool). Adopt the persona of the relevant agent for each phase (`tech-lead`, `security-engineer`, `principal-engineer`), and keep all user questions and gates here with the built-in `question` tool. Never ask as plain chat text.

**Phase execution rules (no subagents):**
- Before each phase, present a compact phase brief (role, objective, inputs) and get approval via `question`: `[Recommended] Run <phase>` / `Skip` / `Cancel`. A command invocation is not approval.
- Give each phase only the context it needs (scope, fingerprint, confirmed requirements, file paths). If context is too long, compact it first — key facts only, refer to files by path instead of pasting them.
- Phases run sequentially, never in parallel; never claim parallelism.

## Phase 1 — Interview & Gate 1 (no file writes)

1. Gap analysis: as `tech-lead` (read-only), inspect the relevant code/context in-session; scale depth to risk. Record only material ambiguities, architecture risks, dependencies and failure modes.
2. Devil's Advocate critique: on the draft understanding, ask what is wrong — wrong assumptions, missing edge cases, hidden dependencies, cheaper alternatives.
3. Ask (via `question`) only questions whose answers can change requirements, scope, architecture or acceptance. One batched set with options + recommendation; skip when context suffices; never repeat answered questions.
4. Alignment Summary in chat: problem/target, confirmed requirements, edge cases + failure handling, new package dependencies, out of scope.
5. Gate 1 via `question`: `[Recommended] Yes, synthesize OpenSpec documents` / `Missing details — revise` / `Cancel`. Proceed only on the first.

## Phase 2 — Synthesis (after Gate 1; approve via `question` first)

As `tech-lead`, create `openspec/changes/<slug>/` (slug: short kebab-case) with exactly:

1. `.openspec.yaml`: `schema: spec-driven` + `skip_specs: true` (behavior lives in `proposal.md`, no capability deltas; only add `specs/<capability>/spec.md` if the user explicitly wants deltas and drop `skip_specs`). With `skip_specs` there is no active baseline spec — the archived `proposal.md` is the only durable behavior record, so keep every acceptance detail there.
2. `proposal.md` — functional, no internal paths/extensions: `## Why` (problem, personas, ≥50 chars), `## What Changes` (journey-level requirements), `## Capabilities` (`None (skip_specs enabled)`), `## Impact` (metrics, boundaries, dependencies).
3. `design.md`: `## Context`, `## Goals / Non-Goals`, `## Decisions` (domain models, API payloads/methods/status codes, error matrix, dependencies — Context7 MCP for external contracts), `## Risks / Trade-offs`.
4. `tasks.md` — 3–6 atomic tasks, each with target files and verify criteria:
   ```markdown
   ## 1. <Group>
   - [ ] 1.1 <Task> (files: ...; verify: ...)
   ```

## Phase 3 — Validate and run the independent design review

Validate: `openspec validate <slug>` (via `rtk openspec` when rtk exists; if the installed schema differs, `openspec instructions <artifact> --change <slug> --json` is authoritative). Fix errors.

Compute the artifact fingerprint: `sha256sum proposal.md design.md tasks.md` inside `openspec/changes/<slug>/`, in that fixed order. Then run two independent, sequential in-session review phases — first as `security-engineer`, then as `principal-engineer` — each gated by `question` approval. Neither review phase may read the other's report. Review `proposal.md`, `design.md` and `tasks.md` against the confirmed requirements, never an implementation. Reports go to `openspec/changes/<slug>/review/security.md` and `openspec/changes/<slug>/review/engineering.md`; each review phase writes only its own report and includes:

- `Status: PASS | CHANGES_REQUESTED | BLOCKED`, the change slug and the artifact fingerprint.
- Findings with stable IDs (`SEC-SPEC-nnn`, `ENG-SPEC-nnn`), severity P0–P3 (P0/P1 surfaced prominently; advisory), the affected requirement or design section, the concrete consequence or attack path, the smallest suggested design change and the acceptance/verification case.
- A `Reviewed scope` line and an explicit "no findings in this scope" statement when nothing is found; absence of findings is not proof of completeness.

**Security scope:** assets, lower-trust principals and trust boundaries; authentication, authorization and tenant/object scoping; input validation at every entry point; injection sinks (SQL/NoSQL, OS command, template, deserialization, LDAP/XPath, logs); RCE vectors (eval/dynamic code, unsafe deserialization, shell execution, template evaluation, plugin loading, user-controlled file writes); XSS, output encoding and CSP; session, CSRF, cookies and tokens; secrets and cryptography; SSRF and URL fetch; uploads/downloads, path traversal and archive extraction; rate limiting and abuse; error-message leakage; dependency and supply-chain exposure; LLM prompt-injection and tool authorization when applicable.

**Engineering scope:** requirement coverage and the smallest complete design (KISS; no speculative abstraction or unused extension points — YAGNI); module boundaries, dependency direction and SOLID where variation is real; data model, query strategy (N+1, missing indexes, unbounded scans, pagination), transaction boundaries, idempotency and concurrency; durability, migrations/backfill, rollback and backward compatibility; timeouts, retries/backoff, partial failure, recovery and compensation; API contracts and error matrix; observability without sensitive data; testability and verifiable acceptance criteria; task atomicity, order, target files and verify steps; missing non-functional tasks.

**Gate 2 entry rules:**

- Both reviewer reports and their findings are advisory input for the user, never a hard gate.
- `CHANGES_REQUESTED` with any P0/P1 item → offer (do not force) a `tech-lead` revision phase (in-session, gated by `question`), then re-run only the review phase that raised the item, freshly and independently. Do not edit the review reports yourself.
- `BLOCKED`, missing or stale review evidence → disclose it at Gate 2 and let the user decide; never fabricate or silently wait.
- Any P0/P1 risk the user explicitly accepts through `question` is recorded with rationale in `design.md` §Risks / Trade-offs.

## Phase 4 — Gate 2

Show the generated paths under `openspec/changes/<slug>/`, the `tasks.md` checklist, both review statuses, any accepted risks and every open P2/P3 finding.

Gate 2 via `question`: `[Recommended] Approved — specifications locked, ready for /work-build` / `Needs revision` / `Cancel`. **No implementation before the explicit Approved answer.** Gate 2 is decided solely by the user; review findings never close the gate — they are disclosed with the Gate 2 summary. Report only the outcome and next action.
