# Yêu cầu

Nguồn gốc: [requirements/phase1-phu.md](requirements/phase1-phu.md) (Phú, 30/11/2026), gọi tắt là "file Phú". File
này ghi lại những gì đã chốt thêm, chỗ cố ý làm khác file Phú, và tình trạng từng mục. Khi hai file vênh nhau mà
không ghi ở đây, **theo file Phú**. Kiến trúc pool: [design.md](design.md).

Ký hiệu tình trạng: ✅ đã có ở `web-crawler` (chuyển sang đây) · 🟡 có một phần · 🆕 chưa làm · ❓ chờ chốt.

## 1. Mục tiêu và mốc

- Phục vụ 3 điểm nhấn của app (AGENTS.md): tìm đúng món, ảnh dùng được cho try-on 2D, dữ liệu luôn mới.
- Phase 1: đồ Tết và sau Tết 2027, TikTok Shop VN, toàn quốc. Tết là 6/2/2027.
- **Lô đồ Tết crawl và duyệt xong trước 20/12/2026**; chuyển sang đồ sau Tết từ 1/2/2027.
- Shopee là nguồn thứ hai, sau Phase 1, dùng chung schema.

## 2. Phạm vi sản phẩm

| Nhóm (file Phú) | Khoá trong app | Gồm                                                                    |     |
| --------------- | -------------- | ---------------------------------------------------------------------- | --- |
| `roi_tren`      | `top`          | áo thun, sơ mi, polo, **áo len, hoodie** (là áo, không phải lớp ngoài) | ✅  |
| `roi_duoi`      | `bottom`       | quần, **chân váy**                                                     | ✅  |
| `lop_ngoai`     | `outerwear`    | áo khoác, blazer, cardigan, măng tô, áo phao                           | ✅  |
| `lien_than`     | `dress`        | đầm, jumpsuit, **áo dài (cả nam)**                                     | ✅  |
| `set_bo`        | `set`          | bán theo bộ 2+ món; mỗi món một ảnh, chung `product_id`                | ✅  |
- Bỏ: đồ trẻ em, gia đình, đồ ngủ, nội y, hàng rep, gói nhiều cái giống nhau ("combo 2 quần"). Giày, túi, phụ kiện
  chưa làm. ✅
- Ba tab của app: `outfit` = `two_piece` / `one_piece` / `set`; xếp loại theo danh mục TikTok → tên → biến thể →
  ảnh. ✅ (bước ảnh 🆕)
- Đồ đôi: `is_couple` + `couple_role` (nam/nữ), hiện thành 2 bộ riêng, không ghép chéo. 🟡 (mới có style `couple`)
- `age_bands` 18–24, 25–32: chỉ giữ món hợp ít nhất 1 nhóm. 🆕

## 3. Nguồn và đầu vào

- Trang tìm kiếm theo từ khoá → ứng viên; trang sản phẩm (PDP) → đủ dữ liệu. Đọc JSON trang nhận về, không bóc HTML.
  ✅ Trang danh mục và trang shop: 🆕 (file Phú: kiểm tra thực tế trước).
- **Tự chạy, không ai dán link hay chia đợt.** Từ khoá có sẵn trong `reference/keywords.txt` của repo này (chép từ web-crawler 01/12; hub nạp mỗi đêm), chia nhóm theo mùa
  (`[đồ tết: 11-2]` = 32 từ khoá của file Phú, `[đồ tết thêm: 11-2]` 18 từ khoá, thu đông, xuân hè, quanh năm); nhóm
  đúng mùa chạy trước, hub tự xoay vòng. ✅
- Đầu vào theo file Phú: `topic`, `gender`, `region`, `age_band`, `price_min`/`price_max`, `max_items_per_keyword`,
  `extra_keywords`. Hiện có: khoảng giá, mục tiêu số món; còn lại 🆕 (trang quản trị, design.md §10).
- Nhãn chiến dịch TikTok là ảnh ("Tết", "Xu hướng"): đọc chữ bằng Vision của macOS, nhãn Tết crawl và vẽ trước. ✅

## 4. Lọc

**Ngưỡng cứng (đúng file Phú, trong config):** ≥ 4.0 sao, ≥ 30 đánh giá, ≥ 100 lượt bán, còn ít nhất 1 size, có ít
nhất 1 ảnh dùng được; khoảng giá chỉ khi đặt. ✅ Đã **bỏ** các luật cũ không có trong file Phú (sao shop ≥ 4.6, giá
≥ 50k, 30 món mỗi shop, tên ≥ 20 ký tự).

**Khác file Phú, có chủ ý (chốt 30/11):** chỉ nhận món có trên **AccessTrade** và có hoa hồng. Món rời feed thì ẩn
(không còn link affiliate). Điều kiện này chỉ loại khoảng 18/2.270 món.

