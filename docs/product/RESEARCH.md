# HousingLedger: market and regulation research

All sources were accessed on **2026-12-24** unless a different date is given.
Each claim is labelled:

- **Fact** means it is stated in the cited source.
- **Inference** means it is my reasoning from the facts.
- **Unknown** means I could not find it and it needs a customer interview or a further check.

Research limits:
- legislation.gov.uk blocked automated access (bot challenge) during this session. I could not read the regulations' own text. Regulatory facts below come from the government's guidance, which summarises the regulations regulation by regulation. **Unknown:** the exact wording of the amended regulations, which should be checked by a person before any legal-sounding claim goes into the product.
- General web search engines blocked automated queries. Competitor research therefore relies on primary listings: the government's G-Cloud Digital Marketplace (which publishes supplier pricing documents), Contracts Finder award notices, and vendor home pages. Housing-sector trade press (Inside Housing, Housing Today) was not checked.

---

## 1. What the product does today (from the repo)

**Fact (repo):** Built: tenant report wizard, landlord org and property setup, single-use tenant invite codes, Phase 1 rule set (`backend/src/clock/rule-sets/awaab-phase-1.ts`), working-day clock, state machine, hash-chained ledger with `/verify`, evidence pack (JSON manifest plus HTML timeline, not PDF yet), three AI helpers, deadline warnings, auto-close sweep, and unlinked-mode fields on submit.

**Fact (repo):** Not built, or only partly built: staff invites and roles (FR-02), messaging thread UI, real PDF evidence pack, daily hash anchoring (PRD section 8), org-level CSV reporting (FR-18), and any HMS integration.

**Fact (repo):**
- The hazard list and rules cover only Phase 1: damp and mould as the only "significant" hazard, plus a fixed list of emergency types.
- Cases can only be created by a tenant: `POST /cases` uses the tenant authorizer.
- The app was deployed in Sydney with fake data only at the time (it moved to London on 30 Dec 2026).

---

## 2. Regulation

### 2.1 Awaab's Law: what is in force now

Sources:
- [G1] MHCLG, *Awaab's Law Phase 2: Guidance for social landlords* (published 13 Jul 2026, updated 30 Nov 2026): https://www.gov.uk/government/publications/awaabs-law-phase-2-guidance-for-social-housing-landlords/awaabs-law-phase-2-guidance-for-social-landlords
- [G2] MHCLG collection, *Awaab's Law in the social rented sector* (updated 30 Nov 2026): https://www.gov.uk/government/collections/awaabs-law-in-the-social-rented-sector
- [G3] MHCLG press release, 8 Oct 2026: https://www.gov.uk/government/news/clampdown-on-dangerous-homes-to-protect-more-tenants-and-families

**Phases and dates:**
- **Fact:** Phase 1 came into force for social housing in England on **27 October 2025**. It covers all emergency hazards, and damp and mould hazards that present a significant risk of harm [G1, G2].
  - Note: the press release's notes to editors say "31 October 2025" [G3]. The guidance and the collection both say 27 October, so 27 October is used here.
- **Fact:** **Phase 2 came into force on 30 November 2026** [G1, G2]. It adds these significant hazards:
  - excess cold
  - excess heat
  - falls (on the level, on stairs, between levels)
  - structural collapse
  - fire and explosions
  - electrical hazards
  - domestic hygiene (including personal hygiene and food safety)

  Emergency hazards now cover all HHSRS hazards except overcrowding [G1 section 15.1, regulation 3]. Fire hazards in common parts regulated by the Fire Safety Order are excluded. Cladding work is excluded [G1 section 8.1].
- **Fact:** Phase 3 "will be introduced in 2027". It will cover all remaining HHSRS hazards except overcrowding [G3]. The Phase 2 impact assessment says "Further regulations for Phase 3 will be laid in due course" [IA2].
- **Unknown:** the exact date of Phase 3.
- **Inference:** **HousingLedger's rule set is out of date with the law in force today.** For a product sold as an Awaab's Law clock, this is the most urgent gap.

