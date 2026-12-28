<div align="center">

<img src="docs/assets/studio.png" alt="MeMuse Studio: thanh bên trái, khung nhập mô tả ở dưới, chọn Ảnh / Video / Hỏi đáp" width="100%" />

# MeMuse

### Studio Muse chạy trên máy bạn. Một file exe, không cần cài gì thêm.

MeMuse là ứng dụng miễn phí, mã nguồn mở cho Windows. Bạn đăng nhập tài khoản Muse của mình, rồi tạo **video, ảnh và câu trả lời** ngay trên trang Studio, hoặc để Claude, ChatGPT, Cursor, Codex hay script của bạn gọi qua cổng chuẩn **OpenAI / Anthropic / MCP**.

[**Tải về**](https://github.com/cogiday1212/memuse/releases/latest) ·
[Bắt đầu nhanh](#bắt-đầu-nhanh) ·
[Kết nối agent](#kết-nối-agent-và-công-cụ-ai) ·
[Changelog](CHANGELOG.md) ·
[Bảo mật](SECURITY.md) ·
[Store](https://t.me/aloxstore_bot)

![license MIT](https://img.shields.io/badge/license-MIT-2D664D?style=flat-square)
![version 1.7.1](https://img.shields.io/badge/version-1.7.1-B4762B?style=flat-square)
![Windows 10 / 11 x64](https://img.shields.io/badge/Windows-10%20%2F%2011%20x64-1A50D7?style=flat-square)
![0 npm dependencies](https://img.shields.io/badge/npm%20dependencies-0-5F5A52?style=flat-square)

</div>

> MeMuse là dự án độc lập, **không liên kết với Meta hay Muse**. Nó làm việc trên tài khoản Muse của chính bạn; tuân theo điều khoản của Muse là trách nhiệm của bạn. MeMuse không tăng hạn mức và không vượt bước xác minh của Muse: gặp yêu cầu xác minh thì nó dừng và báo cho bạn.

**English, in one paragraph.** MeMuse is a free, open-source Windows app that runs a local Muse studio and an OpenAI / Anthropic / MCP compatible gateway on your own PC and your own Muse account. Download `MeMuse-1.7.1-win-x64.exe` from [Releases](https://github.com/cogiday1212/memuse/releases/latest), double-click it, sign in to Muse in the window it opens, and create. The interface is in Vietnamese. Not affiliated with Meta.

## Bắt đầu nhanh

1. **Tải.** Vào [Releases](https://github.com/cogiday1212/memuse/releases/latest), tải `MeMuse-1.7.1-win-x64.exe` (hoặc bản `.zip` nhỏ hơn, giải nén ra là có exe).
2. **Mở.** Bấm đúp file exe. File chưa ký số nên Windows hiện cảnh báo SmartScreen: bấm **More info → Run anyway**. Trình duyệt tự mở `http://127.0.0.1:47899`.
3. **Đăng nhập Muse.** Ở trang chính, mở tab **Đăng Nhập** rồi bấm **Mở Trình Duyệt Đăng Nhập Muse**. Một cửa sổ Chrome / Edge hiện ra; bạn đăng nhập như bình thường, MeMuse lưu phiên rồi tự đóng cửa sổ.
4. **Tạo.** Mở **Tạo Video** (`/studio.html`), nhập mô tả, chọn Ảnh / Video / Hỏi đáp, bấm gửi. Xong thì xem, tải về hoặc nối dài video ngay trên trang.

<img src="docs/assets/login.png" alt="Thẻ đăng nhập: nút Mở Trình Duyệt Đăng Nhập Muse, chọn trình duyệt chạy tài khoản" width="100%" />

Máy cần: **Windows 10 / 11 (x64)** và **Google Chrome, Microsoft Edge hoặc Brave** (Edge có sẵn trên Windows). Không cần cài Node.js, không cần `npm install`.

Muốn kiểm tra file tải về, so mã SHA-256 với file `.sha256.txt` đi kèm:

```bat
certutil -hashfile MeMuse-1.7.1-win-x64.exe SHA256
```

## Có gì bên trong

| Trang | Dùng để |
| --- | --- |
| **Studio** `/studio.html` | Tạo video, ảnh, hỏi đáp; ảnh tham chiếu (kéo thả hoặc dán); hàng chờ; chạy hàng loạt tối đa 20 mô tả một lô; thư viện |
| **Trang chính** `/` | Đăng nhập tài khoản, nhập proxy riêng (tuỳ chọn), gen song song trên nhiều tài khoản, nhạc 5 track, kế hoạch avatar, kho tài liệu đa ngữ, giao việc cho agent có duyệt bằng PIN |
| **Tài khoản** `/accounts` | Xem trạng thái từng tài khoản, giới hạn an toàn, lọc và thao tác hàng loạt |
| **API & Agent** `/api-agent` | Cấp và thu hồi key `mmk_…`, đoạn cấu hình dán sẵn cho từng agent, thử lệnh |
| **Hướng dẫn** `/guide.html` | Bảng kiểm "đã sẵn sàng chưa" đọc trực tiếp từ MeMuse đang chạy |

<img src="docs/assets/guide.png" alt="Trang Hướng dẫn với bảng kiểm sẵn sàng" width="100%" />

Một vài điều nên biết trước:

- Muse không có tham số khung hình hay thời lượng. Studio viết các lựa chọn đó vào mô tả, nên kết quả có thể khác với lựa chọn.
- Mỗi tài khoản chỉ chạy một lượt tạo một lúc, có quãng nghỉ giữa các lượt và trần theo giờ. Các giới hạn này bảo vệ tài khoản của bạn; chỉnh ở trang Tài khoản.
- "Xong" nghĩa là đã có file. Hãy mở file ra xem trước khi dùng.

## Kết nối agent và công cụ AI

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

Tạo media bằng API gốc:

```bash
curl -X POST http://127.0.0.1:47899/v1/jobs \
  -H "content-type: application/json" \
  -d '{"kind":"video","prompt":"...","account":"auto","request_id":"tap01-shot03-v1"}'

curl "http://127.0.0.1:47899/v1/jobs/<id>?wait=50"   # lặp tới khi succeeded | failed | cancelled | needs_review
```

- Đặt `request_id` riêng và cố định cho từng shot. Gửi lại cùng ID trả về lượt cũ, không tạo lượt mới.
- Mô tả video và ảnh bị cắt ở 4.000 ký tự, hỏi đáp ở 32.000, không báo lỗi.
- Gặp `429` thì chờ theo `Retry-After`. `needs_review` chưa phải thất bại: xem `thread_url` trước khi gửi lại.
- Ảnh tham chiếu: `POST /v1/references` với `{"base64","mime","filename"}`, rồi gọi trong mô tả là `@Image1`, `@Image2`.
- Nối dài video: `POST /v1/assets/{asset_id}/extend` với `{"target_seconds":30,"mode":"auto"}` (10 tới 60 giây).

Bộ hướng dẫn cho agent nằm ở [`skill/memuse`](skill/memuse/SKILL.md).

## Dùng trong mạng LAN

Mặc định MeMuse chỉ nghe trên máy này. Để máy khác trong nhà hoặc văn phòng dùng chung:

1. Chạy `MeMuse.exe --lan` (hoặc `1-CLICK-START-LAN.bat` trong bản zip).
2. Chạy `1-CLICK-OPEN-FIREWALL-47899.bat` một lần: nó xin quyền Admin và chỉ mở cổng TCP 47899 cho mạng Private.
3. Máy khác mở `http://<IP máy này>:47899` và gửi key qua `Authorization: Bearer mmk_…` hoặc `x-api-key`. Cấp key ở trang **API & Agent**.

Trang web ở nguồn khác bị chặn gọi vào MeMuse. Muốn cho phép một nguồn, đặt `MEMUSE_ALLOWED_ORIGINS=http://192.168.1.50:3000` trước khi mở; truy cập bằng tên miền thì thêm `MEMUSE_ALLOWED_HOSTS`.

## Dữ liệu nằm ở đâu

| Gì | Ở đâu |
| --- | --- |
| Tài khoản, phiên đăng nhập, key, cài đặt | `%LOCALAPPDATA%\MeMuse\data` |
| Video và ảnh tạo ra | `%LOCALAPPDATA%\MeMuse\output` |

Cập nhật chỉ là thay file exe mới; dữ liệu giữ nguyên. Gỡ bỏ: xoá file exe và thư mục `%LOCALAPPDATA%\MeMuse`.

| Lệnh | Tác dụng |
| --- | --- |
| `MeMuse.exe --portable` | Lưu dữ liệu ngay cạnh file exe (hoặc đặt một file tên `MeMuse.portable` cạnh exe) |
| `MeMuse.exe --home D:\MeMuse` | Chọn thư mục dữ liệu |
| `MeMuse.exe --port 48000` | Đổi cổng |
| `MeMuse.exe --no-open` | Không tự mở trình duyệt |

`ffmpeg` là tuỳ chọn (nén ảnh tham chiếu lớn, trộn âm thanh). MeMuse tìm nó trong `PATH` hoặc ở `bin\ffmpeg.exe` trong thư mục dữ liệu.

## Bảo mật

- Thư mục `data` chứa **mật khẩu và cookie dạng thô**. Đừng gửi nó cho ai, đừng đưa lên git.
- Mọi yêu cầu từ máy khác đều cần key `mmk_…`; key chỉ hiện một lần, đĩa chỉ lưu mã băm SHA-256.
- Việc rủi ro cao do agent gửi tới phải được bạn duyệt bằng PIN, ngay trên máy này. Sai PIN 5 lần thì khoá 5 phút.
- **Nếu máy có cài Muse4AI:** MeMuse đọc (không ghi) cơ sở dữ liệu của Muse4AI ở `%APPDATA%\MuseStudio` để hiển thị tài khoản của nó, và tìm key `msk_…` của Muse4AI trong `~/.claude.json`, `~/.codex/config.toml` và `%APPDATA%\Muse4AI\oauth-token.json` để gọi Muse4AI. Key chỉ được gửi tới địa chỉ Muse4AI trong cài đặt, mặc định là chính máy này (`127.0.0.1:47821`). **Khi MeMuse chưa có tài khoản nào sẵn sàng mà Muse4AI đang mở, lượt tạo được chuyển sang Muse4AI và chạy trên tài khoản của Muse4AI.** Không muốn vậy thì đăng nhập ít nhất một tài khoản trong MeMuse, hoặc đặt biến môi trường `MEMUSE_MUSE4AI_URL=http://127.0.0.1:1` trước khi mở.
- Báo lỗ hổng: xem [SECURITY.md](SECURITY.md).

## Chạy và build từ mã nguồn

```bash
git clone https://github.com/cogiday1212/memuse.git
cd memuse
node server.mjs          # Node >= 22.13, không cần npm install
npm test                 # dùng thư mục tạm và cổng ngẫu nhiên
npm run build:exe        # Windows x64, đã thử với Node 26.15: ra dist\MeMuse-<version>-win-x64.exe và .zip
```

Bước build đóng gói runtime Node cùng toàn bộ app vào một file (Node SEA). Nó tải công cụ `rcedit` một lần để gắn icon; thêm `--no-icon` để bỏ qua.

| File | Vai trò |
| --- | --- |
| `server.mjs` | Route HTTP, tool MCP, OpenAPI |
| `src/muse-gateway.mjs` | Lượt tạo, file kết quả, nối video, bộ điều tiết an toàn |
| `src/kameleo-bridge.mjs` · `src/native-browser-engine.mjs` | Tài khoản và trình duyệt: Chrome / Edge có sẵn qua CDP, hoặc Kameleo nếu bạn đã cài |
| `src/muse-noise-channel.mjs` | Kênh trao đổi với Muse |
| `src/request-guard.mjs` · `src/link-dispatch.mjs` | Chặn nguồn lạ, quyền của key, PIN duyệt |
| `src/db.mjs` | SQLite |
| `public/` | Giao diện |
| `build/` | Launcher và script build exe |
| `tests/` | `npm test` |

## Ghi công

MeMuse học từ nhiều dự án mã nguồn mở quanh Muse, trong đó có [Muse4AI](https://github.com/andrew-babo/muse4ai) (API của MeMuse tương thích với `/v1/jobs` của nó). Danh sách đầy đủ và điều MeMuse lấy từ mỗi dự án nằm ở tab **Quant Risk & Ma Trận** trong ứng dụng và trong [`src/repo-matrix.mjs`](src/repo-matrix.mjs).

## Giấy phép

[MIT](LICENSE). File exe có kèm runtime Node.js, phát hành theo giấy phép riêng của Node.js.
