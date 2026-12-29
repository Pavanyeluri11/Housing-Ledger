# HousingLedger

Helps UK housing associations and councils deal with damp, mould and other
hazards in tenants' homes, and prove they did it on time under **Awaab's Law**.

- **Tenants** report a problem from their phone, with photos, and can see what is happening.
- **Landlord staff** get a case list with deadlines worked out for them.
- **Everything is recorded** with its date and time and can't be quietly edited later.

> **Status:** working prototype, tested with fake data only. The deadline rules
> and the wording of the letters have not yet been checked by a housing lawyer.
> Don't use it for real tenants until they have been.

---

## What it does

### For tenants
- **Report a hazard** in a few steps: pick the problem in plain English, describe it, add photos. Emergencies are flagged straight away.
- **Follow the case**: a simple status ("Landlord is looking into it", "Summary sent to you", "Fixed. Please confirm") and a timeline.
- **Read the landlord's written summary** exactly as it was sent.
- **Sign in with Google** or with an email and password.
- **Photo tips**: an AI check says if a photo is too dark or blurry to be useful. It never blocks a report.

### For landlord staff
- **Case list** you can filter by status, owner or how the report arrived, with deadline countdowns.
- **Deadlines done for you.** The Awaab's Law rules are built in (working days and bank holidays included), and each deadline links to the guidance it comes from. Warnings go out before a deadline is missed.
- **Log a report from anywhere**: phone, email, letter, a visit, a solicitor's letter or the Ombudsman. The clock counts from when the landlord found out, not when it was typed in.
- **Written summary for the tenant**: fill in the government's template, and the app builds the letter, won't let you send it with gaps, and records when and how it was given. An AI draft can help with the wording, but staff always decide.
- **Sign in with Google**, or email and password with an authenticator app.
- **Teams**: invite colleagues as admin, staff or read-only viewer, and give each case an owner.
- **Link a complaint** to a case (stage and reference only, no personal details).
- **Email alerts** to the repairs inbox for every new report, plus tenant receipts and deadline warnings.
- **Properties and invites**: add properties and give tenants a one-time invite code.

### Proof if it is ever challenged
- **Case history download**: one click gives a ZIP with a plain-English PDF (what the law required, what happened and when, the letters sent) and all the photos with readable names.
- **Can't be changed afterwards.** Every step is chained to the one before it, and a daily fingerprint is stored in a separate locked bucket. A lawyer or the Ombudsman can open the included `verify.html` to check nothing was altered. Ordinary users never need to see this.

### What it doesn't do (yet)
- Sign in with Microsoft for staff (for organisations that want staff to use their work accounts).
- A board-level compliance report.
- UK-only hosting: the test site runs in Sydney. Real data must wait for a London deployment.
- Legal sign-off on the rules and letter wording.

Plans and status: [`docs/product/ROADMAP.md`](docs/product/ROADMAP.md).

---

## Run it on your computer

You need Node.js 22+ and Docker Desktop. No AWS account is needed.

```bash
npm install
npm test                  # run the tests
./local/run.sh            # terminal 1: backend
./local/run-frontend.sh   # terminal 2: website at http://localhost:5173
```

Locally you "sign in" by picking tenant or landlord and typing any email.
Try it: sign in as a landlord, create an organisation, add a property and an
invite code; then, in a private window, sign in as a tenant, use the code and
report a hazard.

## Put it online

It deploys to AWS with one command-line tool (AWS CDK). Step-by-step
instructions, settings, and costs notes are in
[`docs/TECHNICAL.md`](docs/TECHNICAL.md#deploy-to-aws).

## Built with

React and Vite (website), AWS Lambda, API Gateway, DynamoDB, S3, Cognito, SES
and Bedrock (backend), AWS CDK (infrastructure), all in TypeScript.

## More detail

- [`docs/TECHNICAL.md`](docs/TECHNICAL.md): every feature in full, architecture, API reference, deployment, troubleshooting
- [`MVP-plan.md`](MVP-plan.md): product requirements
- [`docs/DECISIONS.md`](docs/DECISIONS.md): design decisions and why
- [`docs/BLOCKER-region.md`](docs/BLOCKER-region.md): where data may be stored
