# Region: resolved, the app now runs in London (eu-west-2)

**Status:** resolved on 2026-12-30. The owner upgraded the account to the paid
plan, activated advanced features and added `eu-west-2` to the organisation's
`RegionFloor` service control policy. `HousingLedger-dev` now runs in
eu-west-2 with no `allowNonUkRegion` override. The old Sydney stack
(ap-southeast-2) held fake data only and is being removed (DECISIONS.md D23).

The history below explains why it was blocked.

## What this account actually is

This is a personal AWS account signed up via the "new AWS experience" —
AWS's social-login, project-based model (Builder ID). Its management
account email is the account owner's own address, confirmed directly; this
is **not** a corporate/employer-managed organisation, despite an earlier,
incorrect guess to that effect in an earlier session.

## The constraint, verified against AWS's own documentation

The new AWS experience supports exactly **three** regions, chosen once at
initial sign-up based on contact-address country, and fixed for the
lifetime of that Builder ID's "organisation":

| Contact address | Region assigned |
|---|---|
| Americas | US East, Ohio (`us-east-2`) |
| Europe / Middle East / Africa (**including the UK**) | Europe, **Stockholm** (`eu-north-1`) |
| Asia Pacific | Sydney (`ap-southeast-2`) |

This account was assigned **Sydney**. Verified empirically:

```
$ aws dynamodb list-tables --region eu-west-2 --profile agent-toolkit
AccessDeniedException: ... is not authorized to perform: dynamodb:ListTables
... with an explicit deny in a service control policy

$ aws dynamodb list-tables --region ap-southeast-2 --profile agent-toolkit
{ "TableNames": [] }   # succeeds
```

Two things make this harder to work around than a normal region restriction:

1. **eu-west-2 (London) is not one of the three regions this experience
   supports at all** — not even with a UK contact address. A UK address
   lands in Stockholm, not London.
2. **Region is fixed at the very first sign-up**, not re-derived per
   project. Creating an additional project under the same login, or
   editing the contact address afterward, does **not** change it — this is
   explicitly documented by AWS, not just observed behaviour.

## Why this blocks deployment specifically

The PRD (`MVP-plan.md`, section 1) requires `eu-west-2` for all resources,
and section 10 requires all personal data to stay in the UK under UK GDPR.
HousingLedger stores tenant health-risk flags (one of the PRD's own
special-category-data fields) and housing hazard evidence. Deploying that
to Sydney or Stockholm would be a restricted international transfer needing
a transfer mechanism and a risk assessment neither of which exist yet.

`infra/bin/app.ts` enforces this as a hard guard: `cdk deploy` refuses
unless the resolved region is `eu-west-2`, or the operator explicitly
passes `-c allowNonUkRegion=true` to proceed anyway for a **fake-data-only**
infrastructure rehearsal.

## Resolution options

1. **Sign up for a traditional AWS account** (not the social-login project
   model) — region is a free choice at creation, including `eu-west-2`.
   Simplest path for a project that needs a specific, non-default region.
2. **Activate advanced features** on this existing account. This graduates
   it to a real AWS Organization with full IAM and any region — but it does
   **not** retroactively move this project into `eu-west-2`; it only opens
   region choice for a **new member account** created afterward, and the
   activation itself is irreversible.
3. **Rehearse the infrastructure only**, in `ap-southeast-2`, with
   `allowNonUkRegion=true` and fake data, never real tenant data, purely to
   prove the CDK stack deploys cleanly end to end before the region question
   is resolved.

## Current working arrangement

- Region is a CDK context value (`-c region=...`), never hardcoded anywhere
  in `backend/` or `infra/`.
- All backend code, and all CDK construct code, is region-agnostic.
- The full unit test suite (`backend/test/`) runs locally with zero AWS
  account access.
- `cdk synth` and `cdk diff` can be run today against any region to validate
  the template; only `cdk deploy` is gated.

Nothing in the codebase needs to change once this is resolved — only the
`-c region=` value does.
