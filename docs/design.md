# Thiết kế: crawler kiểu pool

Bản nháp, 01/12/2026. Yêu cầu sản phẩm (cái gì cần làm): [requirements.md](requirements.md); file này là cách làm.
Thay cho cách hiện tại (`web-crawler`: app Tauri tự crawl theo từng lượt, pipeline đọc SQLite
trên một máy).

## 1. Ý tưởng

Một **hub** giữ hàng đợi việc và mọi quy tắc. Nhiều **agent** khai báo mình làm được loại việc nào rồi tự đến lấy
việc; máy nào rảnh lấy tiếp, máy mạnh lấy nhiều hơn. Không có đợt: một sản phẩm đi qua từng bước ngay khi bước trước
xong.

```txt
                ┌──────────────── HUB (Cloudflare Worker + D1 crawl-pool) ────────────────┐
                │  hàng đợi việc · lịch crawl lại · luật lọc · so trùng · publish · admin  │
                └──▲───────────────▲───────────────▲───────────────▲──────────────────────┘
                   │ lấy việc / trả kết quả (HTTPS, token riêng mỗi máy)
              Mac của bạn      PC khác / Phú      VPS miễn phí      Android (sau)
           crawl · vẽ · ảnh       crawl          ảnh · try-on          crawl
```

## 2. Các loại việc

| Việc      | Đầu vào → đầu ra                                                                      | Ai làm                                |
| --------- | ------------------------------------------------------------------------------------- | ------------------------------------- |
| `search`  | từ khoá + trang → link sản phẩm                                                       | agent có trình duyệt, IP Việt Nam     |
| `gate`    | sản phẩm → có trên feed AccessTrade không, hoa hồng (cron, lô 50, `ACCESSTRADE_GATE`) | hub                                   |
| `pdp`     | link → dữ liệu trang sản phẩm (JSON)                                                  | agent có trình duyệt                  |
| `rules`   | JSON → đạt hay loại (≥4.0★, ≥30 đánh giá, ≥100 đã bán, còn size, khoảng giá nếu có)   | hub                                   |
| `images`  | ảnh → tách nền (SegFormer) + vector (FashionSigLIP); không có ảnh vẽ được thì loại    | Mac, VPS                              |
| `dedupe`  | vector → trùng món nào                                                                | hub (Vectorize hoặc D1)               |
| `render`  | món → ảnh vẽ lại (ChatGPT qua Codex) + Claude kiểm tra                                | chỉ Mac của bạn (gói ChatGPT, Claude) |
| `tryon`   | bảng size (Claude) + ảnh vẽ → ảnh dùng cho try-on                                     | Mac (gói Claude)                      |
| `publish` | món đạt → sẵn cho job sync của backend kéo về (backend kiểm lại rồi mới ghi)          | hub                                   |
| `refresh` | link đã có → size, ảnh, đánh giá mới (mỗi 7 ngày; giá đi từ search, tồn kho từ feed)  | agent có trình duyệt                  |

Việc nào xong thì hub tự tạo việc kế tiếp (`pdp` xong → `rules` → đạt thì `images` → …). Agent không cần biết luồng;
sửa luật chỉ sửa ở hub.

## 3. Giao thức (`packages/protocol`)

Mỗi hub có một **key** (secret `HUB_KEY`, khác nhau giữa staging và production), giữ như mật khẩu. Không có đăng nhập
Google hay tài khoản người dùng.

**Agent** kết nối một lần bằng key, xong ngay:

```txt
POST /agent/connect  { name, key }  → { agentId, token }
```

Agent chỉ giữ token riêng của máy (Keychain), không giữ key. Sau đó mọi request của agent gửi
`Authorization: Bearer <token>`; hub chỉ lưu SHA-256 của token. Thu hồi một máy: `/admin/agents/:agentId/revoke`.
Lộ key thì đổi `HUB_KEY`: máy đã kết nối vẫn chạy, chỉ không ai kết nối thêm bằng key cũ. `/agent/connect` giới hạn 20
lần/phút mỗi IP.

**Người** (bạn, Phú) gọi `/admin/*` với `Authorization: Bearer <HUB_KEY>`.

