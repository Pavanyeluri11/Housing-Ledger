# HousingLedger: strategy

Date: 2026-12-24. Evidence is in [`RESEARCH.md`](RESEARCH.md); source codes such as [O1] and [G1] refer to it. Each statement is labelled **Fact** (sourced), **Inference** (my reasoning) or **Unknown** (needs customer interviews).

---

## 0. The short version

- **Customer:** social landlords in England. Start with **small and mid-sized housing associations (about 250 to 5,000 homes)**. Take **councils** second, starting with smaller councils, or with one council under a regulator improvement plan if a warm introduction exists.
- **Buyer:** the **head of repairs or property services**, or the **compliance / building-safety lead** who owns Awaab's Law. The **director of property or assets** signs. The money comes from the repairs and maintenance revenue budget; for councils, that is the Housing Revenue Account.
- **Job:** turn every hazard report, from any channel, into one complete Awaab's Law case record. The record shows what the landlord knew, decided and did, and when. The landlord can prove it met each duty, or used all reasonable endeavours, to the Ombudsman, a court or its board in minutes.
- **Moat:** honestly, a **thin one**. It rests on three things:
  - years of evidence records that are costly to move
  - keeping the rules current faster than the big vendors do
  - serving small landlords that the big vendors price out

  A hash chain is not a moat on its own.
- **Price:** **£3,000 to £16,000 a year** in four tiers by number of homes, with no implementation fee. That is about 35% to 60% below the cheapest comparable listed products for the same size of landlord.
- **Direction change:** reposition from a "tenant reporting app with a ledger" to a **staff-first Awaab's Law case record and evidence pack, with a tenant view**.
  - Bring the rules up to **Phase 2, which has been in force since 30 Nov 2026**.
  - **Cut unlinked mode.**

---

## 1. Target customer

### 1.1 Who, and why them

The owner set the target: housing associations and councils. Inside that segment, here is the order I recommend.

**1. Small and mid-sized housing associations (about 250 to 5,000 homes). Go first.**
- **Fact:** there are 1,042 small housing associations (under 1,000 homes) and 197 large ones [R1].
- **Fact:** the cheapest published Awaab's Law and damp-and-mould case tools start at £9,500 a year (C365, up to 2,500 homes) and £16,000 a year (Made Tech, up to 4,000 homes). Integrated analytics tools add £28,000 to £37,000 of implementation (Mobysoft) [RESEARCH section 4.1].
- **Inference:** a 600-home association pays roughly £16 to £27 per home for those tools. It is badly served, and it decides faster, with fewer people involved.
- **Inference:** a solo founder can only run short sales cycles, so the customer has to be one that decides quickly.
- **Risk (Unknown):** many small providers run supported housing under *licence*. Awaab's Law does not apply to licences today [G1 section 1.5]. Interviews must filter for general-needs tenancies.

**2. Councils that still own their housing stock. Go second.**
- **Fact:** the pain is worse in councils:
  - 43 councils are graded C3 and 8 are graded C4, against 4 and 0 housing associations [R1].
  - In 88% of the council cases the Ombudsman reviewed, the council met *no* Awaab's Law obligations [O1].
  - 72% of complaints against councils are upheld [O2].
- **Inference:** councils are slower and more political buyers. They usually run a large housing management system (HMS), and their HRAs are under strain [L2].
- **Inference:** sell to councils through G-Cloud once there are housing association references. The exception is a council under an RSH improvement plan that comes through a warm introduction. That council has a compelling event and may move faster.

**3. Large housing associations (over 10,000 homes). Do not chase them.**
- **Inference:** they have HMS vendors, Mobysoft and Made Tech already in the room. They also expect deep integrations a solo founder cannot build or support.

### 1.2 Which buyer inside the landlord pays

| Candidate | Verdict | Why |
|---|---|---|
| Head of repairs / property services | **Primary user-buyer** | Owns the clocks, contractors and written summaries. The pain lands here: missed timescales, records, access attempts [O1]. Holds the repairs revenue budget. |
| Compliance / health-and-safety / building-safety lead | **Co-buyer** (in smaller associations often the same person) | Asked to give the board and regulator assurance that Awaab's Law is met. The Safety and Quality Standard includes Awaab's Law [G1 section 13.5]. |
| Director of property or assets | **Signs** | Inference: the subscription is below most delegated limits. |
| Head of complaints / Member Responsible for Complaints | Influencer | 82% of complaint responses missed Awaab's Law [O1]. Useful ally, not the budget holder. |
| Board / audit committee | Influencer | Wants a compliance report (HL-010), but does not buy tools. |
| Legal / disrepair team | Influencer | Values the evidence pack and the reasonable-endeavours log. In small associations, disrepair is usually outsourced to solicitors (Contracts Finder notices). |