**Giá lấy từ TikTok, không lấy từ AccessTrade (đo 02/12):** giá trong feed AccessTrade là giá niêm yết của shop (giá
bán = giá gốc, số tròn), còn TikTok cho người mua thấy giá sau giảm: lệch từ −33% tới +17% trên 5 món đo, chỉ 1 món
khớp; lượt bán cũng lệch (345.588 so với 102.102). App phải hiện đúng giá người dùng bấm vào sẽ thấy, nên giá, lượt
bán, sao, số đánh giá đều lấy từ TikTok. AccessTrade chỉ dùng cho: có trong chương trình affiliate không, hoa hồng,
còn hàng hay hết.

**Điểm xếp hạng** (file Phú §3: `score = 0.5 Q + 0.5 V`; **đã bỏ V, chốt 02/12**, chỉ còn Q):
- Q chất lượng: sao Bayes 0.5 + log lượt bán 0.3 + (1 − tỉ lệ đánh giá 1–2 sao chê chất liệu/form/màu) 0.2. 🟡 (có
  sao Bayes và lượt bán trong thứ tự vẽ; chưa crawl đánh giá 1–2 sao và phân bố sao)
- ~~V độ bắt mắt~~ (bỏ 02/12): AI chấm 5 tiêu chí nhưng chưa từng được hiệu chỉnh theo gu (thử ngưỡng V ≥ 3,5 thì 0/11
  món qua), V chỉ còn xếp thứ tự vẽ mà tốn một lượt Claude mỗi món, nên bỏ cả bước `appeal`. Thứ tự vẽ: nhãn mùa, Q,
  hoa hồng. Bỏ luôn việc loại món vì watermark: bản vẽ lại đã qua bước soát của Claude. Muốn "thu hút" hơn thì làm ở
  khâu chọn từ khoá và ảnh vẽ, không ở điểm AI.

## 5. Thuộc tính (file Phú §5)

- Khoá dịp, phong cách, mùa **lấy từ `faclother-be/packages/core`** (28 dịp, 21 phong cách, 5 dải nhiệt); không dùng
  danh sách tạm của file Phú. ✅
- `temp_band` ↔ 5 dải của app (rét < 12, lạnh 12–18, mát 18–24, ấm 24–30, nóng > 30) + cờ đi mưa. ✅ `regions`
  (bắc/trung/nam) suy từ dải nhiệt. 🆕
- Giới tính lấy từ danh mục TikTok trước, AI bổ sung phần thiếu. ✅
- Mọi thuộc tính do AI gán có `confidence`; **< 0.75 → `needs_review`**. 🟡 (có điểm, chưa có hàng chờ duyệt)
- `size_chart` (cm): Claude đọc ảnh bảng size một lần mỗi món. ✅
- Không lưu tên người đánh giá. ✅

## 6. Ảnh

**Đã chốt (khác file Phú):** app **không đăng ảnh shop**; mỗi món có một ảnh **vẽ lại** bằng AI (nền trơn, không
người mẫu, đúng dáng, đúng màu), ghi "Ảnh minh hoạ"; mua thì sang TikTok. File Phú §6 dùng ảnh thật tách nền (SAM 3 +
BiRefNet). ❓ Xem mục 9.
- Chọn ảnh nguồn: ảnh trải phẳng/không người trước, rồi ảnh người mặc; thấy trọn món, chính diện, 1 món, chiếm
  ≥ 25% khung. Không có ảnh đạt → `no_cutout`. ✅
- Màu: **chỉ đổi sang màu có trong biến thể**. AI vẽ 1 ảnh màu gốc; màu trơn tô lại trên máy (LAB, giữ độ sáng); màu
  hai tông/hoạ tiết thì AI vẽ. ✅
- Kiểm tra sau vẽ: ΔE màu, độ giống FashionSigLIP, nền trơn, chữ/watermark (Vision). ✅
- **Tỉ lệ dáng:** so tỉ lệ dài/rộng của món trên ảnh shop (mặt nạ SegFormer) với ảnh vẽ; lệch quá ngưỡng → vẽ lại
  hoặc `needs_review`. 🆕 **Ưu tiên cao:** Phú chê lô trước "ảnh vẽ sai tỉ lệ" (01/12).
- **Ảnh try-on** (file Phú §6): 8 px/cm theo chiều dài trong bảng size (thiếu thì chiều dài mặc định theo
  `item_type`, `scale_source = "default"`), khung và điểm neo theo nhóm và giới tính, PNG nền trong suốt + JSON
  (`px_per_cm`, `anchor`, `center_x`, `shoulder_y`, `waist_y`, `hem_y`, `bbox`, `mask_score`); món unisex ra cả khung
  nam và nữ; tự kiểm tra: chạm viền, vượt khung, sót da người, mask quá nhỏ → `needs_review`. ✅ (`tryon-v1`)

## 7. Cập nhật (file Phú §4)

**Cách làm (chốt 02/12):** mở trang TikTok càng ít càng tốt (mỗi trang mở là một lần có thể bị chặn; mỗi máy tối đa
~400 trang/ngày), nên mỗi loại dữ liệu đi đường rẻ nhất:
- **Giá, lượt bán, sao, số đánh giá:** từ **thẻ trên trang tìm kiếm**. Mỗi lượt tìm (một trang, ~40 thẻ) cập nhật luôn
  các món đang hiện trên app có trong kết quả, không mở trang chi tiết. Từ khoá tìm lại mỗi 3 ngày.
