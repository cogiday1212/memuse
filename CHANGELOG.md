# Changelog

## 1.7.2 — 2026-12-28

### Sửa

- Mở một bản MeMuse mới trong lúc bản cũ đang chạy không còn xoá file của bản đang chạy; nếu khác phiên bản, MeMuse nói rõ file nào đang được dùng.
- Trên mạng LAN, chỉ key quyền `admin` mới mở được cửa sổ đăng nhập trên máy chủ.
- Chạy từ mã nguồn: `node server.mjs --lan` (và `npm run start:lan`) giờ cũng đóng trình duyệt khi thoát.
- Dọn mã và file thừa; sửa câu hướng dẫn về vị trí `ffmpeg`.

## 1.7.1 — 2026-12-28

### Sửa

- Khi chưa có tài khoản nào đăng nhập, thông báo lỗi giờ chỉ đúng chỗ để đăng nhập (tab Đăng Nhập). Bản 1.7.0 nhắc tới một tính năng không có trong ứng dụng.
- README nói rõ: nếu máy có Muse4AI đang mở và MeMuse chưa có tài khoản, lượt tạo được chuyển sang Muse4AI.
- Tài liệu ghi đúng phiên bản Node tối thiểu khi chạy từ mã nguồn: 22.13.

## 1.7.0 — 2026-12-28

Bản phát hành công khai đầu tiên.

### Mới

- **`MeMuse.exe`**: một file chạy luôn trên Windows 10 / 11 x64, không cần cài Node.js. Dữ liệu ở `%LOCALAPPDATA%\MeMuse`; có chế độ `--portable`, `--lan`, `--port`, `--home`, `--no-open`.
- **Đăng nhập bằng Chrome / Edge / Brave có sẵn trên máy**, không cần phần mềm nào khác: bấm một nút, đăng nhập trong cửa sổ hiện ra, MeMuse lưu phiên rồi đóng cửa sổ. Đóng cửa sổ giữa chừng thì bấm lại được ngay.
- **Trang Studio** (`/studio.html`): tạo video, ảnh, hỏi đáp; ảnh tham chiếu; hàng chờ; hàng loạt; thư viện; giao diện sáng và tối.
- **Trang Hướng dẫn** với bảng kiểm sẵn sàng đọc từ MeMuse đang chạy.
- Cổng tương thích OpenAI, Anthropic và MCP (39 tool), nối dài video 10 tới 60 giây.
- Tự nhập proxy riêng (tuỳ chọn). Không có proxy thì đi thẳng theo mạng của máy.

### Bảo mật

- Mặc định chỉ nghe ở `127.0.0.1`; chia sẻ LAN phải bật bằng `--lan`.
- Chặn `Origin` / `Host` lạ, quyền theo phạm vi của key, duyệt bằng PIN băm scrypt có khoá sau 5 lần sai.
- Cổng điều khiển của trình duyệt do MeMuse mở không còn nhận kết nối từ mọi nguồn.
- Thoát MeMuse là đóng luôn các cửa sổ trình duyệt nó đã mở.
