/**
 * Altegio API Type Definitions
 */

export interface AltegioConfig {
  apiBase?: string;
  /** API v3 address; the host of `apiBase` plus `/api/v3` when absent. */
  apiV3Base?: string;
  /** Temporary authenticated ERP web origin used by legacy analytics reports. */
  legacyWebBase?: string;
  partnerToken: string;
  userToken?: string;
  timeout?: number;
  retryConfig?: {
    maxAttempts?: number;
    initialDelay?: number;
    maxDelay?: number;
  };
  rateLimit?: {
    requests?: number;
    windowMs?: number;
  };
}

export interface AltegioCredentials {
  user_token: string;
  user_id: number;
  updated_at: string;
}

export interface AltegioLoginRequest {
  login: string;
  password: string;
}

export interface AltegioLoginResponse {
  success: boolean;
  data: {
    user_token: string;
    id: number;
  } | null;
  meta?: {
    message?: string;
  };
}

/**
 * The signed-in person, as `GET /user/data` returns them. `lang` is the
 * interface language chosen in Altegio (ISO 639-1); older API builds omit it.
 */
export interface AltegioCurrentUser {
  id: number;
  name?: string;
  login?: string;
  email?: string;
  phone?: string;
  avatar?: string;
  is_approved?: boolean;
  is_email_confirmed?: boolean;
  lang?: string;
  /** The user's own API hash. Never returned by a tool. */
  user_token?: string;
}

export interface AltegioCompany {
  id: number;
  title: string;
  public_title: string;
  short_descr: string;
  logo?: string;
  country_id: number;
  country: string;
  city_id: number;
  city: string;
  active: number;
  phone: string;
  phones: string[];
  email: string;
  timezone: number;
  timezone_name: string;
  schedule: string;
  address: string;
  coordinate_lat?: number;
  coordinate_lon?: number;
  currency_short_title: string;
  site?: string;
  business_type_id: number;
  [key: string]: unknown; // Additional properties
}

export interface AltegioBooking {
  id: number;
  company_id: number;
  staff_id: number;
  staff?: {
    id: number;
    name: string;
    specialization?: string;
    rating?: number;
  };
  services: Array<{
    id: number;
    title: string;
    cost: number;
    /** Amount due after discounts and client-account application. */
    cost_to_pay?: number;
    amount?: number;
    discount?: number;
    manual_cost?: number;
    /**
     * Price before reductions: for the whole line (quantity included) in the
     * appointment list, per unit in the single-appointment read.
     */
    first_cost?: number;
    cost_per_unit?: number;
    currency?: string;
  }>;
  client?: {
    id: number;
    name: string;
    phone?: string;
    email?: string;
    visits_count?: number;
  };
  date: string;
  datetime: string;
  duration?: number;
  /** Canonical status is derived from these V1 attendance codes. */
  attendance?: number;
  visit_attendance?: number;
  confirmed?: number;
  seance_length?: number;
  length?: number;
  visit_id?: number;
  created_user_id?: number;
  deleted?: boolean;
  online?: boolean;
  paid_full?: number;
  create_date?: string;
  last_change_date?: string;
  /** Some deployments return a pre-normalized status string. */
  status?: string;
  paid_status?: string;
  payment_status?: string;
  prepaid?: boolean;
  prepaid_amount?: number;
  finance_transactions?: unknown[];
  comment?: string;
  /** Calendar color as six hex digits without `#`; empty when none is set. */
  custom_color?: string;
  /** The appointment tags put on this appointment. */
  record_labels?: Array<{ id: number; title?: string; color?: string }>;
  [key: string]: unknown;
}

export interface AltegioApiResponse<T> {
  success: boolean;
  data: T;
  meta?: {
    page?: number;
    total_count?: number;
    message?: string;
    [key: string]: unknown;
  };
}

export interface AltegioListParams {
  start_date?: string;
  end_date?: string;
  page?: number;
  count?: number;
  [key: string]: unknown;
}

export interface AltegioCompaniesParams {
  my?: number;
  page?: number;
  count?: number;
  [key: string]: unknown;
}

export interface AltegioError extends Error {
  code?: number;
  statusCode?: number;
  response?: unknown;
}

// Public booking API types (no user auth required)

export interface AltegioPosition {
  id: number;
  title: string;
  description?: string | null;
  api_id?: string | null;
  [key: string]: unknown;
}

export interface AltegioStaff {
  id: number;
  api_id?: string | null;
  name: string;
  specialization?: string;
  rating?: number;
  avatar?: string;
  position?: {
    id: number;
    title: string;
  };
  schedule_till?: string;
  [key: string]: unknown;
}

export interface AltegioService {
  id: number;
  title: string;
  /** Some legacy list variants expose one price as `cost`. */
  cost?: number;
  discount?: number;
  category_id?: number;
  duration?: number;
  technical_break_duration?: number | null;
  api_id?: string | null;
  price_min?: number;
  price_max?: number;
  comment?: string;
  weight?: number;
  active?: number | boolean;
  prepaid?: string;
  staff?: Array<{
    id: number;
    seance_length: number;
    technological_card_id?: number | null;
  }>;
  [key: string]: unknown;
}