```txt
POST /pool/lease      { agent, free: { pdp: 2, images: 1 } } → { tasks: [{ taskId, kind, input, leaseToken, leaseUntil }] }
POST /pool/heartbeat  { leaseToken }                         → gia hạn (việc vẽ chạy lâu)
POST /pool/done       { leaseToken, result, files }          → hub kiểm tra, tạo việc tiếp
POST /pool/fail       { leaseToken, reason, detail }         reason: captcha | region_blocked | not_found | timeout | error
```

- Giữ việc 5–10 phút; hết hạn chưa trả thì việc quay lại hàng đợi.
- `leaseToken` dùng một lần: gửi kết quả lại lần hai bị bỏ qua.
- Lấy nhiều việc một lần để tiết kiệm request (Workers Free: 100k request/ngày, tính chung tài khoản).
- **File giữa các bước** (JSON trang, ảnh tách nền, ảnh vẽ, ảnh try-on) nằm ở R2, dưới
  `items/<region>/<marketplace>/<itemId>/<tên>`. Khi giữ việc, agent xin link tải lên (`POST /pool/files { leaseToken,
  put: ["page.json"] }`), tải lên, rồi kê tên file trong `done`; bước sau nhận sẵn link tải về những file nó đọc
  (`STEP_INPUTS` trong `packages/protocol`, qua `LeasedTask.files`): `refresh` không tải gì. Link sống 1 giờ.
  `FILES_MODE=hub`: link trỏ về hub (`/files/…`, ký HMAC, chạy được với R2 local);
  `FILES_MODE=r2`: link ký sẵn của R2, agent nói thẳng với R2, không tốn request Worker.
- Ảnh shop không tải lên lại: trang JSON giữ link CDN của TikTok, agent sau tự tải. Crawl lại nhận `dataHash` cũ:
  `page.json` chỉ tải lên lại khi trang đổi thật. Giá, lượt bán, đánh giá (đổi mỗi ngày, đã đi trong `result`) và link
  CDN không tính; size, màu, ảnh, chữ thì tính.
- **Ảnh có đổi không** (`imageHash`) tính theo mã ảnh của TikTok trong link (`…/<32 ký tự>~tplv…`), không theo link:
  cùng một ảnh có nhiều link (máy chủ CDN, tham số khác). Đổi thứ tự ảnh không tính. Món đã vẽ, bị loại một thời gian
  rồi đạt lại mà ảnh không đổi thì lên app ngay, không vẽ lại.
- **Chỉ giữ file còn cần** (`apps/hub/src/features/work/retention.ts`): mỗi lần nhận `done`, hub giữ file mà bước sau
  còn đọc cộng file backend cần lấy (`KEPT_FILES`: trang, vector, bảng size, ảnh vẽ thành phẩm, ảnh try-on), xoá phần
  còn lại khỏi R2 sau khi D1 đã cập nhật: ảnh tách nền khi vẽ xong, ảnh vẽ thô khi try-on xong, bản cũ khi có bản mới.
  Món bị loại chỉ giữ file cho backend; loại hẳn hoặc `removed` thì xoá hết; `needs_review` giữ tất cả cho người xem.
  Lượt giao việc kết thúc mà kết quả không được nhận (báo lỗi, hoặc hết hạn rồi máy khác đã nhận) thì file nó đã tải
  lên cũng bị xoá. Còn sót: lượt hết hạn mà máy không bao giờ quay lại báo (agent tự báo `stopped` khi mở lại).
  Bước `render` chỉ gói thành phẩm (`renders.tgz`) và ảnh vẽ thô (`drawings.tgz`), không gói bản nháp, prompt, log
  (trừ khi vẽ hỏng: `review.tgz`).
- Mỗi request gửi phiên bản agent và giao thức; hub từ chối bản quá cũ ("cần cập nhật").

## 4. Lịch crawl lại và món bị loại

