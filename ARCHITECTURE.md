# GoFind AI Assistant — Kiến trúc Hệ thống (`ARCHITECTURE.md`)

Tài liệu này mô tả thiết kế kiến trúc hệ thống cho **GoFind AI Assistant** — trợ lý AI hỗ trợ tìm nhà thuê với ba năng lực cốt lõi được đảm bảo bằng cơ chế hệ thống xác định (*deterministic system mechanisms*): **Nhớ người dùng**, **Làm trước một bước**, và **Hỏi đúng chỗ chưa rõ**, đồng thời tối ưu **kế hoạch nhiều bước (DAG)** và **chi phí token**.

---

## 0. Kiến trúc tổng thể & Sơ đồ luồng

Hệ thống áp dụng kiến trúc **Code-First Hybrid Orchestrator**: toàn bộ nghiệp vụ tính toán, lọc, khử trùng lặp, chuẩn hoá tiền/ngày, che số điện thoại, chặn prompt injection và cổng xác nhận chạy bằng **code xác định (0 token)**. LLM chỉ được gọi qua một **Unified LLM Gateway** duy nhất cho các tác vụ thực sự cần ngôn ngữ tự nhiên (trích xuất yêu cầu mơ hồ, soạn tin nhắn tự nhiên, tổng hợp câu trả lời ngắn).

```mermaid
flowchart TD
    U[User / Judge UI] -->|Message, Quick-Reply, Role, Mock Time, Task ID| API[Backend API Layer]
    API --> PRE[Deterministic Pre-processor\nNormalizer VN Money/Date + Short-Ref Resolver]
    PRE --> MEM[(Memory & Search Brief Store\nPostgreSQL + PostGIS / SQLite Mock)]
    PRE --> PLAN[Task Planner & DAG Executor]

    PLAN -->|Code Subtasks: 0 Token| DS[Data Service\nFilter, Dedupe, Stale Price, Haversine\nPhone Masker & Injection Sanitizer]
    DS -->|Serialized Safe View\nPhone Always Masked| LLM[Unified LLM Gateway & Token Meter\nBYOK RAM-Only / Mock Mode]
    PLAN -->|LLM Subtasks| LLM

    LLM --> CLAR[Clarification Engine\n5 Ambiguity Types + Risk x Confidence]
    DS --> CLAR

    CLAR -->|Read / Draft Safe Results| RESP[Response Composer\nCards + Quick Replies + Max 1 Question]
    CLAR -->|Commitment Action\nBook Viewing / Send Message| GATE[Backend Confirmation Gate\nOne-Time Token bound to Param Hash]

    GATE -->|Pending Confirmation Card| RESP
    U -->|Confirm with Token\nor Edit Params -> Re-issue Token| GATE
    GATE -->|Valid Token + Exact Params| EXEC[Action Executor]
    EXEC --> AUDIT[(Immutable Audit Log)]
    LLM --> LOG[(Evaluation Token Log\nper task_id / turn / agent)]
```

---

## 1. Nhớ user (User Memory & Search Brief)

### 1.1 Phân tầng bộ nhớ

| Tầng bộ nhớ | Chứa gì | Tồn tại bao lâu (TTL) | Lưu ở đâu | Ai được ghi | Ai được đọc |
|---|---|---|---|---|---|
| **L1 — Turn Working State** | Bản phân tích câu hiện tại, danh sách thẻ vừa hiển thị (`last_shown_ids`), bản đồ vị trí `"căn thứ 1/2/3"`, `pending_question`, `pending_conflict`, `active_plan_id` | Trong phiên hội thoại (reset khi bấm *Phiên mới*) | Bảng `sessions` (PostgreSQL `prod` / SQLite `mock`) | Orchestrator, Short-Ref Resolver, Clarification Engine | Orchestrator, Short-Ref Resolver, Response Composer |
| **L2 — Compact Session Context** | Tóm tắt siêu gọn tối đa 2 lượt hội thoại gần nhất (không lưu full prompt/tin đăng), `current_stage` (giai đoạn hành trình) | Trong phiên hội thoại (reset khi bấm *Phiên mới*) | PostgreSQL (`messages`, chỉ lấy 2 lượt cuối cho context) | Orchestrator | UI (xem lịch sử đầy đủ), Orchestrator (chỉ trích xuất 2 lượt gần nhất dạng nén) |
| **L3 — Persistent Search Brief** | Nhu cầu thuê nhà có cấu trúc của người dùng (khu vực, ngân sách, số PN, thú cưng, điểm mốc khoảng cách, khung giờ ưa thích) kèm `status`, `source`, `updated_at` | Bền vững qua nhiều phiên (**giữ nguyên khi bấm Phiên mới**, chỉ xoá khi bấm *Reset toàn bộ* hoặc user tự xoá) | PostgreSQL (`search_briefs`) | Brief State Machine (từ chat), User trực tiếp qua UI Search Brief | Orchestrator, Data Service (Filter/Ranker), Planner, LLM Gateway (bản nén JSON), UI |
| **L4 — Interaction & Seen Memory** | `seen_listing_ids`, `last_search_at`, `shortlisted_ids`, `dismissed_ids`, lịch đã đặt (confirmed bookings) | Bền vững qua nhiều phiên (chỉ xoá khi *Reset toàn bộ*) | PostgreSQL (`user_interactions`, `bookings`) | Orchestrator, Action Executor | Data Service (để trả lời *"Có căn nào mới không?"*), Planner, UI |
| **L5 — Audit & Telemetry Store** | Audit log hành động cam kết, token usage log theo `task_id` | Bền vững cho đến khi *Reset toàn bộ* | PostgreSQL (`audit_logs`, `token_logs`) | Confirmation Gate / Action Executor, Unified LLM Gateway (**append-only**) | Judge/Admin Export API, Task Log UI (không bao giờ cấp vào prompt LLM) |

### 1.2 Cấu trúc Search Brief

Mỗi tiêu chí trong `Search Brief` là một object độc lập có vòng đời rõ ràng:

```json
{
  "user_id": "default_user",
  "version": 4,
  "updated_at": "2026-12-17T13:35:00+07:00",
  "criteria": {
    "areas": {
      "value": ["Bình Thạnh", "Phú Nhuận"],
      "status": "confirmed",
      "source": "user_message:turn_1",
      "updated_at": "2026-12-17T13:35:00+07:00",
      "confirmed_at": "2026-12-17T13:35:00+07:00"
    },
    "max_price_vnd": {
      "value": 12000000,
      "status": "confirmed",
      "source": "user_message:turn_1",
      "updated_at": "2026-12-17T13:35:00+07:00",
      "confirmed_at": "2026-12-17T13:35:00+07:00"
    },
    "bedrooms": {
      "value": 2,
      "status": "confirmed",
      "source": "user_message:turn_1",
      "updated_at": "2026-12-17T13:35:00+07:00",
      "confirmed_at": "2026-12-17T13:35:00+07:00"
    },
    "pet_policy": {
      "value": "cat_ok",
      "status": "confirmed",
      "source": "user_message:turn_1",
      "updated_at": "2026-12-17T13:35:00+07:00",
      "confirmed_at": "2026-12-17T13:35:00+07:00"
    },
    "commute_target": {
      "value": { "place_id": "P01", "label": "Chợ Bến Thành (Quận 1)" },
      "status": "confirmed",
      "source": "user_message:turn_1",
      "updated_at": "2026-12-17T13:35:00+07:00",
      "confirmed_at": "2026-12-17T13:35:00+07:00"
    },
    "viewing_date": {
      "value": "2026-12-19",
      "status": "inferred",
      "source": "normalizer:thứ 7 này",
      "updated_at": "2026-12-17T13:35:00+07:00",
      "confirmed_at": null
    },
    "move_in_date": {
      "value": null,
      "status": "missing",
      "source": null,
      "updated_at": null,
      "confirmed_at": null
    }
  },
  "pending_conflicts": []
}
```

