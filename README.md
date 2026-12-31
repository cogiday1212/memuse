<div align="center">

<img src="docs/assets/studio.png" alt="MeMuse Studio: thanh bên trái, khung nhập mô tả ở dưới, chọn Ảnh / Video / Hỏi đáp" width="100%" />

# MeMuse

### Studio Muse chạy trên máy bạn. Tải về, bấm đúp là dùng.

MeMuse là ứng dụng miễn phí, mã nguồn mở cho Windows. Bạn đăng nhập tài khoản Muse của mình, rồi tạo **video, ảnh và câu trả lời** ngay trên trang Studio, hoặc để Claude, ChatGPT, Cursor, Codex hay script của bạn gọi qua cổng chuẩn **OpenAI / Anthropic / MCP**.

[**Tải về**](https://github.com/cogiday1212/memuse/releases/latest) ·
[Cài đặt](#2-cài-đặt-và-mở-lần-đầu) ·
[Nhập tài khoản](#3-đăng-nhập-tài-khoản-muse) ·
[Tạo video](#4-tạo-video-ảnh-và-hỏi-đáp) ·
[Cập nhật](#5-cập-nhật-không-mất-dữ-liệu) ·
[Changelog](CHANGELOG.md) ·
[Store](https://t.me/aloxstore_bot)

**Tiếng Việt** · [English](docs/README-en.md) · [简体中文](docs/README-zh.md) · [日本語](docs/README-ja.md)

![license MIT](https://img.shields.io/badge/license-MIT-2D664D?style=flat-square)
![version 1.12.7](https://img.shields.io/badge/version-1.12.7-B4762B?style=flat-square)
![Windows 10 / 11 x64](https://img.shields.io/badge/Windows-10%20%2F%2011%20x64-1A50D7?style=flat-square)
![0 npm dependencies](https://img.shields.io/badge/npm%20dependencies-0-5F5A52?style=flat-square)

</div>

> MeMuse là dự án độc lập, **không liên kết với Meta hay Muse**. Nó làm việc trên tài khoản Muse của chính bạn; tuân theo điều khoản của Muse là trách nhiệm của bạn. MeMuse không tăng hạn mức và không vượt bước xác minh của Muse: gặp yêu cầu xác minh thì nó dừng và báo cho bạn.

**Bốn ngôn ngữ.** Mọi trang có tiếng Việt, English, 简体中文 và 日本語: chọn ở ô ngôn ngữ cuối thanh bên trái. Hướng dẫn bằng ba tiếng kia: [English](docs/README-en.md), [简体中文](docs/README-zh.md), [日本語](docs/README-ja.md).

## Mục lục

1. [Tải về: chọn bản nào](#1-tải-về-chọn-bản-nào)
2. [Cài đặt và mở lần đầu](#2-cài-đặt-và-mở-lần-đầu)
3. [Đăng nhập tài khoản Muse](#3-đăng-nhập-tài-khoản-muse)
4. [Tạo video, ảnh và hỏi đáp](#4-tạo-video-ảnh-và-hỏi-đáp)
5. [Cập nhật không mất dữ liệu](#5-cập-nhật-không-mất-dữ-liệu)
6. [Kết nối công cụ AI](#6-kết-nối-công-cụ-ai)
7. [Dùng chung trong mạng LAN](#7-dùng-chung-trong-mạng-lan)
8. [Dữ liệu, sao lưu và gỡ cài đặt](#8-dữ-liệu-sao-lưu-và-gỡ-cài-đặt)
9. [Bảo mật và quyền riêng tư](#9-bảo-mật-và-quyền-riêng-tư)
10. [Lỗi thường gặp](#10-lỗi-thường-gặp)
11. [Cho nhà phát triển](#11-cho-nhà-phát-triển)

## 1. Tải về: chọn bản nào

Vào trang [Releases](https://github.com/cogiday1212/memuse/releases/latest). Có hai bản, cùng một chương trình:

| Bản | File | Hợp với |
| --- | --- | --- |
| **Cài đặt** | `MeMuse-1.12.7-Setup-win-x64.exe` | Dùng lâu dài trên một máy. Có shortcut ở Desktop và Start Menu, gỡ được trong Settings của Windows. Dữ liệu ở `%LOCALAPPDATA%\MeMuse`. |
| **Portable** | `MeMuse-1.12.7-portable-win-x64.zip` | Không muốn cài. Giải nén ra đâu chạy ở đó, kể cả USB. Tài khoản, cài đặt và video nằm ngay trong thư mục đó. |

Máy cần **Windows 10 / 11 (64-bit)** và **Google Chrome, Microsoft Edge hoặc Brave** (Edge có sẵn trên Windows). Không cần cài Node.js hay bất cứ thứ gì khác.

Muốn chắc file tải về còn nguyên vẹn, so mã SHA-256 với file `.sha256.txt` cùng tên trên trang Releases:

```bat
certutil -hashfile MeMuse-1.12.7-Setup-win-x64.exe SHA256
```

## 2. Cài đặt và mở lần đầu

**Bản cài đặt**

1. Bấm đúp `MeMuse-1.12.7-Setup-win-x64.exe`.
2. File chưa ký số nên Windows hiện cảnh báo SmartScreen. Bấm **More info**, rồi **Run anyway**.
3. Một cửa sổ đen hiện ra, ghi rõ sẽ cài vào đâu. Nhấn **Enter** để cài (đóng cửa sổ nếu muốn huỷ).
4. Cài xong, MeMuse tự mở. Lần sau mở bằng shortcut **MeMuse** trên Desktop.

**Bản portable**

1. Giải nén file zip. Bạn được thư mục `MeMuse-portable`.
2. Bấm đúp `MeMuse.exe` trong thư mục đó (SmartScreen: **More info → Run anyway**).

**Khi MeMuse đang chạy**

- Có một **cửa sổ đen** ghi địa chỉ và thư mục dữ liệu. Đó chính là MeMuse: giữ nó mở trong lúc dùng, đóng nó là tắt MeMuse (trình duyệt do MeMuse mở cũng đóng theo).
- Trình duyệt tự mở `http://127.0.0.1:47899`. Lần đầu bạn thấy trang **Tài khoản** để đăng nhập; khi đã có tài khoản thì mở thẳng trang **Studio**. Trang **Hướng dẫn** ở thanh bên có bảng kiểm "đã sẵn sàng chưa".
- **Đổi ngôn ngữ:** ô chọn nằm cuối thanh bên trái, ngay dưới nút Sáng / Tối. Có tiếng Việt, English, 简体中文, 日本語; trình duyệt nhớ lựa chọn của bạn. Câu nào chưa có bản dịch (ví dụ vài ghi chú do máy chủ viết) thì hiện tiếng Việt.
- Chỉ máy này truy cập được. Muốn máy khác dùng chung, xem [mục 7](#7-dùng-chung-trong-mạng-lan).

**Tự mở cùng Windows (tuỳ chọn).** Vào **Cài đặt**, bật **Tự mở cùng Windows**. Từ lần đăng nhập Windows sau, MeMuse chạy ngầm, không có cửa sổ đen, và tự mở lại nếu gặp sự cố (nhật ký ở `logs\background.log` trong thư mục dữ liệu). Muốn tắt bản chạy ngầm: `MeMuse.exe --stop`. Nếu bạn mở MeMuse bằng cổng khác hoặc `--lan` rồi mới bật, các tuỳ chọn đó được giữ. Mặc định tính năng này tắt.

## 3. Đăng nhập tài khoản Muse

Mọi việc về tài khoản nằm ở trang **Tài khoản** (thanh bên trái của Studio, hoặc `http://127.0.0.1:47899/import.html`).

**Trình duyệt nào?** MeMuse dùng Chrome, Edge hoặc Brave có sẵn trên máy; không cần cài thêm gì. Mỗi tài khoản có hồ sơ trình duyệt riêng, tách khỏi trình duyệt bạn dùng hằng ngày. Kameleo chỉ là tuỳ chọn cho ai đã có. Muốn dùng một trình duyệt nhân Chromium khác, điền đường dẫn ở **Cài đặt › Đăng nhập** (chưa thử với trình duyệt nào ngoài ba loại trên).

### 3.1. Một tài khoản

Bấm **Đăng nhập 1 tài khoản**. Một cửa sổ Chrome / Edge hiện ra; bạn đăng nhập Muse như bình thường. Thấy bạn đã vào, MeMuse lưu phiên rồi tự đóng cửa sổ (chờ tối đa 5 phút). Lỡ đóng cửa sổ giữa chừng thì bấm lại.

### 3.2. Nhiều tài khoản một lúc

<img src="docs/assets/accounts-import.png" alt="Trang Tài khoản: dán danh sách, chọn proxy, xem trước rồi bắt đầu nhập" width="100%" />

Bấm **Nhập nhiều tài khoản** để mở khung nhập.

**Bước 1. Dán danh sách**, mỗi dòng một tài khoản, hoặc bấm **Chọn file .txt** (kéo thả file vào ô cũng được). MeMuse tự nhận dạng từng dòng:

| Bạn có | Viết thế này |
| --- | --- |
| Email và mật khẩu | `email@gmail.com\|matkhau` hoặc `email@gmail.com:matkhau` hoặc `email@gmail.com matkhau` |
| Thêm mã 2FA (chuỗi bí mật) | `email@gmail.com\|matkhau\|JBSWY3DPEHPK3PXP` hoặc `email@gmail.com:matkhau\|JBSWY3DPEHPK3PXP` |
| Thêm proxy riêng cho tài khoản đó | `email@gmail.com\|matkhau\|http://user:pass@host:port` |
| Cookie | Một dòng JSON `[{"name":"…","value":"…"}]`, hoặc chuỗi `ten=giatri; ten2=giatri2` |
| Email, mật khẩu kèm cookie | `email@gmail.com\|matkhau\|link\|[{…cookie JSON…}]` |
| Gói từ Muse4AI | `MUSE4AI_TEAM_V2\|…` |

Dòng bắt đầu bằng `#` được bỏ qua, nên bạn ghi chú thoải mái.

**Bước 2. Chọn cách dùng proxy** (xem [3.3](#33-proxy-theo-từng-tài-khoản)).

**Bước 3. Kiểm tra trước khi chạy.** MeMuse cho biết nó nhận được bao nhiêu tài khoản, dòng nào không đọc được, dòng nào trùng, tài khoản nào đã có sẵn, và mỗi tài khoản sẽ đi qua proxy nào. Chưa có gì chạy ở bước này. Thấy ổn thì bấm **Bắt đầu nhập**.

Ba lựa chọn cạnh nút bấm:

- **Chạy cùng lúc N tài khoản** (1 tới 6, mặc định 3).
- **Chạy ngầm**: không hiện cửa sổ trình duyệt.
- **Mở cửa sổ khi cần tự tay xác minh**: nếu Muse đòi xác minh, MeMuse mở cửa sổ để bạn tự làm.

### 3.3. Proxy theo từng tài khoản

| Cách | Nghĩa là |
| --- | --- |
| **Không dùng proxy** | Mọi tài khoản đi bằng mạng của máy. |
| **Mỗi tài khoản một proxy** | Dán danh sách proxy **cùng thứ tự** với danh sách tài khoản: tài khoản ở dòng 1 dùng proxy dòng 1, dòng 2 dùng proxy dòng 2. Thiếu proxy cho một dòng, hoặc có dòng proxy không đọc được, MeMuse dừng lại báo chứ không tự ghép lệch. |
| **Chia đều danh sách proxy** | Các tài khoản lần lượt nhận proxy trong danh sách, tối đa N tài khoản một proxy (mặc định 3). |
| **Proxy đã lưu trong MeMuse** | Dùng các proxy đã nhập sẵn ở trang Cài đặt (tab Đăng Nhập). |

Proxy viết theo một trong ba dạng: `host:port:user:pass`, `http://user:pass@host:port`, `socks5://host:port`. Dòng tài khoản nào đã ghi kèm proxy thì luôn dùng proxy đó.

Proxy tĩnh mua ở các nhà cung cấp (ví dụ TopProxy) thường có sẵn dạng `ip:port:user:pass`: dán thẳng vào là dùng được.

### 3.4. Tiến độ và báo cáo tài khoản lỗi

<img src="docs/assets/accounts-report.png" alt="Tiến độ nhập, báo cáo tài khoản lỗi và danh sách tài khoản đã lưu" width="100%" />

Trong lúc chạy, mỗi tài khoản có một trạng thái:

| Trạng thái | Nghĩa là | Bạn làm gì |
| --- | --- | --- |
| **Xong** | Đã vào được, sẵn sàng tạo. | Không cần làm gì. |
| **Lỗi** | Không vào được. Cột Ghi chú nói lý do (sai mật khẩu, proxy chết…). | Sửa dòng đó rồi nhập lại. |
| **Cần xác minh tay** | Muse đòi CAPTCHA hoặc xác minh. MeMuse dừng, không tự vượt. | Bấm **Mở cửa sổ** ở danh sách đã lưu và tự xác minh. |
| **Cần đăng nhập tay** | Đã tạo hồ sơ nhưng chưa có phiên Muse. | Bấm **Mở cửa sổ** và đăng nhập. |

Chạy xong, phần **Báo cáo tài khoản lỗi** gom những tài khoản chưa vào được, kèm lý do:

- **Chép danh sách**: chép tên, trạng thái và lý do (không kèm mật khẩu).
- **Tải file .txt**: file giữ nguyên dòng bạn đã dán của các tài khoản lỗi, mỗi dòng có ghi chú lý do phía trên. Dùng để thử lại hoặc gửi bảo hành.
- **Đưa vào ô nhập để thử lại**: đưa đúng các tài khoản lỗi trở lại bước 1.

### 3.5. Tài khoản đã lưu

Bảng cuối trang liệt kê mọi tài khoản: **Sẵn sàng**, **Đang tạo**, **Đang nghỉ** (giữa hai lượt), **Cần đăng nhập lại**. Mỗi dòng có nút **Mở cửa sổ** (mở trình duyệt của tài khoản đó) và **Xoá** (chỉ xoá phiên đã lưu trong MeMuse, tài khoản Muse của bạn không sao).

MeMuse tự giữ nhịp để bảo vệ tài khoản. Mặc định: cả máy tạo cùng lúc tối đa 5 lượt, mỗi tài khoản một lượt một lúc, nghỉ 45 tới 75 giây giữa hai lượt, và nghỉ 25 phút sau 6 video hoặc ảnh trong một giờ. Số lượt cùng lúc chỉnh ngay ở **Cài đặt**; các giới hạn khác ở **Cài đặt › Quản lý tài khoản chi tiết**.

## 4. Tạo video, ảnh và hỏi đáp

Mở **Studio**. Khung nhập nằm ở dưới cùng:

1. Chọn **Ảnh**, **Video** hoặc **Hỏi đáp**.
2. Với video và ảnh: chọn khung hình (9:16, 3:4, 1:1, 16:9); video chọn thêm thời lượng (5, 10, 15 giây); chọn số bản (×1 tới ×4).
3. Viết mô tả. **Enter** để gửi, **Shift+Enter** để xuống dòng.
4. Muốn dùng ảnh tham chiếu: bấm nút ảnh, kéo thả, hoặc dán ảnh vào khung. Tối đa 4 ảnh, mỗi ảnh tới 15 MB (PNG, JPEG, WebP). Trong mô tả gọi chúng là `@Image1`, `@Image2`.

Mỗi lượt hiện thành một thẻ: **Đang gửi → Đang chờ → Đang chạy → Xong**. Khi xong bạn có thể:

- **Tải về** file, hoặc bấm vào để xem lớn.
- **Kéo dài** video tới 15, 20, 30, 45 hoặc 60 giây, có thể ghi đoạn sau diễn ra thế nào.
- **Tạo video từ ảnh này**, **Dùng làm ảnh tham chiếu**, **Tạo lại**, **Dùng lại mô tả**.
- **Hỏi tiếp** trong cùng cuộc trò chuyện (với Hỏi đáp).
- **♡ Yêu thích**, hoặc **Chuyển vào thùng rác** (file sang thư mục `output\trash`).

**Nhiều mô tả** (nút trong khung nhập): dán nhiều mô tả, mỗi dòng một lượt, tối đa 20 dòng một lô, có nút **Dừng cả lô**.

Các trang còn lại ở thanh bên:

| Trang | Dùng để |
| --- | --- |
| **Hàng chờ** | Xem mọi lượt theo trạng thái: đang chạy, đang chờ, cần xem, lỗi, xong, đã huỷ. |
| **Thư viện** | Mọi video và ảnh đã tạo, lọc theo loại, theo lô, theo yêu thích, tìm theo mô tả. |
| **Tài khoản** | Đăng nhập, nhập nhiều tài khoản, xem tài khoản nào sẵn sàng. |
| **Cài đặt** | Tự mở cùng Windows, số lượt cùng lúc, trình duyệt, proxy. Cuối trang có Hướng dẫn, Quản lý tài khoản chi tiết, Kết nối công cụ AI, và Công cụ thử nghiệm (nhạc 5 track, dựng cảnh, kho tài liệu, giao việc cho agent có duyệt bằng PIN). |

Vài điều nên biết trước:

- Muse không có tham số khung hình hay thời lượng. Studio viết các lựa chọn đó vào mô tả, nên kết quả có thể khác với lựa chọn.
- "Xong" nghĩa là đã có file. Hãy mở file ra xem trước khi dùng.
- **Cần xem** nghĩa là Muse có thể đã nhận yêu cầu nhưng MeMuse chưa chắc. Bấm **Xem trên Muse** trước khi tạo lại, để không tốn lượt hai lần.
- Mô tả video và ảnh bị cắt ở 4.000 ký tự, hỏi đáp ở 32.000.

## 5. Cập nhật không mất dữ liệu

Tài khoản, cài đặt và video nằm trong thư mục dữ liệu, tách khỏi file chương trình. Cập nhật chỉ thay file chương trình.

**Cách 1: bấm nút trong ứng dụng.** Khi có bản mới, cuối thanh bên trái hiện **Có bản mới …** và nút **Cập nhật ngay**. MeMuse tải bản mới từ trang Releases của dự án này, so mã SHA-256 với mã đã công bố, thay file rồi tự khởi động lại.

**Cách 2: cài đè.** Tải bản mới về rồi mở nó:

- Bản cài đặt: chạy file Setup mới. Nó thay bản cũ, giữ nguyên dữ liệu và shortcut.
- Bản portable: chép `MeMuse.exe` mới đè lên file cũ trong thư mục portable.

Không cần tắt bản đang chạy trước: bản mới tự yêu cầu bản cũ dừng rồi thế chỗ. (Bản 1.7.x chưa biết nhường chỗ: khi đó hãy đóng cửa sổ MeMuse cũ rồi mở bản mới.)

**Sao lưu tự động.** Lần đầu một phiên bản mới chạy trên dữ liệu cũ, MeMuse chép cơ sở dữ liệu vào thư mục `backup` cạnh thư mục `data` (giữ 5 bản gần nhất). Muốn quay lại: tắt MeMuse, chép file trong `backup` đè lên `data\memuse.sqlite`, xoá hai file `memuse.sqlite-wal` và `memuse.sqlite-shm` nếu có, rồi mở lại.

## 6. Kết nối công cụ AI

MeMuse nói chuẩn mà công cụ của bạn đã biết. Trên chính máy này không cần key.

| Giao thức | Địa chỉ |
| --- | --- |
| OpenAI (`/v1/chat/completions`, `/v1/responses`, `/v1/images/generations`, `/v1/videos`) | `http://127.0.0.1:47899/v1` |
| Anthropic Messages | `http://127.0.0.1:47899/v1/messages` |
| MCP (39 tool) | `http://127.0.0.1:47899/mcp` |
| OpenAPI | `http://127.0.0.1:47899/v1/openapi.json` |

```bash
# Claude Code
claude mcp add --transport http memuse http://127.0.0.1:47899/mcp
```

```json
{ "mcpServers": { "memuse": { "url": "http://127.0.0.1:47899/mcp" } } }
```

Trang **Cài đặt › Kết nối công cụ AI** (`/api-agent`) có sẵn đoạn cấu hình để chép cho Claude Code, Cursor, Codex, Cline, n8n và SDK; ở đó bạn cũng tạo và thu hồi key `mmk_…`. Ba mức quyền: chỉ xem, tạo và huỷ, toàn quyền. Thêm tài khoản, đổi proxy, mở trình duyệt trên máy chủ và đọc nhật ký cần key toàn quyền.

Tạo media bằng API gốc:

```bash
curl -X POST http://127.0.0.1:47899/v1/jobs \
  -H "content-type: application/json" \
  -d '{"kind":"video","prompt":"...","account":"auto","request_id":"tap01-shot03-v1"}'

curl "http://127.0.0.1:47899/v1/jobs/<id>?wait=50"   # lặp tới khi succeeded | failed | cancelled | needs_review
```

- Đặt `request_id` riêng và cố định cho từng shot. Gửi lại cùng ID trả về lượt cũ, không tạo lượt mới.
- Gặp `429` thì chờ theo `Retry-After`. `needs_review` chưa phải thất bại: xem `thread_url` trước khi gửi lại.
- Ảnh tham chiếu: `POST /v1/references` với `{"base64","mime","filename"}`, rồi gọi trong mô tả là `@Image1`.
- Nối dài video: `POST /v1/assets/{asset_id}/extend` với `{"target_seconds":30,"mode":"auto"}` (10 tới 60 giây).

Bộ hướng dẫn cho agent nằm ở [`skill/memuse`](skill/memuse/SKILL.md).

## 7. Dùng chung trong mạng LAN

Mặc định MeMuse chỉ nghe trên máy này. Để máy khác trong nhà hoặc văn phòng dùng chung:

1. Mở MeMuse bằng `MeMuse.exe --lan` (bản portable có sẵn `1-CLICK-START-LAN.bat`).
2. Chạy `1-CLICK-OPEN-FIREWALL-47899.bat` một lần: nó xin quyền Admin và chỉ mở cổng TCP 47899 cho mạng Private.
3. Ở trang **Kết nối công cụ AI**, tạo một key cho mỗi máy hoặc mỗi người.
4. Máy khác mở `http://<IP máy này>:47899/studio.html`, nhập key khi được hỏi.

Trên LAN, mọi yêu cầu đều cần key. Việc của chủ máy (đăng nhập tài khoản, cập nhật, duyệt PIN, đổi cài đặt) chỉ làm được trên chính máy chạy MeMuse.

## 8. Dữ liệu, sao lưu và gỡ cài đặt

| Gì | Bản cài đặt | Bản portable |
| --- | --- | --- |
| Tài khoản, phiên đăng nhập, key, cài đặt | `%LOCALAPPDATA%\MeMuse\data` | `data` trong thư mục portable |
| Video và ảnh tạo ra | `%LOCALAPPDATA%\MeMuse\output` | `output` |
| Bản sao lưu trước mỗi lần cập nhật | `%LOCALAPPDATA%\MeMuse\backup` | `backup` |
| Chương trình | `%LOCALAPPDATA%\Programs\MeMuse\MeMuse.exe` | `MeMuse.exe` |

Dán `%LOCALAPPDATA%\MeMuse` vào thanh địa chỉ của File Explorer để mở thư mục dữ liệu.

**Chuyển sang máy khác:** tắt MeMuse, chép cả thư mục dữ liệu (hoặc cả thư mục portable) sang máy mới.

**Gỡ bản cài đặt:** Settings › Apps › Installed apps › **MeMuse** › Uninstall (hoặc chạy `MeMuse.exe --uninstall`). Dữ liệu được giữ lại, trừ khi bạn gõ `XOA` khi được hỏi. **Gỡ bản portable:** xoá thư mục đó.

Tuỳ chọn khi mở bằng dòng lệnh hoặc sửa shortcut:

| Lệnh | Tác dụng |
| --- | --- |
| `MeMuse.exe --port 48000` | Đổi cổng (mặc định 47899) |
| `MeMuse.exe --lan` | Cho máy khác trong mạng LAN truy cập |
| `MeMuse.exe --no-open` | Không tự mở trình duyệt |
| `MeMuse.exe --portable` | Lưu dữ liệu cạnh file exe (giống có file `MeMuse.portable`) |
| `MeMuse.exe --home D:\MeMuse` | Chọn thư mục dữ liệu |
| `MeMuse.exe --background` | Chạy ngầm, không có cửa sổ, tự mở lại nếu gặp sự cố |
| `MeMuse.exe --stop` | Tắt MeMuse đang chạy, kể cả bản chạy ngầm |
| `MeMuse.exe --autostart on` / `off` | Bật / tắt tự mở ngầm cùng Windows |
| `MeMuse.exe --install` / `--uninstall` | Cài vào máy / gỡ khỏi máy |

`ffmpeg` là tuỳ chọn (nén ảnh tham chiếu lớn, trộn âm thanh). MeMuse tìm nó ở `bin\ffmpeg.exe` cạnh thư mục `data`, rồi tới `PATH`.

## 9. Bảo mật và quyền riêng tư

- Thư mục `data` chứa **mật khẩu và cookie dạng thô**. Ai đọc được thư mục này là dùng được tài khoản của bạn: đừng gửi nó cho ai, đừng đưa lên mạng. File báo cáo lỗi `.txt` cũng chứa dòng bạn đã dán.
- MeMuse chỉ nghe trên máy bạn trừ khi mở bằng `--lan`. Trang web lạ bị chặn gọi vào MeMuse.
- **Đừng đưa MeMuse ra Internet.** Yêu cầu đi qua tunnel hay reverse proxy web phải có key, nhưng tunnel TCP thô (`ssh -R`, `ngrok tcp`, `frp` kiểu tcp) trông giống hệt người ngồi tại máy. Buộc phải dùng thì bật **bắt buộc API key** trước.
- Khi cấp key cho người khác, dùng quyền thường. Key đó tạo được video và ảnh, xem được tên và trạng thái tài khoản, nhưng không xem được email, proxy hay phiên đăng nhập. Key `admin` ngang quyền chủ máy: đừng đưa cho ai.
- Key `mmk_…` chỉ hiện một lần; đĩa chỉ lưu mã băm SHA-256. Việc rủi ro cao do agent gửi tới phải được bạn duyệt bằng PIN ngay trên máy; sai PIN 5 lần thì khoá 5 phút.
- **MeMuse kết nối tới đâu:** Muse (để đăng nhập và tạo), `api.github.com` (xem có bản mới không, nhiều nhất 30 phút một lần khi bạn mở trang), proxy bạn đã nhập, và hộp thư của tài khoản khi cần đọc mã đăng nhập. Không có máy chủ nào của MeMuse nhận dữ liệu của bạn.
- **Nếu máy có cài Muse4AI:** mặc định MeMuse không gửi gì sang Muse4AI và không tìm key của nó. Muốn Muse4AI chạy thay khi MeMuse chưa có tài khoản sẵn sàng, bật **Dùng Muse4AI khi MeMuse hết tài khoản** ở **Cài đặt**. Khi bật, MeMuse tìm key `msk_…` của Muse4AI trong `~/.claude.json`, `~/.codex/config.toml` và `%APPDATA%\Muse4AI\oauth-token.json`, và lượt tạo tốn lượt của tài khoản trong Muse4AI. Dù bật hay tắt, MeMuse vẫn đọc (không ghi) cơ sở dữ liệu của Muse4AI ở `%APPDATA%\MuseStudio` để hiển thị tài khoản.
- File chưa ký số. Chỉ tải từ trang Releases của repo này và so mã SHA-256. Báo lỗ hổng: xem [SECURITY.md](SECURITY.md).

## 10. Lỗi thường gặp

Không tìm thấy lỗi của bạn ở bảng dưới? Vào **Cài đặt → Gặp lỗi? → Tạo báo lỗi**, đọc lại nội dung, bấm **Tải file .txt** rồi gửi file đó cho người hỗ trợ. File không có mật khẩu, cookie, key, email, proxy hay mô tả video, và MeMuse không tự gửi đi đâu.

| Bạn thấy | Cách xử lý |
| --- | --- |
| Windows chặn file, hiện "Windows protected your PC" | Bấm **More info → Run anyway**. Đây là cảnh báo cho file chưa ký số. |
| "Chưa có tài khoản Muse sẵn sàng…" | Mở trang **Tài khoản** và đăng nhập ít nhất một tài khoản. |
| "Chưa thấy Chrome hay Edge trên máy" | Cài Chrome hoặc Edge rồi mở lại MeMuse. |
| "Cổng 47899 đang bị chương trình khác dùng" | Mở bằng cổng khác: `MeMuse.exe --port 47900`. |
| "MeMuse … đang chạy sẵn" | MeMuse đã mở rồi: dùng tab trình duyệt đang có, hoặc tìm cửa sổ đen của nó. |
| Tài khoản báo **Cần xác minh tay** | Muse đòi xác minh. Bấm **Mở cửa sổ** ở tài khoản đó và tự làm. |
| Lượt tạo báo **Cần xem** | Bấm **Xem trên Muse** để biết Muse đã tạo chưa, rồi mới tạo lại. |
| `429 SAFETY_QUEUE_FULL` hoặc tài khoản **Đang nghỉ** | MeMuse đang giữ nhịp cho tài khoản. Chờ, hoặc thêm tài khoản. |
| `401 invalid_api_key` trên máy khác trong LAN | Key thiếu, sai hoặc đã thu hồi. Tạo key mới ở trang Kết nối công cụ AI. |
| Bấm Cập nhật mà báo không khớp mã băm | File tải về bị hỏng và đã bị bỏ. Thử lại, hoặc tải tay từ trang Releases. |
| Giao diện trông cũ sau khi cập nhật | Nhấn **Ctrl+F5** để trình duyệt nạp lại. |

## 11. Cho nhà phát triển

```bash
git clone https://github.com/cogiday1212/memuse.git
cd memuse
node server.mjs          # Node >= 22.13, không cần npm install; thêm --lan để chia sẻ LAN
npm test                 # dùng thư mục tạm và cổng ngẫu nhiên
npm run build:exe        # Windows x64, đã thử với Node 26.15: ra dist\ bản Setup và bản portable
```

Bước build đóng gói runtime Node cùng toàn bộ app vào một file (Node SEA). Nó tải công cụ `rcedit` một lần để gắn icon; thêm `--no-icon` để bỏ qua. File Setup và file trong bản portable là cùng một chương trình: tên file có chữ `Setup` thì bấm đúp sẽ cài, có file `MeMuse.portable` bên cạnh thì chạy kiểu portable.

| File | Vai trò |
| --- | --- |
| `server.mjs` | Route HTTP, tool MCP, OpenAPI |
| `src/muse-gateway.mjs` | Lượt tạo, file kết quả, nối video, bộ điều tiết an toàn |
| `src/kameleo-bridge.mjs` · `src/native-browser-engine.mjs` | Tài khoản và trình duyệt: Chrome / Edge có sẵn qua CDP, hoặc Kameleo nếu bạn đã cài |
| `src/muse-noise-channel.mjs` | Kênh trao đổi với Muse |
| `src/request-guard.mjs` · `src/link-dispatch.mjs` | Chặn nguồn lạ, quyền của key, PIN duyệt |
| `src/updater.mjs` · `src/autostart.mjs` | Tự cập nhật · tự mở cùng Windows |
| `src/db.mjs` | SQLite |
| `public/` | Giao diện (`studio.*` và `import.*` là hai trang chính; `base.css` là màu và thanh bên chung; `i18n.js` và `i18n-dict.js` là bốn ngôn ngữ) |
| `build/` | Launcher (cài đặt, cài đè, sao lưu) và script build |
| `tests/` | `npm test` |

## Ghi công

MeMuse học từ nhiều dự án mã nguồn mở quanh Muse, trong đó có [Muse4AI](https://github.com/andrew-babo/muse4ai) (API của MeMuse tương thích với `/v1/jobs` của nó). Danh sách đầy đủ và điều MeMuse lấy từ mỗi dự án nằm ở tab **Quant Risk & Ma Trận** của trang Cài đặt và trong [`src/repo-matrix.mjs`](src/repo-matrix.mjs).

## Giấy phép

[MIT](LICENSE). File exe có kèm runtime Node.js, phát hành theo giấy phép riêng của Node.js.
