import type { Kind } from './api.ts';

export const KINDS: Kind[] = ['search', 'pdp', 'refresh', 'images', 'render', 'tryon'];

// Short, for tiles and lists: what the work gives, not how it is done.
export const KIND_SHORT: Record<Kind, string> = {
  search: 'Tìm sản phẩm',
  pdp: 'Đọc sản phẩm mới',
  refresh: 'Cập nhật giá, tồn kho',
  images: 'Chọn ảnh gốc',
  render: 'AI vẽ ảnh sạch',
  tryon: 'Cắt đồ theo size',
};

// One line on what it does, for a person who has never seen the pipeline.
export const KIND_LABEL: Record<Kind, string> = {
  search: 'Tìm từ khoá trên TikTok Shop, lấy danh sách sản phẩm',
  pdp: 'Mở trang sản phẩm vừa tìm được: giá, size, ảnh, đánh giá',
  refresh: 'Mở lại sản phẩm đang có trên app để cập nhật giá, tồn kho',
  images: 'Tải ảnh của shop, tách quần áo khỏi nền, chọn ảnh rõ nhất',
  render: 'AI vẽ lại quần áo trên nền trơn, bỏ người mẫu và chữ',
  tryon: 'Đọc bảng size, cắt ảnh theo số đo thật để app ướm lên người dùng',
};

// What a running or finished task is about, in a person's words.
export function taskLabel(kind: Kind, key: string): string {
  const k = shortKey(key);
  switch (kind) {
    case 'search':
      return `Tìm “${k}”`;
    case 'pdp':
      return `Đọc sản phẩm #${k}`;
    case 'refresh':
      return `Cập nhật #${k}`;
    case 'images':
      return `Chọn ảnh #${k}`;
    case 'render':
      return `Vẽ ảnh #${k}`;
    case 'tryon':
      return `Cắt theo size #${k}`;
  }
}

export const FAIL_LABEL: Record<string, string> = {
  captcha: 'captcha chưa giải',
  region_blocked: 'bị chặn theo vùng',
  quota: 'hết lượt gói',
  network: 'mạng không dùng được',
  stopped: 'đã trả về hub (dừng giữa chừng)',
  not_found: 'sản phẩm không còn',
  timeout: 'quá thời gian',
  error: 'lỗi',
};

export const ago = (at: number, now = Date.now()) => {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return `${s} giây`;
  if (s < 3600) return `${Math.floor(s / 60)} phút`;
  return `${Math.floor(s / 3600)} giờ ${Math.floor((s % 3600) / 60)} phút`;
};

// "i:vn:tiktok:1730…" → "1730…"
// A task's key ends with the keyword or the product id; a keyword travels URL-encoded ("%C3%A1o%20blazer").
export const shortKey = (key: string) => {
  const last = key.split(':').pop() ?? key;
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
};
