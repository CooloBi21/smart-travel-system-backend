# STS-AI-SENTIMENT — LOCAL acceptance

Date: 2026-12-13 (Vietnam). Scope: MASTER PLAN V1.0, Phase 3 AI Integration.

## Implementation

- Existing Review API and PostgreSQL schema retained. Create/update checks ownership, completed booking and duplicate review. Analysis is performed on the comment, not rating. Updating a comment clears old analysis; persistence checks expected comment before saving. Review creation/edit remains available on analysis failure.
- `GeminiSentimentService`: zero-shot classification using `gemini-3.5-flash-lite`, prompt `sts-sentiment-v1`. Explicit local TEST mode and exact synthetic comment allowlist only; no arbitrary customer comments are sent. Runtime uses individual review requests, timeout and no retry. Disabled or failed Gemini uses the existing `rule-based-v1` provider.
- Gemini output: POSITIVE / NEUTRAL / NEGATIVE, model version `gemini:gemini-3.5-flash-lite:sts-sentiment-v1`, confidence NULL (not calibrated), analysis timestamp. Rule-based confidence 0.85 / 0.60 is heuristic, not probability.
- Customer and Company Review pages distinguish model origin, missing analysis and missing confidence. Rating remains independent. Dashboard aggregate work belongs to the subsequent Analytics Dashboard task.
- No migration, payment/VNPay or unrelated feature changes intended. Gemini for unrestricted reviews is not enabled in CLOUD or normal runtime.

## Evaluation method and results

Synthetic DATA-04 seed contains 110 comments from 33 base sentences. Reference labels derive from rating (4–5 positive, 3 neutral, 1–2 negative), not human annotation. Rating and expected labels are withheld from the classifier. The 33 base sentences and 8 authored challenge cases are separate diagnostics, not independent holdout sets. No training or tuning. Gemini batch size 15, 12 requests across 151 texts, observed elapsed 50,896 ms; no database reads/writes during evaluation.

| Metric (110 full comments) | Rule-based v1 | Gemini |
|---|---:|---:|
| Correct | 38/110 | 108/110 |
| Accuracy | 0.345455 | 0.981818 |
| Macro F1 | 0.251773 | 0.980379 |
| Balanced accuracy | 0.313131 | 0.989899 |
| Positive precision / recall / F1 | 0.684211 / 0.393939 / 0.500000 | 1 / 0.969697 / 0.984615 |
| Neutral precision / recall / F1 | 0.166667 / 0.545455 / 0.255319 | 0.916667 / 1 / 0.956522 |
| Negative precision / recall / F1 | 0 / 0 / 0 | 1 / 1 / 1 |
| Base-sentence diagnostic accuracy | 7/33 | 33/33 |
| Challenge accuracy | 2/8 | 8/8 |

Always-positive reference: accuracy 0.6, macro F1 0.25, balanced accuracy 0.333333.

Confusion matrices, rows actual reference / columns predicted, order POSITIVE, NEUTRAL, NEGATIVE:

```
Rule-based             Gemini
26 40  0               64  2  0
10 12  0                0 22  0
 2 20  0                0  0 22
```

Accuracy gain: 63.64 percentage points. This is agreement with synthetic proxy labels; it is not evidence of 98.18% accuracy on real customers. Shared templates and label-correlated endings limit generalization. Batch and individual inference may differ; no calibrated confidence or independent human-annotated real-world test set. Fallback is deliberately limited in quality (negative recall zero on this evaluation).

## LOCAL validation evidence (operator logs / checklist)

- Backend build PASS; runtime mocked tests 7/7 PASS, including disabled mode, exact allowlist, text-only request, schema validation, failure fallback, create/edit persistence and review survival. WARN 429 in those tests was simulated.
- PostgreSQL live rollback: database `smart_travel_system_v2_data03_test`, booking 483, customer 131, company 1. Temporary review 441: 5-star negative -> 1-star positive, Gemini version, NULL confidence, DB/customer/company readback PASS. Two classification attempts. Rollback verified; no remaining fixture review, sequence may advance. Adapter-backed service/repository integration, not an HTTP test.
- Frontend display tests 7/7 PASS; ESLint and Vite build PASS. Bundle-size warning nonblocking.
- Browser acceptance 10/10 PASS, reported by operator. Review 442, booking 483, screenshots confirm creation (5 stars NEGATIVE) and update (1 star POSITIVE), model and missing confidence. Operator also confirms refresh persistence, Company access, missing-label display and Rule-based heuristic score. Blank comment validation observed separately.
- Browser fixture cleanup: 6/6 PASS, confirmed by operator pgAdmin screenshots on 2026-12-13. Initial IPv4-only guard rejected IPv6 loopback; transaction was rolled back. Corrected guard accepted `127.0.0.1` and `::1` only, with exact TEST database name. Cleanup reported `PASS_SENTIMENT_FIXTURE_CLEANUP` and COMMIT. Readback: total reviews 110, original DATA-04 reviews 110, remaining review 442 / booking 483 reviews 0, customer 131 password sentinel restored (login_disabled=true), booking 483 preserved (count 1). Company TEST account 10 retains the new password; old hash was not backed up. No assertion of byte-for-byte fixture restoration or unchanged sequences/timestamps. Git commits remain pending; record commit hashes after successful LOCAL commits.

## Reproduction (from repository root)

Backend (existing local dependencies and compiled dist required):

```powershell
npm run build
node --test test/ai-sentiment-runtime.test.cjs
node test/ai-sentiment-baseline.cjs
node test/ai-sentiment-gemini-evaluation.cjs --plan
```

Optional explicit live tests only, not required again for final acceptance:

```powershell
node test/ai-sentiment-gemini-evaluation.cjs --live-synthetic
node test/ai-sentiment-postgres-live.cjs --plan
node test/ai-sentiment-postgres-live.cjs --live-rollback
```

Live evaluation requires GEMINI_API_KEY in the current process environment. PostgreSQL integration is restricted to the named loopback TEST database; live mode uses rollback only. Never commit credentials or use DEV/CLOUD. Plan and mock modes do not invoke external API. A PASS marker confirms successful execution/contract assertions, not a production accuracy guarantee.

Frontend:

```powershell
node --test test/review-sentiment.test.mjs
npm run lint
npm run build
```

## Release scope

LOCAL prototype only. Do not push or deploy until explicitly approved. No expansion to arbitrary customer-text external processing. Before any real-user external model use, evaluate privacy, provider terms, independent data quality and runtime behavior. Next planned module: Demand Forecasting.
