# Risk and contingency

## Risk register (RSK-01)

Each risk has a code, title, status (Open, Occurred, Closed), probability and a
three-point impact (minimum ≤ most likely ≤ maximum), plus an optional line, owner,
trigger and response.

- The app gives each risk its **code** (R-001, R-002 and so on). It is never typed,
  never changes and is not used again after a delete. Risks from before codes were
  generated keep the codes they have.
- The **status** is a fixed list the database checks.
- The **owner** is a link to someone on the program team, or nobody. It starts as
  whoever adds the risk. A person who leaves the team stays shown, marked as having left.
- **Paste several** adds many risks at once; see
  [PROGRAM_SETUP.md](PROGRAM_SETUP.md#purchase-orders-invoices-risks-and-drawdowns).

- PERT = (min + 4 × most likely + max) ÷ 6; expected = probability × PERT.
- Only **Open** risks count towards exposure and "required for open risks", as in the
  v3 workbook. Occurred risks are paid for through drawdowns.
- A risk with drawdowns cannot be deleted; close it instead.

## Drawdowns (RSK-02, RSK-04)

A drawdown records an amount drawn from contingency against a risk and a line. The app
gives each one a number (D-001 and up) in the order they are logged. Its status
(Pending, Approved, Rejected) is a fixed list the database checks.

- At or below the program's `drawdownApprovalThreshold`, it is approved when logged.
- Above it, it is **Pending** until someone with `contingency.approve` who did not
  request it approves or rejects it. Pending and rejected drawdowns are not drawn.
- The threshold is per program (default 0: every drawdown needs approval). A full
  delegation-of-authority matrix (thresholds by role) can replace it later.

## Contingency panel (RSK-03)

`GET /programs/:id/contingency`: budget, drawn, remaining, required for open risks,
surplus or shortfall, open-risk exposure (upside, expected, downside), management
reserve and risk-adjusted gross profit. All figures come from the engine, and the
reference cases loaded through the database match the workbook's dashboard.

## Permissions (provisional)

| Capability | Roles |
| --- | --- |
| `risks.manage` | Program Director, Finance lead, area managers |
| `contingency.draw` | Program Director, Finance lead |
| `contingency.approve` | Program Director, Steering Committee |