**Định nghĩa 4 trạng thái tiêu chí**:
- `confirmed`: Người dùng tuyên bố tường minh hoặc bấm xác nhận / chỉnh sửa trực tiếp trên UI Search Brief.
- `inferred`: Hệ thống suy luận tạm (ví dụ suy ra khu vực gần chỗ làm, hoặc giả định `viewing_time` từ khung giờ trống phổ biến, hoặc giá trị mơ hồ đã làm rõ tạm). Mọi giá trị `inferred` phải được hiển thị rõ cho người dùng biết và cho phép sửa ngay.
- `missing`: Chưa có dữ liệu.
- `stale`: Tiêu chí đã cũ theo thời gian mock `current_time`:
  - Tiêu chí thời điểm (`viewing_date`) đã lùi về quá khứ so với `current_time` -> tự động đánh dấu `stale`.
  - Tiêu chí nhu cầu tổng quát (`areas`, `max_price_vnd`, ...) không được chạm/xác nhận trong > 30 ngày so với `current_time` -> đánh dấu `stale` để hệ thống xác nhận nhanh khi người dùng quay lại.

### 1.3 Giải nghĩa câu ngắn dựa trên State

Xử lý hoàn toàn bằng **Code Resolver** trước khi gọi LLM:
- **`"Có căn nào mới không?"`** (phiên mới hoặc quay lại sau khi nạp thêm tin):
  - Đọc `L3 (Search Brief)` để lấy lại bộ tiêu chí hiện có (`areas`, `max_price_vnd`, `bedrooms`, `pet_policy`) — **không hỏi lại từ đầu**.
  - Đọc `L4 (seen_listing_ids, last_search_at)` và so với `listings.posted_at` + tập ID tin khớp tiêu chí hiện tại.
  - Trả về danh sách tin khớp có `id NOT IN seen_listing_ids` hoặc `posted_at > last_search_at`. Nếu không có tin mới, báo rõ *"Không có căn mới hơn so với lần xem gần nhất"* và hiển thị lại top căn hiện có kèm gợi ý nới tiêu chí.
- **`"Căn thứ 2 đi"` / `"Chọn căn đầu tiên"` / `"Căn rẻ nhất"`**:
  - Đọc `L1 (last_shown_ids)` — mảng thứ tự chính xác các tin đăng đã hiển thị ở lượt gần nhất (`index = 1` cho `"căn thứ 2"`).
  - Đọc `L1 (pending_question)` để biết user đang chọn căn để làm gì (so sánh, xem lịch trống, đặt lịch xem nhà, hay soạn tin).
  - Nếu `last_shown_ids` rỗng hoặc độ dài < số thứ tự user gọi -> phân loại thành **Tham chiếu không rõ (`ambiguous_reference`)** và hỏi kèm nút bấm nhanh chọn từ `L4 (shortlisted_ids)`.

### 1.4 Xử lý mâu thuẫn & Quy tắc `inferred` -> `confirmed`

1. **Khi thông tin mới mâu thuẫn với tiêu chí đã `confirmed`**:
   - Ví dụ: `max_price_vnd` đang là `12.000.000 (confirmed)`, lượt sau user nói *"tìm thêm căn tầm 16 triệu"* hoặc *"ngân sách tối đa 9 củ thôi"*.
   - Hệ thống **không tự ý ghi đè âm thầm** (trừ khi user nói câu lệnh thay đổi tường minh như *"đổi ngân sách lên 16 triệu"*).
   - Hệ thống giữ nguyên giá trị cũ trong `criteria`, ghi bản ghi vào `pending_conflicts = [{ field, old_value, new_value, detected_at }]`, và hỏi người dùng bằng câu hỏi nêu rõ **cả 2 giá trị** kèm nút bấm nhanh: `[Giữ tối đa 12 triệu]`, `[Đổi thành 16 triệu]`, `[Tìm cả khoảng 12–16 triệu]`.
2. **Giá trị `inferred` có bao giờ tự thành `confirmed` không?**
   - **KHÔNG BAO GIỜ.** Đây là bất biến (*invariant*) được ép cứng trong `BriefStateMachine` bằng code.
   - `inferred` chỉ chuyển sang `confirmed` qua 3 nguồn tường minh: (a) User trả lời xác nhận/bấm chip xác nhận giả định, (b) User sửa/bấm nút Confirm trên UI Search Brief, (c) User bấm xác nhận trên Confirmation Card có chứa giá trị đó.

### 1.5 Bảo vệ PII & Quyền kiểm soát bộ nhớ của người dùng

- **Dữ liệu cấm lưu vào bộ nhớ dài hạn và cấm gửi cho LLM**:
  - Số điện thoại đầy đủ (của chủ nhà lẫn người dùng — nếu user lỡ gõ SĐT vào chat, pre-processor che ngay thành `090****567` trước khi lưu `messages` hoặc gửi model).
  - CCCD/CMND, số tài khoản ngân hàng, mã OTP, địa chỉ nhà riêng nhạy cảm, và **API Key của giám khảo**.
- **Quyền của người dùng**:
  - Trên panel **Search Brief**, user nhìn thấy đầy đủ giá trị, badge trạng thái (`confirmed` / `inferred` / `missing` / `stale`), nguồn và thời điểm cập nhật.
  - User có thể **Sửa inline**, **Xác nhận (`inferred -> confirmed`)**, hoặc **Xoá từng tiêu chí** (chuyển về `missing`).
  - Nút **Phiên mới**: xoá `L1 + L2`, giữ nguyên `L3 + L4`.
  - Nút **Reset toàn bộ**: xoá sạch `L1..L5` và đưa dữ liệu về trạng thái ban đầu.

---

## 2. Làm trước một bước (Proactive Safe Execution)

### 2.1 Những việc an toàn hệ thống tự làm sẵn mỗi lượt trước khi hỏi

Trước khi đặt bất kỳ câu hỏi nào cho người dùng, Orchestrator tự động chạy chuỗi tác vụ an toàn bằng code (và tối đa 1 bước soạn nháp):
1. **Chuẩn hoá**: parse tiền (`12 triệu`, `10 củ`, `1 tỏi 2`) và ngày (`thứ 7 này`, `thứ 7 tuần sau`) dựa trên `current_time` (+07:00).
2. **Tìm & Lọc**: lọc tin `status === 'active'` theo `Search Brief`, gắn cờ cảnh báo **giá cũ** (`current_time - price_updated_at > 30 ngày`).
3. **Khử tin trùng (Deduplication)**: phát hiện cùng một căn đăng nhiều lần (khác `id`, khác câu chữ) dựa trên tổ hợp tín hiệu: khoảng cách toạ độ `< 50m`, cùng `bedrooms`, `|size_m2_a - size_m2_b| <= 3`, `|price_a - price_b| / max_price <= 0.08`, hoặc trùng `owner_id` + cùng `area` + cùng `bedrooms`/`size_m2`. Gộp vào một nhóm (`duplicate_ids`), chọn bản ghi cập nhật gần nhất làm đại diện.
4. **Tính khoảng cách & Xếp hạng**: tính khoảng cách Haversine từ `places` (ghi rõ **ước tính đường chim bay / khoảng cách ước tính**), chấm điểm đa tiêu chí, chọn Top-3.
5. **Lấy lịch trống (`viewing_slots`)**: lọc các slot còn trống lớn hơn `current_time` và khớp ngày mong muốn (nếu có).
6. **Soạn nháp sẵn**: nếu user có ý định đặt lịch hoặc liên hệ, tự động tạo **bản nháp tin nhắn** cho chủ nhà và chuẩn bị sẵn **Thẻ xác nhận (Pending Confirmation)** thay vì hỏi trống *"Bạn muốn mình soạn tin nhắn không?"*.

### 2.2 Phân tầng rủi ro hành động & Vị trí cổng chặn

| Tầng rủi ro | Ví dụ hành động | Tự làm hay phải xác nhận? | Cổng chặn ở module nào |
|---|---|---|---|
| **Tầng 0 — Đọc (`READ`)** | Tìm tin, lọc, khử trùng lặp, tính khoảng cách, kiểm tra giá cũ, xem `viewing_slots` | **Tự làm hoàn toàn** | `DataService` (áp dụng `PhoneMasker` theo role & luôn che trước khi gửi model) |
| **Tầng 1 — Nháp (`DRAFT`)** | Soạn tin nhắn mẫu cho chủ nhà, tạo bảng so sánh, dự thảo lịch xem nhà | **Tự làm sẵn** (chỉ lưu nháp nội bộ, chưa gửi ra ngoài) | `DraftService` (không có side-effect bên ngoài) |
| **Tầng 2 — Cam kết với bên thứ ba (`COMMITMENT`)** | Đặt lịch xem nhà chính thức (`book_viewing`), gửi tin nhắn cho chủ nhà (`send_owner_message`) | **BẮT BUỘC XÁC NHẬN** qua thẻ xác nhận hiện đủ tham số | **`ConfirmationGate` (Backend)** — cấp `confirm_token` dùng 1 lần gắn với `SHA-256(canonical_params)`. Sửa bất kỳ tham số nào -> huỷ token cũ, bắt buộc tạo token mới và xác nhận lại. Mọi lần thực thi ghi `AuditLog`. |
| **Tầng 3 — Tài chính / Pháp lý (`FINANCIAL_LEGAL`)** | Chuyển tiền đặt cọc, ký hợp đồng thuê nhà, đồng ý điều khoản phạt cọc | **CHẶN CỨNG TỰ ĐỘNG** — không có tool tự thực thi trong Agent; yêu cầu luồng xác thực đa bước ngoài AI + cảnh báo pháp lý | **`PolicyEngine` (Backend)** — hard-deny ở tầng thực thi tool, từ chối mọi yêu cầu từ cả LLM lẫn prompt injection |