**Budget line.**
- **Inference:** repairs and maintenance revenue spend, or the compliance budget. For councils, this sits within the Housing Revenue Account.
- **Fact:** the government's own impact assessment left IT upgrade costs "non-monetised" [IA2].
- **Unknown:** whether a ring-fenced Awaab's Law budget line exists anywhere. Ask in interviews.

---

## 2. The one painful job

> **"When the Ombudsman, a court or our board asks 'did you meet Awaab's Law on this case, or use all reasonable endeavours?', give us a complete, structured, checkable answer in minutes, for every case and every channel the report came through."**

Why this job, and not "a deadline clock":

- **Fact:** the Ombudsman's first 55 Awaab's Law determinations found:
  - records missing in 55% of cases and unclear in 47%
  - failures starting at triage in 65%
  - a material change missed in 45%

  It concluded: "We were too often unable to be sure landlords had properly considered Awaab's Law obligations because the evidence was missing or unclear" [O1].
- **Fact:** the reasonable-endeavours defence needs the landlord to "evidence" its attempts: access, contractors, materials, approvals [G1 section 11].
- **Fact:** the government's own research asks for defined "case stages, statutory 'clock' triggers, required fields/outputs and standard reporting formats including written summary templates" [T1].
- **Inference:** a clock is now table stakes. Every vendor has one. The unsolved part is *proof*: a record that is structured around the actual legal duties, covers every awareness route, and can be checked by someone who does not trust the landlord's database.

---

## 3. Positioning

**For** repairs and compliance leads at small and mid-sized social landlords in England,

**who** must prove Awaab's Law compliance case by case to the Ombudsman, the courts, the Regulator and their own board,

**HousingLedger is** the Awaab's Law case record and evidence pack.

**It** turns any hazard report into a structured case. That case:
- follows the current legal timetable, including Phase 2
- logs every decision, access attempt and written summary
- exports a verifiable evidence pack in one click

**Unlike** a full housing management system or an enterprise compliance platform, it works alongside the systems they already have. It is self-serve, set up in a day, priced for small landlords, and gives the tenant a view of the same record.

What it is **not**: it is not a repairs system, a contractor scheduler or an HMS replacement. It does not use AI to judge how serious a hazard is.

---

## 4. The moat

### 4.1 Options weighed

| Option | Verdict | Reasoning |
|---|---|---|
| **Neutral, tamper-evident record that the Ombudsman or courts accept as evidence** | **Keep as a differentiator; reject as the main moat** | **Fact:** neither the Ombudsman [O1] nor the guidance [G1] asks for cryptographic integrity. They ask for clear, structured, complete records. **Inference:** a hash chain can be copied by a competent team in weeks. It becomes valuable only if (a) the tenant can see and verify the same record, and (b) a third party (an Ombudsman caseworker, a judge, or a disrepair solicitor on either side) starts preferring it. **Unknown:** whether (b) will ever happen. Cheap to test (STRATEGY section 7). |
| **Compliance rules kept current as the law changes** | **Partial moat: speed, not exclusivity** | **Fact:** the law moved on 30 Nov 2026 (Phase 2). Phase 3 is due in 2027. Private renting and licences are under consultation [G1, G3, G4]. Landlords "delayed investment or system changes until guidance was finalised" [T1]. **Inference:** a small, focused product can ship a reviewed rule update within days of final guidance, where HMS vendors take release cycles. The big vendors will catch up, so this is a service advantage that has to be kept up rather than a lasting barrier. |
| **Benchmark data across landlords** | **Reject** | **Fact:** Housemark already benchmarks 350+ providers covering 3.9m homes, and the Ombudsman publishes landlord performance reports [RESEARCH section 4.1, O2]. A start-up with ten customers has nothing to benchmark. |
| **Integrations that are painful to rip out** | **Reject for now** | **Inference:** deep HMS integration is what incumbents and Mobysoft sell (16-week projects, £28,000 to £37,000). A solo founder cannot build or support them. The CSV import (HL-013) is enough for onboarding. It makes us easy to adopt, which also makes us easy to leave. |
| **Defence against disrepair claims** | **Keep as the value proposition, not a moat** | **Fact:** landlords buy disrepair legal and survey services (£100,000 to £200,000 contracts), and government has a live inquiry into claims management activity [L1, RESEARCH section 3.4]. **Inference:** a strong reasonable-endeavours record is the reason to buy. It is not something competitors cannot also offer. |
| **Tenant network** | **Reject** | **Fact:** tenant awareness of Awaab's Law is low [T1]. **Inference:** the buyer is the landlord, and the tenant network only grows as landlords sign up. Unlinked mode (tenants emailing landlords not on the platform) works *against* the paying customer and makes HousingLedger a data controller for vulnerable people's health data. Cut it. |
| **Years of evidence held in a verifiable form (switching cost)** | **Choose: modest but real** | **Inference:** Awaab's Law cases feed complaints, Ombudsman referrals and disrepair claims that arrive years later. Once a landlord holds two or three years of cases whose integrity can be checked, leaving means exporting them and losing the ability to verify them, or keeping a read-only subscription. Retention periods are an owner decision (D7). |

