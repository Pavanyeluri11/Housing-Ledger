<p align="center">
  <img src="frontend/public/logo.svg" alt="HousingLedger" width="320" />
</p>

<p align="center">
  Repair tracking for UK social landlords, built around <strong>Awaab's Law</strong>.<br />
  Tenants report problems in minutes. Landlords see every time limit. Every step is kept on record.
</p>

---

## Contents

1. [The problem](#the-problem)
2. [What HousingLedger does](#what-housingledger-does)
3. [How a case works](#how-a-case-works)
4. [Features](#features)
5. [The case history download](#the-case-history-download)
6. [How it is built](#how-it-is-built)
7. [Getting started](#getting-started)
8. [Project layout](#project-layout)
9. [Further reading](#further-reading)

---

## The problem

Awaab's Law sets strict time limits for social landlords in England when a home
has a dangerous problem such as damp and mould. For example, they must:

| Step | Time allowed |
|---|---|
| Deal with an emergency | Within 24 hours |
| Come and check a serious problem | Within 10 working days |
| Send the tenant a letter saying what they found | Within 3 working days of the check |
| Start the repairs needed to make the home safe | Within 5 working days of the check |

Landlords often track this in spreadsheets, inboxes and phone notes. Tenants
can't see what is happening. When a complaint reaches the Housing Ombudsman or
a court, the landlord has to piece together what happened and when, and the
tenant has to take it on trust.

## What HousingLedger does

HousingLedger gives tenants and landlords one shared record of each repair case.

- **Tenants** report a problem from their phone, add photos, and follow progress in plain English.
- **Landlord staff** get a case list with every time limit worked out for them, plus warnings before one is missed.
- **Everyone** can rely on the record: each step is saved with its date and time and can't be changed or deleted afterwards.

## How a case works

```
 Tenant reports        Landlord decides        Landlord checks        Letter sent to       Repairs done,
 a problem       ──▶   how serious it is  ──▶  the problem      ──▶   the tenant     ──▶   tenant confirms
 (with photos)         (time limits start)     (within 10 days)       (within 3 days)      it is fixed
```

1. **Report.** The tenant picks the problem, says which room, describes it and adds photos. Emergencies are flagged straight away. Staff can also log reports that arrived by phone, email, letter or a visit.
2. **Decide.** Staff decide how serious it is. HousingLedger starts the right time limits, counting working days and bank holidays.
3. **Act.** Staff record the check, what they found, and the work done. The tenant sees each step as it happens.
4. **Tell the tenant.** Staff fill in a short form, and HousingLedger turns it into the letter the law requires. It won't send a letter with gaps and records when and how it was given.
5. **Close.** When the work is done, the tenant confirms it is fixed or says it isn't.

## Features

### For tenants
- **Simple reporting**: a few steps, in everyday words, with photos.
- **Photo tips**: an AI check suggests a clearer photo if one is too dark or blurry. It never blocks a report.
- **Clear progress**: a status such as "The landlord is coming to check" and a timeline of every step.
- **Letters in the app**: read what the landlord sent, exactly as it was sent.
- **Easy sign-in**: Google, or an email and password.

### For landlord staff
- **Case list** with countdowns, filtered by status, owner or how the report came in.
- **Time limits done for you**, each with a link to the government guidance it comes from.
- **Email alerts** for new reports and before time limits pass.
- **Letter builder** based on the government template, with an optional AI first draft that staff always check.
- **Teams**: invite colleagues as admin, staff or read-only viewer, and give each case an owner.
- **Properties and invite codes** so tenants are linked to the right home.
- **Complaint links**: attach a complaint's stage and reference to a case.
- **Secure sign-in**: Google, or an email and password with an authenticator app.

## The case history download

One click produces a ZIP that anyone can read, with no special software:

| In the ZIP | What it is |
|---|---|
| `timeline.pdf` | The case history: a summary, the time limits and whether each was met, a timeline of every step with photos, and the letters sent |
| `photos-and-documents/` | The original photos and files, with readable names |
| `technical-proof/` | For lawyers or experts: a file they can open to confirm nothing in the record was changed |

Each saved step is linked to the one before it, and a daily copy of a record
summary is kept in separate locked storage. If anything were altered later,
the check in `technical-proof/` would show it.

## How it is built

```
  Browser (React website)
          │
  CloudFront + S3 ─────────────── website files
          │
  API Gateway ──── sign-in check (Amazon Cognito, with Google sign-in)
          │
  AWS Lambda (TypeScript)
     ├── DynamoDB ............ cases and their saved steps
     ├── S3 (locked) ......... photos, documents and daily record summaries
     ├── EventBridge ......... time-limit warnings and daily tasks
     ├── SES ................. emails
     └── Bedrock ............. photo tips and letter drafts
```

- **Hosted in the UK** (AWS London region). AI requests stay in Europe.
- **Pay per use**: no servers run when nobody is using it, and budget alerts guard the spend.
- **One deploy command**: the whole system is defined in code with AWS CDK.

## Getting started

### Run it on your computer

You need Node.js 22+ and Docker Desktop. No AWS account is needed.

```bash
npm install
npm test                  # run the tests
./local/run.sh            # terminal 1: backend
./local/run-frontend.sh   # terminal 2: website at http://localhost:5173
```

Locally you sign in by picking tenant or landlord and typing any email. To try a
full case:

1. Sign in as a landlord, create an organisation, add a property and make an invite code.
2. In a private window, sign in as a tenant, enter the code and report a problem.
3. Back as the landlord, open the case, decide how serious it is and follow the steps.
4. Download the case history.

### Put it online

Deployment to AWS, settings and cost notes are in
[`docs/TECHNICAL.md`](docs/TECHNICAL.md#deploy-to-aws).

## Project layout

| Folder | What's in it |
|---|---|
| [`frontend/`](frontend/) | The website (React and Vite) |
| [`backend/`](backend/) | The API and all business rules, including the time-limit rules and the case history PDF |
| [`infra/`](infra/) | The AWS setup, written with AWS CDK |
| [`verifier/`](verifier/) | The offline checker included in every case history download |
| [`local/`](local/) | Runs everything on your computer with Docker |
| [`docs/`](docs/) | Technical reference, design decisions and the roadmap |

## Further reading

- [`docs/TECHNICAL.md`](docs/TECHNICAL.md): full feature details, architecture, API reference, deployment and troubleshooting
- [`docs/product/ROADMAP.md`](docs/product/ROADMAP.md): what's built and what's next
- [`docs/DECISIONS.md`](docs/DECISIONS.md): design decisions and the reasons for them
