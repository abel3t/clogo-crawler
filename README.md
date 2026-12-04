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
  cho Codex thử captcha tối đa 3 lượt, rồi đưa tab lên để bạn giải tay trong 10 phút. Giải xong crawler tự tiếp tục.
  Cần Codex CLI đăng nhập ChatGPT; extension bản **0.2.7** thêm quyền `debugger` để chụp ảnh và điều khiển đúng tab
  captcha. Nếu Chrome tắt extension sau cập nhật, mở `chrome://extensions`, tải lại và chấp nhận quyền mới.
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
  không mở. Gặp captcha thì agent thử 3 lượt rồi chờ bạn giải; không bao giờ bảo đăng nhập. Mỗi lượt tối đa 55 giây
  và 1 lần kéo; log ở `<workDir>/captcha/<lượt>/agent.jsonl`. Agent được ngắt trước khi giao tab cho bạn; nếu việc
  bị huỷ hoặc mạng hỏng thì dừng cả luồng captcha.
  Kết quả hiện trong nhật ký Hoạt động và `~/.clogo-crawler/logs/agent.log` của app: `captcha: đã qua sau lượt agent
  2/3; crawler tiếp tục`, hoặc `captcha: đã giải tay; crawler tiếp tục`, kèm URL. Chỉ ghi đã qua sau khi Chrome đọc
  được trang; lỗi hoặc hết giờ ghi `captcha: chưa qua (…)`. CLI in các dòng này ra terminal.
- **Nhịp mở trang** (`apps/agent/src/browser/pace.ts`): khoảng cách giữa hai trang từ `pageGapMs` đến 2,4 lần, ngẫu
  nhiên; cứ 25–40 trang nghỉ 3–8 phút; tối đa `pagesPerDay` trang mỗi ngày (mặc định 400, đếm theo ngày trên máy, giữ
  qua khởi động lại). Đổi ở Cài đặt → Nâng cao.

### Thử agent giải captcha bằng Chrome

Bản thử riêng, không lấy việc hay ghi dữ liệu lên hub. Dùng Chrome thật với profile mới mỗi lượt trong
`data/captcha-trial/`, Codex CLI đăng nhập bằng ChatGPT (`codex login`); không cần API key hay dịch vụ giải captcha.
Lượt agent dùng hạn mức gói ChatGPT đang có. Chrome chạy có cửa sổ để xem thao tác; không cần extension hay giả dấu
vân tay. Có thể đổi đường dẫn Chrome bằng `CLOGO_CHROME` trên Linux/Windows.

```sh
pnpm captcha:test --fixture                     # bài kéo chuột nội bộ, chỉ mở trang localhost
pnpm captcha:test --url 'https://shop.tiktok.com/vn/s?q=ao%20dai' --network direct
pnpm captcha:test --url 'https://shop.tiktok.com/vn/s?q=ao%20dai' --network proxyscrape
```

Chọn `direct` là cho phép mạng trực tiếp. `proxyscrape` lấy danh sách Việt Nam miễn phí từ [nguồn bạn cung cấp](https://vi.proxyscrape.com/danh-s%C3%A1ch-proxy-mi%E1%BB%85n-ph%C3%AD/vi%E1%BB%87t-nam)
qua API v4, kiểm kết nối tối đa 8 proxy trước khi mở trang, rồi kiểm IP thật bằng trang trace trong Chrome: phải
khác IP máy và thuộc VN. Danh sách rỗng, không có proxy kết nối được hoặc không kiểm được IP thì dừng; không đổi
sang direct, không đổi IP khi đang giải captcha. Mỗi 10 giây kiểm lại kết nối trong Chrome. Có thể chọn `warp`, hoặc `proxy` lấy từ
cấu hình hiện tại; proxy riêng không mật khẩu qua biến `CLOGO_TRIAL_PROXY`.

Gặp captcha, Codex chỉ có bốn công cụ của cầu nối thử: ảnh chụp, click, kéo chuột và đọc trạng thái; chúng được cấp
quyền cho đúng phiên thử, đúng tab. Shell và các app connector bị tắt. Tối đa 40 thao tác, 3 lần kéo, mặc định
180 giây (`--timeout 60` để đổi); Ctrl-C dừng agent và Chrome. Không đăng nhập TikTok; phát hiện cookie đăng nhập
thì dừng. Dùng `--manual` để tự giải và so sánh. Mỗi trang TikTok vẫn tính vào giới hạn ngày của crawler.

Kết quả ở `data/captcha-trial/<thời-gian>/result.json`, `agent.jsonl`, `final.png`:
- `cleared`: đã gặp thử thách, sau đó Chrome thấy trang sẵn sàng 3 lần liên tiếp.
- `no_captcha`: trang đã mở được mà không gặp captcha; không tính là agent giải thành công.
- `agent_stopped_unsolved`, `timeout`, `region_blocked`, `error`: chưa qua; xem log và ảnh cuối.

Đã kiểm chứng bài nội bộ bằng một lần kéo. **Chưa xác nhận captcha TikTok thật**; agent có thể giải sai hoặc từ
chối. Claude in Chrome không được nối vào bản thử vì [tài liệu chính thức](https://code.claude.com/docs/en/chrome)
ghi rõ gặp CAPTCHA thì dừng để người dùng xử lý. Crawler chính dùng cùng bốn công cụ này qua extension, với ba lượt
agent riêng biệt trước khi chuyển cho bạn giải tay.
- `packages/pipeline`: `./page` (đọc trang TikTok, luật lọc) cho mọi máy; `./pictures` (tách nền SegFormer, vector
  FashionSigLIP, khoảng 600 MB mô hình tải một lần vào `~/.clogo-crawler/models`, Codex với gói ChatGPT để vẽ,
  Claude Code để chấm và đọc bảng size, try-on) chỉ nạp ở máy làm các bước ảnh.
- Chạy thử ở máy: `pnpm --filter @clogo-crawler/hub dev:local add-items <itemId>` hoặc `add-keywords "<từ khoá>"`.
