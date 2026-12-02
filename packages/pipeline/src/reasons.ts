// Reason codes (requirements §6): stored on every rejection so the weekly report can rank defects. The first 14 are
// the document's list; the ones marked `proposed` cover checks the document does not have yet and are to be added to
// it (REQUIREMENTS.md §9).
export const REASONS = {
  low_sales: 'Bán chưa đủ (lượt bán dưới ngưỡng)',
  low_rating: 'Rating hoặc số đánh giá dưới ngưỡng',
  seller_untrusted: 'Shop chưa đạt chuẩn (chưa xác minh hoặc rating shop thấp)',
  out_of_stock: 'Còn dưới số size tối thiểu',
  price_outlier: 'Giá ngoài khoảng cho phép',
  duplicate: 'Trùng với món khác',
  missing_tag: 'Thiếu cấp phân loại bắt buộc hoặc không xếp được slot',
  face_detected: 'Ảnh có mặt người',
  no_clean_image: 'Không còn ảnh nào dùng được',
  no_cutout: 'Không có Cutout đạt chuẩn',
  hero_blurry: 'Ảnh Hero không đủ nét hoặc nhỏ',
  cutout_halo: 'Viền Cutout lem',
  colour_mismatch: 'Màu Cutout lệch màu thật',
  policy_flag: 'Vi phạm chính sách: hàng nhái, đồ người lớn, đồng phục, hàng sỉ',
  // proposed
  diversity_cap: 'Vượt giới hạn đa dạng (số món mỗi shop, món gần trùng)',
  render_mismatch: 'Ảnh vẽ lại khác hàng thật (bước soát)',
} as const;
export type ReasonCode = keyof typeof REASONS;

export type Reason = { code: ReasonCode; detail?: string };
export const reason = (code: ReasonCode, detail?: string): Reason => (detail ? { code, detail } : { code });
