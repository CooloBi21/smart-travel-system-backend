# STS-AI-RECOMMENDATION-FINAL

## Phạm vi và công thức

Giữ nguyên thuật toán và API; lượt hoàn thiện này chỉ sửa UX, bổ sung test và gom
script kiểm chứng đã có vào `test/`. Không chỉnh Chatbot, Booking, Payment hay dữ liệu.

- RuleBasedScore = 0.20 Preference + 0.30 Budget + 0.20 Duration +
  0.15 Destination + 0.10 History + 0.05 Behavior.
- ConstraintFactor = 0.5 + 0.25 × (BudgetScore + DurationScore).
- FinalScore = 0.8 × RuleBasedScore + 0.2 × SemanticScore × ConstraintFactor.
- Điểm thành phần và điểm cuối nằm trong [0, 1]; giao diện hiển thị trên 100.
  Đây là điểm xếp hạng, không phải xác suất hài lòng hoặc phần trăm tiêu chí đạt.
- Hòa điểm: popularity giảm dần, sau đó tourId tăng dần. Frontend không đổi thứ tự.

Candidate phải thuộc công ty ACTIVE, tour PUBLISHED, có departure SCHEDULED
trong tương lai và còn chỗ theo repository hiện có. Loại tour đã COMPLETED của
khách trước khi chọn Top K. Giá đối chiếu là minPrice, không phải báo giá mọi lịch.

Gemini `gemini-embedding-001` tạo vector 768 chiều: tour dùng RETRIEVAL_DOCUMENT,
hồ sơ dùng RETRIEVAL_QUERY. Cosine là tích vô hướng chia tích độ dài hai vector;
STS chặn kết quả về [0, 1], trả 0 khi vector rỗng, khác chiều hoặc có độ dài 0.
Cache tour theo tourId, model và SHA-256 nội dung. Khi provider không cấu hình
hoặc lỗi, dùng RULE_BASED_HYBRID_FALLBACK; khi có embedding, dùng
AI_EMBEDDING_HYBRID (version 3.0).

Cold start vẫn xếp hạng candidate hợp lệ bằng điểm mặc định và tie-break hiện có,
không bịa sở thích. Metadata personalized cho biết có tín hiệu cá nhân hóa hay không.

## Soft constraints và bộ lọc

Sở thích là ưu tiên mềm: tour lệch điểm đến/ngân sách/thời lượng vẫn có thể đứng cao
nhờ các tiêu chí khác. Frontend đối chiếu response tour với preferences đã lưu,
không đối chiếu bản nháp form, không lọc Top 10 và không thay đổi scoring.
Thiếu preferences thì thông báo không đối chiếu được; thiếu giá/thời lượng/điểm đến
thì không coi là đã khớp. Lưu thành công tải lại cả gợi ý và preferences.

`/explore` đã lọc catalog public theo điểm đến, minPrice và nhóm thời lượng
(tối đa 3 ngày, 4–6 ngày, từ 7 ngày). Đây không phải lọc đúng N ngày, không tự
áp dụng preferences từ Recommendation và không bảo đảm mọi departure có cùng giá.
Không triển khai chế độ hard-filter mới trong task này.

## Bằng chứng đã nghiệm thu trước task

Các số sau do người dùng cung cấp và chấp nhận; không chạy lại Gemini trong lượt này.
Đây là retrospective masked holdout trên synthetic dataset, không phải temporal
backtest hoặc ground truth của khách thật. Bộ đánh giá bỏ lịch sử/review, favorite,
behavior của target; bỏ preferences hiện tại và global popularity. Catalog hiện tại
không phải snapshot lịch sử nên không được suy diễn thành backtest đầy đủ.

34/40 khách có target hợp lệ, 15 candidates, 49 Gemini requests, 0 DB writes.
Ordered Top 5 đổi ở 22/34 khách. Full-profile check: 40/40, 33 ordered Top 5 khác
nhau, loại 105 cặp customer/tour đã hoàn thành. Cold start, provider fallback,
website và persistence đã nghiệm thu (10 run gần nhất có 10 items/run).

| Metric | Rule-based | Hybrid |
|---|---:|---:|
| Precision@3 | 0.058824 | 0.068627 |
| Recall@3 | 0.176471 | 0.205882 |
| NDCG@3 | 0.092086 | 0.106792 |
| Precision@5 | 0.076471 | 0.064706 |
| Recall@5 | 0.382353 | 0.323529 |
| NDCG@5 | 0.173021 | 0.154882 |
| Precision@10 | 0.058824 | 0.061765 |
| Recall@10 | 0.588235 | 0.617647 |
| NDCG@10 | 0.241562 | 0.251663 |