**The legal duties.** **Fact** [G1 section 1.4]:
- Emergency hazards: investigate **and** complete relevant safety work within **24 hours** of becoming aware.
- Potential significant hazards: investigate within **10 working days**.
- Written summary to the tenant within **3 working days** of an investigation concluding.
- Relevant safety work for a significant hazard within **5 working days** of the investigation concluding.
- **Supplementary preventative work** must begin, or steps must be taken to begin it, within **5 working days**. If that is not possible it must begin as soon as reasonably practicable and **within 12 weeks**. It must be completed within a reasonable period.
- Secure **suitable alternative accommodation** if safety work cannot be done within the timeframes.
- Keep the tenant updated (regulation 14) and give safety advice if the household stays in the home (regulation 17).

**How to count.** **Fact:** "day 1" is the day after the landlord becomes aware, or the day after the investigation concludes. The 24-hour clock starts at once [G1 section 1.4]. This matches DECISIONS D9.

**Types of investigation.** **Fact:** there are four: standard, renewed, emergency and further [G1 section 5.1].
- A **material change** means a new standard investigation, and the clocks start again.
- A **renewed** in-person investigation must happen within 10 working days of the tenant asking for one, if the earlier investigation was remote.
- A **further** investigation must happen "as soon as reasonably practicable". Safety work still runs to the original clock [G1 sections 5.1.1 to 5.1.4].
- **Inference:** the current state machine allows one linear investigation per case. It cannot represent material change, renewed or further investigations.

**Awareness.** **Fact:** the landlord becomes aware through any route:
- a tenant, or someone on the tenant's behalf
- staff on a visit
- contractors, which depends on agency
- regulators or the Ombudsman

A formal letter of claim is "Day Zero" [G1 sections 4 and 13.3]. Sensor alerts "do not, in themselves, necessarily" amount to awareness [G1 section 4].
- **Inference:** a product that only takes reports from a tenant's app misses most of the routes that legally start the clock.

**Definitions.** **Fact:**
- "Significant risk of harm" means a risk a reasonable landlord "with the relevant knowledge would make safe within 15 working days".
- Emergency means "within 24 hours".
- Relevant knowledge includes what the landlord knows, or ought to know, about the occupier's health and circumstances [G1 sections 4.2 to 4.4].
- Triage is part of the initial determination, not a separate step in the timeframes [G1 section 4].

**Written summary.** **Fact:**
- It has prescribed contents.
- It is **not required** if all required works are completed within the 3-working-day period. The tenant must still be told the work is done.
- The deadline is when the summary is *given*, not when it is received, and landlords are "encouraged to keep a record of when the written summary was given".
- It may be given by text message.
- A government template is published in section 7.2 [G1 section 7].

**Defence.** **Fact:**
- The landlord has a defence if it used "all reasonable endeavours" (section 10A(5) Landlord and Tenant Act 1985).
- Landlords "will need to be able to evidence" this, and should "keep clear records of all attempts to comply", including access attempts, contractor and materials delays, and approvals [G1 sections 5.2 and 11].
- The right of entry needs 24 hours' written notice [G1 section 5.2].

**Enforcement.** **Fact:**
- Awaab's Law is an implied term of the tenancy. Courts can order repairs, compensation and costs. There are no fines.
- The Housing Ombudsman decides complaints and can find maladministration for failing to have due regard to legislation.
- The Regulator's Safety and Quality Standard requires compliance with Awaab's Law [G1 section 13].

### 2.2 Extension to private renting and licences

Source: [G4] MHCLG consultation, *Extending Awaab's Law to private rented tenancies and to licences* (published 9 Oct 2026; closes **31 Dec 2026**, after being extended on 17 Dec 2026): https://www.gov.uk/government/consultations/extending-awaabs-law-to-private-rented-tenancies-and-to-licences