Mỗi sản phẩm là **một dòng** `CrawlItems` mang bước kế tiếp (`step`) và tình trạng làm việc (`status`: ready, leased,
idle, failed); xong bước nào thì chính dòng đó chuyển sang bước sau (`features/work/flow.ts`). Dòng `idle` có
`nextDueAt`; cron 5 phút một lần đánh thức dòng đến hạn.
- Món đang lên app: mở lại trang **mỗi 7 ngày, 3 ngày trong 14 ngày trước Tết**, ưu tiên cao nhất. Giữa các lần đó:
  - **search cập nhật số:** lượt tìm nào có thẻ của món đang hiện thì giá, lượt bán, sao, số đánh giá của món đó được
    ghi luôn (`fromSearchCard`; lượt bán chỉ ghi khi nhích ≥ 1% hoặc ≥ 20), một câu `UPDATE … CASE` cho cả lượt;
  - **feed AccessTrade** (`watch-feed.ts`, cron 5 phút, 100 món một lượt, đi theo khoá chính, mỗi vòng tối đa 1 lần
    mỗi 20 giờ): rời feed → `rejected` (`gate:left_feed`), tra lại ở cổng sau 30 ngày; hết hàng → `out_of_stock`; có
    hàng lại → mở trang ngay; hoa hồng đổi → ghi. Mỗi loại thay đổi một câu lệnh, món đang được làm dở thì bỏ qua.
    Ảnh không đổi thì chỉ cập nhật số và hẹn lần sau; hết size thì `out_of_stock` (ẩn) và vẫn crawl lại; ảnh đổi thì đi
    lại các bước ảnh, trong lúc đó món vẫn `active` trên app với ảnh cũ (việc vẽ lại giữ ưu tiên 1000).
- Trang báo sản phẩm không còn: thử lại hôm sau, **3 lần liên tiếp** thì `removed` (giữ lịch sử, không crawl nữa).
- `blocked` (captcha, chặn vùng) không bao giờ đổi trạng thái món: việc trả về hàng đợi cho máy khác, không tính lượt.

**Cổng AccessTrade** (`ACCESSTRADE_GATE=on`, secret `ACCESSTRADE_KEY`): món qua lọc thô chờ ở bước `gate`; cron 5 phút
tra feed tối đa 200 món (4 lần × 50), ghi gộp theo kết quả (vài câu lệnh, không phải mỗi món một câu: Workers miễn phí
cho 50 câu D1 mỗi lượt). Có trên feed với hoa hồng > 0 → crawl trang; không có → bị loại, tra lại sau 30 ngày (gấp
đôi mỗi lần). Feed lỗi (thường 429) thì dừng lượt đó, món vẫn chờ. Giá trong feed không dùng: là giá niêm yết của shop,
lệch giá TikTok tới 33%.

**Từ khoá** lấy từ `reference/keywords.txt` (bản chính chuyển về repo này), đóng gói vào Worker lúc deploy. Sửa từ
khoá = sửa file rồi deploy: cron 5 phút thấy file (hoặc tháng ở Việt Nam) khác lần nạp trước (bảng `Checkpoints`) thì
thêm từ khoá mới và đặt ưu tiên theo tháng: nhóm đúng mùa 300, 290, 280… theo thứ tự trong file; `[quanh năm]` 100;
trái mùa 0. Deploy lần đầu cũng tự nạp. Không có gì mới thì mỗi lượt cron chỉ đọc 1 dòng, không ghi gì.
`POST /admin/keywords/sync` nạp lại ngay khi cần.

**Từ khoá từ xu hướng bên Trung** (05/12): đồ trên TikTok Shop VN phần lớn là hàng Trung, kiểu hot bên Douyin,
Xiaohongshu, Taobao vài tuần sau về VN. Người lưu ảnh món hot bên đó vào một thư mục rồi chạy
`pnpm trend:keywords <thư mục> --group "xuân trung quốc: 1-4" [--write]`: Claude (gói Claude Code, như bước chấm gu)
đọc ảnh, kể cả chữ Trung trên ảnh chụp màn hình, ra 1–3 từ khoá tiếng Việt mỗi món. Công cụ bỏ từ khoá file đã có và
từ khoá luật hub sẽ loại (`PROHIBITED`, `OUT_OF_SCOPE`); `--write` thêm vào nhóm đó (nhóm mới đặt trên `[quanh năm]`,
sau các nhóm mùa có sẵn), và in các kiểu đang lên để người chép vào `trends.txt`. Người xem `git diff` rồi mới deploy.
Món vẫn phải qua search và lọc như mọi từ khoá, nên chỉ món có người VN mua thật mới lên app. Không crawl trang Trung
(đăng nhập, chống bot); search TikTok bằng ảnh chưa kiểm, mà cần đăng nhập thì không làm.

