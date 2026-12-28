import { Component, OnInit } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { MenuController, NavController, ToastController } from '@ionic/angular';
import { AuthService } from '../services/auth.service';
import { BookingService } from '../services/booking.service';
import { MenuItem, MenuService } from '../services/menu.service';
import { NetworkService } from '../services/network.service';
import { OfflineQueueService } from '../services/offline-queue.service';
import { ProductService } from '../services/product.service';
import { SyncService } from '../services/sync.service';
import { firstValueFrom } from 'rxjs';
import { BookingDetail } from '../booking-home/booking-home.models';
import { QuotationService } from '../services/quotation.service';
import { loadQuotationPrefill } from '../utils/quotation-prefill.util';

@Component({
  selector: 'app-booking-add',
  templateUrl: './booking-add.page.html',
  styleUrls: ['./booking-add.page.scss'],
})
export class BookingAddPage implements OnInit {
  user: any = null;
  menuItems: MenuItem[] = [];

  selectedType = 'activity';
  // Convert to Booking from a quotation (?quotation=<id>): the form starts pre-filled
  // and the booking is linked to the quotation on submit.
  prefill: BookingDetail | null = null;
  fromQuotation: { id: number; no: string } | null = null;
  isLoadingQuotation = false;
  isSubmitting = false;
  isSuccessAlertOpen = false;
  successAlertButtons = [
    {
      text: 'OK',
      handler: () => {
        this.isSuccessAlertOpen = false;
        this.navCtrl.navigateBack('/booking-home', { replaceUrl: true });
      },
    },
  ];

  constructor(
    private route: ActivatedRoute,
    private quotationService: QuotationService,
    private menuCtrl: MenuController,
    private navCtrl: NavController,
    private menuService: MenuService,
    private authService: AuthService,
    private bookingService: BookingService,
    private productService: ProductService,
    private offlineQueue: OfflineQueueService,
    private syncService: SyncService,
    private networkService: NetworkService,
    private toastController: ToastController,
  ) {}

  ngOnInit(): void {
    this.loadUser();
  }

  ionViewWillEnter(): void {
    this.menuCtrl.enable(true, 'booking-add-menu');
    this.loadUser();
    this.loadQuotationFromQuery();
  }

  private async loadQuotationFromQuery(): Promise<void> {
    const quotationId = Number(this.route.snapshot.queryParamMap.get('quotation'));
    if (!Number.isInteger(quotationId) || quotationId <= 0) {
      this.prefill = null;
      this.fromQuotation = null;
      return;
    }
    if (this.fromQuotation?.id === quotationId) return;

    if (!this.networkService.isOnline) {
      await this.showToast(
        'Perlu internet untuk memuatkan sebut harga / Internet needed to load the quotation.',
        'warning',
      );
      this.navCtrl.navigateBack(`/quotation/${quotationId}`, { replaceUrl: true });
      return;
    }
    this.isLoadingQuotation = true;
    try {
      const loaded = await loadQuotationPrefill(this.quotationService, quotationId, 'booking');
      this.selectedType = loaded.bookingType;
      this.prefill = loaded.prefill;
      this.fromQuotation = { id: loaded.quotationId, no: loaded.quotationNo };
    } catch (error: any) {
      await this.showToast(
        error?.error?.message || 'Gagal memuatkan sebut harga / Failed to load the quotation.',
        'danger',
      );
      this.navCtrl.navigateBack(`/quotation/${quotationId}`, { replaceUrl: true });
    } finally {
      this.isLoadingQuotation = false;
    }
  }