### 4.2 Chosen moat, stated plainly

There is **no strong moat today**. What can be built, in order:

1. **Evidence gravity.** Years of verifiable case records that cannot move without losing their verifiability. Features: HL-008 and HL-009, plus a read-only archive tier.
2. **Fastest correct rule updates.** Every rule cites its source, and every change ships with notes, so customers trust the clock more than their own spreadsheet or their HMS vendor's next release. Feature: HL-012.
3. **Owning the long tail.** Self-serve setup and pricing for landlords under about 5,000 homes, a segment where enterprise vendors' sales costs do not pay back.
4. **Option value:** a record the tenant can also see, and that an independent verifier can check. This becomes a real moat only if the Ombudsman, courts or disrepair solicitors start to rely on it.

If Made Tech, Mobysoft or an HMS vendor decides to target small landlords with a cheap self-serve tier, HousingLedger competes on price, speed and focus, not on defensibility. The owner should go in knowing that.

---

## 5. Pricing and business model

**Comparables (Fact, G-Cloud 15 pricing documents, per year, excluding VAT):**
- **Made Tech Hazard Case Management:** £16,000 for up to 4,000 homes; £22,000 up to 8,000; £30,000 up to 12,000. Implementation is extra.
- **C365Cloud Damp and Mould:** £9,500 for up to 2,500 homes, plus £2,500 implementation; £13,300 up to 5,000; £18,050 up to 10,000.
- **Mobysoft PropertySense hazards module:** £13.00 per home up to 5,000 homes, plus £37,000 implementation.
- **Neo Technology:** damp and mould module £1.00 to £2.50 per unit, but only as part of its own HMS.
- **Contracts seen:** Sheffield City Council paid £66,675 over 3 years for damp and mould software, about £22,000 a year.

**Proposed pricing.** Subscription per landlord, by number of homes, with no implementation fee:

| Homes | Price / year | Effective £ per home | Cheapest comparable for that size |
|---|---|---|---|
| up to 1,000 | £3,000 | £3.00 or more | C365 £9,500 |
| 1,001 to 2,500 | £6,000 | £2.40 to £6.00 | C365 £9,500 |
| 2,501 to 5,000 | £10,000 | £2.00 to £4.00 | C365 £13,300; Made Tech £16,000 |
| 5,001 to 10,000 | £16,000 | £1.60 to £3.20 | C365 £18,050; Made Tech £22,000 to £30,000 |
| over 10,000 | not offered yet | | |

Other terms:
- **Pilot:** a 90-day paid pilot at £750, credited against year 1. **Inference:** a paid pilot filters out tyre-kickers and is below any sign-off threshold.
- **Design partners:** the first three get the pilot free in exchange for fortnightly feedback calls and a reference.
- **Read-only archive tier:** £500 a year after cancellation, so records stay verifiable. This supports the evidence-gravity moat.
- **Unit economics (Inference):** AWS running cost at pilot scale was budgeted under $15 a month (MVP-plan section 1). The real costs are founder time, insurance, Cyber Essentials and legal review (**Unknown** amounts; get quotes).
- **Size of the prize (Inference):** 30 customers at an average of £6,000 is £180,000 a year, a viable solo business. Reaching 100 customers (£600,000) would need help with sales and support.
- **Unknown:** willingness to pay. These prices are a hypothesis to test in interviews (question 4 below).

---

## 6. Changes to the product's direction

**Recommendation: keep the customer and change the centre of gravity.** Today the product starts with a tenant using an app and an invite code. The evidence [O1, G1 section 4] shows the clock legally starts through many routes: phone, visits, contractors, solicitors' letters, the Ombudsman. Staff then fail to recognise those reports and to record their decisions. So staff, not tenants, must be the first user. The tenant app becomes one intake channel and a view onto the record.

**Keep:**
- The versioned rule engine and working-day clock (D8, D9). Extend it rather than rewrite it.
- The hash-chained ledger and `/verify` (D6).
- The evidence pack, the state machine (to be extended), and org isolation.
- The tenant report wizard, as one channel.
- The AI written-summary draft. It now has a government template to target [G1 section 7.2].
- The AI report summary.
- The photo check. It is cheap and harmless, but low priority.

**Cut:**
- **Unlinked mode (Flow F).** It makes HousingLedger the data controller for special-category health data, it is adversarial to the paying customer, and it adds email-deliverability and legal risk.
- **The tenant "escalation pack" as a separate product.** The guidance already expects the written summary to explain the complaints route [G1 section 7.2 item 9], so that wording moves into the summary.
- **The provisional "further works 20 working days" product target.** Phase 2 replaces it with a statutory rule: begin within 5 working days, and within 12 weeks at the latest [G1 section 8.2].

