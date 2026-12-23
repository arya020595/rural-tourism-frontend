import { ReceiptPage } from '../receipt/receipt.page';
import { mapBookingToDetail } from './booking-detail.mapper';
import { formatTime12h } from './activity-date.util';
import { packageItemWhen } from './package-item-dates.util';

describe('stay times', () => {
  it('formats a saved time, midnight included', () => {
    expect(formatTime12h('15:00:00')).toBe('03:00 PM');
    expect(formatTime12h('00:00:00')).toBe('12:00 AM');
    expect(formatTime12h('')).toBe('');
  });

  it('shows each stay time only when set', () => {
    const stay = { product_type: 'accommodation', check_in_date: '2026-12-24', check_out_date: '2026-12-26' };
    expect(packageItemWhen(stay).main).toBe('24-12-2026 – 26-12-2026');
    expect(packageItemWhen({ ...stay, check_in_time: '15:00:00' }).main).toBe('24-12-2026, 03:00 PM – 26-12-2026');
  });
});

// Booking details hands its camelCase BookingDetail to the receipt page.
describe('Payment Receipt opened from booking details', () => {
  it('keeps the stay times', () => {
    const detail = mapBookingToDetail({
      id: 1,
      booking_type: 'accommodation',
      check_in_time: '15:00:00',
      check_out_time: '12:00:00',
    });
    const receipt = (ReceiptPage.prototype as any).mapBookingToReceipt.call(
      { receiptId: '1' },
      detail,
    );
    expect(receipt.check_in_time).toBe('15:00:00');
    expect(receipt.check_out_time).toBe('12:00:00');
  });
});