- **Fact:** Under the Renters' Rights Act 2025, Awaab's Law will be extended to private rented tenancies. The consultation also covers licences: supported housing, temporary accommodation and care-leaver accommodation [G4].
- **Fact:** The extension could take coverage "from 4 million to around 9 million homes" [G3].
- **Fact:** Awaab's Law does not apply today to housing occupied under a licence [G1 section 1.5].
- **Unknown:** when the extension takes effect.
- **Inference:** councils will be hit twice: as landlords, and as commissioners of temporary accommodation. That may help a council sale later. It is out of scope for now.

### 2.3 Regulator of Social Housing (RSH)

Sources:
- [R1] RSH, *Update on regulatory grades and casework for Q2 2026-27* (3 Dec 2026): https://www.gov.uk/guidance/update-on-regulatory-grades-and-casework-for-q2-july-to-september-2026
- [R2] RSH, TSM 2025/26 press release (5 Nov 2026): https://www.gov.uk/government/news/rsh-data-indicates-increase-in-social-housing-tenant-satisfaction
- [R3] RSH, revised consumer standards (9 Jul 2026): https://www.gov.uk/government/news/rsh-publishes-revised-consumer-standards-and-requirements
- [R4] RSH, *Three councils fail to meet RSH's consumer standards* (25 Feb 2026): https://www.gov.uk/government/news/three-councils-fail-to-meet-rshs-consumer-standards
- [R5] RSH, Kirklees MBC regulatory judgement (14 Oct 2026): https://www.gov.uk/government/publications/kirklees-metropolitan-borough-council/kirklees-metropolitan-borough-council-00cz-regulatory-judgement-14-october-2026
- [R6] RSH, stock and rents 2025-26 key facts (27 Oct 2026): https://www.gov.uk/government/statistics/registered-provider-social-housing-stock-and-rents-in-england-2025-to-2026/registered-providers-social-housing-stock-and-rents-in-england-summary-key-facts

**Number of landlords.** **Fact**, as at 25 November 2026 [R1]:
- 160 large and 73 small local authority landlords.
- **197 large** and **1,042 small** private registered providers (housing associations). "Small" means fewer than 1,000 homes.

**Stock.** **Fact:** registered providers owned 4.6 million social homes on 31 March 2026 [R6]. The Ombudsman quotes about 3.0 million housing association homes and 1.6 million council homes [O1].

**Consumer grades.** **Fact**, as at 25 Nov 2026 [R1]:

| | C1 | C2 | C3 | C4 |
|---|---|---|---|---|
| Local authorities | 18 | 43 | 43 | 8 |
| Housing associations | 72 | 61 | 4 | 0 |

- **Inference:** failing grades (C3 and C4) are concentrated in councils.

**Referrals.** **Fact:** the largest share of consumer referrals concern the Safety and Quality Standard, "including repairs, damp and mould, building safety" [R1].

**Inspection findings.** **Fact:**
- At Runnymede BC (C4), the regulator found "almost 250 previously unknown hazards" and "no evidence that Runnymede BC was checking the accuracy and integrity of data for required health and safety checks" [R4].
- At Kirklees MBC (C3), it found "a weakness in … ensuring potential hazards identified during repairs and damp and mould management inform its understanding" of its stock [R5].

**Tenant Satisfaction Measures.** **Fact:**
- TSMs are collected from landlords with 1,000 or more homes.
- In 2025/26, 83% of non-emergency repairs were completed on time, and 86% of more than 319,000 stage-one complaints were answered within Complaint Handling Code timescales [R2].
- The Phase 2 impact assessment says TSM repair data "cannot form a baseline" for Awaab's Law because the definitions differ [IA2].

**New standards.** **Fact:** a revised Transparency, Influence and Accountability Standard and a new Competence and Conduct Standard came into force from October 2026. They include STAIRs: housing association tenants can request information [R3].
- **Inference:** tenants' right to request records increases the value of records that are complete and quick to produce.

