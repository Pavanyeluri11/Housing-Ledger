# HousingLedger landing redesign — handoff for Claude Code

Design reference: `HousingLedger Home.dc.html` (open in a browser). Target: `frontend/src/pages/LandingPage.tsx` + `frontend/src/theme.css`. Copy is unchanged from LandingPage.tsx.

## Tokens (replace in theme.css :root)
- canvas `#F5F2EA` (warm paper) · surface `#FCFBF7` · surface-2 `#F3EFE5`
- ink `#1C2321` · ink-2 `#3E4643` · ink-3 `#4A524E` · meta `#5B635F`
- line `#DCD6C8` · line-soft `#ECE7DB` · card border `#D6CFBF`
- primary `#1F5B4A` (deep green) · primary-tint `#E4EDE6` · verified bg `#EEF3EE` / border `#CFDCD2`
- stamp accent `#B4432A` (only on the hero stamp) · dark band `#1C2321`, highlight on dark `#A9D3BF`
- Remove body radial gradients, button gradients, `.preview::before` teal slab, `.cta-band` gradient.

## Type
- Display/headings: **Newsreader** 400 (italic for emphasis words), tight tracking (-0.02 to -0.025em).
- Body/UI: **Public Sans** 400–600 (replaces Inter).
- Meta (eyebrow, case no., timestamps, seals, countdown): **IBM Plex Mono** 400–500, uppercase eyebrows at 0.06–0.08em.
- Hero h1: clamp(46px, 6.4vw, 84px), line-height 1.0. Last phrase "quietly change." in italic primary.

## Components
- **Buttons:** pill (radius 999px), 18px/28px padding (≥52px tall — keeps the tenant-control contract). Primary = ink bg, hover primary. Secondary = 1.5px ink outline, hover fills ink.
- **Eyebrow:** 28px hairline + mono uppercase text, no pill.
- **Trust row:** 6px primary dots, sits above a hairline rule.
- **Hero preview card:** 4px radius paper sheet, offset `#E6E0D2` backing sheet (18px down-left), dashed header rule with `Case HL-20418` + status pill. Timeline rows: mono timestamp column | dot | text + mono "seal xxxx·xxxx". Deadline block: 4-segment bar that fills with elapsed time + live `DDd HHh MMm SSs` countdown (reuse `DeadlineCountdown`). Verify bar has a "Check record" button → 1.4s "Checking every seal…" → verified (wire to `VerifyPanel` / verify-case handler). Circular rotated "Legal deadline tracked" stamp at top-left (left:-6px; top:-40px), never past the wrapper edge.
- **Persona section:** full-bleed `#FCFBF7` band, two columns split by a hairline, no cards/icons; mono label, serif h2, body, text link CTA.
- **How it works:** 1.5px ink top rule with hollow node dots, big italic serif numerals 01/02/03, no cards/icons.
- **CTA band:** flat `#1C2321`, 6px radius, light pill button.
- **Header:** add nav (How it works, For landlords, Sign in). Logo: ring + green square mark, wordmark "Housing*Ledger*" in Newsreader.

## Keep
- Focus ring, reduced-motion rules, 52px min controls, AA contrast (all pairs above pass).
