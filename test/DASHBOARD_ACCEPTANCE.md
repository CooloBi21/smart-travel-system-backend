# Analytics Dashboard Acceptance

## Source Audit and Architecture

The existing Platform and Company analytics endpoints retain their established response fields and add an `insights` object. `AnalyticsService` composes the dashboard aggregates through `AnalyticsRepository`; the frontend consumes this additive contract through `AnalyticsInsights` on the Company Dashboard and Platform Analytics pages.

Company scope comes from the authenticated company context enforced by the existing JWT, role, and active-company guards. The client does not select an arbitrary company scope. Platform analytics remain Platform Admin-only.

## Insights Contract

`insights` contains:

- `bookingTrend`: monthly booking counts, grouped using `Asia/Ho_Chi_Minh`.
- `topTours`: booking counts, `VIEW` event counts, and current favorite counts, independently aggregated to avoid join multiplication.
- `topDestinations`: booking counts grouped by destination.
- `sentiment`: total, analyzed, and unanalyzed review counts plus `POSITIVE`, `NEUTRAL`, `NEGATIVE`, and `UNANALYZED` distribution. Percentages use `TOTAL_REVIEWS` as their denominator. A missing sentiment label is not inferred from rating.
- `behavior`: tour-linked `VIEW`, `FAVORITE`, `UNFAVORITE`, and `BOOKING` event counts. These are event counts, not a substitute for current favorite or booking state. Search events without a linked tour are outside this summary.

The existing forecasting panel remains unchanged. Its historical replay is synthetic and limited to LOCAL TEST; it is not a live forecast or production demand claim.

## Revenue Semantics

`totalRevenue` and `verifiedRealRevenue` remain nullable when actual receipts are not verified. A null value means "not verified/available," not zero real revenue. Simulated payments and VNPay Sandbox activity are not represented as verified real revenue. Existing transaction and booking values remain subject to their existing contract and must not be relabeled as confirmed receipts.

## Validation Evidence

Dataset figures validated for this acceptance:

- Platform: 150 bookings and 110 reviews.
- Company #1: 18 bookings and 14 reviews.
- Company #3: 44 bookings.
- All 110 reviews in the inspected dataset had a null sentiment label and are reported as `UNANALYZED`.
- CTR/conversion are not calculated because valid denominators are unavailable.

Automated acceptance already completed: Backend unit tests 4/4, Frontend unit tests 3/3, PostgreSQL read-only validation, Backend build, Frontend lint/build, and `git diff --check` all passed. Anonymous requests to the protected Platform and Company analytics endpoints returned HTTP 401. No separate authenticated JWT HTTP log is recorded here.

Browser Acceptance was confirmed by the user: 12/12 PASS, covering Company and Platform dashboards, aggregate/API agreement, sentiment states, forecasting state, refresh/responsive behavior, account switching, role authorization, tenant isolation, and payment KPI semantics.

## Data Limitations

The inspected booking, review, and behavior dataset is synthetic LOCAL TEST data. It is suitable for prototype integration and demonstration only, not for claims about real customers, sentiment accuracy, conversion, or actual revenue. Synthetic historical forecasting replay is likewise not evidence of production forecast quality.
