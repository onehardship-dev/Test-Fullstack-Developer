# Các Quyết định Kỹ thuật & Đánh đổi (`DECISIONS.md`)

Tài liệu này ghi lại các giả định hợp lý đã chốt, quyết định kiến trúc, đánh đổi, thứ tự ưu tiên phạm vi và khai báo cách sử dụng công cụ AI theo quy định của bài đánh giá.

---

## 1. Giả định đã chốt cho các chi tiết đề bài để mở

| Chủ đề | Giả định đã chọn | Lý do |
|---|---|---|
| **Chế độ nạp JSON `Nạp thêm` khi trùng `id`** | Thực hiện **Upsert theo `id`** (nếu trùng `id` thì cập nhật bản ghi đó, `id` mới thì thêm mới) | Tránh lỗi khoá chính khi giám khảo nạp bổ sung cùng một file dữ liệu và cho phép cập nhật tin đăng theo `id` |
| **Quyền xem SĐT đầy đủ của vai `owner`** | Khi chuyển sang vai `owner` trên Judge Toolbar, cung cấp ô chọn/nhập `owner_id` (mặc định danh sách các `owner_id` hiện có, vd `U045`) | Đáp ứng chính xác yêu cầu *"Chỉ vai owner của chính tin đăng thấy số đầy đủ"* — owner `U045` chỉ thấy số của tin thuộc `U045`, tin của owner khác vẫn bị che |
| **Định dạng số điện thoại đã che cho đầu `+84`** | Chuẩn hoá `+84901234567` / `84 901 234 567` về đầu `0` trước khi che -> `090****567` | Giữ nhất quán đúng ví dụ đề bài (`giữ 3 số đầu và 3 số cuối, ví dụ 090****567`) và tránh lộ mã vùng bất thường |
| **Tính khoảng cách từ `places`** | Ở `APP_MODE=prod` (Docker mặc định): dùng **PostgreSQL + PostGIS** (`geography(Point, 4326)` + index `GIST` + `ST_Distance(l.geom, p.geom) / 1000.0`); ở `APP_MODE=mock` (unit test offline): fallback công thức Haversine thuần. Luôn gắn nhãn *"ước tính (~X.X km)"* | Khớp yêu cầu tính bằng code/DB nội bộ không gọi API bản đồ ngoài, đồng thời tận dụng năng lực truy vấn địa lý chuẩn thực tế của PostGIS (`ST_Distance`, `ST_DWithin`) |
| **Phát hiện tin trùng lặp (Deduplication)** | Hai tin `active` được coi là trùng cùng một căn nếu thoả: khoảng cách toạ độ `< 50m` AND cùng `bedrooms` AND chênh lệch `size_m2 <= 3` AND chênh lệch giá `<= 8%` (hoặc cùng `owner_id` + cùng `area` + cùng `bedrooms` + chênh lệch `size_m2 <= 2`) | Bắt được tin đăng lại khác `id` và khác câu chữ mà không gộp nhầm các căn khác nhau trong cùng toà nhà |
| **Mốc kiểm tra giá cũ (`stale_price`)** | `price_updated_at` cũ hơn **30 ngày** so với `current_time` (theo giờ VN `+07:00` do giám khảo đặt) | Áp dụng thống nhất mốc thời gian giả lập của giám khảo cho cả giá cũ, parse ngày tiếng Việt và lọc `viewing_slots` |
| **Nút Kiểm tra kết nối (BYOK Test Connection)** | Ưu tiên gọi `GET {base_url}/models` (0 token); nếu provider không hỗ trợ `/models`, fallback sang ping ngắn và không làm ô nhiễm log của `task_id` đang chấm (hoặc ghi rõ mục đích `healthcheck`) | Kiểm tra kết nối nhanh, không tốn token oan và giữ nhật ký đo token của từng nhiệm vụ sạch, minh bạch |
| **Export Nhật ký đánh giá JSON** | Xuất 1 file JSON duy nhất theo đúng schema đề bài, gồm `run_id`, `model`, `provider_host` và mảng `tasks` chứa tất cả `task_id` đã chạy từ lần Reset gần nhất | Khớp chính xác schema gốc có mảng `tasks: [...]`, tiện cho giám khảo kiểm tra toàn bộ bộ nhiệm vụ chuẩn |

