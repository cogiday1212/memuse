# MeMuse (English)

[Tiếng Việt](../README.md) · **English** · [简体中文](README-zh.md) · [日本語](README-ja.md)

MeMuse is a free, open-source Windows app. It runs a Muse studio on your own PC with your own Muse account: you create **videos, images and answers** on the Studio page, or let your AI tools (Claude Code, Cursor, Codex, n8n…) do it through an OpenAI / Anthropic / MCP compatible gateway.

> MeMuse is an independent project and is **not affiliated with Meta or Muse**. It works on your own Muse account; following Muse's terms is your responsibility. MeMuse does not raise quotas and does not get around Muse's verification steps: when Muse asks for verification, MeMuse stops and tells you.

Every page is available in Vietnamese, English, Chinese and Japanese. The [Vietnamese README](../README.md) is the full reference; this page covers everyday use.

## 1. Download

Go to [Releases](https://github.com/cogiday1212/memuse/releases/latest). There are two builds of the same program:

| Build | File | Good for |
| --- | --- | --- |
| **Setup** | `MeMuse-<version>-Setup-win-x64.exe` | Long-term use on one PC. Adds Desktop and Start Menu shortcuts and can be removed in Windows Settings. Data lives in `%LOCALAPPDATA%\MeMuse`. |
| **Portable** | `MeMuse-<version>-portable-win-x64.zip` | No installation. Unzip anywhere, even on a USB stick. Accounts, settings and videos stay inside that folder. |

You need **Windows 10 / 11 (64-bit)** and **Google Chrome, Microsoft Edge or Brave** (Edge comes with Windows). Nothing else to install.

To check a download, compare its SHA-256 with the `.sha256.txt` file of the same name on the Releases page:

```bat
certutil -hashfile MeMuse-<version>-Setup-win-x64.exe SHA256
```

## 2. Install and first run

**Setup build**

1. Double-click the Setup file.
2. The file is not code-signed, so Windows shows a SmartScreen warning. Click **More info**, then **Run anyway**.
3. A black window says where MeMuse will be installed. Press **Enter** to install (close the window to cancel).
4. MeMuse opens by itself. Next time, use the **MeMuse** shortcut on the Desktop.

**Portable build**

1. Unzip the file. You get a `MeMuse-portable` folder.
2. Double-click `MeMuse.exe` in that folder (SmartScreen: **More info → Run anyway**).

**While MeMuse is running**

- A **black window** shows the address and the data folder. That window is MeMuse: keep it open while you work. Closing it stops MeMuse and the browsers it opened.
- Your browser opens `http://127.0.0.1:47899`. The first time you land on the **Accounts** page; once an account is signed in, MeMuse opens **Studio**.
- **Language:** use the selector under the Light / Dark switch at the bottom of the left sidebar. The choice is remembered by your browser.
- **Start with Windows (optional):** turn it on in **Settings**. MeMuse then runs in the background without a window and restarts itself after a crash. Stop it with `MeMuse.exe --stop`.
- Only this PC can reach MeMuse. To share it with other PCs, see section 6.

## 3. Sign in to Muse

Everything about accounts is on the **Accounts** page (left sidebar of Studio, or `http://127.0.0.1:47899/import.html`).

### One account

Click **Sign in to 1 account**. A Chrome / Edge window opens; sign in to Muse as usual. When MeMuse sees you are in, it saves the session and closes the window (it waits up to 5 minutes).

### Many accounts at once

Click **Import many accounts** to open the import box.

**Step 1. Paste the list**, one account per line, or click **Choose .txt file** (dragging a file into the box also works). MeMuse recognises each line by itself:

| You have | Write it like this |
| --- | --- |
| Email and password | `email@gmail.com\|password` or `email@gmail.com:password` or `email@gmail.com password` |
| Plus a 2FA secret | `email@gmail.com\|password\|JBSWY3DPEHPK3PXP` |
| Plus a proxy for that account | `email@gmail.com\|password\|http://user:pass@host:port` |
| Cookies | One line of JSON `[{"name":"…","value":"…"}]`, or `name=value; name2=value2` |
| A Muse4AI pack | `MUSE4AI_TEAM_V2\|…` |

Lines that start with `#` are skipped.

**Step 2. Choose how proxies are used.**

| Mode | Meaning |
| --- | --- |
| **No proxy** | Every account uses this PC's own connection. |
| **One proxy per account** | Paste a proxy list **in the same order** as the account list: the account on line 1 uses the proxy on line 1, and so on. If a line has no proxy, or a proxy line cannot be read, MeMuse stops and tells you instead of shifting the pairs. |
| **Share a proxy list** | Accounts take proxies from the list in turn, up to N accounts per proxy (3 by default). |
| **Proxies saved in MeMuse** | Uses the proxies already imported on the Settings page. |

Proxy formats: `host:port:user:pass`, `http://user:pass@host:port`, `socks5://host:port`. An account line that names its own proxy always uses that proxy.

**Step 3. Check before you start.** MeMuse shows how many accounts it recognised, which lines it could not read, which are duplicates, which accounts are already saved, and which proxy each account will use. Nothing runs at this step. When it looks right, click **Start import**.

### Progress and the failed-account report

| Status | Meaning | What to do |
| --- | --- | --- |
| **Done** | Signed in and ready to create. | Nothing. |
| **Failed** | Could not sign in. The Note column says why (wrong password, dead proxy…). | Fix that line and import it again. |
| **Needs manual verification** | Muse asked for a CAPTCHA or verification. MeMuse stopped; it does not get around it. | Click **Open window** in the saved list and verify yourself. |
| **Needs manual sign-in** | A profile exists but there is no Muse session yet. | Click **Open window** and sign in. |

When the run ends, the **Failed-account report** lists the accounts that did not get in, with the reason:

- **Copy list**: name, status and reason (no passwords).
- **Download .txt**: the lines you pasted for the failed accounts, each with its reason above it. Use it to retry or for a warranty claim.
- **Put back in the box to retry**: returns exactly the failed accounts to step 1.

MeMuse paces itself to protect accounts. By default: at most 5 jobs at once on the PC, one job at a time per account, a 45–75 second rest between jobs, and a 25 minute rest after 6 videos or images in one hour.

## 4. Create videos, images and answers

Open **Studio**. The input box is at the bottom:

1. Choose **Image**, **Video** or **Ask**.
2. For videos and images: pick the aspect ratio (9:16, 3:4, 1:1, 16:9); for videos also the length (5, 10, 15 seconds); pick the number of copies (×1 to ×4).
3. Write the prompt. **Enter** sends, **Shift+Enter** adds a line.
4. Reference images: click the image button, drag in, or paste. Up to 4 images, 15 MB each (PNG, JPEG, WebP). Refer to them as `@Image1`, `@Image2` in the prompt.

When a job is done you can **Download** it, **Extend** a video up to 60 seconds, **Make a video from this image**, **Use as reference image**, **Create again**, or **Follow up** in the same conversation.

| Page | Use it to |
| --- | --- |
| **Queue** | See every job by status. |
| **Settings** | Start with Windows, jobs at the same time, browser and proxies. The guide, detailed account management, AI tool setup and experimental tools are at the bottom. |
| **Library** | Browse everything you created; filter by type, batch and favourites. |

**Many prompts** (a button in the prompt box) runs a pasted list, one per line, up to 20 per batch.

Good to know:

- Muse has no aspect-ratio or length parameter. Studio writes those choices into the prompt, so the result can differ.
- "Done" means a file exists. Open it before you use it.
- **Needs review** means Muse may already have received the request. Click **View on Muse** before creating again, so you do not spend a turn twice.

## 5. Update without losing data

Accounts, settings and videos live in the data folder, apart from the program file. An update only replaces the program file.

- **In the app:** when a new version exists, the bottom of the left sidebar shows **Version … is available** and an **Update now** button. MeMuse downloads the new version from this project's Releases page, checks its SHA-256 against the published one, swaps the file and restarts.
- **Install over:** download the new build and open it. A new Setup replaces the old install and keeps data and shortcuts. For portable, copy the new `MeMuse.exe` over the old one. You do not need to close the running copy first: the new one asks it to stop and takes over.

**Automatic backup.** The first time a new version runs on existing data, MeMuse copies the database into the `backup` folder next to `data` (the 5 most recent are kept).

## 6. Share on your LAN

By default MeMuse only listens on this PC. To let other PCs at home or in the office use it:

1. Start MeMuse with `MeMuse.exe --lan` (the portable build includes `1-CLICK-START-LAN.bat`).
2. Run `1-CLICK-OPEN-FIREWALL-47899.bat` once: it asks for Admin rights and opens TCP port 47899 for Private networks only.
3. On the **Settings › Connect AI tools** page, create one key per PC or per person.
4. On the other PC, open `http://<this PC's IP>:47899/studio.html` and enter the key when asked.

On the LAN every request needs a key. Owner tasks (signing in accounts, updating, approving with the PIN, changing settings) only work on the PC that runs MeMuse.

## 7. Connect AI tools

| Protocol | Address |
| --- | --- |
| OpenAI (`/v1/chat/completions`, `/v1/responses`, `/v1/images/generations`, `/v1/videos`) | `http://127.0.0.1:47899/v1` |
| Anthropic Messages | `http://127.0.0.1:47899/v1/messages` |
| MCP | `http://127.0.0.1:47899/mcp` |
| OpenAPI | `http://127.0.0.1:47899/v1/openapi.json` |

```bash
claude mcp add --transport http memuse http://127.0.0.1:47899/mcp
```

No key is needed on the same PC. The agent guide is in [`skill/memuse`](../skill/memuse/SKILL.md).

## 8. Data, privacy and uninstall

| What | Setup build | Portable build |
| --- | --- | --- |
| Accounts, sessions, keys, settings | `%LOCALAPPDATA%\MeMuse\data` | `data` in the portable folder |
| Videos and images | `%LOCALAPPDATA%\MeMuse\output` | `output` |
| Backups made before each update | `%LOCALAPPDATA%\MeMuse\backup` | `backup` |

- The `data` folder holds **passwords and cookies in plain form**. Anyone who can read it can use your accounts: do not send it to anyone. The failed-account `.txt` report also contains the lines you pasted.
- MeMuse connects to Muse, to `api.github.com` (to look for a new version), to the proxies you entered, and to an account's mailbox when a sign-in code is needed. No MeMuse server receives your data.
- **If Muse4AI is installed on the same PC:** by default MeMuse sends nothing to it and does not look for its key. To let Muse4AI run jobs when MeMuse has no ready account, turn on **Use Muse4AI when MeMuse has no ready account** in **Settings**; those jobs use Muse4AI's accounts. Either way MeMuse reads (never writes) Muse4AI's local database to display its accounts.
- **Uninstall the Setup build:** Settings › Apps › Installed apps › **MeMuse** › Uninstall. Your data is kept unless you type `XOA` when asked. **Portable:** delete the folder.

## 9. Troubleshooting

Not in the table? Open **Settings → Something wrong? → Create report**, read it, press **Download .txt** and send the file to whoever helps you. It leaves out passwords, cookies, keys, emails, proxies and prompts, and MeMuse never sends it by itself.

| You see | What to do |
| --- | --- |
| "Windows protected your PC" | Click **More info → Run anyway**. It is the warning for files that are not code-signed. |
| "No Muse account is ready in MeMuse…" | Open **Accounts** and sign in at least one account. |
| Chrome or Edge was not found | Install Chrome or Edge, then open MeMuse again. |
| Port 47899 is used by another program | Start on another port: `MeMuse.exe --port 47900`. |
| An account shows **Needs manual verification** | Muse wants verification. Click **Open window** for that account and do it yourself. |
| A job shows **Needs review** | Click **View on Muse** to see whether Muse created it, then decide. |
| `429 SAFETY_QUEUE_FULL`, or an account is **Resting** | MeMuse is pacing the account. Wait, or add accounts. |
| The page looks old after an update | Press **Ctrl+F5**. |

Bugs and ideas: [open an issue](https://github.com/cogiday1212/memuse/issues). Security reports, privately: [SECURITY.md](../SECURITY.md). License: [MIT](../LICENSE).
