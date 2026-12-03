# clogo-crawler

Sản xuất catalog cho app Clogo theo kiểu pool: một **hub** giữ hàng đợi việc, nhiều **agent** (Mac, PC, VPS, sau
này Android) tự lấy việc mình làm được. Thiết kế: [docs/design.md](docs/design.md).

```sh
pnpm install
pnpm --filter @clogo-crawler/hub db:migrate:local
pnpm dev:hub          # hub ở http://localhost:8787/health
pnpm test
pnpm typecheck
```

Hub chạy ở máy cần `apps/hub/.dev.vars` (không commit):

```sh
HUB_KEY=<32+ ký tự ngẫu nhiên>   # agent kết nối bằng key này; gọi /admin/* với Authorization: Bearer <key>
```

Secret tuỳ chọn: `ACCESSTRADE_KEY` (cổng AccessTrade, khi `ACCESSTRADE_GATE=on`), `CF_ANALYTICS_TOKEN` (chặn ngân sách D1),
`R2_ACCESS_KEY_ID` + `R2_SECRET_ACCESS_KEY` (khi `FILES_MODE=r2`).

Staging và production: docs/design.md §12.

| Hub               | Đường dẫn                                                                                                                                                                                           |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Người (`HUB_KEY`) | `/admin/agents`, `/admin/agents/:id/revoke`, `/admin/keywords/sync` (nạp `reference/keywords.txt` ngay), `/admin/keywords`, `/admin/items` (thêm tay), `/admin/work/stats` (hàng đợi, ngân sách D1) |
| Agent             | `POST /agent/connect` (key → token), `/pool/lease`, `/pool/files`, `/pool/heartbeat`, `/pool/done`, `/pool/fail`                                                                                    |

Mọi code của crawl nằm ở repo này (repo `web-crawler` cũ không còn dùng): hub, agent, extension, và
`packages/pipeline` (đọc trang TikTok, luật lọc, tách nền, vẽ, try-on).

## Agent (máy làm việc)

**App desktop** (`apps/desktop`, Tauri): `pnpm dev:agent-app`. App tự chạy agent nền (`apps/agent/src/service.ts`) và
có 3 màn: **Thiết lập** (từng bước: key kết nối, mạng, extension Chrome), **Hoạt động** (bắt đầu/dừng, việc đang chạy,
vừa xong, nhật ký, cảnh báo captcha), **Cài đặt** (tên máy, mạng; Nâng cao: đổi hub, số việc cùng lúc, thư mục).

**Đóng gói gửi máy khác** (chỉ Mac chip Apple):

```sh
cd apps/desktop && pnpm build:mac   # thư mục build riêng, không đụng bản dev đang chạy
# → src-tauri/target/dist/aarch64-apple-darwin/release/bundle/dmg/Clogo Agent_<bản>_aarch64.dmg (~7 MB)
```

**Phát hành bản mới (app tự cập nhật):**

```sh
cd apps/desktop && pnpm release:mac 0.3.1 --hub staging --notes "điều gì mới"   # --hub production | both
```

- Ghi số bản (tauri.conf.json, Cargo.toml, `AGENT_VERSION`), build kèm gói cập nhật đã ký, rồi đẩy lên bucket R2 của
  hub (`releases/<gói>`, rồi `releases/latest.json`). Commit số bản mới sau đó.
- App hỏi hub nó đang kết nối (`GET /agent/app/latest`, chỉ agent đã kết nối) lúc mở, mỗi 6 giờ, và ngay khi hub báo
  `PROTOCOL_OLD`; tải bản mới về nền, kiểm chữ ký, rồi cài khi không còn việc đang chạy (hoặc bấm **Cập nhật ngay**) và
  tự mở lại, nhận việc tiếp. Bản dev (`pnpm dev:agent-app`) không tự cập nhật.
- Khoá ký: `~/.tauri/clogo-agent.key` (khoá công khai trong `tauri.conf.json` → `plugins.updater.pubkey`). **Mất khoá
  thì không máy nào nhận bản mới được nữa**: giữ một bản sao ở chỗ an toàn. Chữ ký gắn với số bản
  (`requireSignedVersion`).
- Bản trước 0.3.1 chưa có phần tự cập nhật: cài tay một lần bằng DMG.

- App **không mang theo Node**: phần chạy nền được gom thành một file (`apps/agent/scripts/bundle.mjs` →
  `Contents/Resources/agent/dist/agent.mjs`) và chạy bằng Node của máy (cần 22 trở lên). Máy chưa có Node thì app mở
  lên là màn "Cần cài Node.js" với nút tải. App truyền PATH của shell cho agent, để tìm được `npm`, `codex`, `claude`.