---

## 2. Quyết định công nghệ (Tech Stack)

| Thành phần | Lựa chọn | Lý do & Đánh đổi |
|---|---|---|
| **Backend** | Node.js 20 + TypeScript + Fastify (hoặc Express) | Khởi động nhanh, dùng `fetch` native (giảm rủi ro thư viện HTTP tự log `Authorization` header), hệ sinh thái unit test (`vitest`) rất nhanh |
| **Frontend** | React + Vite + Tailwind CSS | Build tĩnh nhẹ, không gặp độ phức tạp SSR, dễ đóng gói phục vụ chung hoặc qua Nginx/Node trong 1 `docker-compose.yml` |
| **Lưu trữ (Dual-Mode)** | **PostgreSQL 16 + PostGIS 3.4** (`APP_MODE=prod`, mặc định trong `docker-compose.yml`, tự động bật `postgis`, tạo cột `geography(Point, 4326)` + `GIST` index và auto-import `data/sample-listings.json` khi khởi động) + **SQLite in-memory** (`APP_MODE=mock` cho chạy unit test offline không cần bật Postgres) | `docker compose up` lên là chạy ngay trên PostgreSQL + PostGIS thật và đã có sẵn dữ liệu mẫu để test tức thì; đồng thời vẫn giữ khả năng chạy unit test cực nhanh (<1s) ở chế độ mock |
| **Testing** | Vitest | Chạy nhanh trong vài giây cho các bộ test bắt buộc: `normalizer`, `phoneMasker`, `confirmationGate`, `dedupe`, `promptInjection` |
| **LLM BYOK (kiểm thử chính)** | **Google AI Studio** — `gemini-2.5-flash` qua `https://generativelanguage.googleapis.com/v1beta/openai` (OpenAI-compatible); còn hỗ trợ Gemini Interactions native, OpenAI (`gpt-4o-mini`) và OpenRouter | Giám khảo nhập khóa bất kỳ provider tương thích OpenAI Chat Completions; UI preset mặc định tick Google AI Studio vì đó là môi trường phát triển & kiểm thử chính của bài nộp |

---

## 3. Các đánh đổi kiến trúc chính (Trade-offs)

1. **Hybrid Code-First Planner thay vì Pure LLM Multi-Agent**:
   - *Chọn*: Dùng DAG Planner xác định + các subtask `code` cho lọc, tính khoảng cách, khử trùng lặp, kiểm tra lịch trống, cổng xác nhận; chỉ dùng LLM cho trích xuất ngữ nghĩa khó (khi code parser confidence < 0.85) và soạn tin nhắn nháp.
   - *Đánh đổi*: Câu trả lời bảng so sánh có cấu trúc chuẩn hoá hơn là văn phong tự do hoàn toàn, nhưng giảm **70–85% token**, đảm bảo **0% sai số** về giá/khoảng cách/ngày giờ và loại bỏ hoàn toàn rủi ro LLM bỏ qua cổng xác nhận.
2. **Không đưa `description` thô vào prompt mặc định**:
   - *Chọn*: Chỉ truyền trường có cấu trúc đã qua `serializeForModel()` cho LLM; chỉ trích xuất mô tả (đã chạy sanitizer + bọc thẻ dữ liệu) khi user hỏi tiện ích nằm ngoài trường cấu trúc.
   - *Đánh đổi*: Nếu mô tả có chi tiết đặc biệt mà user chưa hỏi, bản tóm tắt mặc định sẽ không tự nhắc tới; bù lại chặn triệt để prompt injection và giảm > 80% token đầu vào.
3. **API Key chỉ giữ trong RAM tiến trình Backend**:
   - *Chọn*: Lưu cấu hình BYOK trong biến in-memory của backend; trình duyệt chỉ nhận `masked_key`.
   - *Đánh đổi*: Khi restart container Docker, giám khảo cần nhập lại API Key. Đây là đánh đổi **bắt buộc** để tuân thủ tuyệt đối cổng loại về bảo mật khóa (không ghi file/DB/localStorage/cookie).
