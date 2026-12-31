# Changelog

## 1.12.7 — 2026-12-31

Bản vá bảo mật, nên cập nhật nếu bạn cấp key cho người khác hoặc mở MeMuse ra ngoài máy mình.

- **Mở qua tunnel hay reverse proxy phải có key.** Yêu cầu được chuyển tiếp từ ngoài vào không còn được coi là người ngồi tại máy, nên không đọc được phiên đăng nhập của tài khoản.
- **Key thường không còn đọc được email, địa chỉ proxy, IP và ghi chú của tài khoản.** Các trang quản lý tài khoản và proxy cần key có quyền `admin`. `/v1/accounts` vẫn cho biết tên và trạng thái để chọn tài khoản.
- Công cụ MCP theo đúng quyền của key: key thường không nhập tài khoản, mở trình duyệt hay xoá ghi nhớ của chủ máy được.
- Key thường chỉ dùng được file và thư mục của mình; đường dẫn mạng `\\máy\thư-mục` bị từ chối.
- Trang web của MeMuse chỉ chạy mã của chính nó.

## 1.12.6 — 2026-12-29

- **Mỗi key chỉ thấy lượt của chính nó.** Danh sách lượt, file video và ảnh, cuộc trò chuyện, nối dài, huỷ và xoá đều tách theo key. Trước đây key nào cũng đọc được lượt của key khác. Người ngồi tại máy chạy MeMuse vẫn thấy tất cả.
- Hai key dùng trùng `request_id` không còn nhận nhầm lượt của nhau.
- Video đang chờ mà mọi tài khoản đều hết hạn mức thì báo `ACCOUNT_COOLDOWN` ngay, không treo nhiều giờ.

## 1.12.5 — 2026-12-29

- **Hết hạn mức video 7 ngày được nhận ra dù Muse viết kiểu nào.** Tài khoản đó nghỉ video, lượt tự chuyển sang tài khoản khác; trước đây nhiều câu bị coi là lỗi chung nên tài khoản hết hạn mức vẫn bị chọn lại.
- Tài khoản hết hạn mức video vẫn tạo ảnh được.
- `GET /api/safety-limits` có `video_accounts_ready`, `video_accounts_cooling`, `video_next_ready_at`.

## 1.12.4 — 2026-12-29

- **Cài đặt → Gặp lỗi? → Tạo báo lỗi:** tạo file .txt để gửi người hỗ trợ. File bỏ mật khẩu, cookie, key, email, proxy và mô tả video; MeMuse không tự gửi đi đâu.

## 1.12.3 — 2026-12-29

- Chia đều số lượt chạy cùng lúc cho các bên đang dùng (mỗi key ở mỗi máy là một bên): giới hạn 12 thì 2 bên mỗi bên 6, 3 bên mỗi bên 4. Một bên dùng thì được cả 12. Hàng chờ cũng chia đều.
- `GET /api/safety-limits` cho biết từng bên đang chạy, đang chờ bao nhiêu lượt và phần của họ.

## 1.12.2 — 2026-12-29

### Thêm

- `error.reason`: một từ cố định cho biết vì sao lượt hỏng (bị chặn an toàn, hết hạn mức, Muse bận, proxy lỗi…).
- `POST /v1/jobs/{id}/recheck`: lấy lại video ra muộn mà không tốn thêm lượt.
- `account` nhận cả mã `kp_...`; `account_strict` giữ lượt ở đúng tài khoản đã chọn.
- Chế độ chờ làm nốt trước khi khởi động lại (`drain`).

### Sửa

- Máy chủ chậm hoặc đứng vài giây khi có nhiều tài khoản và nhiều chương trình cùng hỏi trạng thái.
- Tài khoản hỏng từ hai lượt liền được xếp sau các tài khoản khác.

## 1.12.1 — 2026-12-28

### Sửa

- Muse tự thử lại video hỏng, có khi mất hơn 20 phút. MeMuse giờ chờ tới khi Muse báo xong, tối đa 25 phút, thay vì dừng ở phút thứ 10.
- Huỷ khi đang nối dài video cũng nhả chỗ ngay. Huỷ trước lúc gửi thì không gửi nữa, không tốn lượt.
- Tài khoản bị Muse báo sai vùng nghỉ 3 giờ thay vì 24 giờ, vì có tài khoản sau đó vẫn tạo được video.
- Dùng Kameleo: trình duyệt đang mở mà không có proxy sẽ được mở lại với đúng proxy.

