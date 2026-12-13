# DATA-05 local prototype readiness

- DATA-04 customers, bookings, payments, reviews and behavior are synthetic test data, not real customer experiences, transactions or revenue. They must not be imported as real data into Development or Cloud.
- The 110 simulated reviews use 33 core statements and variants. Rating-derived sentiment (66 positive, 22 neutral, 22 negative) is not real-customer ground truth; split by core group to avoid leakage.
- The simulated demand window is 2026-07-01 through 2026-12-06, using booking creation dates in `Asia/Ho_Chi_Minh`. Zero means no simulated booking only inside that declared window; dates outside it are unknown.
- Recommendation prototype validation is not a full temporal backtest: current preferences, favorites, reviews and candidate availability cannot safely be reconstructed at an earlier cutoff. The real writer does not emit `BOOKING_INTENT`.

## Analytics API contract

- `overview.totalRevenue` and `overview.verifiedRealRevenue` are `null`: no currently supported method establishes verified real settlement. `null` means unknown, not zero.
- `overview.totalSuccessfulPaymentValue` is the sum of successful payments across methods; it is not verified revenue. `overview.simulatedPaymentValue` identifies the successful SIMULATED component.
- Platform `monthlyBookings[].revenue` remains the value of confirmed/completed bookings by booking creation month; Company `monthlyBookings[].revenue` remains the value of successful payments by payment month. Neither field establishes real revenue. These legacy fields retain their existing meaning for compatibility.
- The DATA-04 test dataset currently includes 120 successful SIMULATED payments totaling 555,000,000 VND. This is not actual revenue.