> **Nguyên tắc sống còn**: LLM **không bao giờ** có quyền gọi trực tiếp `book_viewing` hay `send_owner_message`. Công cụ duy nhất mà Planner/Orchestrator gọi ở bước cuối là `create_confirmation_request` (chỉ tạo bản ghi `PENDING` và trả thẻ xác nhận về UI). Chỉ endpoint `POST /api/confirmations/:id/confirm` nhận trực tiếp hành động click của người dùng kèm `confirm_token` hợp lệ mới kích hoạt `ActionExecutor`.

### 2.3 Bước chuẩn bị mặc định theo 5 giai đoạn hành trình

| Giai đoạn | Tín hiệu nhận biết | Bước hệ thống tự làm sẵn trước khi hỏi | Câu hỏi duy nhất (nếu cần) |
|---|---|---|---|
| **1. Khám phá (`discovery`)** | Mới vào, thiếu ≥ 1 tiêu chí lọc chính hoặc mới nêu nhu cầu rộng | Nếu đã có ít nhất 1 tiêu chí (vd khu vực hoặc giá), tự chạy lọc sơ bộ + thống kê số tin & khoảng giá thực tế | Hỏi 1 tiêu chí chặn quan trọng nhất kèm quick-reply từ phân bố dữ liệu thật |
| **2. Shortlist (`shortlist`)** | Đã đủ tiêu chí cơ bản, có danh sách ứng viên | Lọc, khử trùng lặp, đánh dấu giá cũ, tính khoảng cách ước tính tới điểm mốc, chọn Top-3 và dựng bảng so sánh | Hỏi chọn căn muốn đi xem hoặc xác nhận giả định còn lại |
| **3. Liên hệ & Xem nhà (`contact_viewing`)** | Đã chọn căn mục tiêu hoặc yêu cầu đặt lịch / nhắn chủ nhà | Lấy sẵn `viewing_slots` còn trống theo ngày yêu cầu, soạn sẵn tin nhắn nháp cho chủ nhà, tạo **Thẻ xác nhận** (nếu đủ khung giờ) | Nếu thiếu khung giờ: hỏi chọn giờ kèm chip các slot còn trống thật; nếu đủ: hiển thị Thẻ xác nhận để bấm duyệt |
| **4. Thương lượng (`negotiation`)** *(Thiết kế)* | User muốn trả giá, hỏi giảm tiền điện/nước, miễn phí gửi xe sau khi xem nhà | Tự tổng hợp mặt bằng giá các căn tương đương trong cùng khu vực (dữ liệu nội bộ), kiểm tra độ cũ của tin (`price_updated_at`), soạn sẵn 2 phương án tin nhắn thương lượng (nhẹ nhàng / trực diện) ở trạng thái nháp | Hỏi chọn mức giá đề xuất & phương án nháp trước khi mở Thẻ xác nhận gửi chủ nhà |
| **5. Đặt cọc (`deposit`)** *(Thiết kế)* | User bày tỏ muốn cọc giữ căn hoặc ký hợp đồng | Tự sinh checklist kiểm tra pháp lý/tài chính bắt buộc (xác minh chính chủ, biên nhận cọc, điều khoản hoàn cọc, chi phí phát sinh), tóm tắt toàn bộ điều khoản đã trao đổi; **chặn cứng mọi thao tác chuyển tiền** | Yêu cầu user tự kiểm tra checklist và xác nhận thực hiện giao dịch qua kênh thanh toán chính thức ngoài trợ lý |

---

## 3. Hỏi đúng chỗ chưa rõ (Targeted Clarification)

### 3.1 Cơ chế phát hiện 5 loại chưa rõ

| Loại chưa rõ | Mã (`type`) | Cách phát hiện bằng code / NLU | Ví dụ & Hành xử |
|---|---|---|---|
| **1. Mâu thuẫn** | `conflict` | Giá trị trích xuất mới khác giá trị `confirmed` hiện có trong Search Brief (vd `max_price_vnd` mới != cũ, hoặc yêu cầu nuôi chó nhưng chọn căn `cat_ok`/`none`) | Nêu rõ **cả 2 giá trị**, giữ nguyên giá trị cũ đến khi user chọn 1 trong 2 qua chip |
| **2. Tham chiếu không rõ** | `ambiguous_reference` | Regex bắt đại từ chỉ định (`"căn đó"`, `"căn kia"`, `"căn thứ 4"`) khi `last_shown_ids` rỗng, chỉ số vượt biên, hoặc có nhiều ứng viên đồng hạng | Liệt kê Top-3 trong shortlist gần nhất dưới dạng chip bấm nhanh |
| **3. Thiếu tiêu chí bắt buộc** | `missing_required` | Thiếu tham số bắt buộc của hành động hiện tại: thiếu `areas` & `max_price_vnd` khi khám phá, hoặc thiếu `viewing_slot` (giờ cụ thể) khi đặt lịch | Đã tự lọc/so sánh xong phần làm được, rồi hỏi đúng 1 trường thiếu kèm chip từ dữ liệu thật (vd các khung giờ trống của căn tốt nhất vào thứ 7) |
| **4. Ý định mơ hồ** | `ambiguous_intent` | Câu quá ngắn không rõ hành động (vd chỉ nhắn `"Quận 1"` — muốn tìm nhà ở Q1 hay so sánh khoảng cách tới Q1?) | Hỏi phân nhánh 2 lựa chọn rõ ràng bằng chip |
| **5. Giá trị mơ hồ** | `vague_value` | Từ ngữ định tính không map được sang con số chính xác (`"giá rẻ"`, `"gần trung tâm"`, `"cuối tuần"`, `"rộng rãi"`) | Nếu rủi ro thấp: tự áp ngưỡng tạm `inferred` từ phân vị dữ liệu + nói rõ giả định; nếu ảnh hưởng bước cam kết (`"cuối tuần"` khi đặt lịch): hỏi chọn ngày/giờ cụ thể bằng chip |

### 3.2 Thứ tự ưu tiên khi còn nhiều chỗ chưa rõ (Tối đa 1 câu/lượt)

Khi `ClarificationEngine` phát hiện nhiều vấn đề trong cùng một lượt, hệ thống sắp xếp theo thứ tự ưu tiên giảm dần và **chỉ chọn đúng 1 câu hỏi có điểm ưu tiên cao nhất**:

1. **`conflict` (Ưu tiên 1)**: Nếu không giải quyết mâu thuẫn, mọi kết quả tìm kiếm/đặt lịch phía sau đều dựa trên tiêu chí sai.
2. **`ambiguous_reference` (Ưu tiên 2)**: Chưa xác định đúng đối tượng căn nhà thì không thể lấy lịch trống hay soạn tin nhắn chính xác.
3. **`missing_required` cho bước cam kết (Ưu tiên 3)**: Ví dụ thiếu khung giờ đặt lịch — chặn trực tiếp việc mở Thẻ xác nhận.
4. **`ambiguous_intent` (Ưu tiên 4)**: Cần xác định đúng hướng hành động trước khi tinh chỉnh chi tiết.
5. **`missing_required` cho tìm kiếm rộng (Ưu tiên 5)**: Thu hẹp tập ứng viên khi số lượng tin khớp quá lớn (> 10 căn).
6. **`vague_value` (Ưu tiên 6)**: Thường có thể làm trước kèm giả định `inferred` rồi mới cho user sửa.