**Món bị loại (`rejected`) lùi lịch theo mức tệ** (`features/work/rules.ts`), để crawler không tốn công cho món dở:

| Mức        | Ví dụ                                                 | Xem lại           |
| ---------- | ----------------------------------------------------- | ----------------- |
| Suýt đạt   | ≥ 3.8★, ≥ 15 đánh giá, ≥ 50 đã bán, hoặc chỉ hết size | 7 ngày            |
| Xa         | dưới các mức trên                                     | 30 ngày           |
| **Tệ hẳn** | < 3.5★ từ ≥ 10 đánh giá, hoặc < 10 đã bán             | **không bao giờ** |

Mỗi lần bị loại liên tiếp thì thời gian chờ **gấp đôi** (tối đa 180 ngày). Thẻ search bị lọc thô trước khi mở trang
(Phú §1 bước 2), và thẻ không đạt **không được lưu** (từ 02/12): lần sau search gặp lại thì xét lại thẻ lúc đó, không
tốn dòng ghi nào, cũng không tốn trang nào lúc "tới hạn xem lại". Món bị loại sau khi đã mở trang (ngoài phạm vi, hết
size…) vẫn được lưu với lịch xem lại như bảng trên.

Bước `images` kiểm luôn có ảnh nào **vẽ được** không (một món đồ, chụp thẳng, chiếm ≥ 25% khung: `pickSource`); không
có thì loại (`images:no_source`) trước khi tốn lượt vẽ. Vẽ hoặc try-on hỏng thì `needs_review` chờ người xem; món chờ
quá 14 ngày thì xoá ảnh tách nền và bản vẽ hỏng (`tidy-review.ts`, mỗi giờ), giữ trang. Bước ảnh lấy ảnh TikTok cỡ
1200 px (trang chỉ cho link 800 px). Bước `appeal` (điểm bắt mắt V của AI) đã bỏ (protocol 2): V chưa từng được hiệu
chỉnh và chỉ xếp thứ tự vẽ, tốn một lượt Claude mỗi món.

**Thứ tự vẽ theo giá trị** (`drawPriority` trong `features/work/flow.ts`): lượt của gói ChatGPT/Claude là thứ giới
hạn số món vẽ được mỗi ngày, nên món đáng nhất đi trước: nhãn chiến dịch mùa (Tết, xu hướng, mùa), rồi Q (sao theo số
đánh giá, lượt bán), rồi hoa hồng. Áp cho các bước ảnh (images, render, tryon) của món mới; món đang
trên app vẽ lại thì giữ ưu tiên 1000.

**Hai giai đoạn** (`CRAWL_PHASE` trong `wrangler.jsonc`), vì hub và app dùng chung hạn mức miễn phí của một tài khoản:
- `build` (trước khi có người dùng): dồn hạn mức cho crawl thật nhiều món. AI chỉ vẽ **màu chính** của mỗi món; màu
  trơn vẫn tô lại trên máy (không tốn lượt), màu có hoạ tiết để sau (`coloursLeft`, có trong export). Đo trên dữ
  liệu `web-crawler`: 1,84 lượt vẽ mỗi món khi vẽ đủ màu, nên cùng gói vẽ được khoảng 1,6 lần số món.
- `serve` (khi có người dùng): vẽ đủ màu; hạn mức nhường cho API của app (ngân sách thấp hơn, crawl lại theo mức
  nóng: chưa làm). Màu còn chờ của các món đã vẽ ở giai đoạn `build`: một lượt vẽ bổ sung (chưa làm).

Giá luôn lấy từ TikTok (trang chi tiết, hoặc thẻ search); feed AccessTrade chỉ cho biết món còn trong chương trình
affiliate, hoa hồng và còn hàng (hub tự theo dõi, trên).

## 5. Tốc độ, captcha, mạng

