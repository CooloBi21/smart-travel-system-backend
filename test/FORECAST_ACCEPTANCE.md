# STS-FORECAST-FINAL: nghiệm thu LOCAL TEST

## Nguồn và định nghĩa

Nguồn duy nhất là booking **tổng hợp DATA-04** trong PostgreSQL LOCAL
`smart_travel_system_v2_data03_test`. Target là số booking được **tạo** theo ngày
`created_at AT TIME ZONE 'Asia/Ho_Chi_Minh'`, tính cả COMPLETED, CANCELLED và
PENDING. Mỗi booking tính một lần, không phải số khách, departure hay doanh thu.
Các ngày không có booking chỉ được ghi 0 trong khoảng mô phỏng đã khai báo.
Không đưa dataset này sang Development/CLOUD và không diễn giải thành nhu cầu thật.

Khoảng dữ liệu: **01/07/2026–06/12/2026**, 159 ngày; 150 booking (120 COMPLETED,
20 CANCELLED, 10 PENDING); 101 ngày có booking, 58 ngày bằng 0. Chia theo thời
gian: train 103 ngày (01/07–11/10; 104 booking), validation 28 ngày
(12/10–08/11; 27 booking), holdout test 28 ngày (09/11–06/12; 19 booking).
Horizon 7 ngày, đánh giá rolling-origin mỗi tuần; mỗi origin chỉ dùng ngày trước nó.
Chọn mô hình bằng Platform validation MAE, rồi RMSE, rồi thứ tự cố định; Company
fit lại riêng theo cùng mô hình. Không chọn lại bằng holdout test.

MAE là trung bình sai số tuyệt đối theo ngày; RMSE là căn bậc hai trung bình bình
phương sai số; WAPE là tổng sai số tuyệt đối chia tổng booking thực tế trong kỳ.

## Chín cấu hình: Platform validation

Số liệu lấy từ `STS_FORECAST_VALIDATION_RESULT.json` đã nghiệm thu, làm tròn 6 chữ số.

| Cấu hình | MAE | RMSE | WAPE (%) |
|---|---:|---:|---:|
| HISTORICAL_MEAN | 0.469960 | 0.732372 | 48.736571 |
| MOVING_AVERAGE_14 | 0.471939 | 0.732796 | 48.941799 |
| MOVING_AVERAGE_28 | 0.480867 | 0.734317 | 49.867725 |
| MOVING_AVERAGE_7 | 0.489796 | 0.735402 | 50.793651 |
| SES_0.2 | 0.562219 | 0.752810 | 58.304173 |
| SEASONAL_NAIVE_7 | 0.642857 | 0.886405 | 66.666667 |
| SES_0.5 | 0.735495 | 0.880249 | 76.273589 |
| SES_0.8 | 0.981397 | 1.163793 | 101.774549 |
| NAIVE | 1.178571 | 1.426785 | 122.222222 |

Chọn **HISTORICAL_MEAN**. Validation: actual 27, predicted 28.247878.
Holdout test: MAE **1.155853**, RMSE **1.936887**, WAPE **170.336231%**;
actual 19, predicted 27.205989. NAIVE đạt MAE test 0.642857, thấp hơn mô hình
đã chọn, nhưng đó là kết quả sau khóa lựa chọn và không được dùng để chọn lại.
Sai số holdout cao; kết quả chỉ chứng minh quy trình prototype trên dữ liệu mô phỏng.

| Company | Validation MAE | Validation RMSE | Test MAE | Test RMSE | Test actual / predicted |
|---|---:|---:|---:|---:|---:|
| #1 | 0.206578 | 0.311139 | 0.175876 | 0.262273 | 2 / 3.415194 |
| #3 | 0.475754 | 0.647333 | 0.454507 | 0.822214 | 6 / 7.832660 |
| #4 | 0.425308 | 0.468064 | 0.402351 | 0.611904 | 5 / 7.980423 |
| #5 | 0.420248 | 0.511838 | 0.438498 | 0.679206 | 6 / 7.977713 |