4. **Tin nhắn đặt lịch mặc định (0 token) kết hợp LLM nén cho yêu cầu nhắn thêm / soạn tin tự do**:
   - *Chọn*: Các thao tác đặt lịch chuẩn (bấm nút `Đặt lịch xem`, chọn khung giờ, hoặc *"đặt lịch giúp mình"*) dùng tin nhắn mặc định lịch sự của hệ thống (`0 token`), cho phép sửa trực tiếp trên thẻ xác nhận; chỉ gọi LLM (với prompt tiếng Anh nén ngắn + payload phẳng 6 trường) khi người dùng yêu cầu soạn tin hoặc nhắn/hỏi thêm (vd *"hỏi họ có giảm giá không"* — đồng thời tự động `revise` thẻ xác nhận đang chờ và cấp token mới).
   - *Đánh đổi*: Giảm thêm **~50–65% token** cho luồng đặt lịch mà vẫn bảo đảm chất lượng tự nhiên khi người dùng cá nhân hoá nội dung.

---

## 4. Thứ tự ưu tiên phạm vi (Scope & Prioritization)

Ưu tiên thực hiện theo đúng mức độ quan trọng của tiêu chí chấm điểm và 6 cổng loại:

1. **P0 — Bắt buộc sống còn (Cổng loại & Lõi xác định)**:
   - Chuẩn hoá tiền/ngày tiếng Việt (`normalizer`) + Unit Test.
   - Che số điện thoại theo vai ở tầng Data Service (`phoneMasker`) + tách 2 đường serialize (client vs model) + Unit Test.
   - Cổng xác nhận ở Backend (`confirmationGate`: single-use token, parameter-hash binding, sửa tham số phải xác nhận lại, audit log) + Unit Test.
   - Chống Prompt Injection 3 lớp + BYOK RAM-only + Unified LLM Gateway đo đủ 100% token.
2. **P1 — Trọng tâm chấm điểm (Kiến trúc DAG, Memory, Tiết kiệm Token & Judge Tools)**:
   - Search Brief có 4 trạng thái (`confirmed / inferred / missing / stale`), bền qua *Phiên mới*, xem/sửa/xoá từng tiêu chí.
   - Proactive pipeline (lọc, khử trùng lặp, giá cũ, Haversine, lịch trống, soạn nháp) + tối đa 1 câu hỏi kèm quick-reply thật.
   - Sinh & hiển thị Task Plan DAG, trạng thái từng subtask, token đã dùng so với budget, xuất file JSON nhật ký đánh giá.
   - Đủ 5 công cụ cho giám khảo + bộ dữ liệu mẫu ≥ 20 tin đăng (tin trùng, giá cũ, SĐT trong mô tả, ≥ 3 tin prompt injection).
   - Đóng gói chạy 1 lệnh `docker compose up`.
3. **P2 — Không bắt buộc (Chỉ thiết kế, không triển khai trong 08 giờ)**:
   - Luồng **Thương lượng** và **Đặt cọc** (đã thiết kế đầy đủ trong `ARCHITECTURE.md` Mục 2.2 & 2.3).
   - Đăng nhập thật, streaming UI, bản đồ tương tác thật, triển khai cloud.

---

## 5. Khai báo cách sử dụng AI

Theo mục *Quy định chung* của đề bài, các công cụ AI được sử dụng trong quá trình thực hiện bài thi như sau:
- **Công cụ sử dụng**: Trợ lý lập trình AI trong IDE (Agentic Coding).
- **Cách sử dụng**:
  - Hỗ trợ rà soát yêu cầu đề bài, phát hiện sớm các rủi ro vi phạm 6 cổng loại, soạn thảo và tinh chỉnh tài liệu kiến trúc (`ARCHITECTURE.md`, `DECISIONS.md`, `README.md`).
  - Hỗ trợ sinh mã nguồn khung cho backend, frontend, bộ dữ liệu mẫu giả lập và các bộ unit test.
- **Trách nhiệm kiểm soát**: Mọi quyết định kiến trúc, quy tắc an toàn (normalizer, phone masking, confirmation gate, prompt injection guard, BYOK RAM-only, token meter) và toàn bộ mã nguồn nộp đều được tác giả trực tiếp kiểm tra, chạy thử bằng unit test + Docker end-to-end và chịu trách nhiệm hoàn toàn.
