# Bảo mật

## Báo lỗ hổng

Mở một [báo cáo riêng tư](https://github.com/cogiday1212/memuse/security/advisories/new) trên GitHub. Đừng mở issue công khai cho lỗ hổng chưa vá. Hãy kèm phiên bản (`MeMuse.exe --version`), các bước tái hiện và ảnh hưởng bạn thấy.

Đừng bao giờ gửi kèm thư mục `data`, cookie, mật khẩu hay key `mmk_…` của bạn.

## MeMuse bảo vệ gì

- **Chỉ máy này theo mặc định.** MeMuse nghe ở `127.0.0.1`. Chia sẻ LAN phải bật bằng `--lan`, và khi đó mọi yêu cầu từ máy khác cần key `mmk_…`.
- **Chặn trang web lạ.** Yêu cầu có `Origin` hoặc `Host` không tin cậy bị từ chối (chống trang web gọi lén vào `127.0.0.1` và DNS rebinding). Cho phép thêm bằng `MEMUSE_ALLOWED_ORIGINS` và `MEMUSE_ALLOWED_HOSTS`.
- **Quyền theo key.** Key có phạm vi (`read`, `chat`, `generate`, `mcp`, `workspace`, `admin`); route quản trị cần `admin`. Đĩa chỉ lưu mã băm SHA-256 của key.
- **Duyệt bằng PIN.** Việc rủi ro cao do agent gửi tới chỉ chạy sau khi bạn duyệt bằng PIN, trên chính máy này và không kèm key của agent. PIN lưu dạng băm scrypt có muối; sai 5 lần khoá 5 phút.
- **Không vượt xác minh.** Khi Muse yêu cầu xác minh, MeMuse dừng tài khoản đó và báo cho bạn.
- **Việc của chủ máy.** Mở cửa sổ đăng nhập, tải báo cáo tài khoản lỗi (có dòng đã dán), cập nhật và yêu cầu MeMuse dừng chỉ làm được trên chính máy đó; key thường không làm được, và báo cáo cùng lệnh dừng không nhận key nào.
- **Cập nhật có kiểm chứng.** Nút Cập nhật chỉ tải từ trang Releases của repo này và chỉ dùng file khớp mã SHA-256 đã công bố. Trước khi phiên bản mới chạy lần đầu, cơ sở dữ liệu được sao lưu.

## Điều bạn cần tự giữ

- `%LOCALAPPDATA%\MeMuse\data` chứa mật khẩu và cookie **dạng thô**. Ai đọc được thư mục này là dùng được tài khoản của bạn.
- File exe chưa ký số. Chỉ tải từ trang Releases của repo này và so mã SHA-256.
- `GET /v1/assets/{id}/content` phục vụ file kết quả không cần key cho máy trong LAN khi bạn bật `--lan`.