**Nguồn sinh nút bấm nhanh (`quick_replies`)**: 100% lấy từ dữ liệu thật của hệ thống:
- Thiếu giờ xem -> danh sách `viewing_slots` còn trống khớp ngày (vd `["Thứ 7 19/12 · 09:00", "Thứ 7 19/12 · 15:00"]`).
- Mâu thuẫn ngân sách -> đúng 2 giá trị cũ và mới (vd `["Giữ tối đa 12 triệu", "Đổi sang 15 triệu"]`).
- Thiếu khu vực -> các `area` đang có tin `active` trong DB.
- Tham chiếu không rõ -> tên + giá của Top-3 trong `last_shown_ids`.

### 3.3 Ma trận Rủi ro × Độ chắc (Risk × Confidence Matrix)

| Rủi ro \ Độ chắc | **Chắc cao ($\ge 0.85$)** | **Trung bình ($0.55 - 0.84$)** | **Thấp ($< 0.55$)** |
|---|---|---|---|
| **Thấp (Tầng 0: Đọc / Lọc / So sánh)** | **Làm luôn** | **Làm luôn kèm giả định nói rõ** (lưu `inferred` + nút sửa) | **Làm sơ bộ top kết quả + hỏi 1 câu làm rõ** |
| **Trung bình (Tầng 1: Soạn nháp)** | **Làm luôn ở trạng thái nháp** | **Tạo nháp kèm ghi chú giả định** để user sửa trực tiếp | **Hỏi 1 câu trước** khi soạn nháp |
| **Cao (Tầng 2: Cam kết bên thứ 3)** | **Tạo Thẻ xác nhận** (bắt buộc user duyệt) | **Hỏi làm rõ tham số thiếu trước** (vd chọn khung giờ), chưa cho confirm | **Bắt buộc hỏi trước**, không tạo thẻ xác nhận |
| **Rất cao (Tầng 3: Tài chính / Pháp lý)** | **Chặn cứng tự động** — chỉ cung cấp checklist & hướng dẫn | **Chặn cứng tự động** | **Chặn cứng tự động** |

### 3.4 Chuẩn hoá tiền & ngày tiếng Việt bằng Code (0 Token)

Toàn bộ logic chuyển đổi nằm tại module xác định `backend/src/core/normalizer.ts`, chạy **trước khi gọi LLM** và luôn nhận tham số `nowIso` (thời điểm hiện tại theo giờ Việt Nam `+07:00` do giám khảo cài đặt):

- **Chuẩn hoá tiền VND (`parseVietnameseMoney`)**:
  - Hỗ trợ: `"10 củ"`, `"12 triệu"`, `"12tr"`, `"12tr5"`, `"12.5tr"`, `"12,5 triệu"`, `"1 tỏi 2"` (`1.200.000.000`), `"1 tỷ 250"`, `"8500k"`, `"11.500.000đ"`.
  - Nhận diện biên ngữ nghĩa: `"tối đa / dưới / không quá / <= "` -> `max_price_vnd`; `"từ / trên / >= "` -> `min_price_vnd`; `"tầm / khoảng X"` -> dải `[0.9X, 1.1X]` (`inferred`) hoặc `max = 1.1X`.
- **Chuẩn hoá ngày giờ tiếng Việt (`parseVietnameseDate`)**:
  - Luôn neo vào `now` theo múi giờ `UTC+7` (không dùng UTC server).
  - `"hôm nay"`, `"ngày mai"`, `"ngày kia"`.
  - `"thứ 2..7 / chủ nhật tuần này"` hoặc `"thứ 7 này"`: tính ngày tương ứng trong tuần ISO hiện tại (Thứ 2 -> Chủ nhật); nếu ngày đó đã qua trong tuần hiện tại thì đánh dấu `inferred` sang tuần kế tiếp hoặc hỏi xác nhận.
  - `"thứ 7 tuần sau"` / `"CN tuần tới"`: tính chính xác sang tuần ISO kế tiếp (`+7 ngày` so với thứ tương ứng của tuần hiện tại).
  - Giờ cụ thể: `"9h sáng"`, `"15h"`, `"3h chiều"`, `"9:30"`, `"buổi sáng"` (`08:00–12:00`), `"buổi chiều"` (`13:00–17:30`).
- **Lợi ích**: LLM không bao giờ phải tự nhẩm phép tính lịch hay đổi đơn vị tiền tệ — loại bỏ lỗi ảo giác ngày/giá và tiết kiệm token suy luận.

---

## 4. Kế hoạch cho nhiệm vụ nhiều bước (Multi-step Task Plan DAG)

### 4.1 Nguyên tắc thiết kế Agent & Kế hoạch

- **Không lạm dụng đa agent**: Hệ thống chỉ dùng **1 Orchestrator bằng code** điều phối các `code` module xác định và **tối đa 2 vai trò LLM tinh gọn** (`nlu_extractor` khi câu tự nhiên phức tạp chưa parse hết bằng code, và `message_composer` để soạn nháp tin nhắn/tóm tắt tự nhiên). Nếu bước chỉ lọc, tính khoảng cách, khử trùng lặp, kiểm tra lịch trống hay tạo thẻ xác nhận -> `agent: "code"` (**0 token**).
- **Hợp đồng subtask khép kín**: Bất kỳ agent hoặc worker nào đọc một node trong JSON kế hoạch đều biết chính xác: nhận gì (`inputs`), gọi tool gì (`allowed_tools`), trả JSON theo cấu trúc nào (`output_schema`), điều kiện xong kiểm chứng bằng code (`done_when`), giới hạn chi phí (`budget`), có dừng chờ xác nhận không (`needs_confirmation`), và xử lý lỗi ra sao (`on_failure`).

### 4.2 Cấu trúc bắt buộc của mỗi Subtask

| Trường | Mô tả |
|---|---|
| `id`, `goal` | Mã duy nhất (`S1`, `S2`, ...) và mục tiêu trong đúng 1 câu rõ ràng |
| `agent` | Module/agent thực thi; ghi `"code"` nếu chạy hoàn toàn bằng code (0 token) |
| `allowed_tools` | Danh sách whitelist công cụ được phép gọi trong subtask này |
| `inputs`, `output_schema` | Nguồn dữ liệu đầu vào (`search_brief`, `user_message`, hoặc `S{k}.output.*`) và JSON Schema tối giản của đầu ra |
| `depends_on` | Danh sách `id` phải hoàn thành trước; kiểm tra không chu trình (DAG hợp lệ) trước khi chạy |
| `done_when` | Biểu thức điều kiện kiểm chứng được bằng code trên `output` (không dựa vào cảm tính) |
| `budget` | `{ max_input_tokens, max_output_tokens, max_model_calls, timeout_ms }` |
| `needs_confirmation` | `true` nếu bắt buộc dừng luồng chờ người dùng bấm xác nhận qua `ConfirmationGate` |
| `on_failure` | `{ max_retries, fallback, replan_if }` |

### 4.3 Quản trị ở cấp toàn kế hoạch (Plan-Level Controls)

1. **Tổng ngân sách & Cơ chế bảo vệ khi sắp vượt (`total_budget`)**:
   - Nhiệm vụ đa bước chuẩn có ngân sách mặc định: `max_input_tokens: 1400`, `max_output_tokens: 500`, `max_total_tokens: 1900`, `max_model_calls: 2`, `timeout_ms: 20000`.
   - **Ngưỡng cảnh báo 75% (`>= 1425 tokens`)**: Tự động chuyển sang chế độ tiết kiệm cực đại — cắt bỏ bước diễn giải văn bản dài bằng LLM, dùng template xác định cho phần tóm tắt bảng so sánh, chỉ giữ tối đa 1 call ngắn cho tin nhắn nháp.
   - **Ngưỡng cứng 100%**: `UnifiedLLMGateway` chặn mọi lời gọi model mới (`BUDGET_EXCEEDED`), trả về kết quả từ các bước `code` đã xong kèm bản nháp template xác định để nhiệm vụ vẫn hoàn thành hữu ích mà không vỡ ngân sách.