### 2.4 Decent Homes Standard

Source: [D1] MHCLG, *The New Decent Homes Standard: policy statement* (28 Jan 2026): https://www.gov.uk/government/consultations/consultation-on-a-reformed-decent-homes-standard-for-social-and-privately-rented-homes/outcome/the-new-decent-homes-standard-policy-statement

- **Fact:** the new standard applies from 2035. For social housing, registered providers must comply "from 1 April 2035". It adds "Criterion E – a home should be free of damp and mould" [D1 paragraphs 7, 50 to 54 and 67].
- **Inference:** this is a long-horizon asset-planning issue, not a reason to buy case software in 2027. It is out of scope.

### 2.5 Complaint Handling Code

Source: [O4] Housing Ombudsman, *About the Complaint Handling Code*: https://www.housing-ombudsman.org.uk/landlords-info/complaint-handling-code/

- **Fact:** the Code has been statutory since April 2024. It has two complaint stages, an annual self-assessment, and requires a Member Responsible for Complaints [O4].

---

## 3. Who feels the pain, and how much

### 3.1 Housing Ombudsman: the first Awaab's Law determinations

Source: [O1] Housing Ombudsman, *Insight report: Awaab's Law – learning for landlords from Phase 1* (2 Dec 2026):
- News page: https://www.housing-ombudsman.org.uk/2026/12/02/awaabs-law-report/
- PDF: https://www.housing-ombudsman.org.uk/app/uploads/2026/11/Awaabs-Law-Insight-Report-December-2026.pdf

This is the single strongest piece of evidence for the product. **Facts** [O1]:

**Sample:** 55 determinations across 45 landlords, up to 31 July 2026. The first Awaab's Law determination was made on 13 March 2026.

**Overall results:**
- In **78%** of cases the landlord "did not show it had met any of the applicable requirements".
- In only **7%** of cases did the landlord meet all of them.

**What went wrong (cases can appear under more than one heading):**

| Failure | Cases |
|---|---|
| Initial triage inadequate | 65% |
| A material change was missed | 45% |
| Household vulnerability not considered | 38% |
| **Records missing** | **55%** |
| Records unclear | 47% |
| Records both missing and unclear | 35% |
| Resident did more than was fair to chase | 40% |
| Ownership and oversight failures caused delay | 27% |
| Wasted appointments | 29% |
| Contractor delays not actively managed | 20% |
| Complaint responses didn't mention Awaab's Law, or mentioned it without analysis (42 of 51 cases with unmet obligations) | 82% |

**The five takeaways:**
1. Recognise hazards, and reassess when circumstances change.
2. Assess the household, not just the property.
3. "Make decisions traceable through clear records". The report recommends "structured records that capture the evidence considered, decisions, reasons and follow-up action".
4. Own the response through to resolution.
5. Use complaints to reassess.

**By landlord type:** among local authority landlords, 88% of cases met *no* obligations. For housing associations the figure was 69%. Local authorities made up 47% of determinations but hold only 35% of homes.

**By location:** 49% of cases were inside the M25.

**Key quote:** "We were too often unable to be sure landlords had properly considered Awaab's Law obligations because the evidence was missing or unclear."

- **Inference:** the market failure is not "no clock". It is (a) failing to recognise that a report is an Awaab's Law case, including material changes, and (b) not having a structured, provable record. HousingLedger's ledger addresses (b). Capturing cases from any channel, and recording material changes, addresses (a).

### 3.2 Housing Ombudsman: overall casework