export interface AltegioServiceCategory {
  id: number;
  title: string;
  api_id?: string | null;
  sex?: number;
  services?: AltegioService[];
  [key: string]: unknown;
}

export interface AltegioBookingParams {
  staff_id?: number;
  service_id?: number;
  date?: string;
  [key: string]: unknown;
}

export interface AltegioScheduleEntry {
  /** Canonical field returned by the batch schedule endpoint. */
  team_member_id?: number;
  /** Legacy single-member schedule variants may use this field. */
  staff_id?: number;
  date: string;
  time?: string;
  seance_length?: number;
  datetime?: string;
  slots?: Array<{ from: string; to: string }>;
  busy_intervals?: Array<{
    entity_type: 'record' | 'activity' | string;
    entity_id: number;
    from: string;
    to: string;
  }>;
  off_day_type?: number | null;
  /** Legacy reads may encode this boolean as 0/1. */
  is_working?: boolean | 0 | 1;
  [key: string]: unknown;
}

// ========== Write Operation Request Types ==========

// Schedule — matches PUT /company/{location_id}/staff/schedule spec
export interface ScheduleSlot {
  from: string; // HH:mm
  to: string; // HH:mm
}

export interface ScheduleToSet {
  team_member_id: number;
  dates: string[]; // YYYY-MM-DD
  slots: ScheduleSlot[];
}

export interface ScheduleToDelete {
  team_member_id: number;
  dates: string[]; // YYYY-MM-DD
}

export interface SetScheduleRequest {
  schedules_to_set?: ScheduleToSet[];
  schedules_to_delete?: ScheduleToDelete[];
}

/** @deprecated Use SetScheduleRequest instead */
export interface CreateScheduleRequest {
  staff_id: number;
  date: string;
  time_from: string;
  time_to: string;
  seance_length?: number;
}

/** @deprecated Use SetScheduleRequest instead */
export interface UpdateScheduleRequest {
  staff_id: number;
  date: string;
  time_from?: string;
  time_to?: string;
  seance_length?: number;
}

// Staff
export interface CreateStaffRequest {
  name: string;
  specialization: string;
  position_id: number | null;
  /**
   * Links an existing Altegio user found by this email or `user_phone`, or
   * names the person to invite when `is_user_invite` is true. `null` for both
   * creates a team member without a user account; an unknown user without an
   * invitation is refused by the API. Always sent, `null` when unused.
   */
  user_email: string | null;
  user_phone: string | null;
  is_user_invite: boolean;
  /**
   * Adds the team member to the work schedule. With the new team-member model
   * only such members can get a schedule and appointments; per-seat licensing
   * allows it for paid staff only. Always sent: the owner's answer, never a
   * default (see `tools/staff-seat-choice.ts`).
   */
  has_timetable_access: boolean;
  /**
   * Whether the team member takes a paid staff seat. Per-seat licensing bills
   * the seat and refuses an active team member without this value; other
   * licensing ignores it. Always sent: the owner's answer, never a default.
   */
  is_paid_staff: boolean;
  // No `phone_number`: quick-create never reads it, so the team member's own
  // contact phone cannot be set here (user_phone is a user-account link).
}

export interface UpdateStaffRequest {
  name?: string;
  specialization?: string;
  weight?: number;
  information?: string;
  api_id?: string;
  hidden?: number;
  fired?: number;
  user_id?: number;
}

// Services
export interface CreateServiceRequest {
  title: string;
  category_id: number;
  price_min?: number;
  price_max?: number;
  discount?: number;
  comment?: string;
  duration?: number;
  prepaid?: string;
  /** Defaults to 1 in the client so a newly created service is usable. */
  active?: number;
}

export interface UpdateServiceRequest {
  title?: string;
  category_id?: number;
  price_min?: number;
  price_max?: number;
  discount?: number;
  comment?: string;
  duration?: number;
  technical_break_duration?: number | null;
  weight?: number;
  api_id?: string;
  prepaid?: string;
  active?: number;
}

// Service ↔ team member links (which team members provide a service)
export interface AssignServiceStaffRequest {
  /** Team member ID that will provide the service. */
  master_id: number;
  /** Duration of provision in seconds (min 300, max 86100). */
  seance_length: number;
  /** Bill-of-materials (tech card) ID, or null. */
  technological_card_id?: number | null;
}

export interface UpdateServiceStaffRequest {
  seance_length: number;
  technological_card_id?: number | null;
}

/** A team-member ↔ service link as returned by the assign/update endpoints. */
export interface MasterServiceLink {
  id?: number;
  staff_id?: number;
  service_id?: number;
  seance_length?: number;
  technological_card_id?: number | null;
  [key: string]: unknown;
}