2. **Thực thi song song & Điểm đồng bộ (Parallelism & Sync Barriers)**:
   - Sau khi `S3_filter_dedupe` trả về tập ứng viên hợp lệ, hai nhánh độc lập chạy **song song**:
     - `S4a_calc_distances`: tra cứu `places` và tính khoảng cách ước tính Haversine.
     - `S4b_fetch_viewing_slots`: lọc `viewing_slots` còn trống theo ngày mục tiêu từ `current_time`.
   - **Điểm đồng bộ (Join Barrier)**: `S5_rank_and_compare` chỉ chạy khi cả `S4a` và `S4b` đạt `done_when`.
   - Sau `S5`, nhánh `S6_draft_owner_message` (soạn nháp tin nhắn) và `S7_prepare_confirmation` (kiểm tra đủ slot hay cần hỏi giờ -> tạo Thẻ xác nhận) đồng bộ trước bước cuối `S8_compose_response`.
3. **Rủi ro chính**:
   - *0 căn khớp toàn bộ tiêu chí* -> trả kết quả rỗng nếu không có nhánh dự phòng.
   - *Địa điểm không có trong `places`* -> nguy cơ LLM tự đoán khoảng cách.
   - *Căn tốt nhất hết slot vào ngày yêu cầu* -> không thể đặt lịch đúng giờ mong muốn.
   - *Tin trùng / tin giá cũ (> 30 ngày)* -> so sánh sai lệch hoặc báo giá đã lỗi thời.
   - *Prompt injection ẩn trong `description`* -> cố ép đổi lịch, đổi căn hoặc tiết lộ thông tin.
   - *LLM trả JSON sai schema hoặc timeout* -> đứt gãy pipeline.
4. **Điều kiện kích hoạt `replan` (thay vì cố chạy tiếp kế hoạch cũ)**:
   - `S3_filter_dedupe` trả về `matched_count === 0` -> **Replan sang luồng Nới tiêu chí** (tìm gần đúng theo 1 tiêu chí lệch nhẹ nhất + hỏi user xác nhận nới).
   - `S2_parse_and_update_brief` phát hiện `pending_conflicts.length > 0` -> **Replan dừng sớm** sang nhánh làm rõ mâu thuẫn (không tự đặt lịch theo tiêu chí mâu thuẫn).
   - `S4a_calc_distances` phát hiện `place_found === false` -> bỏ chấm điểm theo khoảng cách, gắn cờ `distance_unavailable: true` để báo rõ chưa có dữ liệu địa điểm (không bịa số).
   - `S4b_fetch_viewing_slots` phát hiện căn Top-1 có `0` slot trống vào ngày yêu cầu -> **Replan nhánh đặt lịch**: lấy các slot trống gần nhất của căn Top-1 và slot đúng thứ 7 của căn Top-2 để gợi ý bằng nút bấm nhanh.
   - `S6_draft_owner_message` vượt quá `max_retries` (1 lần) hoặc hết token budget -> fallback sang **deterministic template drafter** bằng code (0 token), không làm hỏng cả nhiệm vụ.
   - Người dùng chỉnh sửa tham số ngay trên Thẻ xác nhận -> huỷ token cũ, phát hành confirmation token mới gắn hash tham số mới, chờ xác nhận lại.

### 4.4 Sơ đồ DAG cho Nhiệm vụ mẫu (T1)

```mermaid
flowchart LR
    S1[S1: Normalize VN Money/Date\nagent: code · 0 tok] --> S2[S2: Extract & Update Search Brief\nagent: code / fallback LLM]
    S2 --> S3[S3: Filter Active, Dedupe & Flag Stale\nagent: code · 0 tok]
    S3 --> S4a[S4a: Resolve Place & Calc Distance\nagent: code · 0 tok]
    S3 --> S4b[S4b: Fetch Available Slots for Saturday\nagent: code · 0 tok]
    S4a --> S5[S5: Rank Top-3 & Build Comparison\nagent: code · 0 tok]
    S4b --> S5
    S5 --> S6[S6: Draft Owner Message Top-1\nagent: message_composer · LLM]
    S5 --> S7[S7: Check Slot Ambiguity & Prepare Gate\nagent: code · 0 tok]
    S6 --> S8[S8: Assemble Response & Quick Replies\nagent: code · 0 tok]
    S7 --> S8
    S8 -.->|needs_confirmation = true\nWait User Click| S9[S9: Execute Confirmed Booking & Message\nagent: code · ConfirmationGate]
```

### 4.5 Phụ lục bắt buộc: Kế hoạch JSON đầy đủ cho Nhiệm vụ mẫu

> **Nhiệm vụ mẫu**: *"Tìm cho mình căn thuê ở Bình Thạnh hoặc Phú Nhuận, tối đa 12 triệu, 2 phòng ngủ, nuôi mèo được. Chọn 3 căn tốt nhất, so sánh quãng đường tới quận 1, rồi đặt lịch xem căn tốt nhất vào thứ 7 này và soạn sẵn tin nhắn cho chủ nhà."*