Sources:
- [O2] *Annual Complaints Review 2025-26* news (15 Sep 2026): https://www.housing-ombudsman.org.uk/2026/09/15/housing-ombudsmans-annual-complaints-review-finds-landlords-resolving-more-issues-before-they-escalate/
- [O3] *Repairing Trust* spotlight (May 2025): https://www.housing-ombudsman.org.uk/app/uploads/2025/06/Spotlight-report-on-repairs-and-maintenance-v2.pdf
- [O5] *Learning from severe maladministration: roof leaks* (2 Jul 2026): https://www.housing-ombudsman.org.uk/2026/07/02/early-lessons-from-awaabs-law-cases-central-to-ending-disruption-caused-by-roof-leaks/

**Facts** [O2]:
- 8,783 determinations in 2025-26, with 62% upheld.
- 470 severe maladministration findings.
- **£4.8m compensation ordered**, an average of **£703** per upheld case.
- Responsive repairs featured in 80% of cases.
- Condensation, damp and mould made up 34% of repairs complaints.
- Local authorities had 72% of complaints upheld, against 59% for housing associations.

**Facts** [O3]:
- Complaints about poor living conditions rose 474% since 2019-20.
- £8.8bn was spent on repairs in 2023-24.
- "Claim farmers" target social tenants, and solicitor involvement can block access.

**Fact** [O5]: early Awaab's Law investigations show "inadequate risk assessments, unexplained delays, unevidenced reports of no access and no consideration of temporary moves".

### 3.3 Government research and cost estimates

Sources:
- [T1] MHCLG/Verian, *Awaab's Law Test and Learn research report executive summary* (13 Jul 2026), based on 30 tenants and 35 landlords: https://www.gov.uk/government/publications/awaabs-law-phase-1-test-and-learn-research-report/awaabs-law-test-and-learn-research-report-executive-summary-accessible-version
- [IA2] MHCLG, *Awaab's Law Phase 2: final stage impact assessment* (13 Jul 2026): https://www.gov.uk/government/publications/awaabs-law-phase-2-final-stage-impact-assessment

**Facts** [T1]:
- Tenants "did not consistently receive written inspection summaries".
- Satisfaction is driven more by "clear communication and visible progress" than by strict timescales.
- Vulnerability data is "often incomplete".
- Landlords are moving to "end-to-end case tracking".
- Delivery is constrained by "limitations in IT interoperability".
- Landlords worry about "claims farming".
- Many landlords did not feel prepared for Phases 2 and 3.
- The report calls for "early definitions of digital and data requirements (for example, case stages, statutory 'clock' triggers, required fields/outputs and standard reporting formats including written summary templates)".

**Facts** [IA2]:
- There are 1,581 stock-holding registered providers (1,353 housing associations and 228 councils) and about 4.3 million households.
- Phase 2 costs the sector **£190.2m** in present value over 10 years.
- That includes about **7.3 million extra written summaries a year**, at £5.72 of staff time each in years 1 and 2 and £1.90 after that.
- The need to upgrade IT systems was "left non-monetised".
- In 2024/25 there were 714 severe maladministration findings, 504 of them on property condition.

- **Inference:** written summaries are a large, repeated, measurable job. Drafting them well and recording when they were given is a direct time saving.

### 3.4 Disrepair claims

Sources:
- [L1] MHCLG and MoJ, *Housing disrepair claims: call for evidence* (4 Dec 2025 to 12 Feb 2026; page updated 30 Nov 2026): https://www.gov.uk/government/calls-for-evidence/housing-disrepair-claims
- [L2] LGA response to the private-renting consultation (Dec 2026): https://www.local.gov.uk/parliament/briefings-and-responses/lga-response-mhclg-consultation-extending-awaabs-law-private

**Facts:**
- Government is investigating claims-management activity in disrepair claims. Guidance on the Pre-Action Protocol for Housing Conditions Claims was published in November 2026 [L1].
- The LGA asks government to publish its findings and to stop "claims harvesters" using Awaab's Law. It reports councils receiving "AI-generated enquiries, complaints, and subject access requests" [L2].

**Fact (procurement notices on Contracts Finder; landlord spend on disrepair legal and survey work):**