- Hub giới hạn số trang mỗi phút cho từng agent (theo IP) và cho cả tên miền.
- Captcha: agent thử lại tối đa 3 lần, rồi báo `fail: captcha`, tự nghỉ và hiện cửa sổ cho người ngồi máy giải; việc
  quay về hàng đợi cho máy khác; máy đó tạm không nhận việc tên miền đó.
- Bị chặn vùng: hub ngừng phát việc tên miền đó cho máy ấy, báo chọn mạng khác.
- Mạng do người chọn trong app agent (chưa chọn thì không crawl). Extension đặt proxy cho riêng profile crawl
  (`chrome.proxy`; WARP ở chế độ proxy, SOCKS `127.0.0.1:40000`), và trước mỗi trang kiểm qua `cdn-cgi/trace` rằng mạng
  đó đang có hiệu lực. WARP hay proxy hỏng thì dừng việc trình duyệt, **không bao giờ** dùng mạng nhà; mạng trực tiếp
  chỉ khi chủ máy chọn. Chưa chọn mạng thì profile bị chặn mạng hoàn toàn.

## 6. Tin cậy

- Agent kết nối bằng key của hub (§3), rồi chỉ dùng token riêng của máy, lưu Keychain/Credential Manager; thu hồi
  từng máy được. Ai có key là cho máy vào được, nên key chỉ đưa cho người tin cậy.
- Hub kiểm tra kết quả: đúng định dạng, `itemId` khớp link, số liệu hợp lý so với lần trước.
- Khoảng 5% việc `pdp` giao lại cho máy tin cậy làm lần nữa; lệch thì hạ điểm tin cậy.
- Giai đoạn đầu chỉ máy của bạn và của Phú.

## 7. Dữ liệu ở hub (D1 `crawl-pool`, riêng với D1 của app)

- `Agents`: các máy đã kết nối (tên, SHA-256 token, loại việc, mạng, lần cuối thấy).
- `Keywords`: mỗi từ khoá một dòng (nhóm, ưu tiên, lần search kế tiếp).
- `CrawlItems`: mỗi sản phẩm một dòng: trạng thái món, số liệu trang gần nhất (`facts`), hash dữ liệu/ảnh, điểm V, số
  lần bị loại, và các cột làm việc. Trang đầy đủ, ảnh, vector ở R2. `changedAt` (có chỉ mục): lần cuối app thấy món
  đổi, thứ tự backend kéo về; `takenVersion`: bộ ảnh backend đã chép.
- `Usage`: số dòng D1 cả tài khoản trong ngày (cron đọc từ analytics của Cloudflare).
- `Checkpoints`: việc định kỳ đã làm tới đâu (bản `keywords.txt` và tháng đã nạp), để cron không làm lại.

**Chi phí D1** (đo trên D1 local, `apps/hub/test/cost.test.ts`, test hỏng nếu vượt):

| Việc                                    | Dòng ghi   | Dòng đọc              |
| --------------------------------------- | ---------- | --------------------- |
| Giao một bước / trả một bước            | 2 / 2      | ≤ 10, dù hàng đợi dài |
| Một sản phẩm đi hết pdp → try-on        | **21**     |                       |
| Một lần crawl lại (cron + giao + trả)   | **8**      |                       |
| Agent rảnh hỏi việc                     | **0**      | ~5                    |
| Cron xem từ khoá, không có gì mới       | 0          | 1                     |
| Thẻ search mới (ghi nhớ cả món bị loại) | ~3 mỗi thẻ |
| Cổng AccessTrade (mỗi món qua lọc thô)  | 2          |                       |

Ước lượng mức Phú §4 (3.000 thẻ mới, ~1.500 món lên app crawl lại 2 lần/ngày trước Tết): khoảng 45–50k dòng ghi/ngày;
ngày thường khoảng 35k. **Chặn ngân sách:** cron đọc số dòng cả tài khoản; quá `WRITE_BUDGET_SOFT` (60k) hub chỉ giao
crawl lại món đang lên app, quá `WRITE_BUDGET_HARD` (80k) không giao gì tới hết ngày UTC, để D1 của app luôn còn hạn
mức. Lên Workers Paid ($5/tháng, 50 triệu dòng ghi/tháng) khi cần chạy nhiều hơn.

