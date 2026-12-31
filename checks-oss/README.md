# TightBucket checks (open methodology)

Every TightBucket audit runs the checks listed in [CHECKS.md](CHECKS.md). That file is **generated from the production code** (`worker/src/audit/checks/*.ts`), so it always matches what actually scores your site.

- **Scoring:** the Bucket Score is round(100 × Σ weight of passed ÷ Σ weight of evaluated). If a check can't run (for example PageSpeed times out), it is left out rather than counted as a fail.
- **Bands:** 90+ Watertight · 75+ Tight · 50+ Leaky · below 50 Pouring out.
- **Versioning:** each audit stores the `CHECKS_VERSION` it ran under, so scores from different versions are never compared silently.
- **Evidence:** every finding stores the metric and evidence it was based on, plus a one-line fix.

Regenerate with `node checks-oss/generate.mjs`. CI runs this too and fails if `CHECKS.md` is out of date.

**Why open?** Publishing the method builds trust and earns backlinks ("how is this scored?"), and it lets agencies tell clients exactly what was checked. Publish this folder as its own public repo, `tightbucket-checks`, and link it from https://tightbucket.pages.dev/methodology. It's a distribution channel in its own right.

**Suggest a check:** open an issue with (1) what it detects, (2) why it costs revenue, with a source, and (3) how to detect it from public HTML or DNS without logging in.

License: MIT for this folder (methodology and check descriptions). The TightBucket name and logo are not covered by the license.
