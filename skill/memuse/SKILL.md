---
name: memuse
description: Dùng và bảo trì MeMuse, studio local tại http://127.0.0.1:47899. Dùng khi cần tạo, theo dõi, nối dài hoặc tải video/ảnh/chat Muse qua MeMuse (REST /v1/jobs, MCP /mcp, chuẩn OpenAI/Anthropic), gửi ảnh tham chiếu, soạn nhạc 5 track, biên dịch prompt R10, lập J/L-cut, tìm CSLS, giao việc cho Muse employee; hoặc khi sửa code, chạy test, khởi động lại, xử lý lỗi 401/403/429, key mmk_ và PIN duyệt của MeMuse. Không dùng cho app Muse4AI riêng (cổng 47821), hãy dùng skill muse4ai.
---

# MeMuse

Server Node thuần (>= 22.13, không có gói npm), dữ liệu SQLite. Số tài khoản, hàng đợi và phiên bản thay đổi liên tục: luôn đọc từ API, không lấy từ tài liệu.

- Sửa code, chạy test, khởi động lại: đọc [references/maintain.md](references/maintain.md) trước.
- Endpoint ngoài luồng tạo media, tham số đầy đủ: đọc [references/api.md](references/api.md).

## Kết nối

| Từ đâu | Base URL | Key |
|---|---|---|
| Cùng máy | `http://127.0.0.1:47899` | Không cần (trừ khi bật `requireApiKey`) |
| Máy trong LAN | `http://<IP máy chủ>:47899` | Bắt buộc `Authorization: Bearer $MEMUSE_API_KEY` hoặc `x-api-key` |

Lấy key từ biến môi trường `MEMUSE_API_KEY`. Không ghi key vào skill, code, log hay câu trả lời. Thiếu key thì hỏi người dùng.

Nếu có MCP server `memuse`, ưu tiên các tool `muse_status`, `muse_generate`, `muse_get_job`, `muse_extend_video`; chúng tương ứng với REST bên dưới.

## Tạo video hoặc ảnh

1. **Kiểm tra:** `GET /v1/status`, `GET /api/safety-limits` (`available_slots`, `waiting_queue_depth`). Với video xem thêm `video_accounts_ready`: bằng 0 thì chưa gửi được, chờ tới `video_next_ready_at`; ảnh vẫn tạo được.
2. **Ảnh tham chiếu (nếu có):** `POST /v1/references` với `{"base64","mime","filename"}`, lấy `reference_id`. Trong prompt gọi là `@Image1`, `@Image2`.
3. **Gửi:** `POST /v1/jobs`

   ```json
   {"kind":"video","prompt":"...","account":"auto","request_id":"tap01-shot03-v1","reference_ids":["ref_..."]}
   ```

   `kind`: `video`, `image`, `chat`. Kết quả ở `jobs[0].id`.
4. **Chờ:** `GET /v1/jobs/{id}?wait=50`, lặp lại tới khi `status` là `succeeded`, `failed`, `cancelled` hoặc `needs_review`. Một video thường mất vài phút.
5. **Lấy file:** `outputs[].local_path` nếu cùng máy, nếu không thì tải `outputs[].download_url`.
6. **Nghiệm thu:** mở file thật để xem, đối chiếu `width`, `height`, `duration_ms` với yêu cầu. `succeeded` chỉ nghĩa là có file, không nghĩa là đúng nội dung.

### Quy tắc bắt buộc

- **Luôn đặt `request_id` riêng, ổn định cho từng shot.** Gửi lại cùng ID trả về job cũ (`deduped: true`). Muốn tạo bản khác thì đổi ID.
- **Mất kết nối hay hết giờ chờ không phải là thất bại.** Đọc lại job trước, không gửi job mới.
- **`needs_review`:** có thể Muse đã nhận yêu cầu. Xem `thread_url` trước, không tự gửi lại.
- **Prompt video/ảnh bị cắt ở 4.000 ký tự** (chat 32.000). Phản hồi có `prompt_truncated: true` thì rút ngắn prompt.
- **Tôn trọng 429:** chờ theo `Retry-After`. Không nới `/api/safety-limits` để chạy nhanh hơn nếu người dùng chưa yêu cầu.
- Tạo media tiêu hạn mức thật. Lô lớn thì chạy thử 1 shot, xem kết quả rồi mới chạy tiếp.

### Nối dài video

`POST /v1/assets/{asset_id}/extend` với `{"target_seconds":30,"mode":"auto","request_id":"..."}` (10 tới 60 giây, tối đa 6 bước). Muốn chỉ đạo thì dùng `"mode":"directive","directive":"..."`. Theo dõi `GET /v1/extend-chains/{id}?wait=50`.

## Lỗi thường gặp

| Dấu hiệu | Việc cần làm |
|---|---|
| 401 `invalid_api_key` | Key thiếu, sai hoặc đã thu hồi. Hỏi người dùng |
| 400 `INVALID_KIND`, `REFERENCE_NOT_FOUND`, `INVALID_REFERENCE` | Sửa `kind`, hoặc tải lại ảnh tham chiếu. Chưa tốn lượt nào |
| 403 `insufficient_scope` | Key thiếu quyền. Báo quyền cần có, không tìm đường vòng |
| 403 `untrusted_origin`, `untrusted_host`, `cross_site_request` | Xem phần Bảo mật trong maintain.md |
| 403 về approval hoặc PIN | Chỉ người dùng duyệt, trên giao diện của máy chủ. Không tự đặt, đoán hay hỏi PIN |
| 429 `SAFETY_QUEUE_FULL`, `ACCOUNT_ALREADY_GENERATING` | Chờ `Retry-After`; dùng `account: "auto"` |
| Job `failed` | Xem `error.reason`. `SAFETY_BLOCKED`: sửa prompt hoặc ảnh, không gửi lại y nguyên. `PROVIDER_BUSY`, `PROVIDER_FAILED`: chờ rồi gửi lại 1 lần. `QUOTA`, `QUOTA_WEEKLY`, `REGION_UNAVAILABLE`: đổi tài khoản. `PROXY_FAILED`: báo người dùng. `ACK_NO_FILE`: Muse nhận rồi mà chưa có file, gọi `POST /v1/jobs/{id}/recheck` sau vài phút |
| `ACCOUNT_VM_UNAVAILABLE` | Lỗi tạm phía Muse. Thử lại tối đa một lần với ID mới |
| `CHECKPOINT` | Dừng và báo người dùng. Không tìm cách vượt xác minh |

## Giới hạn

- Không gọi `/api/memory/forget`, xóa tài khoản, `bulk-action` hoặc `emergency-lock` nếu người dùng chưa yêu cầu đúng việc đó.
- Không in mật khẩu, cookie hay gói phiên đăng nhập ra câu trả lời.
- Quản lý tài khoản là việc của người dùng, tại `http://127.0.0.1:47899/accounts`.
