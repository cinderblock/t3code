# Usage panel: group limit rows by window length

## Goal

Thread details → usage limits: rows grouped by window length under a header
("5-hour · resets in 2h 10m", "Weekly · resets in 3d", "Monthly"), each row labelled
by its model ("All models" for account-wide). Fixes Gemini rows all reading "Weekly".

## Decisions already made

- Groups by window kind: session, weekly, monthly. Each `other` window (Antigravity
  "Reported quota", no length) stands alone, headerless, with its full label.
- Header shows "resets in" only when every row in the group resets together (10 min
  tolerance, as reset-credit detection); otherwise per-row tooltips carry it, as today.
- Click-to-chart toggles per group; one chart per group.
- Web/desktop thread details panel only; mobile widget untouched.

## Steps

- [x] `windowScopeName` reads the kind on either side (`b9b013ba94`)
- [x] Group helpers + tests in `apps/web/src/components/quota/usagePresentation.ts`
- [x] Panel headers and row labels in `ThreadDetailsUsage.tsx`; charts per group
- [x] i18n: generate, translate new keys in every web locale
- [x] Tests, typecheck, lint, visual pass (Claude only: dev state has no Antigravity), commit

## Findings

- Window kinds in use: session (Claude, Codex, Antigravity), weekly (all three),
  monthly (Codex Free/Go primary, Codex credit limit, Claude "Monthly spend" with no
  reset), other (Antigravity older accounts).
- Rows in one group don't always share a reset: each Antigravity bucket has its own,
  and Claude's per-model weekly can differ from the account weekly.