## PostgreSQL và giao diện

Kết quả `STS_FORECAST_POSTGRES_RESULT.json`: trên snapshot READ ONLY, Platform
150 booking, expectedBookings 6.603774. Company #1: 18 / 0.792453; Company
#3, #4, #5: mỗi công ty 44 / 1.937107. Company #2: INSUFFICIENT_DATA.
Daily snapshots MATCH; 6 repository reads, 0 DB writes, 0 external API calls,
transaction ROLLED_BACK. Kiểm thử dùng compiled AnalyticsService/Repository với
pg adapter, **không phải HTTP**. HTTP authorization và UI là nghiệm thu riêng.

Kết quả đã nghiệm thu trước FINAL: Backend unit 8/8, Frontend unit 8/8,
PostgreSQL integration, Backend build, Frontend ESLint/Vite build PASS.
Browser Acceptance **10/10 do người dùng xác nhận**, bao gồm Company, Platform,
ngày, model, cảnh báo synthetic, refresh, dashboard regression, HTTP authorization
và trạng thái DISABLED. Các kết quả này không chạy lại trong FINAL.

Runtime chỉ bật khi `NODE_ENV=test` và `STS_FORECAST_ENABLED=true` trên database
test được xác minh. Ngoài điều kiện đó API trả `DISABLED` hoặc `UNAVAILABLE`.
Kỳ dự báo replay cố định **07/12–13/12/2026**; không phải dự báo realtime.
Sau Browser Acceptance, server TEST 5011 và Frontend 5173 đã ngừng phản hồi;
không thay `.env` chính thức, không reset mật khẩu Admin TEST đã đổi.

## Script và tính toàn vẹn

Ba script từ Downloads được lưu **nguyên byte** vào `test/`, chạy từ thư mục gốc
`sts-backend`; `createRequire(package.json)` dùng dependency hiện có. Các JSON
thực nghiệm vẫn nằm ngoài repo và không được commit. Script data-validation và
postgres-live chỉ kết nối `127.0.0.1` / `smart_travel_system_v2_data03_test`,
kiểm tra identity thực tế, dùng transaction READ ONLY. Script evaluation đọc
JSON offline. FINAL chỉ kiểm tra cú pháp/hash, không chạy lại thực nghiệm.

| Tệp thực nghiệm | SHA-256 |
|---|---|
| ai-forecast-data-validation.cjs | `BB32413313AAFA7B3746804A30592EA4EB42D784915F5F4DB6BD3397D733709C` |
| ai-forecast-evaluation.cjs | `78853DB97655DFB2A446E623EDFFDBA01760E235ACE212BFC1BCD0B18B830318` |
| ai-forecast-postgres-live.cjs | `2716482DB2BDAD911A1FA8EB69DD428358263242012437E0930B0C864AC4B4C3` |
| STS_FORECAST_DATA_VALIDATION.json | `D4BC8613B7F590525C72047D2468E9E5583A4130CC8FE0682BCEE37A6C6052A3` |

`dataDigest` của validation và test là
`68f0cc99e54c33c5a7b574ecdcad5e9ab3c27a26f680f79fdf49115f17eada8c`;
hai file kết quả ghi `scriptDigest` của `ai-forecast-evaluation.cjs` là
`78853db97655dfb2a446e623edffdba01760e235ace212bfc1bcd0b18b830318`.
Các hash script được kiểm tra trực tiếp trên file Downloads và bản sao trong repo.

Giới hạn: dữ liệu và review tổng hợp không đại diện cho thị trường, lịch sử chỉ
159 ngày và số booking mỗi ngày thấp. Không có đánh giá trên dữ liệu khách thật,
không dùng forecast này để cam kết sức chứa hoặc doanh thu. STS-PAY-FINAL vẫn
ON HOLD do VNPay Sandbox.