## 1.12.0 — 2026-12-28

Đợt soát 101 câu hỏi kiểm tra tự động.

### Sửa

- **Một địa chỉ dị dạng (`//`) làm sập cả máy chủ.** Nên cập nhật nếu bạn mở MeMuse cho mạng LAN.
- Gửi `kind` sai chính tả bị âm thầm đổi thành video và tốn hạn mức. Giờ bị từ chối.
- Ảnh tham chiếu không tồn tại bị bỏ qua, video vẫn chạy mà thiếu ảnh. Giờ báo lỗi trước khi gửi. Tệp không phải ảnh hay video cũng bị từ chối.
- Mô tả quá 4.000 ký tự bị cắt mà không báo. Giờ có cảnh báo trong Studio và trong API (`prompt_truncated`).
- Gửi lại cùng `request_id` với `repeat` lớn hơn 1 tạo lượt trùng.
- Tải một phần file: đầu cuối vượt quá file làm máy khách treo, `bytes=-10` trả sai phần.
- Nhận đúng câu Muse báo chặn an toàn, đang bận và lỗi hai lần.
- JSON hỏng, dữ liệu quá lớn, huỷ lượt không tồn tại trả đúng mã 400, 413, 404. HEAD hoạt động.
- Cài đặt từ chối chế độ trình duyệt lạ và đường dẫn không tồn tại.

### Bảo mật

- **Key "tạo và huỷ" không còn thêm tài khoản, đổi proxy, mở trình duyệt trên máy chủ, đọc nhật ký hay hộp thư.** Các việc này cần key toàn quyền.
- Trang có thêm header chống nhúng và chống đoán kiểu file.

## 1.11.1 — 2026-12-28

### Sửa

- Dùng Kameleo: sau khi MeMuse khởi động lại, trình duyệt còn mở từ lần trước giữ cổng proxy đã đóng nên lượt tạo báo `ERR_PROXY_CONNECTION_FAILED`. Giờ MeMuse tự mở lại trình duyệt đó với cổng đúng, và lượt đang chạy dở được nối tiếp.

## 1.11.0 — 2026-12-28

### Thay đổi

- **Giao diện gọn lại ở mọi trang.** Thanh trái còn 5 mục. Cài đặt là một trang ngắn, đổi gì lưu ngay. Trang Tài khoản hiện danh sách trước, khung nhập chỉ mở khi bấm **Nhập nhiều tài khoản**. Phần ít dùng được gập lại hoặc chuyển sang trang riêng ở cuối Cài đặt.
- Hàng loạt đổi tên thành **Nhiều mô tả** và nằm trong khung nhập của Studio.

### Sửa

- Muse trả lời "đang tạo" rồi vài phút sau mới gửi video, nhưng MeMuse chỉ chờ thêm tối đa 3 phút rồi báo lỗi. Giờ chờ tới 10 phút.
- Lượt đã huỷ vẫn giữ chỗ tới 25 phút, làm lượt khác phải xếp hàng. Giờ huỷ là nhả chỗ trong vài giây.
- Nhận ra thêm câu báo hết hạn mức 7 ngày và câu báo video không dùng được ở quốc gia của tài khoản: cho tài khoản đó nghỉ video một ngày và chuyển lượt sang tài khoản khác.
- Tài khoản chỉ đang nghỉ giữa các lượt bị báo nhầm là "chưa có tài khoản, hãy đăng nhập". Giờ MeMuse nói còn nghỉ bao lâu.
- Trang Cài đặt và Hướng dẫn ghi cổng 47899 dù MeMuse đang chạy ở cổng khác.

## 1.10.1 — 2026-12-28

### Thay đổi

- Trình duyệt có sẵn (Chrome, Edge, Brave) chạy nhẹ hơn: bỏ những phần cửa sổ tài khoản không dùng tới, và giới hạn bộ nhớ đệm trên đĩa ở 50 MB mỗi tài khoản. Đo trên trang Muse: cửa sổ Edge từ 368 xuống 269 MB, chạy ngầm giảm 12–15%.