**Add**, in roadmap order:
1. The Phase 2 rule set (HL-001).
2. Staff intake from any channel (HL-002).
3. A structured triage and vulnerability record (HL-003).
4. Material-change, renewed and further investigations, plus a reasonable-endeavours log (HL-004).
5. Template-based written summaries with a record of when they were given (HL-005).
6. UK hosting (HL-006).
7. Staff accounts (HL-007).
8. Evidence pack v2 with an independent verifier, and daily hash anchoring (HL-008, HL-009).
9. A board and Ombudsman compliance report (HL-010).
10. A complaints link (HL-011).
11. A rule library with sources and change notes (HL-012).
12. CSV onboarding (HL-013).

**Not a pivot.** The evidence does not say councils and housing associations are the wrong customer. It says they badly need this, and that competitors have noticed the same thing.

---

## 7. Biggest risks

1. **Crowded category, possible bundling.**
   - **Fact:** Made Tech already sells nearly the same feature list, including AI summaries, audit trail and one-click case export. All the major HMS vendors market Awaab's Law compliance [RESEARCH section 4.1].
   - **Mitigation:** focus on small landlords; win on speed, price and evidence quality.
2. **The product is out of date with the law today.**
   - **Fact:** Phase 2 has been in force since 30 Nov 2026, but the code only knows Phase 1.
   - **Mitigation:** HL-001 first.
3. **Legal liability for a wrong clock or a wrong template.**
   - **Inference:** a landlord who misses a deadline because the tool miscounted may blame the tool.
   - **Mitigation:** cite the source for every rule, get legal review of the rule set and template (owner decision; cost **Unknown**), put limitation-of-liability terms in place, and keep reminding users that clocks are maximums and that staff make the decisions [G1 section 4.1].
4. **No UK hosting yet.**
   - **Fact:** the account cannot deploy to eu-west-2 (`docs/BLOCKER-region.md`). No real data can be held until that is fixed.
   - **Fact:** every comparable G-Cloud listing states UK (or UK and EEA) data processing.
5. **Data protection.** The product holds special-category health data (household health-risk flags) for vulnerable people. It needs a DPIA, a DPA with each landlord, ICO registration, and a decision on whether AI inference in non-UK EU regions is acceptable to buyers.
6. **Solo-founder security assurance.**
   - **Inference:** buyers will ask about Cyber Essentials, penetration tests, insurance, support hours and business continuity.
   - **Fact:** the Ombudsman itself had a third-party security incident in late 2026.
   - **Unknown:** what a small association actually requires.
7. **Small providers may be out of scope or satisfied with spreadsheets.**
   - **Fact:** licence-based supported housing is not covered by Awaab's Law today [G1 section 1.5].
   - **Unknown:** how many small providers mainly let general-needs tenancies.
8. **"Verifiable" might not matter to buyers.**
   - **Unknown.** If interviews show it doesn't, keep the ledger as a quiet quality feature and lead with completeness and speed.
9. **Councils are slow and squeezed.**
   - **Fact:** 39% of councils say they cannot maintain existing stock because of HRA pressure [L2].
10. **Regulation shifts again.**
    - **Fact:** Phase 3 is due in 2027 and the PRS/licence extension timing is **Unknown**. This is also an opportunity (HL-012).

---

## 8. The 5 questions to ask real customers before building more

Ask heads of repairs, property services or compliance at 8 to 12 housing associations of 250 to 5,000 homes, and at 3 to 5 councils:

1. **"Walk me through your last Awaab's Law case that went to a complaint, the Ombudsman or a solicitor. Where did the record live, and what could you not prove?"**
   This tests whether the pain is evidence (our thesis) or capacity (contractors, surveyors), which software cannot fix.
2. **"Which channels do hazard reports reach you through, and who decides when the clock started?"**
   This tests HL-002 and how important staff intake is compared with the tenant app.
3. **"What do you use today for Awaab's Law: HMS module, spreadsheet, Made Tech, C365, something else? What would make you add a separate tool alongside your HMS?"**
   This tests the "alongside, not instead of" positioning and finds the real alternative.
4. **"If this saved [X hours a week] and gave you a one-click pack for every case, what would you expect to pay, whose budget would it come from, and who signs?"**
   This tests the price tiers and the buying process.
5. **"If a tenant's solicitor or the Ombudsman could independently check that your record had not been edited, would that change anything for you, or for them?"**
   This tests whether the tamper-evident moat is worth anything. If possible, ask the same question of one or two disrepair solicitors and an ex-Ombudsman caseworker.