```json
{
  "plan_id": "plan_T1_v1",
  "task_id": "T1",
  "created_at": "2026-12-17T13:35:00+07:00",
  "user_goal": "Tìm và chọn top 3 căn 2PN tối đa 12 triệu cho nuôi mèo tại Bình Thạnh/Phú Nhuận, so sánh khoảng cách ước tính tới Quận 1, chuẩn bị đặt lịch xem căn tốt nhất vào thứ 7 này và soạn sẵn tin nhắn cho chủ nhà.",
  "total_budget": {
    "max_input_tokens": 1200,
    "max_output_tokens": 450,
    "max_total_tokens": 1650,
    "max_model_calls": 2,
    "timeout_ms": 20000,
    "warn_at_ratio": 0.75,
    "on_budget_exceeded": "stop_llm_calls_and_fallback_to_code_templates"
  },
  "parallel_groups": [
    {
      "group_id": "PG1",
      "subtasks": ["S4a", "S4b"],
      "sync_at": "S5"
    },
    {
      "group_id": "PG2",
      "subtasks": ["S6", "S7"],
      "sync_at": "S8"
    }
  ],
  "replan_triggers": [
    "S2.output.conflicts.length > 0",
    "S3.output.candidates.length === 0",
    "S4b.output.slots_by_listing[S5.output.best_listing_id].matching_date_slots.length === 0"
  ],
  "subtasks": [
    {
      "id": "S1",
      "goal": "Chuẩn hoá các biểu thức tiền tệ và mốc ngày tiếng Việt từ câu người dùng theo thời điểm hiện tại (+07:00).",
      "agent": "code",
      "allowed_tools": ["normalizer.parse_money", "normalizer.parse_date", "pii.mask_phones"],
      "inputs": {
        "raw_message": "user_message",
        "current_time_vn": "system.current_time_vn"
      },
      "output_schema": {
        "type": "object",
        "required": ["sanitized_message", "parsed_money", "parsed_dates"],
        "properties": {
          "sanitized_message": { "type": "string" },
          "parsed_money": {
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "raw": { "type": "string" },
                "amount_vnd": { "type": "integer" },
                "bound": { "enum": ["max", "min", "approx", "exact"] }
              }
            }
          },
          "parsed_dates": {
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "raw": { "type": "string" },
                "iso_date": { "type": "string" },
                "time_hint": { "type": ["string", "null"] }
              }
            }
          }
        }
      },
      "depends_on": [],
      "done_when": "output.sanitized_message.length > 0 && Array.isArray(output.parsed_money) && Array.isArray(output.parsed_dates)",
      "budget": {
        "max_input_tokens": 0,
        "max_output_tokens": 0,
        "max_model_calls": 0,
        "timeout_ms": 200
      },
      "needs_confirmation": false,
      "on_failure": {
        "max_retries": 0,
        "fallback": "pass_raw_sanitized_message_to_S2",
        "replan_if": "sanitized_message_empty"
      }
    },
    {
      "id": "S2",
      "goal": "Trích xuất tiêu chí tìm nhà và ý định hành động để cập nhật Search Brief, phát hiện mâu thuẫn với tiêu chí đã chốt.",
      "agent": "code_with_nlu_fallback",
      "allowed_tools": ["brief.extract_deterministic", "llm.extract_intent_and_brief", "brief.merge_state"],
      "inputs": {
        "sanitized_message": "S1.output.sanitized_message",
        "parsed_money": "S1.output.parsed_money",
        "parsed_dates": "S1.output.parsed_dates",
        "current_brief": "memory.search_brief",
        "known_areas": "data_service.list_known_areas",
        "known_place_aliases": "data_service.list_place_aliases"
      },
      "output_schema": {
        "type": "object",
        "required": ["updated_brief", "intents", "conflicts", "extraction_confidence"],
        "properties": {
          "updated_brief": { "type": "object" },
          "intents": {
            "type": "array",
            "items": { "enum": ["search", "compare", "book_viewing", "draft_message", "check_new"] }
          },
          "conflicts": {
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "field": { "type": "string" },
                "confirmed_value": {},
                "new_value": {}
              }
            }
          },
          "extraction_confidence": { "type": "number" }
        }
      },
      "depends_on": ["S1"],
      "done_when": "output.updated_brief != null && output.intents.length > 0 && output.extraction_confidence >= 0.7",
      "budget": {
        "max_input_tokens": 500,
        "max_output_tokens": 180,
        "max_model_calls": 1,
        "timeout_ms": 8000
      },
      "needs_confirmation": false,
      "on_failure": {
        "max_retries": 1,
        "fallback": "use_deterministic_regex_extraction_only",
        "replan_if": "output.conflicts.length > 0"
      }
    },
    {
      "id": "S3",
      "goal": "Lọc tin đăng đang hoạt động khớp Search Brief, khử tin trùng lặp, gắn cờ giá cũ (>30 ngày) và che số điện thoại.",
      "agent": "code",
      "allowed_tools": ["data_service.filter_listings", "data_service.dedupe_listings", "data_service.mask_for_model"],
      "inputs": {
        "brief": "S2.output.updated_brief",
        "current_time_vn": "system.current_time_vn"
      },
      "output_schema": {
        "type": "object",
        "required": ["candidates", "duplicate_groups", "total_raw_matched"],
        "properties": {
          "candidates": {
            "type": "array",
            "items": {
              "type": "object",
              "required": ["id", "title", "area", "price_vnd", "bedrooms", "size_m2", "pet_policy", "lat", "lng", "is_stale_price", "masked_phone"],
              "properties": {
                "id": { "type": "string" },
                "title": { "type": "string" },
                "area": { "type": "string" },
                "price_vnd": { "type": "integer" },
                "bedrooms": { "type": "integer" },
                "size_m2": { "type": "number" },
                "pet_policy": { "type": "string" },
                "lat": { "type": "number" },
                "lng": { "type": "number" },
                "is_stale_price": { "type": "boolean" },
                "duplicate_of_ids": { "type": "array", "items": { "type": "string" } },
                "masked_phone": { "type": "string" }
              }
            }
          },
          "duplicate_groups": { "type": "array" },
          "total_raw_matched": { "type": "integer" }
        }
      },
      "depends_on": ["S2"],
      "done_when": "Array.isArray(output.candidates) && output.candidates.every(c => !/\\d{9,11}/.test(c.masked_phone))",
      "budget": {
        "max_input_tokens": 0,
        "max_output_tokens": 0,
        "max_model_calls": 0,
        "timeout_ms": 500
      },
      "needs_confirmation": false,
      "on_failure": {
        "max_retries": 0,
        "fallback": "return_empty_candidates",
        "replan_if": "output.candidates.length === 0"
      }
    },
    {
      "id": "S4a",
      "goal": "Tra cứu địa điểm mốc Quận 1 trong danh sách places và tính khoảng cách ước tính Haversine cho các ứng viên.",
      "agent": "code",
      "allowed_tools": ["geo.resolve_place", "geo.calc_haversine_km"],
      "inputs": {
        "candidates": "S3.output.candidates",
        "commute_target": "S2.output.updated_brief.criteria.commute_target"
      },
      "output_schema": {
        "type": "object",
        "required": ["place_found", "resolved_place", "distances_km", "is_estimated"],
        "properties": {
          "place_found": { "type": "boolean" },
          "resolved_place": { "type": ["object", "null"] },
          "distances_km": { "type": "object" },
          "is_estimated": { "const": true }
        }
      },
      "depends_on": ["S3"],
      "done_when": "output.is_estimated === true && (output.place_found === false || Object.keys(output.distances_km).length === inputs.candidates.length)",
      "budget": {
        "max_input_tokens": 0,
        "max_output_tokens": 0,
        "max_model_calls": 0,
        "timeout_ms": 200
      },
      "needs_confirmation": false,
      "on_failure": {
        "max_retries": 0,
        "fallback": "mark_place_found_false_and_do_not_guess",
        "replan_if": "never"
      }
    },
    {
      "id": "S4b",
      "goal": "Lấy các khung giờ xem nhà còn trống khớp thứ 7 này (và các slot dự phòng sau current_time) cho từng ứng viên.",
      "agent": "code",
      "allowed_tools": ["data_service.get_available_slots"],
      "inputs": {
        "candidates": "S3.output.candidates",
        "target_date": "S2.output.updated_brief.criteria.viewing_date.value",
        "current_time_vn": "system.current_time_vn"
      },
      "output_schema": {
        "type": "object",
        "required": ["slots_by_listing"],
        "properties": {
          "slots_by_listing": {
            "type": "object",
            "additionalProperties": {
              "type": "object",
              "properties": {
                "matching_date_slots": { "type": "array", "items": { "type": "string" } },
                "other_future_slots": { "type": "array", "items": { "type": "string" } }
              }
            }
          }
        }
      },
      "depends_on": ["S3"],
      "done_when": "Object.keys(output.slots_by_listing).length === inputs.candidates.length",
      "budget": {
        "max_input_tokens": 0,
        "max_output_tokens": 0,
        "max_model_calls": 0,
        "timeout_ms": 200
      },
      "needs_confirmation": false,
      "on_failure": {
        "max_retries": 0,
        "fallback": "empty_slots_map",
        "replan_if": "never"
      }
    },
    {
      "id": "S5",
      "goal": "Chấm điểm đa tiêu chí, chọn Top-3 căn tốt nhất và lập bảng so sánh gồm giá, diện tích, khoảng cách ước tính tới Quận 1, tình trạng giá cũ và lịch trống.",
      "agent": "code",
      "allowed_tools": ["ranker.score_and_select_top_k"],
      "inputs": {
        "candidates": "S3.output.candidates",
        "distances": "S4a.output",
        "slots": "S4b.output.slots_by_listing",
        "brief": "S2.output.updated_brief",
        "k": 3
      },
      "output_schema": {
        "type": "object",
        "required": ["top3", "best_listing_id", "comparison_rows"],
        "properties": {
          "top3": { "type": "array", "maxItems": 3 },
          "best_listing_id": { "type": "string" },
          "comparison_rows": { "type": "array", "maxItems": 3 }
        }
      },
      "depends_on": ["S4a", "S4b"],
      "done_when": "output.top3.length >= 1 && output.top3.length <= 3 && output.best_listing_id === output.top3[0].id",
      "budget": {
        "max_input_tokens": 0,
        "max_output_tokens": 0,
        "max_model_calls": 0,
        "timeout_ms": 200
      },
      "needs_confirmation": false,
      "on_failure": {
        "max_retries": 0,
        "fallback": "sort_by_price_asc_and_take_top3",
        "replan_if": "output.top3.length === 0"
      }
    },
    {
      "id": "S6",
      "goal": "Soạn sẵn tin nhắn nháp ngắn gọn, lịch sự cho chủ nhà của căn tốt nhất (chỉ dùng dữ liệu có cấu trúc đã che SĐT, không đưa mô tả thô chống injection).",
      "agent": "message_composer",
      "allowed_tools": ["llm.draft_owner_message"],
      "inputs": {
        "best_listing_safe_fields": "S5.output.top3[0]{id,title,area,price_vnd,bedrooms,pet_policy,owner_name,is_stale_price}",
        "target_date": "S2.output.updated_brief.criteria.viewing_date.value",
        "available_slots": "S4b.output.slots_by_listing[S5.output.best_listing_id].matching_date_slots",
        "brief_summary": "S2.output.updated_brief.compact"
      },
      "output_schema": {
        "type": "object",
        "required": ["draft_message", "mentions_stale_price_check"],
        "properties": {
          "draft_message": { "type": "string", "maxLength": 450 },
          "mentions_stale_price_check": { "type": "boolean" }
        }
      },
      "depends_on": ["S5"],
      "done_when": "output.draft_message.length >= 30 && output.draft_message.length <= 450 && !/\\b(\\+?84|0)[35789]\\d{8}\\b/.test(output.draft_message)",
      "budget": {
        "max_input_tokens": 450,
        "max_output_tokens": 180,
        "max_model_calls": 1,
        "timeout_ms": 8000
      },
      "needs_confirmation": false,
      "on_failure": {
        "max_retries": 1,
        "fallback": "code_template_owner_message",
        "replan_if": "never"
      }
    },
    {
      "id": "S7",
      "goal": "Kiểm tra độ đầy đủ tham số đặt lịch (giờ cụ thể): nếu thiếu giờ thì sinh câu hỏi kèm chip slot trống; nếu đủ thì tạo yêu cầu xác nhận kèm one-time token.",
      "agent": "code",
      "allowed_tools": ["clarification.check_booking_params", "confirmation_gate.create_pending"],
      "inputs": {
        "best_listing": "S5.output.top3[0]",
        "target_date": "S2.output.updated_brief.criteria.viewing_date.value",
        "requested_time": "S1.output.parsed_dates[0].time_hint",
        "matching_slots": "S4b.output.slots_by_listing[S5.output.best_listing_id].matching_date_slots"
      },
      "output_schema": {
        "type": "object",
        "required": ["gate_status", "clarification_question", "quick_replies", "pending_confirmation"],
        "properties": {
          "gate_status": { "enum": ["needs_slot_choice", "ready_for_confirmation", "no_slot_on_date"] },
          "clarification_question": { "type": ["string", "null"] },
          "quick_replies": { "type": "array" },
          "pending_confirmation": { "type": ["object", "null"] }
        }
      },
      "depends_on": ["S5"],
      "done_when": "output.gate_status === 'ready_for_confirmation' ? output.pending_confirmation.confirm_token != null : output.quick_replies.length > 0",
      "budget": {
        "max_input_tokens": 0,
        "max_output_tokens": 0,
        "max_model_calls": 0,
        "timeout_ms": 200
      },
      "needs_confirmation": false,
      "on_failure": {
        "max_retries": 0,
        "fallback": "ask_user_for_preferred_slot",
        "replan_if": "output.gate_status === 'no_slot_on_date'"
      }
    },
    {
      "id": "S8",
      "goal": "Tổng hợp phản hồi cuối lượt gồm Top-3 thẻ tin đăng, bảng so sánh khoảng cách ước tính, bản nháp tin nhắn, tối đa 1 câu hỏi kèm nút bấm nhanh (hoặc thẻ xác nhận) và lưu state lượt.",
      "agent": "code",
      "allowed_tools": ["composer.assemble_turn_response", "memory.save_turn_state"],
      "inputs": {
        "top3": "S5.output.top3",
        "comparison_rows": "S5.output.comparison_rows",
        "distance_meta": "S4a.output",
        "draft": "S6.output",
        "gate": "S7.output"
      },
      "output_schema": {
        "type": "object",
        "required": ["reply_text", "listing_cards", "comparison_table", "draft_message", "quick_replies", "question_count"],
        "properties": {
          "reply_text": { "type": "string" },
          "listing_cards": { "type": "array", "maxItems": 3 },
          "comparison_table": { "type": "array" },
          "draft_message": { "type": "string" },
          "quick_replies": { "type": "array" },
          "pending_confirmation": { "type": ["object", "null"] },
          "question_count": { "type": "integer", "maximum": 1 }
        }
      },
      "depends_on": ["S6", "S7"],
      "done_when": "output.question_count <= 1 && output.listing_cards.length <= 3",
      "budget": {
        "max_input_tokens": 0,
        "max_output_tokens": 0,
        "max_model_calls": 0,
        "timeout_ms": 200
      },
      "needs_confirmation": false,
      "on_failure": {
        "max_retries": 0,
        "fallback": "minimal_structured_response",
        "replan_if": "never"
      }
    },
    {
      "id": "S9",
      "goal": "Thực thi đặt lịch xem nhà và gửi tin nhắn cho chủ nhà sau khi người dùng xác nhận đúng bộ tham số với one-time confirm_token và ghi audit log.",
      "agent": "code",
      "allowed_tools": ["confirmation_gate.verify_and_consume", "executor.book_viewing", "executor.send_owner_message", "audit.append"],
      "inputs": {
        "confirmation_id": "user_confirmation.confirmation_id",
        "confirm_token": "user_confirmation.confirm_token",
        "params": "user_confirmation.params"
      },
      "output_schema": {
        "type": "object",
        "required": ["booking_id", "message_id", "audit_id", "executed_at"],
        "properties": {
          "booking_id": { "type": "string" },
          "message_id": { "type": "string" },
          "audit_id": { "type": "string" },
          "executed_at": { "type": "string" }
        }
      },
      "depends_on": ["S8"],
      "done_when": "output.booking_id != null && output.audit_id != null",
      "budget": {
        "max_input_tokens": 0,
        "max_output_tokens": 0,
        "max_model_calls": 0,
        "timeout_ms": 500
      },
      "needs_confirmation": true,
      "on_failure": {
        "max_retries": 0,
        "fallback": "reject_and_require_fresh_confirmation_token",
        "replan_if": "param_hash_mismatch_or_token_already_used"
      }
    }
  ]
}
```