## 8. Ranh giới với backend

- D1 và R2 của crawl (`crawl-pool-*`, `crawl-pool-files-*`) không liên quan gì tới DB của backend: hub không đọc,
  không ghi, không migrate gì của backend, và ngược lại.
- Backend **tự kéo** món về bằng một job sync của nó, kiểm lại đàng hoàng rồi mới ghi vào D1 của app; hub không đẩy
  gì sang backend. Backend là bên duy nhất ghi D1 của app. Định dạng `item.v1` (`ExportItem` trong
  `packages/protocol`), khoá riêng `EXPORT_KEY` (`Authorization: Bearer`, không phải `HUB_KEY`):

  ```txt
  GET  /export/items?after=<next>&limit=50  → { items: [item.v1…], next }   món app thấy đổi, cũ trước
  POST /export/urls   { items: [{ itemId…, files: [...] }] }  → link tải (≤ 40 file mỗi lần)
  POST /export/taken  { items: [{ itemId…, version }] }       → đã chép bộ ảnh: hub xoá ảnh của nó
  ```

  - Món có trong danh sách khi app thấy nó đổi (`CrawlItems.changedAt`): lên app, crawl lại có số mới, ẩn (hết hàng,
    bị loại, chờ người xem), `removed`, hoặc có bộ ảnh mới (khi try-on xong). Món app chưa bao giờ có, và các bước ở
    giữa lúc vẽ lại, không có.
  - `state`: `active` (hiện), `hidden` (`reason`: `out_of_stock`, `rejected:<luật>`, `needs_review`), `removed`.
  - `pictures`: `version` (đổi thì chép lại), `files`: `render.json`, `render/<màu>.webp`, `tryon.json`,
    `tryon/<màu>-<phần>-<giới>.png`, từng file riêng (Worker của backend chỉ chép, không giải nén). `dataHash` đổi thì
    xin lại `page.json` (size, màu, mô tả).
  - Sau `taken`, ảnh bị xoá khỏi R2 của crawl; `render.json`, `tryon.json` ở lại để món bị loại rồi đạt lại với ảnh
    cũ không phải vẽ lại.
  - Mỗi lượt xin link là một chữ ký (CPU 10 ms mỗi request ở gói Free), nên backend chỉ xin khi cần: `dataHash` đổi,
    hoặc `pictures.version` mới. Giá và hoa hồng thì backend vẫn lấy từ feed AccessTrade, không cần ghi lại.
- Bộ khoá loại đồ, dịp, phong cách, mùa: nguồn gốc ở `faclother-be/packages/core`; repo này lấy bản sao (script đồng
  bộ hoặc cài theo tag git); backend từ chối khoá lạ khi nhập.
- `faclother-be/apps/crawler`: phần feed giá AccessTrade ở lại; phần tìm sản phẩm (`discover`, `links`,
  `browser-ingest`) và `classify` chuyển sang đây hoặc bỏ.

## 9. Agent

| Agent           | Chạy ở                      | Việc                                                                     | Từ                                 |
| --------------- | --------------------------- | ------------------------------------------------------------------------ | ---------------------------------- |
| Desktop (Tauri) | Mac, Windows                | `search`, `pdp`, `refresh`; Mac của bạn thêm `render`, `images`, `tryon` | `apps/desktop` + `apps/agent`      |
| Headless (Node) | VPS (Oracle ARM miễn phí)   | `images`, `tryon`                                                        | `apps/agent` (`pnpm agent run`)    |
| Android (sau)   | điện thoại, khi sạc + Wi-Fi | `pdp`, `refresh`                                                         | app riêng, không gộp vào app Clogo |

Lõi chung: đăng ký khả năng → lấy việc theo chỗ trống từng loại → chạy executor (code của `packages/pipeline`,
chuyển từ repo `web-crawler` cũ ngày 02/12) → lưu kết quả vào thư mục đệm → tải file → `done` → xoá đệm. Mất mạng
thì gửi lại sau.

Chỉ có trên desktop: giải captcha, chọn mạng cho máy, tạm dừng máy.

Sau này: extractor phát từ hub theo mã băm, agent chỉ chạy bản có chữ ký Ed25519, để TikTok đổi giao diện thì sửa một
chỗ.

