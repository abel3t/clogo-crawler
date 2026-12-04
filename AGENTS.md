# clogo-crawler: hướng dẫn cho agent

Repo sản xuất catalog cho app Clogo (FaClother): tìm sản phẩm, crawl, lọc, so trùng, vẽ lại ảnh, làm ảnh try-on,
rồi đẩy món đạt sang backend (`faclother-be`).
- **Yêu cầu:** [docs/requirements.md](docs/requirements.md), gốc là file của Phú
  [docs/requirements/phase1-phu.md](docs/requirements/phase1-phu.md). Vênh nhau mà requirements.md không ghi lý do thì
  theo file Phú.
- **Thiết kế:** [docs/design.md](docs/design.md).

## 3 điểm nhấn chính của app (quan trọng)

Mọi thay đổi phải phục vụ 3 điểm này. Khi phải chọn giữa các cách làm, chọn cách giúp 3 điểm này tốt hơn.
1. **Tìm đồ mà người dùng chỉ đích đi tới.** Người dùng nói/chỉ món họ muốn, app đưa họ tới đúng món đó.
2. **Có try on 2D trực tiếp cho người dùng.** Ảnh sản phẩm phải dùng được để thử đồ 2D (ảnh vẽ lại chuẩn: nền trơn,
   không người mẫu, đúng dáng, đúng màu).
3. **Luôn cập nhật thông tin sản phẩm mới nhất.** Giá, lượt bán, tồn kho, size, đánh giá, link phải là bản mới nhất;
   món hết bán thì ẩn.

## Hai phần

```txt
apps/hub/          Cloudflare Worker (Hono) + D1 riêng: hàng đợi việc, lịch crawl lại, luật lọc, so trùng, publish
apps/agent/        máy làm việc: app desktop (Tauri) và lệnh headless (VPS); lấy việc từ hub, làm, trả kết quả
packages/protocol/ kiểu dữ liệu chung hub ↔ agent (zod); đổi giao thức thì sửa cả hai phía trong một commit
packages/pipeline/ việc thật của từng bước: ./page (đọc trang TikTok, luật lọc, máy nào cũng cần), ./pictures (mô hình
                   ảnh, vẽ bằng Codex, chấm bằng Claude, try-on; chỉ máy làm bước ảnh)
```

Hub (`apps/hub/src`), cùng kiểu với faclother-be và lrp:

```txt
index.ts                     # middleware + route: validate một lần, gọi đúng một use-case
db/schema.ts, db/client.ts   # D1 riêng của hub; migration ở apps/hub/migrations (pnpm --filter @clogo-crawler/hub db:generate --name=…)
platform/                    # errors, validate, secrets (HUB_KEY, token), files, accesstrade, d1-analytics
features/<feature>/          # agents, work, usage: schema.ts, repository.ts (chỉ SQL), usecases/<verb>-<noun>.ts;
                             # work/flow.ts (bước kế tiếp), work/rules.ts (bộ lọc của Phú, lùi lịch món bị loại)
```

Mỗi use-case có test trên D1 local (`apps/hub/test/db.ts`, qua wrangler). `test/cost.test.ts` đo số dòng D1 đọc/ghi
mỗi bước và hỏng khi vượt ngân sách: thêm index hay thêm một lần ghi thì phải có lý do và sửa ngân sách có chủ ý.
- Luật (lọc, xếp loại, ưu tiên) chỉ nằm ở hub; agent chỉ làm việc được giao.
- D1/R2 của crawl tách hẳn với DB của backend. Backend là bên duy nhất ghi D1 của app: nó có job tự kéo món đạt từ
  hub (`publish`), kiểm lại rồi mới ghi; hub không đẩy và không ghi thẳng sang backend.
- Bộ khoá loại đồ, dịp, phong cách, mùa lấy từ `faclother-be/packages/core`; không tự đặt khoá mới ở đây.

## Quy ước

- Giống `faclother-be` (xem AGENTS.md ở đó): bảng PascalCase số nhiều, cột camelCase, thời gian ISO 8601 (`…At`,
  `…On`), route → use-case → repository cho hub, `AppError` cho lỗi biết trước, import `#/` giữa các feature, luôn
  có đuôi `.ts`.
- D1: không có transaction tương tác, tối đa 100 tham số mỗi câu lệnh, ghi nhiều câu nguyên khối bằng `db.batch`.
- Comment bằng tiếng Anh, chỉ giải thích **vì sao**. Tiếng Việt chỉ ở chữ người dùng thấy.
- Chỉ dùng công cụ miễn phí. Workers Free: 10 ms CPU mỗi request; hạn mức D1/request tính chung cả tài khoản.
- **Mạng:** agent chạy qua WARP hay proxy thì khi mạng đó hỏng phải dừng, không bao giờ tự chuyển sang mạng nhà
  của chủ máy. Mạng trực tiếp chỉ khi chủ máy chọn.
- Không giả dấu vân tay trình duyệt để lách chống bot. Theo yêu cầu 04/12/2026: gặp captcha thì Codex thử tối đa
  3 lượt trên đúng tab/IP hiện tại (mỗi lượt tối đa 1 lần kéo, 55 giây), rồi ngắt agent và chờ người giải tay tối đa
  10 phút. Không mở lại trang hay đổi mạng trong lúc giải. Có `pnpm captcha:test` để thử riêng.
- **Không bao giờ crawl bằng tài khoản TikTok** (profile Chrome của extension không đăng nhập; đang đăng nhập thì không
  mở trang). Một tài khoản đã bị khoá vì crawl khi đăng nhập. Mở trang chậm, không đều, có giới hạn mỗi ngày (`pace.ts`).
- Chạy `npx biome check --write`, `pnpm -r typecheck` và `npx vitest run` (ở gốc repo) trước khi xong.