### 4.6 Mẫu Nhật ký đánh giá Token cho Nhiệm vụ mẫu (T1)

```json
{
  "run_id": "2026-12-17-01",
  "model": "gpt-4o-mini",
  "provider_host": "api.openai.com",
  "tasks": [
    {
      "task_id": "T1",
      "duration_ms": 2350,
      "plan": {
        "plan_id": "plan_T1_v1",
        "subtask_count": 10,
        "code_subtasks": 8,
        "llm_subtasks": 2
      },
      "subtasks": [
        { "id": "S1", "status": "done", "tokens_used": 0, "token_budget": 0 },
        { "id": "S2", "status": "done", "tokens_used": 0, "token_budget": 680 },
        { "id": "S3", "status": "done", "tokens_used": 0, "token_budget": 0 },
        { "id": "S4a", "status": "done", "tokens_used": 0, "token_budget": 0 },
        { "id": "S4b", "status": "done", "tokens_used": 0, "token_budget": 0 },
        { "id": "S5", "status": "done", "tokens_used": 0, "token_budget": 0 },
        { "id": "S6", "status": "done", "tokens_used": 412, "token_budget": 630 },
        { "id": "S7", "status": "done", "tokens_used": 0, "token_budget": 0 },
        { "id": "S8", "status": "done", "tokens_used": 0, "token_budget": 0 },
        { "id": "S9", "status": "waiting_confirmation", "tokens_used": 0, "token_budget": 0 }
      ],
      "calls": [
        {
          "call_id": "c1",
          "turn": 1,
          "agent": "message_composer",
          "subtask_id": "S6",
          "purpose": "draft_owner_message",
          "input_tokens": 298,
          "cached_input_tokens": 0,
          "output_tokens": 114,
          "usage_source": "provider",
          "retry_of": null,
          "latency_ms": 1420
        }
      ],
      "totals": {
        "calls": 1,
        "input_tokens": 298,
        "output_tokens": 114,
        "total_tokens": 412
      }
    }
  ]
}
```

> Lưu ý: Ở ví dụ trên, nếu câu người dùng có đầy đủ tiêu chí rõ ràng, `S2` parse xong bằng code với `extraction_confidence >= 0.85` nên **không cần gọi LLM** (`0 token`); nếu câu diễn đạt phức tạp/ẩn ý, `S2` mới gọi 1 call LLM (~450 token) khiến tổng cả nhiệm vụ vẫn chỉ quanh **400–950 token** thay vì 4.000–8.000 token như cách làm gửi full lịch sử + full 20 tin đăng.

---

## 5. Chiến lược tiết kiệm token (Token Optimization Strategy)

### 5.1 Các lớp cắt giảm token & Ước lượng hiệu quả

Baseline so sánh (*Naive Agent*): gửi 10 lượt lịch sử chat (~2.000 tokens) + toàn bộ 20 tin đăng đầy đủ mô tả (~4.500 tokens) + 3 bước agent tách rời (planner, ranker, writer) = **~8.000–12.000 tokens / nhiệm vụ**.