## 10. Trang quản trị

Trang React (Vite) phục vụ bằng Workers Static Assets từ chính hub; hỏi `HUB_KEY` một lần (như §3).
Màn hình dùng chung với app desktop (`packages/ui`).
- Tổng quan: hàng đợi từng loại, tốc độ, số món đạt so với mục tiêu, token đã dùng.
- Máy: đang làm gì, mạng gì, chờ captcha, bị chặn; thu hồi.
- Sản phẩm: ở bước nào, lý do loại, ảnh shop / vẽ / try-on; duyệt tay, cho vẽ lại.
- Từ khoá và lịch; luật (ngưỡng, khoảng giá, mục tiêu); lỗi.

## 11. Chuyển dần

| #   | Việc                                                                                                 | Kết quả                          |
| --- | ---------------------------------------------------------------------------------------------------- | -------------------------------- |
| 0   | Hub với `Keywords`, `CrawlItems`, `Agents`, giao thức; desktop agent lấy việc qua API thay vì SQLite | chạy như bây giờ, hàng đợi ở hub |
| 1   | `refresh` + lịch crawl lại                                                                           | §4 của Phú, dữ liệu luôn mới     |
| 2   | Headless agent trên VPS nhận `images`, `tryon`                                                       | Mac chỉ crawl và vẽ              |
| 3   | Thêm máy crawl thứ hai                                                                               | thêm tốc độ, mỗi máy một IP      |
| 4   | Trang quản trị, extractor phát từ hub                                                                | quản lý nhiều máy                |
| 5   | Android                                                                                              | nhiều IP thật                    |

## Còn cần chốt

- Có cho máy ngoài bạn và Phú tham gia không (nếu có, §6 làm kỹ từ đầu).

## 12. Môi trường

| Môi trường   | Worker                      | D1 / R2                                                 | Dùng để                              |
| ------------ | --------------------------- | ------------------------------------------------------- | ------------------------------------ |
| local        | `wrangler dev` (`:8787`)    | bản local trong `.wrangler/state`                       | phát triển, test                     |
| `staging`    | `clogo-crawler-hub-staging` | `crawl-pool-staging` / `crawl-pool-files-staging`       | chạy thử thay đổi của hub, migration |
| `production` | `clogo-crawler-hub`         | `crawl-pool-production` / `crawl-pool-files-production` | crawl thật                           |

URL: `https://<worker>.efashion-api.workers.dev`. Agent chọn hub ở bước 1 của app (hoặc `--hub production|staging`);
mỗi hub một token, kết nối lần đầu cần key của hub đó, đổi qua lại sau đó thì không.

Hai hub cùng tài khoản Cloudflare với app nên dùng chung hạn mức D1 (100k dòng ghi/ngày) và request: staging dừng
giao việc ở 40k dòng ghi cả tài khoản (production 80k), nên một lượt crawl thử không lấy phần của production hay app.
Mỗi đổi thay của hub: migrate + deploy staging, cho một agent chạy thử vài món, rồi mới tới production. Migration hỏng
thì khôi phục bằng D1 Time Travel (7 ngày).

**Dựng một môi trường** (`<env>` là `staging` hoặc `production`, chạy trong `apps/hub`):
1. `wrangler d1 create crawl-pool-<env>`, chép `database_id` vào `env.<env>` của `wrangler.jsonc`;
   `wrangler r2 bucket create crawl-pool-files-<env>`.
2. `.secrets.<env>` (không commit): `HUB_KEY` (32+ ký tự ngẫu nhiên, khác nhau mỗi env: `openssl rand -hex 32`),
   `CF_ANALYTICS_TOKEN` (Account Analytics: Read), `ACCESSTRADE_KEY`, `R2_ACCESS_KEY_ID` + `R2_SECRET_ACCESS_KEY`
   (R2 token Object Read & Write cho riêng bucket của env).
3. `pnpm db:migrate:<env>` rồi `pnpm deploy:<env>`. Deploy hub trước, rồi mới phát bản agent cần hub mới.
4. Mở `<url>/health`, rồi kết nối một agent bằng key và cho chạy thử.