  async handleFormSubmit(formType: string, payload: any): Promise<void> {
    if (this.isSubmitting) return;
    this.isSubmitting = true;

    try {
      const currentUser = this.authService.currentUser;
      const operatorCompanyId =
        currentUser?.company_id !== undefined &&
        currentUser?.company_id !== null
          ? Number(currentUser.company_id)
          : null;

      const createPayload = await this.buildCreatePayload(
        formType,
        payload,
        operatorCompanyId,
      );
      // Links the quotation (marked accepted in the same server transaction).
      if (this.fromQuotation) {
        createPayload['quotation_id'] = this.fromQuotation.id;
      }

      // Write to queue first — data is safe before any network call
      const idempotencyKey = await this.offlineQueue.enqueueCreate(createPayload);

      if (this.networkService.isOnline) {
        await this.syncService.triggerSync();
      }

      // "Online" can still mean no internet (weak signal, Wi-Fi without
      // internet), so check whether the booking actually reached the server.
      const queued = (await this.offlineQueue.getAllQueueItems()).find(
        (item) => item.idempotency_key === idempotencyKey,
      );
      if (queued?.status === 'synced') {
        await this.showToast('Booking submitted successfully', 'success');
      } else {
        // Show it in booking-home until it syncs (replaced by the server copy then).
        await this.offlineQueue.cacheBookings([{
          ...createPayload,
          id: idempotencyKey,
          status: 'pending',
          created_at: new Date().toISOString(),
        }]);
        await this.showToast(
          'No internet. Booking saved locally — will sync when online.',
          'warning',
        );
      }

      this.isSuccessAlertOpen = true;
    } catch (error: any) {
      console.error(`[booking-add] failed to queue ${formType} booking`, error);
      await this.showToast(
        error?.error?.message || 'Failed to save booking. Please try again.',
        'danger',
      );
    } finally {
      this.isSubmitting = false;
    }
  }

  private async showToast(message: string, color: string): Promise<void> {
    const toast = await this.toastController.create({
      message,
      duration: 3000,
      color,
      position: 'bottom',
    });
    await toast.present();
  }

  private async buildCreatePayload(
    formType: string,
    payload: any,
    operatorCompanyId: number | null,
  ): Promise<Record<string, unknown>> {
    if (formType === 'package') {
      return this.buildPackagePayload(payload, operatorCompanyId);
    }

    if (formType === 'activity') {
      return this.buildActivityPayload(payload);
    }

    if (formType === 'accommodation') {
      return this.buildAccommodationPayload(payload);
    }

    throw new Error(`Unsupported booking type: ${formType}`);
  }

  private async buildActivityPayload(
    payload: any,
  ): Promise<Record<string, unknown>> {
    const product = await this.findProductByName(payload.activity, 'activity');
    const activityDateTime = this.buildActivityDateTime(
      payload.bookingDate,
      payload.bookingTime,
    );

    return {
      booking_type: 'activity',
      customer_type: 'tourist',
      tourist_full_name: payload.fullName || '',
      phone_number: payload.phone || '',
      email: payload.email || '',
      citizenship: payload.nationality || 'domestic',
      no_of_pax_domestik: this.resolveDomesticPax(payload),
      no_of_pax_antarbangsa: this.resolveInternationalPax(payload),
      product_id: product.id,
      product_name: product.name,
      activity_date: activityDateTime,
      total_price: Number(payload.total || 0),
      total_deposit: this.normalizeDeposit(payload.totalDeposit),
      operator_name: payload.operatorName || '',
    };
  }

  private async buildAccommodationPayload(
    payload: any,
  ): Promise<Record<string, unknown>> {
    const product = await this.findProductByName(
      payload.homestay,
      'accommodation',
    );

    const checkInDate = this.normalizeDateInput(payload.checkInDate);
    const checkOutDate = this.normalizeDateInput(payload.checkOutDate);

    return {
      booking_type: 'accommodation',
      customer_type: 'tourist',
      tourist_full_name: payload.fullName || '',
      phone_number: payload.phone || '',
      email: payload.email || '',
      citizenship: payload.nationality || 'domestic',
      no_of_pax_domestik: this.resolveDomesticPax(payload),
      no_of_pax_antarbangsa: this.resolveInternationalPax(payload),
      product_id: product.id,
      product_name: product.name,
      check_in_date: checkInDate,
      check_out_date: checkOutDate,
      check_in_time: payload.checkInTime || null,
      check_out_time: payload.checkOutTime || null,
      total_of_night:
        payload.nights !== undefined && payload.nights !== ''
          ? Number(payload.nights)
          : undefined,
      total_price: Number(payload.total || 0),
      total_deposit: this.normalizeDeposit(payload.totalDeposit),
      operator_name: payload.operatorName || '',
    };
  }

