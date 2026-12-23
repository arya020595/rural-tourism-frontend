import { Component, EventEmitter, Input, Output } from '@angular/core';
import { IonicModule } from '@ionic/angular';

/** Optional time pop-up, styled by .time-picker-modal in global.scss. */
@Component({
  selector: 'app-booking-time-sheet',
  templateUrl: './booking-time-sheet.component.html',
  styleUrls: ['./booking-time-sheet.component.scss'],
  standalone: true,
  imports: [IonicModule],
})
export class BookingTimeSheetComponent {
  @Input() isOpen = false;
  /** HH:mm (24h), or '' when no time is set. */
  @Input() value = '';
  @Input() title = 'Masa/Time';
  /** Emits HH:mm, or '' when the time is cleared. */
  @Output() timeSelected = new EventEmitter<string>();
  @Output() dismissed = new EventEmitter<void>();

  pending = '';

  /** Seed the wheel so tapping Set without scrolling picks what it shows. */
  onWillPresent(): void {
    const now = new Date();
    this.pending =
      this.value ||
      `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  }

  onChange(event: CustomEvent): void {
    const raw = event.detail?.value;
    // ion-datetime may emit a full ISO string; the first HH:mm is the time.
    const match = String((Array.isArray(raw) ? raw[0] : raw) || '').match(/(\d{2}):(\d{2})/);
    if (match) this.pending = `${match[1]}:${match[2]}`;
  }
}
