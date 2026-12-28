# Bảo trì MeMuse

## Bản đồ code

| File | Vai trò |
|---|---|
| `server.mjs` | Route HTTP, tool MCP, OpenAPI |
| `src/request-guard.mjs` | Chặn Origin/Host lạ, quyền của key theo route |
| `src/link-dispatch.mjs` | Key, PIN, duyệt và chạy task, WinOps |
| `src/muse-gateway.mjs` | Job, asset, nối video, bộ điều tiết an toàn |
| `src/db.mjs` | SQLite `data/memuse.sqlite` |
| `public/` | Giao diện `/` và `/accounts`, đọc thẳng từ đĩa nên sửa là có hiệu lực ngay |
| `tests/` | `memuse.test.mjs` (tổng thể), `security.test.mjs` (bảo mật) |

## Trước khi sửa

Có thể có phiên khác cùng sửa.

1. Sao lưu các file sẽ sửa ra ngoài dự án.
2. Đọc lại file ngay trước khi ghi. Sửa từng đoạn nhỏ, không ghi đè cả file.
3. Thêm route mới thì xét quyền trong `request-guard.mjs`; route nhạy cảm phải vào `ADMIN_ROUTES`.
4. Chèn dữ liệu vào `innerHTML` phải qua `esc()`.

## Test

```bash
npm test
```

Test dùng thư mục tạm và cổng ngẫu nhiên, không đụng server đang chạy. Thử tay cũng vậy: dùng `createMeMuseApp({ dataDir, outputDir })` với thư mục tạm, không thử trên dữ liệu thật.

## Khởi động lại

Sửa file `.mjs` chỉ có hiệu lực sau khi khởi động lại. Chỉ làm khi người dùng đồng ý.

1. Chờ `active_running` và `waiting_queue_depth` trong `GET /api/safety-limits` về 0. Job bị ngắt trước khi có `conversation_id` sẽ thành `needs_review`.
2. Tìm đúng PID đang nghe cổng 47899 và kiểm tra đó đúng là MeMuse (`MeMuse.exe` hoặc `node server.mjs`). Không tắt mọi tiến trình `node` hay trình duyệt khác của người dùng.
3. Mở lại `MeMuse.exe`, hoặc chạy `node server.mjs` trong thư mục mã nguồn.
4. Kiểm tra `GET /healthz` và `GET /api/approval/status` đều trả 200.

## Bảo mật

- Gọi từ website ở nguồn khác bị chặn. Cho phép bằng `MEMUSE_ALLOWED_ORIGINS=http://192.168.1.50:3000`; truy cập bằng tên miền thì thêm `MEMUSE_ALLOWED_HOSTS`. Khai báo trước khi khởi động, không mở lại CORS `*`.
- PIN duyệt do người dùng tự đặt ở tab Agent Link (ít nhất 6 ký tự). Sai 5 lần khóa 5 phút.
- `data/memuse.sqlite` chứa mật khẩu và cookie dạng thô. Không chia sẻ, không commit `data/` và `output/`.
- `GET /v1/assets/{id}/content` không đòi key trong LAN.

## Vấn đề đã biết

- `runWinOps` dùng `spawnSync`, làm cả server đứng vài giây mỗi lần gọi `/api/winops/status`. Không gọi lặp.
- `request_id` không chống gửi đúp khi `repeat` > 1.