## 1.10.0 — 2026-12-28

### Mới

- **Giao diện mới cho các trang nâng cao**: Cài đặt, Tài khoản nâng cao, API & Agent và Hướng dẫn dùng chung thanh bên, màu và nút Sáng / Tối với Studio. Nhãn được viết lại cho dễ hiểu.
- **Bốn ngôn ngữ ở mọi trang.**
- **Tự mở cùng Windows** (Cài đặt › Tổng quan, mặc định tắt): chạy ngầm, không có cửa sổ, tự mở lại nếu gặp sự cố. Thêm lệnh `--background`, `--stop`, `--autostart on|off`.

### Thay đổi

- **MeMuse không còn tự chuyển lượt tạo sang Muse4AI.** Trước đây, khi chưa có tài khoản sẵn sàng, lượt tạo chạy bằng tài khoản Muse4AI trên máy mà không hỏi. Giờ phải bật ở Cài đặt › Tổng quan; khi tắt, MeMuse cũng không tìm key của Muse4AI.

### Sửa

- Kameleo mất hồ sơ của một tài khoản (lỗi 404, ví dụ sau khi cài lại): MeMuse tạo lại hồ sơ cho đúng tài khoản, nước và proxy đó.

## 1.9.0 — 2026-12-28

### Mới

- **Bốn ngôn ngữ**: trang Studio và trang Tài khoản có tiếng Việt, English, 简体中文 và 日本語. Chọn ở ô ngôn ngữ cuối thanh bên trái; trình duyệt nhớ lựa chọn. Các câu báo lỗi nhập tài khoản và proxy do máy chủ viết cũng được dịch. Các trang nâng cao (Cài đặt, API & Agent, Hướng dẫn) vẫn là tiếng Việt.
- Hướng dẫn sử dụng bằng tiếng Anh, tiếng Trung và tiếng Nhật trong thư mục `docs`.

### Sửa

- Dòng tài khoản viết lẫn hai kiểu dấu ngăn, `email:matkhau|2FA`, bị đọc nhầm: mật khẩu dính vào email và mã 2FA bị coi là mật khẩu. Giờ đọc đúng cả ba phần.
- Trang và script của giao diện được gửi kèm `Cache-Control: no-cache`, để sau khi cập nhật trình duyệt không dùng lại bản cũ.

## 1.8.0 — 2026-12-28

### Mới

- **Trang Tài khoản mới**, sáng và rõ: dán danh sách tài khoản, MeMuse tự nhận dạng từng dòng và cho xem trước (dòng nào đọc được, dòng nào trùng, tài khoản nào đã có) rồi mới chạy.
- **Proxy theo từng tài khoản**: tài khoản ở dòng N dùng proxy ở dòng N. Thiếu hoặc sai một dòng proxy thì dừng lại báo, không ghép lệch.
- **Báo cáo tài khoản lỗi**: ai chưa vào được và vì sao; chép danh sách, tải file .txt giữ nguyên dòng đã dán, hoặc đưa lại vào ô nhập để thử lại.
- **Hai bản tải về**: bản cài đặt (`Setup`, có shortcut và gỡ được trong Settings) và bản portable (giải nén là chạy, dữ liệu nằm trong thư mục đó).
- **Cập nhật không mất dữ liệu**: nút Cập nhật ngay trong ứng dụng (tải từ trang Releases, kiểm mã SHA-256); mở bản mới thì nó tự thay bản đang chạy; cơ sở dữ liệu được sao lưu trước khi một phiên bản mới chạy lần đầu.

### Sửa

- Thư viện media ở trang Cài đặt báo lỗi trên máy không cài Muse4AI.
- Trang API & Agent liệt kê địa chỉ LAN và dùng nó cho mẫu cấu hình trong khi MeMuse chỉ nghe trên máy này.
- Dòng không đọc được trong danh sách nhập không còn bị biến thành tài khoản rỗng.

### Thay đổi

- File tải về đổi tên: `MeMuse-<phiên bản>-Setup-win-x64.exe` và `MeMuse-<phiên bản>-portable-win-x64.zip`.
- Lệnh mở cổng tường lửa dùng chung một tên luật ở mọi nơi.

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
