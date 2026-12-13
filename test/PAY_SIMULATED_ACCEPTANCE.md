# SIMULATED Payment Acceptance

## Scope and prior blocker

The customer checkout previously called the VNPay payment-creation endpoint and expected a gateway URL. That prevented a complete local checkout while VNPay Sandbox remained unavailable. The customer payment page now uses the existing SIMULATED payment endpoints. No real charge, VNPay request, or QueryDR request is part of this acceptance.

## Implemented flow and contract

- `POST /api/payments` is available to an authenticated Customer. Simulation must be explicitly enabled with `PAYMENT_SIMULATION_ENABLED=true`. The server verifies booking ownership and `PENDING` state, requires a future departure, calculates the amount from the booking snapshot, and creates one `SIMULATED/PENDING` payment. A successful existing payment for a confirmed/completed booking is returned idempotently; inconsistent states and competing pending attempts are rejected.
- `POST /api/payments/:paymentId/simulate` is authenticated and owner-scoped. The checkout UI submits `SUCCESS`; there is no random success/failure behavior. The DTO also permits an explicit `FAILED` result for deterministic QA; it is not selected by the customer UI and does not call a gateway. The service locks the booking/payment and atomically records successful payment and booking confirmation. Repeating a successful request returns the existing result and does not charge or reserve capacity again. A pending VNPay attempt blocks simulation.
- Invalid booking/payment IDs, non-owner access, inactive/ineligible booking states, past departures, disabled simulation, and conflicting payment attempts are rejected by backend rules. The backend remains authoritative; the UI only shows success after reading the confirmed booking and successful payment back from the API.
- PENDING and CONFIRMED bookings both reserve seats under the existing booking policy. Successful payment confirms the booking; it does not decrement capacity a second time.
- A Company Admin may transition a paid CONFIRMED booking to COMPLETED only after the tour has ended and only within its company scope. A Customer may review only their own COMPLETED booking, once per booking. Reviews require a valid rating; duplicate and unauthorized reviews are rejected.
- The existing routes are `PATCH /api/bookings/company/:bookingId/status` (Company Admin) and `POST /api/reviews` (Customer); neither bypasses its role/ownership checks.

## Revenue and simulation boundary

Analytics returns `totalRevenue: null` and `verifiedRealRevenue: null` until real revenue is verified. SIMULATED successful amounts are reported separately as `simulatedPaymentValue`; they are not real revenue. SIMULATED records are demo/test artifacts and must not create a real-world service obligation. VNPay remains ON HOLD and is not presented as an available checkout option in this simulated flow.

## Test evidence

The following were run and passed for this task; the user separately confirmed Browser Acceptance 12/12:

- Backend regression: 186/186.
- Payment security: 10/10.
- PostgreSQL concurrency: 13/13.
- Selected HTTP/PostgreSQL integration flows: 5/5.
- Seed safety: 3/3.
- DATA-04 integrity verification: PASS on `smart_travel_system_v2_data03_test` over PostgreSQL loopback.
- Frontend lint and build: PASS.
- `git diff --check`: PASS.

Browser Acceptance 12/12 was confirmed by the user: Customer login and checkout display, simulated-payment warning, booking #638 success/confirmation and refresh persistence, no duplicate payment/capacity change, Company access and completion of booking #637, Customer review eligibility and successful non-duplicate review.

## Environment and deployment notes

The local browser test used the dedicated test database only. Relevant source configuration:

- Backend: `PAYMENT_SIMULATION_ENABLED` defaults to false and must be explicitly true for a deliberately designated demo runtime; `FRONTEND_URL` must match the deployed Frontend origin for CORS.
- Frontend: `VITE_API_URL` points to the Backend `/api` origin. Socket.IO uses `VITE_SOCKET_URL` when set, otherwise derives the origin from `VITE_API_URL`.
- Gemini Chat is opt-in through `GEMINI_CHAT_ENABLED` plus `GEMINI_API_KEY` and `GEMINI_CHAT_MODEL`; without it, the existing rule-based fallback remains. Recommendation uses its rule-based fallback when semantic ranking is unavailable. Sentiment's Gemini provider is gated to `NODE_ENV=test` and explicit local-test opt-in. Forecasting is disabled outside test unless its test-only setting is explicitly enabled.

`PAYMENT_SIMULATION_ENABLED=true` makes the authenticated simulated-payment endpoints available for pending bookings in that deployment; it is not scoped to demo users by this flag alone. Enable only after explicitly designating the site/catalog as a demo and ensuring the UI labels make clear that no real money or service obligation is involved. Keep VNPay unavailable for this checkout. Do not expose credentials or test accounts in documentation. Do not load local synthetic DATA-04 records into Development or Cloud.

Before release, verify database identity/schema compatibility and current remote commits, then deploy Backend before Frontend and smoke-test Health, Customer checkout, Company completion, Customer review, role/tenant isolation, and revenue labels. Do not apply migration 014 for SIMULATED payments. Roll back by redeploying the previous Backend and Frontend revisions; do not roll back by deleting payment or booking rows. Cloud configuration, database, and deployment were not changed as part of this task.
