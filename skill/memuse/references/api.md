# MeMuse API

Danh sách máy đọc được: `GET /v1/openapi.json`. Danh sách tool MCP: gọi `tools/list` tại `POST /mcp`.

## Media và job

| Endpoint | Ghi chú |
|---|---|
| `POST /v1/jobs` | `kind`, `prompt`, `account`, `request_id`, `reference_id(s)`, `reference_asset_id`, `reference_image_base64`, `conversation_id`, `r10`, `direct_output`, `wait_seconds` |
| `GET /v1/jobs?status=&limit=&cursor=` | Trả `jobs` và `next_cursor` |
| `GET /v1/jobs/{id}?wait=50` | Chờ tối đa 60 giây mỗi lần |
| `POST /v1/jobs/{id}/cancel` | Hủy job |
| `POST /v1/jobs/{id}/recheck` | Đọc lại hội thoại Muse của job hỏng để lấy file ra muộn. Không gửi gì cho Muse, không tốn lượt |
| `POST /api/safety-limits` `{"drain":true}` | Trước khi khởi động lại: lượt đang chạy làm nốt, lượt mới nằm chờ. `active_running` về 0 thì khởi động lại; lượt chờ tự chạy tiếp |
| `POST /v1/references` | JSON base64, hoặc gửi thẳng byte kèm header `X-File-Name` |
| `GET /v1/assets/{id}/content` | Hỗ trợ `Range` |
| `DELETE /v1/assets/{id}` | Chuyển vào `output/trash` |
| `POST /v1/assets/{id}/extend`, `POST /v1/conversations/{id}/extend` | Nối dài video |
| `GET /v1/extend-chains/{id}?wait=`, `POST .../cancel` | Theo dõi, hủy chuỗi nối |

`account` nhận tên hiển thị, email hoặc id `kp_...`. Mặc định tài khoản đang bận thì job chuyển sang tài khoản khác; thêm `"account_strict": true` để chờ đúng tài khoản đó.

Mỗi key chỉ thấy lượt, file, cuộc trò chuyện và chuỗi nối dài của chính nó; của key khác thì trả 404. Gọi từ chính máy này mà không kèm key thì thấy tất cả, nên mỗi chương trình phải luôn gửi key riêng. Lấy file theo `id` của lượt mình đã gửi, đừng chọn lượt mới nhất trong `GET /v1/jobs`.

Số lượt cùng lúc được chia đều cho các bên đang dùng, mỗi key ở mỗi máy là một bên. Hai chương trình dùng chung key trên cùng máy tính là một bên, nên tạo key riêng cho từng chương trình. Xem `callers` trong `GET /api/safety-limits`.

Job trả về: `id`, `status`, `account`, `thread_url`, `result.text`, `outputs[]` (`asset_id`, `mime`, `bytes`, `sha256`, `width`, `height`, `duration_ms`, `download_url`, `local_path`), `error.code`, `error.message`.

## Tương thích OpenAI, Anthropic, Codex

`GET /v1/models`, `POST /v1/chat/completions`, `/v1/messages`, `/v1/responses`, `/v1/images/generations`, `/v1/videos`.

- `stream: true` chỉ cắt nhỏ câu trả lời sau khi đã xong, không nhanh hơn.
- `usage` đếm ký tự, không phải token. Không dùng để tính chi phí.
- RAG tắt mặc định; bật bằng `use_rag: true`.

## Công cụ làm phim, nhạc (chạy tại máy, không tốn hạn mức Muse)

| Endpoint | Body chính |
|---|---|
| `POST /api/xuong/compile-shot` | `kind` (`anh`/`video`), `promptKf`, `promptClip`, `dialogueVi`, `horizontal`, `stepBackTier`, `r10` |
| `POST /api/xuong/cut-plan` | `targetSec`, `clipDurationSec`, `speechStartSec`, `speechEndSec`, `internalJumpCutsSec`, `shots[]` |
| `POST /api/music/compose` | `title`, `style` (`cinematic`, `lofi`, `cyberpunk`, `pop`, `ambient`), `bars`, `bpm`. Ra WAV, MIDI, MusicXML |
| `POST /api/avatar/plan` | `script`, `aspectRatio`, `targetDurationSec`, `bboxShift` |
| `POST /api/qa/verify` | `filePath` hoặc `content`. Kiểm header file và chữ giữ chỗ, không thay cho việc xem file |
| `POST /api/rag/search` | `query`, `topK` |
| `POST /api/quant/analyze` | `returns[]` hoặc `prices[]` |

## Employee và task

`/v1/employees` và `/v1/tasks` (mã `V-0001`): tạo task bằng `{"employee","prompt","request_id"}`, chờ bằng `GET /v1/tasks/{code}/wait?wait=50`, nhắn tiếp bằng `POST /v1/tasks/{code}/reply` với `{"message"}`.

## Quyền của key

| Quyền | Được làm |
|---|---|
| `read` | Chỉ GET |
| `generate`, `chat`, `mcp` | GET và các thao tác ghi thông thường. Hiện ba quyền này tương đương nhau |
| `workspace` | Thêm: gửi task có `command` (vẫn chờ người duyệt). Cần đi kèm một quyền ghi ở trên |
| `admin` | Thêm: key, cài đặt, giới hạn an toàn, xóa tài khoản, thao tác hàng loạt |

Không key nào tự duyệt được task.