- **Còn hàng / hết hàng, rời chương trình affiliate, hoa hồng:** từ **feed AccessTrade**, mỗi món khoảng 1 lần/ngày
  (hub tự gọi, 50 món một lần). Hết hàng hay rời feed → ẩn ngay; có hàng lại → mở trang ngay để xem size.
- **Size còn hàng, ảnh, đánh giá, thông số:** mở **trang chi tiết** mỗi **7 ngày** (3 ngày trong 14 ngày trước Tết).

Bảng tần suất gốc của Phú bên dưới giữ để đối chiếu; giá và tồn kho nay mới tới mức "vài ngày" với món không lên
kết quả tìm kiếm, cần xem lại khi có số đo thật.

| Dữ liệu                    | Tần suất                                          | Khi đổi                                                    |
| -------------------------- | ------------------------------------------------- | ---------------------------------------------------------- |
| Giá, tồn kho, biến thể     | hằng ngày; **2 lần/ngày trong 14 ngày trước Tết** | hết hàng → ẩn; màu bị gỡ → xoá ảnh màu đó; ghi lịch sử giá |
| Lượt bán, sao, số đánh giá | hằng ngày                                         | lượt bán/ngày, tính lại Q                                  |
| Đánh giá 1–2 sao mới       | hằng tuần                                         | tính lại phần chê trong Q                                  |
| Ảnh listing                | hằng tuần                                         | khác hash → xử lý lại ảnh, chấm lại V                      |
| Tên, mô tả, thông số       | hằng tuần                                         | khác đáng kể → phân loại lại                               |
| Món mới theo topic         | 2 lần/tuần                                        | thêm ứng viên                                              |
- Trạng thái: `active` · `out_of_stock` · `removed` (404, không còn bán) · `blocked` (bị chặn, captcha; **không phải
  món bị gỡ**) · `needs_review`. `removed` 3 lần liên tiếp → lưu trữ, không xoá.
- Ưu tiên món đang hiện trong app. Cảnh báo khi tỉ lệ lỗi trong ngày tăng vọt.
- Hoa hồng, còn hàng, rời feed: hub theo dõi feed AccessTrade (trên). Giá không lấy từ feed (lệch giá TikTok).
- 🆕 toàn bộ mục này.

## 8. Vận hành

- Trình duyệt thật, giới hạn tốc độ, retry có backoff, tôn trọng robots.txt. ✅
- Captcha: thử lại 3 lần rồi dừng cho người giải; không giả dấu vân tay trình duyệt để lách. ✅
- Mạng: WARP/proxy hỏng thì dừng, **không bao giờ dùng mạng nhà**; mạng trực tiếp chỉ khi chọn. TikTok chặn IP WARP
  như VPN ("not available in your country or region") → dừng và báo, không tự đổi mạng. ✅
- Captcha (chốt 04/12): Codex thử tối đa 3 lượt trong tab/IP hiện tại, mỗi lượt 55 giây và 1 lần kéo; chưa qua thì
  dừng agent và đưa người dùng giải tay tối đa 10 phút, xong thì crawler tiếp tục. Huỷ việc/lỗi mạng thì dừng ngay.
- Chỉ công cụ miễn phí; vẽ và kiểm tra ảnh dùng gói ChatGPT/Claude đang có, không API tính tiền. ✅
- Mỗi bản ghi có `source_url`, `crawled_at`, trạng thái đọc. ✅
- Rà điều khoản TikTok và luật trước khi chạy production. 🆕

## 9. Đầu ra (hợp đồng với backend)

- `item.v1` (có số phiên bản) + ảnh vẽ `renders/…` + ảnh try-on `tryon/<mp>/<itemId>/…` lên R2; backend `catalog` +
  `sync` nạp vào D1. Backend là bên duy nhất ghi D1 của app; link affiliate do backend gắn. ✅
- Publish lên R2: chạy ở máy trước, người dùng kiểm tra rồi mới tải lên. ✅

## 10. Câu hỏi còn mở

- ❓ **Ảnh vẽ lại hay ảnh thật tách nền?** Phú chê ảnh vẽ sai tỉ lệ; file Phú §6 dùng ảnh thật (SAM 3 + BiRefNet,
  watermark → `needs_review`). Ảnh thật đúng tỉ lệ và chi tiết hơn nhưng phần lớn ảnh shop có người mẫu, chữ, ghép.
- ❓ Lô sản phẩm trước: Phú muốn bỏ hết → xoá khỏi staging và crawl lại theo tiêu chí mới?
- ❓ Crawl lại chỉ món đang lên app, hay cả món bị loại suýt đạt (design.md đề xuất 7 ngày)?
- ❓ Máy ngoài bạn và Phú có tham gia pool không.
- ❓ (file Phú) App gắn link affiliate theo cách nào: chốt với TikTok Shop VN trước khi ra mắt.
