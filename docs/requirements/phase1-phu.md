# Requirements – Crawl Tool Thời trang (Phase 1: Tết & sau Tết 2027)

Nov 30, 2026 · @MPhu

## 1. Kết quả kiểm tra flow

Phase 1 crawl trang công khai của **TikTok Shop**, thị trường **toàn quốc**. Flow đúng hướng; sau khi kiểm tra dữ liệu trang TikTok Shop VN hiển thị, còn 8 điểm phải sửa trước khi code.

| # | Giả định hiện tại | Thực tế đã kiểm tra | Sửa thành |
| --- | --- | --- | --- |
| 1 | Crawl được hoa hồng cùng lượt bán và số sao | Trang công khai (tìm kiếm, chi tiết sản phẩm) có giá, lượt bán, sao, số đánh giá, biến thể, ảnh, đánh giá — không cần đăng nhập; tìm kiếm theo từ khóa có hỗ trợ thị trường VN ([ví dụ một dịch vụ crawl](https://apify.com/silentflow/tiktok-shop-scraper)). Hoa hồng affiliate không hiển thị công khai | Lọc theo chất lượng + độ bắt mắt (mục 3); hoa hồng là dữ liệu bổ sung sau nếu có nguồn |
| 2 | Crawl về là có sẵn giới tính, tuổi, phong cách | Trang chi tiết có đường dẫn danh mục và bảng thông số — gợi ý được giới tính, chất liệu; không có tuổi, phong cách, dịp | Lấy giới tính từ danh mục khi có; phần còn lại AI phân loại + điểm tin cậy + hàng chờ duyệt |
| 3 | Lọc "trên 4.0 sao" là đủ uy tín | 5.0 sao từ 3 đánh giá vẫn qua lọc. Trang chi tiết có số đánh giá và phân bố 1–5 sao | Thêm số lượt đánh giá, lượt bán và tỉ lệ đánh giá 1–2 sao (mục 3) |
| 4 | Tết + sau Tết = khí hậu lạnh | Tết Đinh Mùi là thứ Bảy 6/2/2027 ([VOV](https://vov.vn/doi-song/tet-nguyen-dan-2027-duoc-nghi-may-ngay-roi-vao-ngay-nao-duong-lich-post1353342.vov)). Tháng 2, TP.HCM ban ngày 32–34°C ([Vietnam Tourism](https://www.vietnamtourism.com/vi/thang-2-o-viet-nam-nong-en-muc-nao-huong-dan-nhiet-o-ay-u)); mùa đông này El Niño khiến không khí lạnh dự báo yếu hơn trung bình ([VnExpress](https://vnexpress.net/nua-thang-10-ghi-nhan-59-ky-luc-nhiet-do-5132873.html)) | Thị trường toàn quốc → mỗi sản phẩm gắn dải nhiệt độ + vùng; mỗi topic phải đủ sản phẩm cho cả 3 miền |
| 5 | Crawl chạy ổn định như trang tĩnh | TikTok chống bot mạnh và thay đổi website, cơ chế chống bot thường xuyên ([nguồn](https://apify.com/nexascout/tiktok-shop-product-radar)) | Crawler dùng trình duyệt thật, proxy VN, giới hạn tốc độ, tách lỗi bị chặn khỏi lỗi sản phẩm (mục 2, 4) |
| 6 | Ảnh sản phẩm có sẵn bản chính diện | Ảnh listing thường là người mẫu mặc, ảnh ghép, có chữ và watermark — đúng như ảnh mẫu (chữ MORJIN, watermark, 2 món trong 1 ảnh) | Thêm bước chọn ảnh + tách từng món trước khi xóa nền |
| 7 | Đưa mỗi món vào khung là đủ cân đối | "Fit vào khung" làm áo ngắn và váy dài bị phóng to bằng nhau → sai tỉ lệ khi ghép. Đo ảnh mẫu: váy midi cao ≈ 1,3 lần áo len, khớp kích thước thật | Chuẩn hóa theo **một tỉ lệ px/cm chung**, lấy từ bảng size (mục 6) |
| 8 | Được tự do đổi màu sản phẩm | Hiển thị màu shop không bán = quảng cáo sai sự thật | Chỉ đổi sang màu có trong biến thể của listing |

Luồng xử lý sau khi sửa:

1. Nhận input theo topic → mở rộng thành bộ từ khóa (và link danh mục nếu cần).
2. Crawl trang tìm kiếm TikTok Shop VN theo từng từ khóa → danh sách ứng viên có giá, lượt bán, sao, số đánh giá → lọc thô.
3. Crawl trang chi tiết của sản phẩm qua lọc thô: mô tả, thông số, danh mục, biến thể (màu, size, tồn kho), toàn bộ ảnh, đánh giá 1–2 sao.
4. AI phân loại thuộc tính (mục 5) + chấm điểm bắt mắt (mục 3) → dưới ngưỡng tin cậy thì vào hàng chờ duyệt.
5. Xử lý ảnh (mục 6) → lưu ảnh chuẩn + metadata tỉ lệ.
6. Lưu DB → lịch crawl lại (mục 4). Link affiliate do hệ thống app gắn sau, ngoài phạm vi crawl tool.

## 2. Nguồn dữ liệu và input theo topic

Crawl trang công khai TikTok Shop Việt Nam, không cần đăng nhập: trang tìm kiếm theo từ khóa để lấy ứng viên, trang chi tiết sản phẩm (PDP, dạng `shop.tiktok.com/vn/pdp/<slug>/<product_id>`) để lấy đủ dữ liệu ([ví dụ định dạng link VN](https://apify.com/luzivanlt/tiktok-shop-scraper)).

**Bề mặt crawl:**

| Trang | Dùng để | Dữ liệu chính |
| --- | --- | --- |
| Tìm kiếm theo từ khóa | Tìm ứng viên theo topic. VN có hỗ trợ: một dịch vụ crawl lấy được 150 sản phẩm cho một từ khóa ([nguồn](https://apify.com/silentflow/tiktok-shop-scraper)) | `product_id`, tiêu đề, giá, lượt bán, sao, số đánh giá, ảnh đại diện, shop |
| Danh mục | Bổ sung khi từ khóa ít kết quả | Như trang tìm kiếm |
| Chi tiết sản phẩm (PDP) | Lấy chi tiết sản phẩm đã qua lọc thô | Mô tả, thông số, đường dẫn danh mục, biến thể (tên, màu, size, tồn kho, ảnh), toàn bộ ảnh, phân bố 1–5 sao, đánh giá, điểm shop |
| Trang shop | Mở rộng từ shop chất lượng | Nguồn mâu thuẫn: [một dịch vụ](https://apify.com/luzivanlt/tiktok-shop-scraper) nói TikTok Shop VN không có trang shop trên web, [dịch vụ khác](https://apify.com/silentflow/tiktok-shop-scraper) đọc được → kiểm tra thực tế trước khi dùng |

**Yêu cầu kỹ thuật crawler:**

- Dùng trình duyệt headless (ví dụ Playwright) để trang tự tải, rồi đọc dữ liệu JSON mà trang nhận về (dữ liệu nhúng hoặc phản hồi XHR) thay vì bóc HTML hiển thị — bền hơn khi giao diện đổi.
- Proxy dân cư IP Việt Nam, xoay phiên; giới hạn tốc độ theo phiên; retry có backoff; gặp captcha thì tạm dừng phiên đó.
- Mỗi bản ghi lưu `source_url`, `crawled_at` và trạng thái đọc; cảnh báo khi tỉ lệ lỗi một ngày tăng vọt (dấu hiệu TikTok đổi trang hoặc siết chống bot).
- Không lưu dữ liệu cá nhân người đánh giá; chỉ giữ nội dung và số sao để chấm điểm.
- MVP nhanh: có thể dùng dịch vụ crawl dựng sẵn (hỗ trợ tìm kiếm VN, PDP, đánh giá, theo dõi thay đổi) để kiểm chứng flow, rồi mới tự viết crawler.
- Rà điều khoản sử dụng của TikTok và luật áp dụng trước khi chạy production.

**Schema input:**

| Trường | Bắt buộc | Ví dụ | Ghi chú |
| --- | --- | --- | --- |
| `topic` | Có | `do_tet`, `do_thu_dong`, `do_di_bien` | Mỗi topic có bộ từ khóa cấu hình sẵn |
| `gender` | Không | `nu`, `nam`, `all` | Chỉ để lọc; khi ghép không bao giờ trộn giới tính |
| `region` | Không | mặc định `all` (toàn quốc) | Đặt `bac` / `trung` / `nam` khi cần chạy riêng một vùng |
| `age_band` | Không | `18-24`, `25-32` | Mặc định cả hai (18–32) |
| `price_min` / `price_max` | Không | 150000 / 800000 | VND |
| `max_items_per_keyword` | Không | 200 | Giới hạn chi phí xử lý ảnh |
| `extra_keywords` | Không | `["áo dài cách tân nam"]` | Thêm vào bộ từ khóa của topic |

**Bộ từ khóa khởi điểm cho `do_tet`** (dựa trên các công thức phối đồ Tết Shopee Blog gợi ý — [nguồn](https://shopee.vn/blog/cach-phoi-do-di-choi-tet/); nhóm miền Nam là đề xuất thêm cho thị trường toàn quốc):

- Nữ: set dạ tweed, blazer pastel, quần ống rộng, áo dài cách tân, áo dài yếm, áo len, chân váy midi, chân váy xếp ly, váy hoa nhí, váy suông trắng, áo kiểu bánh bèo, áo đỏ.
- Nam: blazer nam, quần tây nam, áo dài cách tân nam, hoodie, quần jogger, sơ mi nam, polo nam, áo len nam.
- Đồ đôi: áo đôi Tết, áo dài đôi, set đôi nam nữ.
- Lớp ngoài cho miền Bắc: áo khoác dạ, cardigan, áo phao nhẹ.
- Đồ Tết vải mát cho miền Nam: áo dài lụa/voan, sơ mi linen, set lụa, váy midi vải mỏng.

Sau MVP: thêm Shopee làm nguồn crawl thứ hai, dùng chung schema sản phẩm.

## 3. Tiêu chí lọc: chất lượng và độ bắt mắt

Sản phẩm được chọn theo **chất lượng** (tín hiệu người mua hiển thị trên trang) và **độ bắt mắt** (chấm từ ảnh). Hoa hồng không hiển thị trên trang công khai nên không dùng để lọc ở Phase 1.

**Ngưỡng cứng** (ngoài 4.0 sao, các con số là đề xuất khởi điểm, để trong file config và hiệu chỉnh sau đợt crawl đầu):

| Tiêu chí | Ngưỡng | Lấy từ | Lý do |
| --- | --- | --- | --- |
| Số sao | ≥ 4.0 | Trang tìm kiếm | Yêu cầu gốc; lọc thô ngay từ danh sách |
| Số lượt đánh giá | ≥ 30 | Trang tìm kiếm | Chặn trường hợp 5.0 sao từ vài đánh giá |
| Lượt bán | ≥ 100 | Trang tìm kiếm | Có người mua thật |
| Còn hàng | Có ít nhất 1 biến thể còn hàng | PDP | Tránh đưa sản phẩm hết hàng vào app |
| Ảnh dùng được | Có ít nhất 1 ảnh tách nền được (mục 6) | Bước xử lý ảnh | Không có ảnh chuẩn thì không ghép được |

**Điểm xếp hạng** (mỗi thành phần chuẩn hóa về 0–1 trong cùng topic):

```latex
\text{score} = 0.5\,Q + 0.5\,V
```

**Q — chất lượng** = 0,5 × số sao có hiệu chỉnh theo số đánh giá (Bayesian average, kéo sản phẩm ít đánh giá về mức trung bình) + 0,3 × log(lượt bán) + 0,2 × (1 − tỉ lệ đánh giá 1–2 sao chê chất liệu, form, màu khác ảnh). Đánh giá 1–2 sao crawl từ PDP (lọc theo số sao), đề xuất tối đa 100 đánh giá mỗi sản phẩm.

**V — độ bắt mắt:** vision LLM chấm ảnh đã tách nền theo thang 1–5, mỗi tiêu chí một điểm:

1. Form dáng rõ, gọn khi trải phẳng hoặc trên ma-nơ-canh.
2. Màu rõ, dễ phối, hợp mùa của topic.
3. Nhìn được chất liệu (vân len, dạ, lụa), không nhăn nhúm.
4. Ảnh gốc nét (đề xuất cạnh ngắn ≥ 800 px), không có chữ hoặc watermark đè lên vải.
5. Đứng tốt khi ghép: hài hòa với các món cùng phong cách trong kho.

Hiệu chỉnh: người duyệt chấm tay khoảng 50 sản phẩm, so với điểm AI để chỉnh prompt; lưu phiên bản prompt + model kèm điểm để chấm lại nhất quán.

Hoa hồng: không có trên trang công khai. Nếu sau này có nguồn (ví dụ tài khoản Affiliate Center), thêm làm tiêu chí phụ để phân thứ hạng khi hai sản phẩm bằng điểm.

## 4. Cập nhật sản phẩm sau khi crawl

Cập nhật bằng cách crawl lại PDP theo `product_id` đã lưu, chia tần suất theo độ biến động của từng nhóm dữ liệu; ảnh và thuộc tính AI chỉ chạy lại khi nguồn thay đổi.

| Nhóm dữ liệu | Tần suất | Crawl từ | Hành động khi thay đổi |
| --- | --- | --- | --- |
| Giá, tồn kho, biến thể | Hằng ngày; 2 lần/ngày trong 14 ngày trước Tết | PDP | Hết hàng → ẩn; màu bị gỡ → xóa ảnh đổi màu tương ứng; ghi lịch sử giá |
| Lượt bán, sao, số đánh giá | Hằng ngày | PDP hoặc trang tìm kiếm | Tính lượt bán/ngày giữa 2 lần crawl; tính lại điểm chất lượng Q |
| Đánh giá 1–2 sao mới | Hằng tuần | PDP | Tính lại phần chê trong Q |
| Ảnh listing | Hằng tuần | PDP | So hash ảnh; khác → xử lý lại ảnh và chấm lại điểm bắt mắt V |
| Tên, mô tả, thông số | Hằng tuần | PDP | Khác đáng kể → chạy lại phân loại AI |
| Sản phẩm mới theo topic | 2 lần/tuần | Trang tìm kiếm | Thêm ứng viên mới vào hàng xử lý |

**Trạng thái sản phẩm:** `active` · `out_of_stock` · `removed` (PDP 404 hoặc báo không còn bán) · `blocked` (bị chặn hoặc captcha, chờ crawl lại — không coi là sản phẩm bị gỡ) · `needs_review` (AI kém tin cậy hoặc ảnh lỗi). Sản phẩm `removed` liên tục 3 lần kiểm tra thì lưu trữ, không xóa, để giữ lịch sử.

**Vận hành crawl lại:**

- Chạy theo hàng đợi, ưu tiên sản phẩm đang hiển thị trong app; giới hạn tốc độ như lần crawl đầu.
- Tách lỗi bị chặn khỏi lỗi sản phẩm để không ẩn nhầm sản phẩm còn bán.
- TikTok Shop đổi một số giá nhiều lần mỗi giờ ([nguồn](https://apify.com/luzivanlt/tiktok-shop-scraper)) → giá trong app luôn kèm thời điểm cập nhật; giá cuối cùng là giá trên TikTok Shop khi người dùng mở sản phẩm.

**Mốc thời gian Phase 1:** nghỉ Tết của công chức là 4/2–10/2/2027 ([baomoi](https://baomoi.com/lich-nghi-tet-nguyen-dan-dinh-mui-nghi-le-quoc-khanh-2027-c55767386.epi)). Đề xuất: crawl và duyệt xong lô đồ Tết trước 20/12/2026 để còn thời gian làm nội dung và giao hàng; chuyển trọng tâm sang đồ sau Tết từ 1/2/2027.

## 5. Schema dữ liệu sản phẩm

Mọi thuộc tính do AI gán phải kèm `confidence` (0–1); dưới 0,75 thì sản phẩm vào `needs_review`.

> **Việc cho người đọc file này:** trước khi code phần phân loại, tự kiểm tra trong project danh sách phong cách đang được định nghĩa (enum, file config hoặc tài liệu thiết kế) và thay danh sách tạm ở dòng `styles` bên dưới. Không đưa danh sách tạm lên production.

**Phân loại sản phẩm — tách lại nhóm "đồ liền bộ":** nhóm cũ gộp váy liền (1 món) với vest (thường là set 2 món), hai loại này xử lý ảnh khác nhau. Đồ đôi là thuộc tính riêng vì một áo đôi vẫn là "đồ rời – phần trên".

| Trường | Giá trị | Ghi chú |
| --- | --- | --- |
| `category` | `roi_tren` (áo) · `roi_duoi` (quần, chân váy) · `lop_ngoai` (khoác, blazer, cardigan) · `lien_than` (đầm, jumpsuit, áo dài) · `set_bo` (bán theo bộ 2+ món) | `lop_ngoai` tách riêng vì đồ Tết miền Bắc cần lớp thứ 3 |
| `set_components` | Danh sách món trong set, ví dụ `[roi_tren, roi_duoi]` | Mỗi món ra 1 ảnh riêng, chung `product_id` |
| `is_couple` | true/false + `couple_role`: `nam` / `nu` | Đồ đôi hiển thị thành 2 bộ riêng (bộ nam, bộ nữ), không ghép chéo món |
| `item_type` | áo thun, sơ mi, áo len, hoodie, blazer, áo khoác dạ, quần jeans, quần tây, jogger, chân váy, đầm, áo dài cách tân… | Dùng để chọn chiều dài mặc định ở mục 6 |
| `gender` | `nam` · `nu` · `unisex` | Bộ ghép chỉ gồm đồ cùng giới tính; món `unisex` dùng được cho cả bộ nam và bộ nữ |
| `age_bands` | `18-24` · `25-32` (chọn nhiều) | Phase 1 chỉ giữ sản phẩm có ít nhất 1 trong 2 nhóm |
| `styles` | **Danh sách tạm** (thay bằng danh sách của project): `toi_gian` · `han_quoc` · `thanh_lich` · `nu_tinh` · `streetwear` · `the_thao` · `vintage` · `y2k` · `sang_trong` · `truyen_thong` | Chọn 1–2 phong cách chính |
| `occasions` | `di_choi` · `cafe` · `tiec` · `chuc_tet` (thăm họ hàng) · `le_chua` · `hen_ho` · `cong_so` · `du_lich` · `chup_anh_tet` · `di_bien` | Chọn nhiều |
| `temp_band` | `nong` > 30°C · `am` 24–30°C · `mat` 18–24°C · `lanh` 12–18°C · `ret` < 12°C | Chọn nhiều; suy ra từ chất liệu + độ dày |
| `regions` | `bac` · `trung` · `nam` (chọn nhiều) | Thị trường toàn quốc: gắn mọi vùng phù hợp. Tháng 2 Hà Nội cao trung bình khoảng 22°C, đêm khoảng 16°C ([nguồn](https://gotripzi.com/vi/destinations/hanoi-vn/weather/february)); TP.HCM 32–34°C ban ngày |
| `material`, `thickness` | cotton, len, dạ, nỉ, lụa, denim… · `mong` / `vua` / `day` | Đầu vào để suy `temp_band` |
| `colors` | Danh sách màu theo biến thể + mã HEX đo từ ảnh | Giới hạn màu được phép đổi ở mục 6 |
| `size_chart` | Bảng size (cm) theo từng size | Bắt buộc cho chuẩn tỉ lệ ảnh; thiếu thì dùng mặc định |

**Trường crawl từ trang** (chốt tên theo dữ liệu thật khi crawl thử): `product_id`, `product_url`, `title`, `description`, `specifications`, `category_path`, `price`, `original_price`, `variants` (tên, màu, size, tồn kho, ảnh), `images`, `rating`, `rating_count`, `rating_distribution`, `sold_count`, `shop_id`, `shop_name`, `shop_rating`, `reviews_low` (đánh giá 1–2 sao, không lưu tên người viết), `quality_score`, `visual_score`, `status`, `source_url`, `first_seen_at`, `crawled_at`.

`category_path` và `specifications` là đầu vào đầu tiên cho `gender`, `item_type`, `material` — dùng chúng trước, AI chỉ bổ sung phần còn thiếu. `affiliate_link` do hệ thống app gắn sau, ngoài phạm vi crawl tool.

## 6. Chuẩn xử lý hình ảnh

Mọi món đồ (cả nam và nữ) được scale về **một tỉ lệ chung 8 px/cm** theo kích thước thật, rồi đặt vào khung cố định theo nhóm: phần trên neo sát viền dưới, phần dưới neo sát viền trên; khi ghép, hai khung đặt cách nhau 1–2 px. Đồ nam chỉ ghép với đồ nam, đồ nữ với đồ nữ.

**Bằng chứng từ ảnh mẫu:** đo ảnh bạn gửi (800×800 px), ở hình ghép bên trái áo len cao ≈ 260 px, chân váy ≈ 335 px. Tỉ lệ váy/áo ≈ 1,29 — khớp với áo len \~58 cm và váy midi \~75 cm ngoài đời. Tức ảnh mẫu đẹp vì nó đang ở đúng tỉ lệ thật (≈ 4,3 px/cm), không phải vì mỗi món được fit vào khung.

**Pipeline xử lý ảnh:**

1. **Chọn ảnh:** vision LLM chấm điểm từng ảnh listing. Ưu tiên chính diện, trải phẳng hoặc ma-nơ-canh ẩn; loại ảnh bảng size, ảnh nhiều chữ. Chỉ có ảnh người mẫu mặc → vẫn xử lý nhưng gắn cờ `needs_review`.
2. **Tách từng món:** SAM 3 của Meta tách vật thể theo câu lệnh văn bản (ví dụ "sweater", "skirt"), nên tách được set 2 món trong 1 ảnh như ảnh mẫu ([GitHub](https://github.com/facebookresearch/sam3)). Giấy phép SAM License cho phép dùng thương mại, miễn phí bản quyền, kèm vài điều khoản cấm ([Roboflow](https://roboflow.com/model-licenses/segment-anything-3)).
3. **Tinh viền, xóa nền:** BiRefNet, trọng số giấy phép MIT ([HF](https://huggingface.co/fastforks/birefnet)). Tránh tự host RMBG-2.0: giấy phép CC BY-NC 4.0, dùng thương mại phải mua license ([GitHub](https://github.com/Bria-AI/RMBG-2.0)).
4. **Làm sạch:** cắt theo mask; watermark hoặc chữ đè lên vải → `needs_review` thay vì tự vẽ lại (inpaint dễ làm sai chi tiết sản phẩm).
5. **Đổi màu:** chỉ sang màu có trong biến thể của listing. Ưu tiên ảnh thật của biến thể; nếu phải tự đổi màu thì đổi sắc độ trong không gian LAB, giữ nguyên kênh độ sáng L để giữ vân vải và bóng đổ. Không tự đổi màu đồ có họa tiết nhiều màu.
6. **Chuẩn hóa tỉ lệ và neo** theo các quy tắc dưới.

**Cách tính scale:** hệ số = (chiều dài món đồ theo bảng size, size M hoặc freesize, tính bằng cm × 8) ÷ chiều cao mask (px). Chiều rộng scale theo cùng hệ số. Không có bảng size → dùng chiều dài mặc định theo `item_type` và lưu `scale_source = "default"`.

**Khung hình chuẩn:**

| Nhóm | Khung nữ (px) | Khung nam (px) | Quy tắc neo |
| --- | --- | --- | --- |
| `roi_tren` | 640 × 640 (80 × 80 cm) | 720 × 720 (90 × 90 cm) | Mép dưới món đồ sát viền dưới (0 px); căn giữa theo tâm cổ áo, không theo bounding box (tay áo lệch sẽ làm lệch tâm) |
| `roi_duoi` | 640 × 880 (80 × 110 cm) | 720 × 920 (90 × 115 cm) | Cạp sát viền trên (0 px); căn giữa theo tâm cạp |
| `lop_ngoai` | 640 × 960 (80 × 120 cm) | 720 × 1000 (90 × 125 cm) | Neo như `roi_tren`; khi ghép, căn đường vai trùng đường vai áo trong |
| `lien_than` | 640 × 1200 (80 × 150 cm) | 720 × 1280 (90 × 160 cm) | Đường vai sát viền trên |

&#91;embedded content: neo khung phần trên/dưới · ví dụ áo len bỏ ngoài + chân váy midi\]

Vì áo và váy cùng 8 px/cm và đều sát viền neo, compositor chỉ cần đặt khung trên lên khung dưới, cách nhau 1–2 px và trùng trục giữa — không phải chỉnh tay từng cặp.

Bộ ghép chỉ gồm đồ cùng giới tính: khung nam ghép với khung nam, khung nữ với khung nữ; món `unisex` được xuất ra cả hai bộ khung. Khung nam rộng hơn vì đồ nam lớn hơn; scale vẫn là 8 px/cm cho cả hai.

**Chiều dài mặc định khi thiếu bảng size** (ước lượng, cm, size M — hiệu chỉnh lại từ bảng size thực tế sau đợt crawl đầu):

| Món | Nữ | Nam |
| --- | --- | --- |
| Áo thun | 60 | 70 |
| Croptop | 42 | — |
| Áo len / hoodie | 56 | 70 |
| Sơ mi | 68 | 75 |
| Blazer | 68 | 74 |
| Áo khoác dạ dài | 95 | 100 |
| Chân váy ngắn / midi / maxi | 40 / 75 / 90 | — |
| Quần dài | 95 | 100 |
| Quần short | 35 | 45 |
| Đầm midi | 105 | — |
| Áo dài cách tân | 125 | 105 |

**Quy tắc ghép:**

- Khe hở giữa khung trên và khung dưới: 1–2 px (cấu hình `gap_px`, mặc định 2). Vì mép dưới áo và cạp quần/váy đều sát viền, khe hở giữa hai món đồ cũng đúng 1–2 px.
- Không chồng lấn, không giả lập sơ vin: áo luôn hiển thị nguyên vạt.
- Trục giữa của khung trên và khung dưới luôn trùng nhau.
- Chỉ ghép các món cùng `gender`, hoặc với món `unisex`.

**File đầu ra:** PNG RGBA 8-bit (hoặc WebP lossless), sRGB, nền trong suốt, không đổ bóng sẵn, viền mềm 1 px. Tên file `{product_id}_{component}_{color}.png`. File JSON đi kèm: `px_per_cm`, `scale_source`, `gender`, `anchor`, `center_x`, `shoulder_y`, `waist_y`, `hem_y`, `bbox`, `mask_score`.

**Kiểm tra tự động:** món đồ chạm viền khác ngoài viền neo (bị cắt) · vượt khung · phát hiện vùng da người (ảnh người mẫu sót lại) · mask quá nhỏ so với ảnh gốc → `needs_review`.

## 7. Câu hỏi cần chốt

- [ ] (Người đọc tự điều tra) Danh sách phong cách đang định nghĩa trong project — thay danh sách tạm ở dòng `styles` mục 5.
- [ ] Đồng ý chính sách chỉ đổi sang màu có trong biến thể?
- [ ] Ngoài phạm vi crawl tool: app gắn link affiliate theo cách nào — cần chốt với TikTok Shop VN trước khi ra mắt.