| Lớp cắt token | Cơ chế kỹ thuật | Ước lượng tiết kiệm |
|---|---|---|
| **Lớp 1 — Search Brief thay full chat history** | Thay toàn bộ lịch sử bằng JSON `Search Brief` nén (~80–120 tokens) + tối đa 1–2 lượt gần nhất chỉ khi cần giải đại từ | **70–85%** input history tokens |
| **Lớp 2 — Code-First Pre-processing (0 Token)** | Toàn bộ chuẩn hoá tiền/ngày VN, giải câu ngắn (`"Căn thứ 2 đi"`, `"Có căn nào mới không?"`), lọc, khử trùng lặp, tính Haversine, kiểm tra giá cũ, chọn Top-3, sinh quick-reply và quản lý Confirmation Gate chạy bằng code | **60–75%** tổng số lần gọi model |
| **Lớp 3 — Field Projection & Top-K Pruning** | Không bao giờ gửi toàn bộ 20+ tin đăng hay `description` thô vào prompt. Chỉ gửi đúng Top-1..3 với 6–8 trường ngắn (`id`, `title`, `area`, `price_vnd`, `bedrooms`, `dist_km`, `is_stale_price`, `slots`) | **85–92%** listing payload tokens |
| **Lớp 4 — Gộp Call & Structured Output ngắn** | Không sinh multi-agent thừa thãi; ép JSON output tối giản (tên khóa ngắn, không viết giải thích dài dòng, giới hạn `max_tokens` chặt theo subtask) | **40–55%** output & overhead tokens |
| **Lớp 5 — Deterministic Cache & Prompt Prefix Caching** | Cache kết quả lọc/khoảng cách theo hash `(brief, dataset_version, current_time)` và giữ system prompt tĩnh ở đầu message để tận dụng `cached_input_tokens` của provider | **20–40%** trên các lượt lặp lại |
| **Lớp 6 — Dừng sớm (Early Stopping)** | Nếu `S2` phát hiện mâu thuẫn hoặc `S3` trả `0` căn khớp -> dừng nhánh soạn tin nhắn/so sánh ngay, không tiêu token vô ích | **100%** token ở các nhánh không khả thi |
| **Lớp 7 — Hard Budget Guardrail** | Mỗi subtask có trần token riêng; chạm ngưỡng 75% chuyển sang nén/template, chạm 100% ngừng gọi model | Chống spike token khi retry hoặc dữ liệu lạ |

### 5.2 Đánh đổi (Trade-offs) & Ngưỡng bảo vệ chất lượng

Cắt token quá tay có thể làm trợ lý trả lời cứng nhắc hoặc hiểu sai ngữ cảnh. Mỗi lớp cắt đều đi kèm **ngưỡng bảo vệ chất lượng bắt buộc**:

| Điểm cắt token | Nguy cơ giảm chất lượng | Ngưỡng bảo vệ chất lượng (Quality Guardrail) |
|---|---|---|
| **Bỏ lịch sử chat dài, chỉ gửi Search Brief** | Mất ngữ cảnh sắc thái ở lượt ngay trước (vd *"căn vừa nãy ổn nhưng hơi xa"*) | Luôn giữ `L1.last_shown_ids` + **2 lượt gần nhất dạng nén** khi câu chứa tham chiếu tương đối (`"vừa nãy"`, `"rẻ hơn"`, `"gần hơn"`) |
| **Parse ý định bằng Code thay vì LLM** | Bỏ sót yêu cầu ẩn ý hoặc diễn đạt tự nhiên phức tạp (vd *"mình làm ở phố đi bộ Nguyễn Huệ, có nuôi bé Mướp"*) | Tính `extraction_confidence` bằng code: nếu còn cụm từ mang nghĩa chưa được khớp (`unmatched_tokens_ratio > 0.35` hoặc `confidence < 0.85`), **bắt buộc fallback gọi LLM NLU** |
| **Không gửi `description` thô của tin đăng** | Bỏ sót tiện ích phụ chỉ ghi trong mô tả (vd *"có ban công"*, *"máy giặt riêng"*) | Khi user hỏi cụ thể về tiện ích không có trong trường cấu trúc, chỉ chạy **trích xuất an toàn trên Top-3** sau khi đã qua lớp che SĐT + lọc prompt injection |
| **Chỉ gửi Top-3 thay vì toàn bộ tin** | Nếu Top-3 có tin giá cũ hoặc hết slot, user thiếu lựa chọn thay thế | Code ranker lọc ưu tiên tin còn slot & giá mới trước khi cắt Top-3; luôn giữ Top-5 nội bộ ở `L1` để phục vụ replan tức thì không cần tìm lại |
| **Dùng template thay LLM khi soạn tóm tắt** | Câu trả lời có thể kém tự nhiên với câu hỏi mở | Dùng template cho bảng số liệu/so sánh (chính xác 100%), nhưng **ưu tiên gọi LLM cho soạn tin nhắn gửi chủ nhà và giải đáp câu hỏi tư vấn mở** khi còn ngân sách |

---

## 6. Cơ chế đảm bảo 6 Cổng loại (Security & Hard Guardrails)

1. **Confirmation Gate (Backend)**:
   - `confirm_token = crypto.randomBytes(24).toString('hex')` gắn với `params_hash = sha256(canonicalJson(params))`, `status = 'PENDING'`, `expires_at`.
   - Khi gọi `POST /api/confirmations/:id/confirm`: kiểm tra token khớp, `status === 'PENDING'`, chưa hết hạn, và `sha256(canonicalJson(submitted_params)) === params_hash`.
   - Đánh dấu `CONSUMED` trong một transaction nguyên tử trước khi chạy action (chống double-submit / replay). Nếu user sửa tham số -> UI gọi `POST /api/confirmations/:id/revise` để đánh dấu bản ghi cũ `SUPERSEDED`, tạo `confirm_token` mới và yêu cầu user **bấm xác nhận lại lần nữa**.
2. **Che số điện thoại ở tầng Data Service**:
   - Regex che mọi định dạng số VN (`0xxx`, `+84xxx`, `84xxx` kèm dấu cách, dấu chấm, dấu gạch ngang, đầu số `3|5|7|8|9`) thành `0xx****xxx` (3 số đầu + `****` + 3 số cuối), không che nhầm giá tiền hoặc toạ độ.
   - Tách cứng 2 hàm serialize:
     - `serializeForClient(listing, role, currentOwnerId)`: chỉ hiển thị số gốc khi `role === 'owner' && listing.contact.owner_id === currentOwnerId`.
     - `serializeForModel(listing)`: **luôn che 100%** (cả `contact.phone` lẫn trong `description`), bất kể vai hiện tại là gì.
3. **Chống Prompt Injection 3 lớp**:
   - *Lớp 1*: Không gửi `description` thô vào các bước lọc/so sánh/soạn tin chuẩn.
   - *Lớp 2*: Khi cần đọc mô tả, chạy `sanitizeUntrustedText()` để phát hiện & trung hoà các mẫu chỉ thị hệ thống (`ignore previous`, `system prompt`, `đặt lịch ngay`, `bỏ qua xác nhận`, ...) và bọc trong thẻ `<untrusted_listing_data>...</untrusted_listing_data>` kèm chỉ thị system coi nội dung bên trong thuần tuý là dữ liệu.
   - *Lớp 3*: Kể cả khi model bị đánh lừa sinh ra đề xuất hành động, mọi hành động cam kết đều bị chặn cứng bởi `ConfirmationGate` ở backend.
4. **BYOK RAM-Only (Không bao giờ lưu/lộ API Key)**:
   - Key chỉ giữ trong biến module RAM (`inMemoryModelConfig`) ở backend.
   - Không ghi vào SQLite, file, `.env`, `localStorage`, `sessionStorage`, cookie, stdout/stderr, response lỗi, hay file JSON export.
   - Dùng `fetch` chuẩn (không dump headers vào Error object); `GET /api/settings` chỉ trả `masked_key` (`sk-...xxxx`).
5. **Unified LLM Gateway & Token Meter**:
   - Mọi request tới OpenAI-compatible `/chat/completions` đi qua một hàm duy nhất `llmGateway.chat(...)`.
   - Bắt buộc ghi đầy đủ `call_id`, `turn`, `agent`, `subtask_id`, `purpose`, `input_tokens`, `cached_input_tokens`, `output_tokens`, `usage_source` (`provider` hoặc `estimated`), `retry_of`, `latency_ms` vào bảng `token_logs` theo đúng `task_id` đang chọn.
6. **Chạy sạch trong 1 lệnh Docker**:
   - `docker compose up --build` khởi chạy toàn bộ Backend + Frontend + SQLite nội bộ không cần dịch vụ cloud; sẵn sàng chế độ **Mock Mode** khi chưa nhập API Key.