  private buildPackagePayload(
    payload: any,
    operatorCompanyId: number | null,
  ): Record<string, unknown> {
    const packageItems = Array.isArray(payload.packageItems)
      ? payload.packageItems.filter((item: any) => item?.companyId)
      : [];

    const totalPrice = packageItems.reduce(
      (sum: number, item: any) => sum + (Number(item.price) || 0),
      0,
    );

    if (!operatorCompanyId) {
      throw new Error(
        'Your account does not have a company_id. Package bookings need an operator company.',
      );
    }

    if (packageItems.length === 0 || totalPrice <= 0) {
      throw new Error(
        'Please add at least one package item with a valid price.',
      );
    }

    return {
      booking_type: 'package',
      customer_type: payload.customerType || 'tourist',
      tourist_full_name: payload.fullName || '',
      phone_number: payload.phone || '',
      email: payload.email || '',
      citizenship: payload.nationality || 'domestic',
      no_of_pax_domestik: this.resolveDomesticPax(payload),
      no_of_pax_antarbangsa: this.resolveInternationalPax(payload),
      // Package bookings carry a single date (no time). Send it so it persists
      // and shows on the receipt/PDF — previously it was dropped here.
      activity_date: this.buildActivityDateTime(payload.bookingDate, ''),
      total_price: totalPrice,
      total_deposit: this.normalizeDeposit(payload.totalDeposit),
      operator_name: payload.operatorName || '',
      package_companies: packageItems.map((item: any) => ({
        referrer_id: operatorCompanyId,
        referee_id: Number(item.companyId),
        description: item.serviceName || item.description || '',
        per_price: Number(item.price || 0),
        // When the customer comes to this company (calendar). activity_date
        // is sent "as typed" (YYYY-MM-DDTHH:mm:00, no timezone), like the
        // activity booking's own date.
        product_type: item.productType || null,
        activity_date: item.activityDate
          ? `${item.activityDate}T${item.activityTime || '00:00'}:00`
          : null,
        check_in_date: item.checkInDate || null,
        check_out_date: item.checkOutDate || null,
        check_in_time: item.checkInTime || null,
        check_out_time: item.checkOutTime || null,
      })),
    };
  }

  private normalizeDeposit(value: any): number | undefined {
    if (value === 0) return 0;
    if (value === undefined || value === null) return undefined;
    const raw = String(value).trim();
    if (!raw) return undefined;
    const parsed = Number(raw);
    if (Number.isNaN(parsed)) return undefined;
    // Keep cents (e.g. RM3.50); round to 2 decimal places.
    return Math.round(parsed * 100) / 100;
  }

  private async findProductByName(
    productName: string,
    productType: 'activity' | 'accommodation',
  ): Promise<{ id: number; name: string }> {
    const normalizedName = String(productName || '')
      .trim()
      .toLowerCase();
    if (!normalizedName) {
      throw new Error('Please select a product from the list.');
    }

    const findInList = (products: any[]) =>
      products.find((item: any) => {
        const matchesType = item?.product_type === productType;
        const matchesName =
          String(item?.name || '')
            .trim()
            .toLowerCase() === normalizedName;
        return matchesType && matchesName;
      });

    // Scoped to the operator's own company — a location-wide search would
    // risk matching another company's product of the same name (e.g. two
    // operators in the same district both having a "Kayak" product), which
    // would silently attach the booking to the wrong company's product_id.
    const companyId = this.authService.currentUser?.company_id;

    if (companyId) {
      try {
        const response = await firstValueFrom(
          this.productService.getProductsByCompany(Number(companyId), {
            page: 1,
            per_page: 1000,
          }),
        );
        const products = Array.isArray(response?.data) ? response.data : [];
        const match = findInList(products);
        if (match?.id) {
          return { id: Number(match.id), name: String(match.name || '').trim() };
        }
      } catch {
        // offline — fall through to local cache
      }

      // Fall back to the per-company product cache (IndexedDB, offline).
      const cached = await this.offlineQueue.getCachedProducts(Number(companyId));
      const match = findInList(cached);
      if (match?.id) {
        return {
          id: Number(match.id),
          name: String(match.name || '').trim(),
        };
      }
    }

    throw new Error('Selected product was not found. Please pick from list.');
  }