| Buyer | Contract | Value |
|---|---|---|
| Arun DC | legal services for disrepair cases | £156,000 for 1 year (Devonshires, via the CHIC framework) |
| Redditch BC | disrepair claims advice | up to £150,000 |
| Nottingham City Council | legal disrepair services | £110,500 |
| LB Enfield | disrepair surveying | £100,000 to £200,000 |

Notice links:
- Arun: https://www.contractsfinder.service.gov.uk/Notice/570593ec-4763-4117-a6d5-4bd4a4df3481
- Redditch: https://www.contractsfinder.service.gov.uk/Notice/136eedf3-b0ae-4260-8a10-2012c2c9be0a
- Nottingham: https://www.contractsfinder.service.gov.uk/Notice/1c2a55a4-7253-4827-932c-e698f0e84c08
- Enfield: https://www.contractsfinder.service.gov.uk/Notice/ed99df39-18ee-4dcc-87f7-d5726b1dd6b3

**Unknown:** the total cost of disrepair claims to social landlords. No primary-source figure was found, and it should not be quoted in sales material until one is.

---

## 4. Existing solutions

### 4.1 Competitor table

Prices are from G-Cloud 15 pricing documents unless stated otherwise. They are list prices, exclude VAT, and are per year. Listing URLs follow the pattern `https://www.applytosupply.digitalmarketplace.service.gov.uk/g-cloud/services/<id>`.