// Bookings
export interface CreateBookingRequest {
  staff_id: number;
  services: Array<{ id: number; amount?: number }>;
  datetime: string;
  seance_length?: number;
  client: {
    /** Existing client card; when supplied, the API takes contact details from it. */
    id?: number;
    name: string;
    phone: string;
    email?: string;
  };
  comment?: string;
  send_sms?: number;
  attendance?: number;
  /**
   * Keep the appointment even when the slot is busy or the team member is not
   * scheduled, instead of failing with HTTP 409. Useful for back-dated visits
   * and test/demo data.
   */
  save_if_busy?: boolean;
  /** Appointment tag ids. */
  record_labels?: number[];
  /** Calendar color as six hex digits without `#`. */
  custom_color?: string;
}

/**
 * The V1 update is a full replacement: `staff_id`, `services`, `client`,
 * `datetime` and `seance_length` are required on every call. Tags and the
 * color are kept when omitted.
 */
export interface UpdateBookingRequest {
  staff_id: number;
  services: Array<{
    id: number;
    amount?: number;
    first_cost?: number;
    discount?: number;
    cost?: number;
  }>;
  datetime: string;
  seance_length: number;
  /** An existing client by `id`, or the client details to store. */
  client: {
    id?: number;
    name?: string;
    phone?: string;
    email?: string;
  };
  comment?: string;
  attendance?: number;
  /** A group-event booking must repeat its event id on update. */
  activity_id?: number;
  save_if_busy?: boolean;
  /** Appointment tag ids; replaces the current set. */
  record_labels?: number[];
  /** Six hex digits without `#`; an empty string removes the color. */
  custom_color?: string;
}

// Clients
export interface AltegioClientEntity {
  id: number;
  name: string;
  phone?: string;
  email?: string;
  surname?: string;
  [key: string]: unknown;
}

export interface CreateClientRequest {
  name: string;
  phone?: string;
  email?: string;
  surname?: string;
  comment?: string;
}

// Service Categories
export interface CreateCategoryRequest {
  title: string;
  api_id?: string;
  weight?: number;
}

// Locations
export interface UpdateLocationRequest {
  title?: string;
  country_id?: number;
  country?: string;
  city_id?: number;
  city?: string;
  address?: string;
  zip?: string;
  phones?: string[];
  site?: string;
  coordinate_lat?: number;
  coordinate_lon?: number;
  description?: string;
  business_type_id?: number;
  short_descr?: string;
}

// Positions
export interface CreatePositionRequest {
  title: string;
  description?: string;
}

/** An appointment tag of a location. */
export interface AltegioAppointmentTag {
  id: number;
  title: string;
  /** `#rrggbb`. */
  color: string;
}

export interface CreateAppointmentTagRequest {
  title: string;
  /** `#rrggbb`. */
  color: string;
}

// ========== Location Settings & Resources ==========

// Appointment calendar settings — GET/PATCH /company/{id}/settings/timetable
export interface AppointmentSettings {
  /** Default appointment type: 0 - Mixed, 1 - Individual, 2 - Group event */
  record_type: number;
  /** Maximum number of seats in one group event (1-255) */
  activity_record_clients_count_max: number;
  is_show_newsletter_agreement?: boolean;
  is_show_personal_data_processing_agreement?: boolean;
  [key: string]: unknown;
}

export interface UpdateAppointmentSettingsRequest {
  record_type: number;
  activity_record_clients_count_max: number;
  is_show_newsletter_agreement?: boolean;
  is_show_personal_data_processing_agreement?: boolean;
}

// Online booking settings — GET/PATCH /company/{id}/settings/online
export interface OnlineBookingSettings {
  /** Confirm customer number via SMS */
  confirm_number: boolean;
  /** "Any team member" mode */
  any_master: boolean;
  /** Delay to the next session, minutes 0-1380 in steps of 30 */
  seance_delay_step: number;
  /** Maximum number of seats in one group event (1-255) */
  activity_online_record_clients_count_max: number;
  [key: string]: unknown;
}

export interface UpdateOnlineBookingSettingsRequest {
  confirm_number: boolean;
  any_master: boolean;
  seance_delay_step: number;
  activity_online_record_clients_count_max: number;
}

// Booking (appointment) forms — GET/POST /company/{id}/booking_forms
export interface BookingForm {
  id: number;
  title: string;
  description?: string;
  is_default?: boolean;
  [key: string]: unknown;
}

export interface CreateBookingFormRequest {
  title: string;
  description?: string;
  is_default?: boolean;
  /** Step mode flag ("without menu") */
  without_menu?: boolean;
}

// Resources — GET /resources/{id} (read-only; creation not exposed by the API)
export interface AltegioResourceInstance {
  id: number;
  title: string;
  resource_id: number;
  [key: string]: unknown;
}

export interface AltegioResource {
  id: number;
  title: string;
  instances?: AltegioResourceInstance[];
  [key: string]: unknown;
}