Hybrid không luôn tốt hơn rule-based, đặc biệt @5 trong tập này. Không tune trọng
số theo tập evaluation này. Nhãn tổng hợp, ít candidates và tính tương đồng giữa
các fixture giới hạn khả năng suy rộng ra người dùng thực tế.

## Chạy script từ repository

Từ `sts-backend`, build trước khi chạy script cần `dist`:

```powershell
npm run build
node test/ai-recommendation-scoring.test.cjs
node test/ai-recommendation-hybrid-evaluation-v2.cjs --self-test
```

Chỉ khi cần kiểm chứng lại LOCAL (không cần cho thay đổi UX):

```powershell
node test/ai-recommendation-hybrid-evaluation-v2.cjs --plan
node test/ai-recommendation-personalization-check.cjs --local-readonly
```

Hai script trên cố định host 127.0.0.1, database smart_travel_system_v2_data03_test;
xác minh database và địa chỉ server/client trên connection thực tế, dùng READ ONLY
REPEATABLE READ. Credentials lấy từ môi trường/.env LOCAL; không có credentials
hardcode. Persistence/cache trong đánh giá được thay bằng bộ nhớ, không ghi DB.

Hai lệnh live dưới đây cần chủ động phê duyệt chi phí và GEMINI_API_KEY trong
environment của terminal; không đặt key trong command line, tài liệu hoặc source:

```powershell
node test/ai-recommendation-embedding-live.cjs --live-synthetic
node test/ai-recommendation-hybrid-evaluation-v2.cjs --live-synthetic
```

Embedding live chỉ dùng câu tổng hợp, không đọc DB. Evaluation live chỉ đọc fixture
LOCAL đã định danh rồi đóng connection, giới hạn số request bằng candidates +
profiles, không gửi raw customer text. Không tự chạy live khi nghiệm thu UI.
Ba script này được đưa từ Downloads vào repo, giữ nguyên logic đã nghiệm thu.

## Kiểm chứng lượt hoàn thiện UX

- Backend build PASS; scoring 12/12 PASS; metric/masking self-test PASS.
- Node syntax check cho cả bốn script PASS.
- Frontend lint/build PASS; test đối chiếu sở thích 6/6 PASS:
  `node --test test/recommendation-comparison.test.mjs` từ `sts-frontend`.
- Không gọi Gemini; không gọi endpoint tạo recommendation run, không ghi database.
- Frontend LOCAL 5173 gọi API 5011; Health xác nhận database DATA-03 test.
- Browser automation NOT RUN: không có browser tool hoặc Playwright/Puppeteer
  trong frontend. Không coi HTTP tải được trang là Browser Acceptance.

Bi kiểm tra tại `http://localhost:5173/recommendations`, tài khoản Customer test hiện có:

1. Lưu điểm đến, ngân sách 1–3 triệu, 3 ngày; đọc thông tin ưu tiên mềm và điểm số.
2. Đối chiếu thẻ có lệch điểm đến, giá hoặc ngày; các lệch phải hiện riêng.
3. Sửa form nhưng chưa lưu: nhãn vẫn theo sở thích đã lưu; lưu rồi refresh kiểm tra lại.
4. Sang Khám phá, chọn bộ lọc; kiểm tra nhóm ngày và giá khởi điểm đúng nhãn.
5. Kiểm tra mobile, mở chi tiết tour và quay lại; chữ không chồng lấn.

Thao tác của người dùng có thể PATCH preferences, tạo recommendation run/cache và
gọi provider theo cấu hình hiện có. Chỉ dùng môi trường test; đây không phải các
thao tác đã được agent thực thi trong lượt này.

## Danh sách đề xuất stage sau nghiệm thu

Backend: chỉ bốn `test/ai-recommendation-*.cjs` nêu trên và tài liệu này.
Scoring test đã tồn tại untracked trước task, được rà soát và chạy, không viết lại.
Frontend: `src/pages/customer/RecommendationPage.jsx`,
`src/pages/customer/customer-pages.css`, `src/pages/customer/recommendation-comparison.js`,
`test/recommendation-comparison.test.mjs`.

Không stage các file DATA/CLOUD, `.bak`, `.env`, fixture, `dist`, `node_modules`
hoặc file khác. Chưa stage, commit, push, deploy; không tự chuyển sang Sentiment.