| Name (listing id) | What it does | Buyer | Price (public) | Gap vs HousingLedger's angle |
|---|---|---|---|---|
| **Made Tech, Hazard Case Management for Awaab's Law** (983874218422420) | Hazard reports from tenants, staff or contractors; triage workflow; SLA clocks; **AI tenant summaries from notes**; full audit trail; "one click case file export"; open APIs. UK data. | Housing associations and councils (Lincoln is a customer of Made Tech Housing) | **£16,000** (≤4,000 homes), £22,000 (≤8,000), £30,000 (≤12,000), £40,000 (≤20,000), £52,000 (≤30,000), £70,000 (≤50,000). Implementation extra. Multi-year discounts. | Almost the same feature set as HousingLedger. "Audit trail" is not described as independently verifiable. Weakest point: price floor for small providers. **The closest direct competitor.** |
| **C365Cloud Damp and Mould** (456934326305080) | Damp and mould compliance case management; unlimited users; API included. UK data. | Housing compliance teams | **£9,500** (≤2,500 homes), £13,300 (≤5,000), £18,050 (≤10,000) … £104,500 (≤100,000), plus a one-off implementation of £2,500 to £27,500 | Damp and mould only (no Phase 2 hazards stated). Compliance-team tool, no tenant-facing side stated. |
| **Mobysoft PropertySense and RiskSense** (782269837224420, 868528936402159) | Analytics over HMS repairs data; hazards tracked "from awareness to completion against the statutory clocks"; repeat-repair detection; predictive damp and mould risk. AWS London hosting. | Repairs and asset directors at mid-to-large housing associations | Hazards module **£13.00/home** (≤5,000), £11.14 (≤10,000). Promotional bundle from £6.49/home. **Implementation £37,000** (hazards), £28,000 (repairs), 16-week projects. RiskSense tiers £1.50 to £10.00/home. | Needs HMS integration and a long implementation. Too heavy and expensive for small providers. |
| **SocialComply** (Lashan Digital, 857210932731498) | Compliance across streams (gas, fire and so on) with SLA timers and evidence trail "supporting Awaab's Law". Azure UK South. | Compliance leads | £32,000 (5,000 to 10,000 homes) to £125,000 (75,000+) | Certificate and compliance-stream focus. Not case evidence. |
| **Neo Technology Propsys360** (440621704841843) | Modular HMS with a damp and mould case management module | Smaller housing associations and councils | Damp and mould module **£1.00 to £2.50/unit/yr**. Full HMS £12 to £55/unit/yr. Integrations £5,000 to £10,000 each. Implementation up to 30% of licence value. | Cheap module, but it is part of a whole HMS, so buying it means switching HMS. |
| **CDPSoft Property Standards** (751366149676018) | Inspections, HHSRS, Awaab's Law remediation tracking, mostly for council private-sector housing teams | Council environmental health and private-sector housing | Unit charges £1,000 to £2,000 per module per year | Enforcement-team tool, not a landlord repairs tool. |
| **HMS incumbents**: Aareon (HomeMaster, ActiveH, Aidenn Repairs), NEC Software Solutions (housing), MRI Housing Enterprise (919738523150511), Civica Housing Management (742955183577638) | Full housing management systems. All market Awaab's Law compliance. Aareon claims "over 250 social housing providers". | Director of IT, operations or housing; big procurements | Not public in the pages read. **Unknown.** | Long, costly change cycles (T1: landlords delayed system changes until guidance was final). Awaab's Law features depend on each vendor's release cycle. The record lives in a database the landlord administers. |
| **Switchee** (691111926752335, 431821385095380) | In-home sensors; damp, mould and under-heating risk alerts | Asset and sustainability teams | Devices £25 to £125 each plus SaaS; £1,050 day rate | Prevention signals. Guidance says alerts don't automatically equal awareness [G1 section 4]. A possible data source, not a competitor. |
| **Aico HomeLINK** | Environmental sensors plus "HomeLINK Case Management" for damp and mould | Asset teams | Not public in the page read | Sensor-led. Case management tied to its own hardware. |
| **Keyfax KeyNect** (Omfax, 813612115583622) | Video, photo and audio collaboration for contact centre triage | Contact centres | £500 per advisor per year | Intake and triage aid only. |
| **askporter, Plentific** (753344928232650, 351474609805814) | Repairs orchestration and contractor platforms | Repairs operations | askporter £0.50 to £0.75 per asset per month. Plentific about £1.40 per unit per month above its mid-market tier. | Repairs workflow, not statutory evidence. |
| **Voicescape** | Automated tenant contact after repairs and damp and mould inspections | Repairs teams | mhs homes paid £51,720 over 3 years ([notice](https://www.contractsfinder.service.gov.uk/Notice/acf0588c-190e-4c89-938f-485e8b337eeb)) | Communications only. |
| **Housemark** | Performance benchmarking data for 350+ providers covering 3.9m homes (https://www.housemark.co.uk/) | Performance and executive teams | Not public | Already owns sector benchmarking. |

**Other relevant awards (Fact, Contracts Finder):**

| Buyer | What | Value | Link |
|---|---|---|---|
| Sheffield City Council | "Damp and Mould software" from Trimble UK | £66,675 for 3 years (Dec 2025 to Dec 2028) | https://www.contractsfinder.service.gov.uk/Notice/a41148e7-f26f-472f-911e-7aeac1460c71 |
| Bassetlaw DC | Compliance management software (CORGI Technical Services) via G-Cloud 14 | £96,792 to £116,150 over 3+1 years | https://www.contractsfinder.service.gov.uk/Notice/89a0cc53-b435-435e-b07b-df23f7baf8b6 |
| Tamworth BC | £45,000 consultancy (ARK) to prepare for Awaab's Law, direct award via the CHIC Healthy Homes framework | £45,000 | https://www.contractsfinder.service.gov.uk/Notice/81e75c83-6dd0-43a2-874e-050af0e7b4d8 |

**Inferences from the landscape:**
- "An Awaab's Law case tracker with clocks, audit trail and AI summaries" is now a **crowded, priced category**. Made Tech sells nearly the same feature list. Every HMS vendor claims the space.
- The visible price floor is about £9,500 to £16,000 a year (C365, Made Tech) for small providers. Integrated options add £28,000 to £37,000 of implementation (Mobysoft).
- Nobody in what I read sells:
  - a record that the **tenant can see and independently verify**
  - self-serve setup in a day
  - pricing for providers with fewer than about 2,500 homes

### 4.2 What the listings do not show

- **Unknown:** how many landlords already have an Awaab's Law module switched on in their HMS, and how well it works.
- **Unknown:** whether Ombudsman caseworkers or county court judges give any extra weight to records that are tamper-evident in a cryptographic sense. Nothing in [O1] or [G1] asks for this. They ask for *clear, structured, complete* records.

---

## 5. How landlords buy

**Frameworks.**
- **Fact:** G-Cloud 15 started on 6 Aug 2026, with its end date shown as 5 Feb 2028. It has "reopenings after 18 and 36 months" (https://www.gca.gov.uk/agreements/RM1557.15).
- **Unknown:** whether a new supplier can join before a reopening, and the exact date of the next one. The page did not say.
- **Fact:** councils have bought Awaab's Law and disrepair services through the CHIC framework (Tamworth, Arun notices above) and compliance software through G-Cloud 14 (Bassetlaw).

**Thresholds.** **Fact:** from 1 January 2026 the Procurement Act 2023 threshold for goods and services bought by sub-central authorities is **£207,720** (PPN 023: https://www.gov.uk/government/publications/ppn-023-2026-threshold-amounts/ppn-023-2026-threshold-amounts-html).
- **Inference:** a subscription of a few thousand pounds a year sits far below this threshold. A council can buy it through a simple quote process or via G-Cloud.

**Housing associations.**
- **Fact:** many large housing associations publish procurement notices on Contracts Finder, for example Southern Housing, Places for People, Rooftop and mhs.
- **Unknown:** which associations treat themselves as contracting authorities, and how small associations buy. Interview needed.

**Contract sizes seen (Fact):** damp and mould or compliance software awards of about £17,000 to £30,000 a year (Sheffield, Bassetlaw, Rooftop's "Compliance Document Analysis Software" at £80,352 to £107,136). Consultancy of £45,000.

**Sign-off and sales cycle.** **Unknown.** Who signs, and how long a sale takes, needs interviews.
- **Inference:** a head of repairs or compliance proposes. A director signs below a delegated limit.
- **Inference:** expect 3 to 9 months for councils and less for small associations.

**Supplier due diligence.**
- **Fact:** every G-Cloud listing read shows data storage and processing in the United Kingdom, some with the EEA.
- **Inference:** UK hosting is a baseline expectation. Cyber Essentials, a DPIA, a data processing agreement, an accessibility statement and insurance are likely to be asked for.
- **Unknown:** the exact requirements of a typical small housing association.

**Security incident.** **Fact:** the Housing Ombudsman's own case management system was restored after "a recent third-party security incident" (statement, 2 Dec 2026, https://www.housing-ombudsman.org.uk/news/).
- **Inference:** buyers will ask harder security questions in 2027.

---

## 6. Evidence of real demand (summary)

| Signal | Evidence | Source |
|---|---|---|
| Landlords fail to show compliance | 78% met none of the applicable obligations; records missing in 55% of cases | [O1] |
| Councils struggle most | 88% of council cases met none; 43 councils graded C3 and 8 graded C4 | [O1], [R1] |
| The law just widened | Phase 2 in force 30 Nov 2026; Phase 3 due in 2027; private renting and licences under consultation | [G1], [G3], [G4] |
| Written summaries are a big repeated job | 7.3m extra a year; tenants don't consistently get them | [IA2], [T1] |
| Money is being spent | Damp and mould software, compliance software, Awaab's Law consultancy, disrepair legal services | Contracts Finder notices above |
| Vendors are piling in | Made Tech, Mobysoft, C365, SocialComply, Neo, Aareon, NEC, MRI and Civica all market Awaab's Law compliance | G-Cloud and vendor sites |

**Unknown:** job adverts for Awaab's Law or compliance roles were not checked, because job sites block automated access. Also not checked: tenant forums and conference talks.