  private resolveDomesticPax(payload: any): number {
    const nationality = payload?.nationality;
    if (nationality === 'international') {
      return 0;
    }

    if (nationality === 'both') {
      return Number(payload?.domesticPax || 0);
    }

    return Number(payload?.paxCount || 0);
  }

  private resolveInternationalPax(payload: any): number {
    const nationality = payload?.nationality;
    if (nationality === 'domestic') {
      return 0;
    }

    if (nationality === 'both') {
      return Number(payload?.internationalPax || 0);
    }

    return Number(payload?.paxCount || 0);
  }

  private normalizeDateInput(value: string): string {
    const raw = String(value || '').trim();
    if (!raw) {
      return '';
    }

    const slashMatch = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (slashMatch) {
      const day = slashMatch[1].padStart(2, '0');
      const month = slashMatch[2].padStart(2, '0');
      const year = slashMatch[3];
      return `${year}-${month}-${day}`;
    }

    const parsed = new Date(raw);
    if (Number.isNaN(parsed.getTime())) {
      return raw;
    }

    return parsed.toISOString().split('T')[0];
  }

  private normalizeTimeInput(value: string): string {
    const raw = String(value || '').trim();
    if (!raw) {
      return '';
    }

    const twentyFourHourMatch = raw.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
    if (twentyFourHourMatch) {
      const hours = Math.min(Number(twentyFourHourMatch[1]), 23);
      const minutes = Math.min(Number(twentyFourHourMatch[2]), 59);
      return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(
        2,
        '0',
      )}`;
    }

    return raw;
  }

  private buildActivityDateTime(
    bookingDate: string,
    bookingTime: string,
  ): string {
    const normalizedDate = this.normalizeDateInput(bookingDate);
    const normalizedTime = this.normalizeTimeInput(bookingTime);

    if (!normalizedDate) {
      return '';
    }

    if (!normalizedTime) {
      return normalizedDate;
    }

    return `${normalizedDate}T${normalizedTime}:00`;
  }

  onMenuItemTap(_item: MenuItem): void {
    this.menuCtrl.close('booking-add-menu');
  }

  logOut(): void {
    this.authService.logout('/login');
    this.user = null;
    this.menuCtrl.enable(false, 'booking-add-menu');
    this.menuCtrl.close('booking-add-menu');
  }

  goBack(): void {
    // Opened from a quotation (Convert to Booking): back to that quotation.
    const quotationId = Number(this.route.snapshot.queryParamMap.get('quotation'));
    if (Number.isInteger(quotationId) && quotationId > 0) {
      this.navCtrl.navigateBack(`/quotation/${quotationId}`, { replaceUrl: true });
      return;
    }
    if (window.history.length > 1) {
      this.navCtrl.back();
      return;
    }

    this.navCtrl.navigateBack('/booking-home', { replaceUrl: true });
  }

  private loadUser(): void {
    const rawUser = localStorage.getItem('user');
    this.user = this.authService.currentUser;

    if (!this.user && rawUser) {
      try {
        this.user = JSON.parse(rawUser);
      } catch {
        this.user = null;
      }
    }

    this.menuItems =
      this.menuService.getVisibleMenuItemsForCurrentUser();
  }
}
