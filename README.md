# GoFind AI Assistant — Prototype

Trợ lý AI tìm nhà thuê với ba năng lực cốt lõi chạy trên cơ chế hệ thống xác định: **Nhớ nhu cầu người dùng (Search Brief)**, **Làm trước một bước an toàn**, và **Hỏi đúng chỗ chưa rõ (tối đa 1 câu/lượt)**, đi kèm **Kế hoạch nhiệm vụ nhiều bước (DAG)** và **Đo/tối ưu token minh bạch**.

> **Tài liệu liên quan**:
> - Thiết kế kiến trúc chi tiết, sơ đồ luồng & phụ lục kế hoạch JSON nhiệm vụ mẫu: [`ARCHITECTURE.md`](./ARCHITECTURE.md)
> - Giả định, đánh đổi kỹ thuật, thứ tự ưu tiên & khai báo dùng AI: [`DECISIONS.md`](./DECISIONS.md)

---

## 1. Chạy nhanh với Docker (Yêu cầu duy nhất: Docker)

```bash
docker compose up --build
```

Sau khi container khởi chạy thành công:
- **Giao diện ứng dụng (Frontend)**: `http://localhost:3000`
- **Backend API & Healthcheck**: `http://localhost:4000/api/health`
- **Database (PostgreSQL 16 + PostGIS 3.4)**: tự động bật extension `postgis`, tạo schema `geography(Point, 4326)` + spatial index `GIST`, và **tự động import sẵn `data/sample-listings.json`** (30 tin đăng + 12 địa điểm mốc) ngay khi container khởi động để test được luôn.
- **Không mount volume ra ngoài host**: `postgres` chạy `tmpfs` (RAM) và `backend` lưu tạm trong container, nên khi `docker compose down` là xóa sạch hoàn toàn, còn mỗi lần `docker compose up` đều tự khởi tạo sẵn dữ liệu sạch mà không cần chạy thêm lệnh nào.

### Chế độ lưu trữ & chạy (`prod` vs `mock`)
- **`APP_MODE=prod` (mặc định trong `docker-compose.yml`)**: dùng **PostgreSQL + PostGIS** (`ST_Distance` tính khoảng cách ước tính tới `places` và `ST_DWithin` hỗ trợ phát hiện tin trùng theo không gian).
- **`APP_MODE=mock`** (dùng khi chạy `APP_MODE=mock docker compose up` hoặc chạy unit test offline không cần Postgres): dùng SQLite cục bộ/in-memory với fallback Haversine thuần.
- Với LLM: ứng dụng chạy được ngay ở **Chế độ Mock Model** khi chưa nhập API Key để kiểm tra toàn bộ luồng.

---

## 2. Cấu hình API Key của giám khảo (BYOK)

Prototype được **phát triển và kiểm thử chính với Google AI Studio** (`gemini-2.5-flash` qua endpoint OpenAI-compatible). Vẫn hỗ trợ OpenAI / OpenRouter / Ollama khi Base URL + model + key khớp nhau.

1. Mở tab/panel **Cài đặt Model** trên giao diện.
2. Chọn nhanh preset (mặc định đã tick **Google AI Studio**), hoặc tự nhập:
   - **Base URL** — ví dụ Google AI Studio: `https://generativelanguage.googleapis.com/v1beta/openai`; OpenAI: `https://api.openai.com/v1`; Ollama: `http://host.docker.internal:11434/v1`.
   - **Tên Model** — ví dụ `gemini-2.5-flash`, `gpt-4o-mini`, `qwen2.5:7b`.
   - **API Key** (hiển thị dạng che). Pill header **AI Trực tiếp · model** chỉ cập nhật sau khi bấm **Lưu khóa**.
3. Bấm **Kiểm tra kết nối** để xác nhận, rồi **Lưu khóa**. Bấm **Xoá khóa** bất cứ lúc nào để quay lại chế độ Mock.

**Cam kết bảo mật khóa**:
- API Key chỉ tồn tại trong **bộ nhớ RAM** của tiến trình backend.
- Tuyệt đối không ghi vào repo, cơ sở dữ liệu SQLite, file, `localStorage`, `sessionStorage`, cookie, log, thông báo lỗi hay file nhật ký JSON xuất ra.
- Khóa chỉ được gửi duy nhất tới `Base URL` mà giám khảo đã nhập.

---

## 3. Bộ công cụ cho giám khảo (Judge Toolbar)

Thanh công cụ giám khảo tích hợp trực tiếp trên giao diện gồm đủ 5 nhóm chức năng:

1. **Nạp tin đăng từ file JSON** (đúng định dạng `places` + `listings`):
   - Chế độ **Nạp thêm** (upsert theo `id`, giữ nguyên dữ liệu hiện có).
   - Chế độ **Xoá hết rồi nạp** (thay thế toàn bộ bộ dữ liệu).
2. **Quản lý phiên & state**:
   - **Phiên mới**: tạo cuộc hội thoại mới nhưng **giữ nguyên Search Brief & lịch sử tin đã xem** (phục vụ kiểm tra *"Có căn nào mới không?"*).
   - **Reset toàn bộ**: xoá sạch mọi state (hội thoại, Search Brief, lịch đã đặt, audit log, token log) và nạp lại dữ liệu mẫu mặc định.
3. **Đổi vai (`Role`)**: chuyển nhanh giữa `guest`, `renter`, và `owner` (kèm chọn `owner_id` để kiểm tra chỉ chủ của chính tin đăng mới thấy số điện thoại đầy đủ).
4. **Đặt thời điểm hiện tại (Giờ Việt Nam `+07:00`)**: áp dụng thống nhất cho chuẩn hoá ngày tiếng Việt (`"thứ 7 này"`, `"thứ 7 tuần sau"`), lọc `viewing_slots` còn trống và gắn cờ tin giá cũ (`price_updated_at > 30 ngày`).
5. **Mã nhiệm vụ (`Task ID`, vd `T1`, `T2`)**: mọi lần gọi model phát sinh sau đó được gắn vào mã này để thống kê và xuất file JSON **Nhật ký đánh giá**.

---

## 4. Các màn hình chính

- **Chat**: luồng hội thoại, thẻ tin đăng (có cờ giá cũ, số tin trùng đã gộp, khoảng cách ước tính), nút bấm nhanh lấy từ dữ liệu thật, bản nháp tin nhắn và **Thẻ xác nhận** cho phép chỉnh sửa tham số (sửa tham số bắt buộc cấp lại token xác nhận mới).
- **Search Brief**: xem toàn bộ tiêu chí cùng trạng thái (`confirmed` / `inferred` / `missing` / `stale`), nguồn và thời điểm cập nhật; hỗ trợ sửa, xác nhận hoặc xoá từng tiêu chí.
- **Kế hoạch nhiệm vụ & Nhật ký thực thi**: hiển thị DAG subtasks, trạng thái từng bước, token đã dùng so với ngân sách, Audit Log hành động cam kết và nút **Xuất JSON Nhật ký đánh giá**.
- **Cài đặt Model**: cấu hình BYOK, kiểm tra kết nối, xoá khóa, xem trạng thái Mock/Live.

---

## 5. Chạy Test tự động

Bộ unit test bao phủ các module lõi xác định: chuẩn hoá tiền & ngày tiếng Việt, cổng xác nhận (one-time token, bind hash tham số, sửa tham số phải xác nhận lại), che số điện thoại theo vai (kể cả trong mô tả), khử tin trùng & chống prompt injection.

Chạy trong container Docker:
```bash
docker compose run --rm backend npm test
```

Hoặc chạy trực tiếp trên máy có Node.js 20+:
```bash
cd backend && npm install && npm test
```

---

## 6. Cấu trúc dự kiến của dự án

```text
.
├── ARCHITECTURE.md          # Thiết kế kiến trúc, sơ đồ luồng, JSON Plan nhiệm vụ mẫu
├── DECISIONS.md             # Giả định, đánh đổi, thứ tự ưu tiên, khai báo dùng AI
├── README.md                # Hướng dẫn chạy & đánh giá
├── docker-compose.yml       # Khởi chạy toàn bộ hệ thống bằng 1 lệnh
├── data/
│   └── sample-listings.json # >= 20 tin đăng mẫu (tin trùng, giá cũ, SĐT trong mô tả, >=3 prompt injection)
├── backend/
│   ├── src/
│   │   ├── core/            # normalizer, phoneMasker, confirmationGate, injectionGuard, geo, dedupe
│   │   ├── services/        # dataService, briefStateMachine, planner, orchestrator, llmGateway
│   │   ├── routes/          # chat, brief, confirmations, judge, settings, logs
│   │   └── db/              # SQLite schema & persistence
│   └── tests/               # Unit tests bắt buộc
└── frontend/
    └── src/                 # React + Vite + Tailwind (Chat, Search Brief, Plan/Logs, Settings, Judge Toolbar)
```