- **Bộ AI xử lý ảnh tải sau:** code các bước ảnh và trình đọc chữ (build sẵn cho chip Apple) nằm trong app
  (`Resources/agent/dist/pictures`), còn thư viện (~450 MB) và mô hình (~600 MB) chỉ tải khi người dùng bấm **Tải về**
  ở mục "Bộ AI xử lý ảnh" (Thiết lập hoặc Cài đặt), vào `~/.clogo-crawler/pictures` và `~/.clogo-crawler/models`. Tải xong máy nhận Tách
  nền; Vẽ lại cần thêm Codex (gói ChatGPT trả phí) và Claude Code (gói Claude trả phí), Thử đồ cần Claude Code. Gói Free
  không được nhận các việc đó.
- Extension nằm trong app; agent chép ra `~/.clogo-crawler/extension` khi chạy.
- `bundle.macOS.minimumSystemVersion` để `null`: đặt bản macOS tối thiểu thì Tauri CLI đặt `MACOSX_DEPLOYMENT_TARGET`,
  và bản build release không nạp được các crate macro (`can't find crate for tauri_macros`). Bản build chạy từ macOS 11. `CI=true` bỏ bước trang trí cửa sổ DMG bằng Finder (cần quyền Automation).
- App ký tạm (ad-hoc), không qua Apple: lần đầu mở, macOS chặn; vào **Cài đặt hệ thống → Quyền riêng tư & Bảo mật →
  "Vẫn mở"** (hoặc `xattr -dr com.apple.quarantine "/Applications/Clogo Agent.app"`).

Dòng lệnh vẫn dùng được:

```sh
cd apps/agent
CLOGO_HUB_KEY=<key> pnpm agent connect --hub local   # một lần (production | staging | local | <url>)
pnpm agent extension                               # hướng dẫn cài extension Chrome (cho search, pdp, refresh)
pnpm agent doctor                                  # máy này làm được loại việc nào, vì sao
pnpm agent run --hub local                         # nhận việc
```

- Việc trình duyệt (`search`, `pdp`, `refresh`) chạy qua extension **Clogo crawler** (`apps/extension`, nạp bằng "Load
  unpacked" trong một profile Chrome riêng). Extension chỉ nói chuyện với agent ở `127.0.0.1:47823`; gặp captcha thì
  mở tab lên và chờ người giải.
- **Mạng** cho việc trình duyệt (Thiết lập hoặc Cài đặt → Mạng): _Mạng của máy_ (nên dùng; chọn sẵn ở bước thiết lập
  nhưng phải bấm "Dùng mạng này" mới có hiệu lực), _WARP_ (chế độ proxy, `127.0.0.1:40000`; chỉ hiện khi máy có cài;
  TikTok đôi lúc chặn vùng vì IP của WARP đổi), _Proxy_ (link lưu trong Keychain). Chưa chọn thì profile crawl bị chặn
  mạng, không trang nào được mở. Extension đặt proxy cho riêng profile của nó và kiểm trước mỗi trang qua
  `cdn-cgi/trace` (WARP phải `warp=on`, proxy phải ra IP khác IP nhà; thử lại 3 lần trước khi báo hỏng); sai thì không
  mở trang, việc trình duyệt nghỉ 2 phút. WARP/proxy hỏng thì dừng, **không bao giờ tự chuyển sang mạng nhà**; trang
  sản phẩm bị TikTok chặn vùng 3 lần liên tiếp thì báo chọn mạng khác.
- Mọi thứ agent giữ trên máy nằm trong một thư mục **`~/.clogo-crawler/`**: `config.json` (cấu hình), `extension/`
  (Chrome nạp extension từ đây), `logs/agent.log` (nhật ký, xoay vòng), `work/` (file tạm, kết quả chờ gửi), `models/`
  (mô hình ảnh), `tokens.json` (chỉ máy không có Keychain). Xoá app thì xoá thư mục này là sạch.
- **Không bao giờ crawl bằng tài khoản TikTok** (một tài khoản đã bị khoá vì vậy, 02/12/2026). Extension cài vào một
  profile Chrome riêng, không đăng nhập TikTok; profile đang đăng nhập thì agent không giao trang nào và extension cũng
  không mở. Gặp captcha thì chờ người giải, không bao giờ bảo đăng nhập.
- **Nhịp mở trang** (`apps/agent/src/browser/pace.ts`): khoảng cách giữa hai trang từ `pageGapMs` đến 2,4 lần, ngẫu
  nhiên; cứ 25–40 trang nghỉ 3–8 phút; tối đa `pagesPerDay` trang mỗi ngày (mặc định 400, đếm theo ngày trên máy, giữ
  qua khởi động lại). Đổi ở Cài đặt → Nâng cao.
- `packages/pipeline`: `./page` (đọc trang TikTok, luật lọc) cho mọi máy; `./pictures` (tách nền SegFormer, vector
  FashionSigLIP, khoảng 600 MB mô hình tải một lần vào `~/.clogo-crawler/models`, Codex với gói ChatGPT để vẽ,
  Claude Code để chấm và đọc bảng size, try-on) chỉ nạp ở máy làm các bước ảnh.
- Chạy thử ở máy: `pnpm --filter @clogo-crawler/hub dev:local add-items <itemId>` hoặc `add-keywords "<từ khoá>"`.
