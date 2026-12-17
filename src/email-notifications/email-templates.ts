import { EmailKind } from './email-notification.types';

export interface EmailTemplate {
  kind: EmailKind;
  subject: string;
  html: string;
  text: string;
}

export interface BookingConfirmationData {
  customerName: string;
  bookingId: number;
  tourName: string;
  companyName: string;
  destinationName: string;
  departureDate: string;
  durationDays: number;
  guestCount: number;
  totalAmount: number;
  paymentMethod: string;
  paidAt: Date | string;
  bookingUrl: string;
}

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function shell(title: string, body: string, cta?: { label: string; url: string }): string {
  const action = cta
    ? `<p style="margin:24px 0"><a href="${escapeHtml(cta.url)}" style="display:inline-block;background:#087f75;color:#fff;padding:12px 18px;text-decoration:none;border-radius:4px">${escapeHtml(cta.label)}</a></p>`
    : '';
  return `<!doctype html><html lang="vi"><body style="margin:0;background:#f4f7f7;font-family:Arial,sans-serif;color:#172b3a"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f4f7f7;padding:24px 8px"><tr><td align="center"><table role="presentation" width="600" cellspacing="0" cellpadding="0" style="max-width:600px;width:100%;background:#fff;border:1px solid #dce5e5"><tr><td style="background:#087f75;color:#fff;padding:20px 24px;font-size:20px;font-weight:bold">Smart Travel System</td></tr><tr><td style="padding:24px"><h1 style="font-size:22px;margin:0 0 18px">${escapeHtml(title)}</h1>${body}${action}<p style="color:#5b6870;font-size:13px;margin-top:28px">Email tự động từ Smart Travel System. Vui lòng không trả lời thư này.</p></td></tr><tr><td style="padding:16px 24px;background:#f5f8f8;color:#59676e;font-size:12px">Smart Travel System · Nền tảng demo đồ án</td></tr></table></td></tr></table></body></html>`;
}

export function welcomeEmailTemplate(input: {
  fullName: string;
  email: string;
  websiteUrl: string;
}): EmailTemplate {
  const name = escapeHtml(input.fullName);
  const email = escapeHtml(input.email);
  const url = escapeHtml(input.websiteUrl);
  const text = `Xin chào ${input.fullName},\n\nTài khoản Smart Travel System của bạn đã được đăng ký thành công. Email tài khoản: ${input.email}.\n\nHãy khám phá tour và quản lý sở thích tại ${input.websiteUrl}.\n\nĐây là email tự động.`;
  const body = `<p>Xin chào <strong>${name}</strong>,</p><p>Tài khoản của bạn đã được đăng ký thành công.</p><p>Email tài khoản: <strong>${email}</strong></p><p>Hãy khám phá các tour và cập nhật sở thích du lịch trên website.</p>`;
  return {
    kind: 'welcome',
    subject: 'Chào mừng bạn đến với Smart Travel System',
    html: shell('Đăng ký thành công', body, { label: 'Khám phá tour', url }),
    text,
  };
}

function formatVnd(value: number): string {
  return new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' }).format(value);
}

function formatDate(value: string | Date): string {
  const date = value instanceof Date
    ? value
    : new Date(`${String(value).slice(0, 10)}T12:00:00+07:00`);
  if (Number.isNaN(date.getTime())) return 'Chưa có thông tin';
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: 'long', day: 'numeric',
  }).format(date);
}

export function bookingConfirmationTemplate(data: BookingConfirmationData): EmailTemplate {
  const paymentLabel = data.paymentMethod === 'SIMULATED'
    ? 'Thanh toán mô phỏng'
    : 'VNPay Sandbox';
  const disclaimer = 'Giao dịch thử nghiệm — không phát sinh thanh toán tiền thật. Email này không phải hóa đơn tài chính hoặc chứng từ thanh toán thực.';
  const rows: Array<[string, string]> = [
    ['Mã booking', `#${data.bookingId}`],
    ['Tour', data.tourName],
    ['Đơn vị tổ chức', data.companyName],
    ['Điểm đến', data.destinationName],
    ['Ngày khởi hành', formatDate(data.departureDate)],
    ['Thời lượng', `${data.durationDays} ngày`],
    ['Số lượng khách', String(data.guestCount)],
    ['Tổng giá trị booking', formatVnd(data.totalAmount)],
    ['Phương thức thanh toán', paymentLabel],
    ['Trạng thái thanh toán', 'Thành công'],
    ['Thời điểm thanh toán', formatDate(data.paidAt)],
  ];
  const htmlRows = rows.map(([label, value]) => `<tr><td style="padding:9px;border-bottom:1px solid #e5ebeb;color:#53636a">${escapeHtml(label)}</td><td style="padding:9px;border-bottom:1px solid #e5ebeb;font-weight:bold">${escapeHtml(value)}</td></tr>`).join('');
  const body = `<p>Xin chào <strong>${escapeHtml(data.customerName)}</strong>,</p><p>Booking của bạn đã được xác nhận sau khi thanh toán thành công.</p><table role="presentation" width="100%" cellspacing="0" cellpadding="0">${htmlRows}</table><p style="background:#fff5d8;padding:12px;font-size:13px">${escapeHtml(disclaimer)}</p><p>Cảm ơn bạn đã lựa chọn Smart Travel System. Vui lòng kiểm tra thông tin chuyến đi trong tài khoản trước ngày khởi hành.</p>`;
  const text = [
    `Xin chào ${data.customerName},`,
    'Booking của bạn đã được xác nhận sau khi thanh toán thành công.',
    ...rows.map(([label, value]) => `${label}: ${value}`),
    disclaimer,
    `Xem booking: ${data.bookingUrl}`,
    'Cảm ơn bạn đã lựa chọn Smart Travel System. Đây là email tự động.',
  ].join('\n');
  return {
    kind: 'booking-confirmation',
    subject: `Xác nhận booking #${data.bookingId} — Smart Travel System`,
    html: shell('Thanh toán và booking đã được xác nhận', body, {
      label: 'Xem booking của tôi', url: data.bookingUrl,
    }),
    text,
  };
}
