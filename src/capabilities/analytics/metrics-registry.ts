/**
 * Metric registry — one definition per metric the analytics pack reports.
 *
 * It is the single source for the plain-language explanations that appear in
 * the `altegio://analytics/glossary` resource and in tool descriptions, so a
 * metric is explained the same way everywhere. Definitions describe what the
 * backend actually computes (formula, comparison window, thresholds), because
 * "revenue" and "average check" mean slightly different things in every
 * business tool and an agent that guesses will mislead the owner.
 */

export interface MetricDefinition {
  /** Canonical field key as it appears in tool results. */
  readonly key: string;
  /** Short human name. */
  readonly name: string;
  /** What it measures, in the owner's words. */
  readonly definition: string;
  /** How it is computed, when the formula is not obvious. */
  readonly formula?: string;
  /** Which tool returns it. */
  readonly tool: string;
  /**
   * Dotted path of the number in the tool's structured result, when the key
   * is not that path: `[]` steps into array items, `*` matches any property.
   */
  readonly field?: string;
  /**
   * One sentence, at most 160 characters: what the number includes and leaves
   * out. Every result of the tool carries it in `counting_rules`.
   */
  readonly rule: string;
}

export const METRIC_DEFINITIONS: readonly MetricDefinition[] = [
  {
    key: 'booked_share',
    name: 'Selected team daily booked share',
    definition:
      'Booked time divided by scheduled working time for the selected team on a day, as a ratio of the sums over its members. Booked time covers every non-deleted appointment in any visit status, no_show, waiting and confirmed included, rounded up to 5-minute slots and not cut to the schedule, so the ratio can exceed 1; overlapping appointments count once only where their slots coincide. The ratio is rounded to 0.01 and can be up to 10 minutes old. The team is the current team members who are not deleted or dismissed, hidden ones included, limited to those whose schedule the caller may see. Days without a schedule are absent; working dates are returned separately, and a missing measured working day stays unknown. This aggregate is not idle hours or a per-person ranking. Individual occupancy (analytics_get_team_member_occupancy) is the same ratio for one team member multiplied by 100; analytics_get_overview and analytics_get_team_member_capacity compute occupancy by other rules.',
    field: 'points[].booked_share',
    rule: 'Booked time of every non-deleted appointment in any visit status over scheduled time of the selected team; not cut to the schedule, so it can exceed 1.',
    tool: 'analytics_get_team_workload',
  },
  {
    key: 'daily_completed_sales_value',
    name: 'Daily completed sales value',
    definition:
      'One local day’s service value of arrived appointments plus that day’s product sales, memberships and gift cards sold included; client-account top-ups are not included, unlike revenue_total of analytics_get_overview. Booked service value counts the service lines of every non-deleted appointment of the day, no_show, waiting and confirmed included. Money received is every positive transaction of the day on the location’s accounts, in any income item, without transfers between accounts. Discounts are list price minus the charged value over the service lines of every non-deleted appointment of the day and the day’s product sales, so they include loyalty points, membership, gift-card and client-account settlements. Distinct clients are client cards with a non-deleted appointment of the day in any visit status; walk-ins are not counted. Average workload is a percent: the time of arrived appointments that start inside the schedule over scheduled time for every non-deleted team member, hidden and dismissed ones included, regardless of the “count in occupancy” setting; the result labels its unit unspecified. Booked service value and money received are separate ledgers and populations; their difference does not establish receivables. Currency is not supplied by the daily summary source.',
    field: 'completed_sales_value',
    rule: 'Services of arrived appointments plus the day’s product sales, memberships and gift cards included; client-account top-ups are not included.',
    tool: 'analytics_get_daily_summary',
  },
  {
    key: 'team_capacity_hours',
    name: 'Team capacity hours',
    definition:
      'Scheduled, booked and idle hours per team member with source totals; occupancy is booked hours divided by scheduled hours. For a period that ended before today, scheduled hours sum the schedule intervals, and booked hours sum the full length of arrived, non-deleted appointments that start inside a schedule interval, time past the schedule end and overlapping appointments included, a group event once; idle hours are not clamped and can be negative, and occupancy can exceed 100 %. Its rows and totals cover only team members who are not deleted and have the “count in occupancy” setting, dismissed ones only when dismissed after the period start. For a period that reaches today or later, every day of it uses the union of schedule intervals and the union of non-cancelled appointments and other busy intervals inside them, capped at scheduled time, so idle hours are never negative and occupancy never exceeds 100 %; appointments_count is returned only then. upcoming_appointments_count counts non-deleted appointments in any visit status dated after the period end, with no upper bound. position_title is the team member’s free-text specialization, not the position.',
    field: 'totals.booked_hours',
    rule: 'Ended period: full length of arrived appointments starting in the schedule, may exceed it; period reaching today: non-cancelled bookings, capped at it.',
    tool: 'analytics_get_team_member_capacity',
  },
  {
    key: 'reactivation_total_spent',
    name: 'Reactivation candidate lifetime spend',
    definition:
      'Lifetime money sold to a client whose latest arrived visit is on or before the chosen local-date cutoff: spend stored on the client card, plus the service lines of arrived, non-deleted appointments and the product sales, memberships and gift cards sold included, each with client-account payments added back; client-account top-ups are not included. It is not period revenue and can include product sales after the cutoff; every candidate has a stable client id. visit_count counts arrived visits, while minimum_historical_visits counts arrived appointments, and one visit can hold several appointments.',
    field: 'items[].total_spent',
    rule: 'Lifetime spend: the card’s stored spend plus arrived services and product sales, memberships and gift cards included; not period revenue, no top-ups.',
    tool: 'analytics_get_client_reactivation_candidates',
  },
  {
    key: 'group_event_appointment_value',
    name: 'Group event appointment value',
    definition:
      'Service-line value of every non-deleted booking of the event in any visit status, no_show, waiting and confirmed included, paid or not, after discount, loyalty and client-account settlements; not collected revenue. Booked, attended and fully paid participant counts are separate; a seat is fully paid only when its booking is paid exactly in full. The period fill, attendance and payment metrics leave out events whose bookings are all deleted, capacity included.',
    field: 'items[].appointment_value',
    rule: 'Service value of every non-deleted booking of the event in any visit status, paid or not, after discounts and settlements; not collected revenue.',
    tool: 'analytics_get_group_event_performance',
  },
  {
    key: 'product_sales_total_cost',
    name: 'Product sales total cost',
    definition:
      'Current product unit cost multiplied by sold quantity; exposed as total_cost, never as a unit cost. markup_percent is markup over that cost, not a margin on revenue. Rows are every non-deleted product sale, so memberships and gift cards sold appear as product rows; consumables written off to services are not sales. Revenue includes client-account payments, which revenue_products of analytics_get_overview does not add back. Category costs are withheld and hierarchical rows must not be summed.',
    field: 'totals.total_cost',
    rule: 'Current product unit cost times sold quantity; memberships and gift cards sold count as products, consumables written off to services do not.',
    tool: 'analytics_get_product_sales',
  },
  {
    key: 'delivered_service_value',
    name: 'Delivered service value',
    definition:
      'Service-line totals of arrived, non-deleted appointments after the manual or service discount and before loyalty discounts, loyalty points, gift-card, membership and client-account settlements. It measures services delivered, not cash received or accounting revenue; product sales and client-account top-ups are excluded. charge_after_loyalty is the line value after all of them, the basis of revenue_services of analytics_get_overview, which also adds auto-paid appointments not marked arrived. A user restricted to their own appointments gets only those.',
    field: 'items[].delivered_service_value',
    rule: 'Service lines of arrived appointments after the manual or service discount, before loyalty and other settlements; products and top-ups excluded.',
    tool: 'analytics_get_service_mix_trend',
  },
  {
    key: 'penetration_percent',
    name: 'Service penetration',
    definition:
      'Share of identified active attended clients in the period who used the target services, current categories or assigned resources. A client is one client card with an arrived, non-deleted appointment in the period; appointments without a client are counted separately.',
    formula: 'target_adopters ÷ identified active attended clients × 100',
    rule: 'Share of identified clients with an arrived appointment in the period who used target services, categories or resources; appointments without a client apart.',
    tool: 'analytics_get_client_service_penetration',
  },
  {
    key: 'classified_client_cash_net',
    name: 'Classified client cash, net',
    definition:
      'Receipts posted to authorized accounts in the standard client-payment income categories, by payment date: services, products, client-account top-ups, miscellaneous income, memberships, gift cards and penalties. A membership or gift card sold as a product not linked to a membership or gift-card type is counted under products. Income amounts are stored as non-negative; cancelled transactions and custom income categories are excluded. There are no negative refund rows: a payment that is refunded through the payment provider or deleted becomes a cancelled transaction and leaves the month it was dated in, so past months can change.',
    field: 'totals.classified_client_cash_net',
    rule: 'Client payments in standard income categories by payment date, top-ups, memberships, gift cards and penalties included; refunded payments drop out.',
    tool: 'analytics_get_client_cash_receipts',
  },
  {
    key: 'posted_income_net',
    name: 'Posted income, net',
    definition:
      'All income posted to authorized finance accounts, active custom income categories included; transactions in deleted or unlinked custom categories, cancelled transactions and transfers between accounts are not counted. It reconciles to the finance report month by month.',
    field: 'totals.posted_income_net',
    rule: 'All income posted to authorized accounts, active custom categories included; cancelled transactions and transfers between accounts are not counted.',
    tool: 'analytics_get_client_cash_receipts',
  },
  {
    key: 'payer_net_cash',
    name: 'Payer net cash',
    definition:
      'Receipts from identified clients in service payments, product sales, miscellaneous income and client-account top-ups, by payment date; memberships, gift cards and penalties are not included, and income amounts are stored as non-negative. There are no negative refund rows: a refunded or deleted payment becomes a cancelled transaction and drops out of the client’s total for the month it was dated in. Only clients with a positive period total are ranked into payer cohorts.',
    field: 'cohorts[].net_cash',
    rule: 'Identified clients’ payments for services, products, miscellaneous income and top-ups by payment date; no memberships, gift cards or penalties.',
    tool: 'analytics_get_client_payer_cohorts',
  },
  {
    key: 'cash_flow_net_movement',
    name: 'Cash flow net movement',
    definition:
      'Signed inflow plus outflow over the period, by the transaction’s local day, not a closing account balance. Transfers between accounts, cancelled transactions and transactions in deleted or unlinked custom payment items are not counted; deleted accounts are included in the cash and non-cash columns. The team-member filter matches the team member on the transaction only. Account and account-type columns overlap; do not sum both dimensions.',
    field: 'totals.net_movement',
    rule: 'Signed inflow plus outflow by transaction day, not an account balance; transfers between accounts and cancelled transactions are not counted.',
    tool: 'analytics_get_cash_flow_breakdown',
  },
  {
    key: 'retention_percent',
    name: 'Client retention',
    definition:
      'Per team member and for the location: clients_eligible_for_return_count is the clients who came in the lost_threshold_days days before the period start, the threshold the report states, clients_returned_count is how many of them came again in the period, and retention_percent is returned over eligible. It is not a came-back-within-N-days rate. service_id restricts the report to one service. Team-member rows are matched to a current team-member id by name and position only, and the totals row counts unique clients, so the rows need not add up to it.',
    formula: 'clients_returned_count / clients_eligible_for_return_count × 100',
    field: 'totals.retention_percent',
    rule: 'Of the clients who came in the lost_threshold_days days before the period, the share who came again in the period; not a came-back-within-N-days rate.',
    tool: 'analytics_get_client_retention',
  },
  {
    key: 'team_member_revenue',
    name: 'Team-member revenue',
    definition:
      'One current team member’s services of arrived appointments plus the products they sold, with client-account payments added. A deleted team member, and one dismissed before the period start, is missing from the rows, while their past appointments keep their team_member_id. services_revenue matches the arrived appointments’ services[].cost of appointments_list for that team_member_id. totals.revenue is the report’s total without client-account payments, so the rows need not add up to it. services_rendered_count counts a group event once, products_count counts sale lines, not units, and worked_hours is the arrived appointment time that starts inside the schedule, not hours worked.',
    field: 'items[].revenue',
    rule: 'Arrived services and products of one current team member, client-account payments added; deleted ones and ones dismissed before the period are missing.',
    tool: 'analytics_get_team_member_sales',
  },
  {
    key: 'team_member_sales_total_revenue',
    name: 'Team-member sales total revenue',
    definition:
      'The total revenue of the sales-by-team-member report. Unlike items[].revenue it does not add client-account payments, and the rows also leave out deleted team members and those dismissed before the period start, so the rows need not add up to it.',
    field: 'totals.revenue',
    rule: 'The report’s total without client-account payments, which items[].revenue adds, so the items need not add up to it.',
    tool: 'analytics_get_team_member_sales',
  },

  {
    key: 'revenue_total',
    name: 'Total revenue',
    definition:
      'Sales of the period: the service lines of arrived, non-deleted appointments by appointment date, products sold by sale date (memberships and gift cards sold are products), and client account top-ups by payment date. Service lines count after discount and after loyalty, gift-card, membership and client-account settlements. Without position_id, appointments of deleted, dismissed and hidden team members count. It is not the finance ledger: posted income transactions count payments by payment date, so prepayments for later visits, debts paid later and income items other than visits and products make them differ. Another total uses another rule: the completed sales value of analytics_get_daily_summary has no top-ups. Reconcile money with analytics_get_cash_flow_breakdown or analytics_get_profit_and_loss_statement.',
    formula:
      'services revenue of arrived appointments + products revenue + client account top-ups (revenue_services also holds auto-paid appointments not marked arrived, which this total leaves out)',
    field: 'revenue.total',
    rule: 'Arrived services after discounts and loyalty, gift-card, membership and account settlements, plus all product sales (memberships, gift cards) and top-ups.',
    tool: 'analytics_get_overview',
  },
  {
    key: 'revenue_services',
    name: 'Services revenue',
    definition:
      'Service lines of the non-deleted appointments that arrived in the period, by appointment date, whether or when they were paid, after discount and after loyalty, gift-card, membership and client-account settlements. It also holds appointments in waiting, confirmed or no_show status with a successful auto-payment, which revenue_total leaves out. Walk-ins and group events count. The services series of analytics_get_daily_series counts arrived appointments only and ignores position_id.',
    field: 'revenue.services',
    rule: 'Service lines of arrived appointments by appointment date, paid or not, after discounts and settlements, plus auto-paid appointments not marked arrived.',
    tool: 'analytics_get_overview',
  },
  {
    key: 'revenue_products',
    name: 'Products revenue',
    definition:
      'Non-deleted product sales in the period, by sale date. Memberships and gift cards sold are product sales and count here; consumables written off to services do not. Unlike the revenue of analytics_get_product_sales, client-account payments are not added back. The period is cut by a window shifted from location time by about the difference between UTC+5 and the location’s UTC offset (about 4 hours later at UTC+1, 10 hours later at UTC−5), so a sale within that many hours of local midnight can fall on the neighbouring day here; analytics_get_daily_series groups product sales by the local sale day, so the two can differ at the edges of a period.',
    field: 'revenue.products',
    rule: 'Product sales by sale date, memberships and gift cards included, consumables written off excluded; client-account payments are not added back.',
    tool: 'analytics_get_overview',
  },
  {
    key: 'average_check',
    name: 'Average check',
    definition:
      'Money per check — the canonical name for this metric across the product. The denominator counts unique visits of arrived and auto-paid appointments, those appointments without a visit, and every product line of a sale document, so it is not money per client. The sale-document count follows team_member_id only, not position_id or created_by_user_id.',
    formula:
      '(services revenue + products revenue + client account top-ups) / (unique visits + appointments without a visit + product lines of sale documents)',
    rule: 'Services, products and top-ups divided by visits, appointments without a visit and product lines of sale documents; money per check, not per client.',
    tool: 'analytics_get_overview',
  },
  {
    key: 'average_services_check',
    name: 'Average services check',
    definition:
      'Services revenue, auto-paid appointments included, divided by unique visits plus appointments without a visit, arrived and auto-paid, so product sales do not inflate it.',
    rule: 'Services revenue, auto-paid appointments included, divided by unique visits plus appointments without a visit; product sales are left out.',
    tool: 'analytics_get_overview',
  },
  {
    key: 'occupancy_percent',
    name: 'Occupancy',
    definition:
      'Share of the team’s scheduled working time taken by arrived appointments, to one decimal. Only arrived, non-deleted appointments that start inside one of the team member’s schedule intervals count, a group event once per team member and event; waiting, confirmed and no_show time does not. The team is the team members who are not deleted and have the “count in occupancy” setting, hidden and dismissed ones included; with position_id, every non-deleted team member of the position. Other tools use other rules: the occupancy series of analytics_get_daily_series and the average workload of analytics_get_daily_summary ignore the “count in occupancy” setting; analytics_get_team_member_occupancy and analytics_get_team_workload count booked time in any visit status; analytics_get_team_member_capacity and analytics_get_capacity_heatmap have their own booked-hours rules.',
    formula:
      'arrived appointment time starting inside the schedule / scheduled working time × 100',
    rule: 'Arrived appointment time starting inside the schedule over scheduled time of team members counted in occupancy, or of the whole position with position_id.',
    tool: 'analytics_get_overview',
  },
  {
    key: 'occupancy_no_show_percent',
    name: 'No-show share of working time',
    definition:
      'Share of scheduled working time taken by non-deleted no_show appointments that start inside the schedule, per day, for every non-deleted team member, hidden and dismissed ones included, regardless of the “count in occupancy” setting.',
    field: 'series[].points',
    rule: 'No-show series: no_show appointment time starting inside the schedule over scheduled time of every non-deleted team member, any occupancy setting.',
    tool: 'analytics_get_daily_series',
  },
  {
    key: 'appointments_total',
    name: 'Appointments',
    definition:
      'Number of appointments starting in the period, in any visit status, deleted (cancelled) ones included; cancelled_count of analytics_get_overview is deleted appointments plus no-shows. The total_count of analytics_get_appointments_breakdown leaves deleted appointments out, so it is lower.',
    field: 'appointments.total_count',
    rule: 'Appointments starting in the period in any visit status, deleted (cancelled) ones included.',
    tool: 'analytics_get_overview',
  },
  {
    key: 'appointments_online',
    name: 'Online bookings',
    definition:
      'Appointments the client created themselves through online booking or the client app, rather than a receptionist. Deleted appointments are included.',
    field: 'series[].points',
    rule: 'Online series: appointments clients created themselves through online booking or the client app, deleted ones included.',
    tool: 'analytics_get_daily_series',
  },
  {
    key: 'clients_total_in_base',
    name: 'Clients in the base',
    definition:
      'Every non-deleted client card in this location as of now, not only the clients who came in the period. Team-member, position and receptionist filters do not apply to it.',
    field: 'clients.total_in_base',
    rule: 'Every non-deleted client card of the location as of now, not only clients who came in the period; team-member and position filters do not apply.',
    tool: 'analytics_get_overview',
  },
  {
    key: 'clients_active',
    name: 'Active clients',
    definition:
      'Clients who came in the period: distinct client cards with an arrived, non-deleted appointment in it, new plus returning. Walk-ins and deleted client cards are not counted. A team-member, position or receptionist filter limits the appointments that count.',
    formula: 'new clients + returning clients',
    field: 'clients.active_count',
    rule: 'Distinct client cards with an arrived appointment in the period, new plus returning; walk-ins and deleted client cards are not counted.',
    tool: 'analytics_get_overview',
  },
  {
    key: 'clients_new',
    name: 'New clients',
    definition:
      'Active clients with no arrived appointment at any date before the period start. Counted by client card, not by phone number, so one person with two client cards can count twice. A team-member, position or receptionist filter applies to that earlier history too, so new means new to that team member. new_percent is a share of active clients. Other rules: the clients series of analytics_get_daily_series checks the whole location’s history whatever the filter; its appointments_from_new_clients counts clients with exactly one non-deleted, non-no_show appointment linked to a visit in the location’s history; analytics_get_client_retention counts new clients per team member.',
    field: 'clients.new_count',
    rule: 'Active clients with no arrived appointment before the period start, by client card, not phone; with a team-member filter, new to that team member.',
    tool: 'analytics_get_overview',
  },
  {
    key: 'clients_returning',
    name: 'Returning clients',
    definition:
      'Active clients with an arrived appointment before the period start, with no look-back limit; counted by client card, not deduplicated by phone number. returning_percent is a share of active clients. The returning series of analytics_get_daily_series is the day’s clients minus the day’s new clients.',
    field: 'clients.returning_count',
    rule: 'Active clients with an arrived appointment at any date before the period start, counted by client card, not by phone number.',
    tool: 'analytics_get_overview',
  },
  {
    key: 'clients_lost',
    name: 'Lost clients',
    definition:
      'Clients whose latest arrived appointment ever falls between the period start and the period end, both moved back by the location’s lost-client threshold (60 days unless the location changed it): the clients who crossed the threshold during the period, not every client absent longer than it. In a period that has not ended, clients whose threshold runs out later in it are already counted. Walk-ins and deleted client cards are not counted, and a team-member, position or receptionist filter applies. Reported as a share of the whole client base, not of active clients.',
    field: 'clients.lost_count',
    rule: 'Clients whose latest arrived appointment falls in the period moved back by the lost-client threshold, 60 days by default; not every long-absent client.',
    tool: 'analytics_get_overview',
  },
  {
    key: 'change_percent',
    name: 'Change vs previous period',
    definition:
      'Relative change against the previous period — the same number of days immediately before the requested one. A 7-day period compares with the 7 days before it. It is truncated to a whole number. `null` means the previous value was zero while the current one is not, so a percentage would be meaningless; both zero gives 0.',
    field: '*.change_percent',
    rule: 'Change against the same number of days immediately before the period, truncated to a whole number; null when only the previous value is zero.',
    tool: 'analytics_get_overview',
  },
  {
    key: 'clients_booked',
    name: 'Clients booked by receptionists',
    definition:
      'Distinct clients whose appointments were created in the period by receptionists: without created_by_user_id, the location users who hold the receptionist role now, so owners, managers and online booking are not counted; with created_by_user_id, that user whatever their role. Clients are distinct per creation day and summed over days, so a client booked on three days counts three times. Only non-deleted appointments with a client in waiting, confirmed or arrived status count; no-shows and appointments dated before the day they were created are left out. For a created_by_user_id without paid permissions every figure is zero.',
    rule: 'Clients of appointments receptionists created in the period, distinct per creation day and summed over days; no-shows and online bookings not counted.',
    tool: 'analytics_get_receptionist_performance',
  },
  {
    key: 'appointments_closed',
    name: 'Appointments closed',
    definition:
      'Arrived, non-deleted appointments in the period, by appointment date, that a receptionist created. Payment is not checked, nor who marked the visit.',
    rule: 'Arrived appointments in the period, by appointment date, that a receptionist created; payment is not checked.',
    tool: 'analytics_get_receptionist_performance',
  },
  {
    key: 'rebooked_after_visit',
    name: 'Rebooking rate after a visit',
    definition:
      'Of every client with an arrived appointment in the period, whoever booked or served them, the share for whom a receptionist created, on the visit day, an appointment on a later day.',
    formula: 'clients rebooked / clients who arrived × 100',
    field: 'rebooked_after_visit.rate_percent',
    rule: 'Share of clients who arrived in the period, whoever served them, for whom a receptionist booked a later appointment on the visit day.',
    tool: 'analytics_get_receptionist_performance',
  },
  {
    key: 'rebooked_after_no_show',
    name: 'Rebooking rate after a no-show',
    definition:
      'Of every client with a no_show appointment in the period, the share for whom a receptionist created, on that day, an appointment on a later day.',
    field: 'rebooked_after_no_show.rate_percent',
    rule: 'Share of clients with a no-show in the period for whom a receptionist booked a later appointment on that day.',
    tool: 'analytics_get_receptionist_performance',
  },
  {
    key: 'takings_by_account',
    name: 'Takings per account',
    definition:
      'Money received per account (till, card terminal, transfer) by payment date over the report days — the cash-versus-card split. It holds service payments for any appointment, miscellaneous income, client-account top-ups, and product, membership and gift-card payments only for products sold in the same days; penalties and custom income items are not included, so it is not the inflow of analytics_get_cash_flow_breakdown. Deleted accounts are listed.',
    rule: 'Money received per account by payment date; product, membership and gift-card payments only for sales in the report days; no penalties or custom income.',
    tool: 'analytics_get_day_end_report',
  },
  {
    key: 'write_offs',
    name: 'Write-offs',
    definition:
      'Value settled without money arriving, by appointment or sale date: the discount from list price (on appointments in every visit status), loyalty points, loyalty-program discounts and gift-card payments. Membership settlements and client-account payments are not listed.',
    rule: 'Value settled without money arriving: list-price discounts, loyalty points and discounts, gift cards; membership and client-account payments not listed.',
    tool: 'analytics_get_day_end_report',
  },
  {
    key: 'forecast',
    name: 'Revenue and visits forecast',
    definition:
      'A model prediction of revenue and visit count for the period, next to the actuals, so the owner sees whether the location is running ahead of or behind expectation. It is a forecast comparison, not client segmentation. The headline actuals (revenue.actual, visits.actual) run from the forecast’s prediction date to today or the period end, whichever is earlier, not from the period start; the by_period actuals are monthly sums over the whole requested period.',
    field: 'revenue.actual',
    rule: 'Actuals run from the prediction date to today or the period end, not from the period start; by_period actuals are monthly sums over the whole period.',
    tool: 'analytics_get_forecast',
  },
  {
    key: 'attendance_rate_percent',
    name: 'Attendance rate',
    definition:
      'Share of appointments the client actually attended: the arrived slice of the visit_status breakdown, whose base is every non-deleted appointment of the period in any visit status, waiting and confirmed included, rounded to 0.1. It equals 100 minus the no-show share only when the split has no waiting, confirmed or other slice. The breakdown counts non-deleted appointments only, so it has no cancelled slice.',
    field: 'breakdown[].share_percent',
    rule: 'Each slice’s share of its split; in the visit-status split, which counts non-deleted appointments only, the arrived slice is the attendance rate.',
    tool: 'analytics_get_appointments_breakdown',
  },
  {
    key: 'tracked_operating_result',
    name: 'Tracked operating result',
    definition:
      'Posted finance income less posted finance expenses for the period, on a cash basis: income already holds client-account top-ups and advance sales of memberships and gift cards, which are not counted again when used, and transfers between accounts are not counted. It is deliberately not called net profit because external and unposted costs may be missing.',
    formula: 'posted income total - posted expense total',
    field: 'operating_ledger.tracked_operating_result',
    rule: 'Posted income minus posted expenses, cash basis: top-ups and advance membership and gift-card sales count as income, not again when used; not net profit.',
    tool: 'analytics_get_profit_and_loss_statement',
  },
  {
    key: 'contribution_result',
    name: 'Service contribution result',
    definition:
      'Service revenue after source-attributed consumables and team-member compensation. It describes service economics, not whole-location profit. The cash-or-card revenue term is not money received: it is the service-line value of arrived appointments by appointment date after discount and after loyalty, gift-card, membership and client-account settlements, paid or not. Client-account payments are added back; loyalty points, gift-card and membership settlements are not. Consumables cost counts write-offs on appointments in every visit status at the unit cost stored on the write-off, and compensation counts confirmed payroll calculations only. analytics_get_service_profitability gives the same figures per service.',
    formula:
      'cash-or-card service revenue + client-account payments - consumables cost - team-member compensation',
    field: 'service_contribution.contribution_result',
    rule: 'Arrived service value plus client-account payments, less consumables and confirmed team-member pay; service economics, not whole-location profit.',
    tool: 'analytics_get_profit_and_loss_statement',
  },
  {
    key: 'scheduled_hours',
    name: 'Scheduled hours',
    definition:
      'Work-schedule time available for booking, as the union of schedule intervals, for team members who are not deleted or dismissed. Time outside a schedule is never treated as idle capacity. analytics_get_team_member_capacity for a period that ended sums schedule intervals instead, for team members with the “count in occupancy” setting.',
    field: 'buckets[].scheduled_hours',
    rule: 'Union of schedule intervals of team members who are not deleted or dismissed; time outside a schedule is never idle capacity.',
    tool: 'analytics_get_capacity_heatmap',
  },
  {
    key: 'booked_hours',
    name: 'Booked hours',
    definition:
      'The union of non-cancelled appointment intervals inside scheduled time, capped at scheduled time, so overlapping appointments count once: every non-deleted appointment in any visit status, no_show included, and every non-deleted group event, even one with no participants. Time outside the schedule is dropped, and so is the matching share of an arrived appointment’s price in the heatmap revenue. Other rules: analytics_get_team_member_capacity for a period that ended sums the full length of arrived appointments that start inside the schedule; analytics_get_team_member_occupancy and analytics_get_team_workload count 5-minute slots of every appointment without cutting them to the schedule.',
    field: 'buckets[].booked_hours',
    rule: 'Union of non-cancelled appointments in any visit status, no-shows included, and group events, inside scheduled time and capped at it.',
    tool: 'analytics_get_capacity_heatmap',
  },
  {
    key: 'leakage_observed_count',
    name: 'Revenue leakage appointment count',
    definition:
      'Appointments of the period in each category, after the team-member, service and visit-status filters. no_show_appointments and cancelled_appointments (deleted) count by visit status; completed_but_not_marked_paid counts arrived appointments whose paid-in-full flag is off, partly paid ones included; discounts counts appointments in any status with a service line charged below its pre-reduction price. The appointment list is read with deleted appointments, at most 10 pages of 300, so the counts are complete only when coverage.complete is true.',
    field: 'categories[].observed_count',
    rule: 'Appointments per category, of at most 3,000 read; completed_but_not_marked_paid is arrived ones not marked paid in full. Complete only if coverage.complete.',
    tool: 'analytics_get_revenue_leakage',
  },
  {
    key: 'leakage_estimated_opportunity_amount',
    name: 'Revenue leakage estimated amount',
    definition:
      'An estimate, not recognized revenue. For the appointment categories it is the sum of the final booked service-line prices of the category’s appointments, only the lines that match a service or category filter; for completed_but_not_marked_paid that is the full value of those appointments, not the unpaid part, because the appointment list has no outstanding balance. For scheduled_but_unbooked_capacity it is the scheduled hours left unbooked times the revenue per completed booked hour. The discounts category reports observed_amount instead, and the categories overlap, so they are never added together.',
    field: 'categories[].estimated_opportunity_amount',
    rule: 'Estimate, not revenue: booked prices of the category’s appointments, the full value for unpaid ones, not the debt; capacity: idle hours × revenue per hour.',
    tool: 'analytics_get_revenue_leakage',
  },
  {
    key: 'days_of_cover',
    name: 'Inventory days of cover',
    definition:
      'How many days the stock would last at the observed period velocity. The stock is the stock at the end of the period. For products whose consumable unit differs from the sale unit, current_stock is today’s stock, and days of cover, velocity, risk class and reorder quantity are withheld. Velocity is units sold plus consumables written off to services, divided by the period’s days counted inclusively. Only products with a movement in the period are listed. It is blank when velocity is zero or withheld.',
    formula: 'stock / ((units sold + units written off) / period days)',
    field: 'items[].days_of_cover',
    rule: 'Stock at period end divided by daily velocity, units sold plus consumables written off; blank when velocity is zero or withheld.',
    tool: 'analytics_get_inventory_reorder_risks',
  },
  {
    key: 'recommended_reorder_quantity',
    name: 'Recommended reorder quantity',
    definition:
      'Units needed to cover the stated supplier lead time plus safety-stock days at the observed velocity, units sold plus consumables written off.',
    formula:
      'max(0, average daily sales × (lead-time days + safety-stock days) - current stock)',
    field: 'items[].recommended_reorder_quantity',
    rule: 'Units to cover supplier lead time plus safety-stock days at the velocity of units sold plus written off, less current stock, never below zero.',
    tool: 'analytics_get_inventory_reorder_risks',
  },
] as const;

/** Business rules that apply to every analytics answer. */
export const ANALYTICS_RULES: readonly {
  readonly title: string;
  readonly text: string;
}[] = [
  {
    title: 'Previous period',
    text: 'Comparisons always use the window of identical length immediately before the requested period, never the same period last year.',
  },
  {
    title: 'Money',
    text: 'Amounts are in major units (whole currency, two decimals) with an ISO currency code next to them. They are not minor units. Each location has its own currency, and amounts in different currencies are never added.',
  },
  {
    title: 'Client identity',
    text: 'Client counts use the client card. The new and returning figures of analytics_get_overview are not deduplicated by phone number, so two cards of one person count as two clients.',
  },
  {
    title: 'Lost-client threshold',
    text: 'A client counts as lost after the location’s inactivity threshold, 60 days by default. It is a per-location setting. analytics_get_overview counts the clients who crossed it during the period.',
  },
  {
    title: 'Occupancy source',
    text: 'Occupancy is measured against scheduled working time, so a team member with no schedule contributes no occupancy at all. Which appointment time counts differs by tool: see occupancy_percent and booked_hours.',
  },
  {
    title: 'Period length',
    text: 'Analytics accepts at most 365 days per call. Longer questions have to be asked one year at a time.',
  },
  {
    title: 'Timezone',
    text: 'Period presets such as "yesterday" or "last_month" are resolved in the location’s own timezone.',
  },
  {
    title: 'Day-end report clamping',
    text: 'Without the right to widen the day-end report past today, the location silently gets today’s numbers instead of the requested date — the server’s today, which can differ from the location’s date; the tool says so when it happens.',
  },
  {
    title: 'Cancelled appointments',
    text: 'A cancelled appointment is a deleted one. analytics_get_overview counts deleted appointments in total_count, and in cancelled_count together with no-shows; its money, client and occupancy figures leave them out, and analytics_get_appointments_breakdown leaves them out entirely.',
  },
] as const;

/** What the API cannot answer — the `coverage` resource and error hints. */
export const COVERAGE_GAPS: readonly {
  readonly topic: string;
  readonly reason: string;
  readonly alternative: string;
}[] = [
  {
    topic: 'Per-service device usage and package-adjusted service value',
    reason:
      'The bulk appointment list carries the resources assigned to an appointment, not which service line used which resource, and its service-line totals are before loyalty deductions rather than package-adjusted value. The per-service resource link is readable only one visit at a time, and periods above 30,000 appointments are refused.',
    alternative:
      'analytics_get_service_mix_trend attributes a visit’s service value to its resource when one resource type is assigned and keeps the rest unattributed; analytics_get_client_service_penetration counts every assigned resource for client adoption and returns cross-sell candidates. Both treat resource assignment as an operational proxy. For cash-basis client ranking use analytics_get_client_payer_cohorts.',
  },
  {
    topic: 'Report-builder tables (custom and template) through this server',
    reason:
      'This server has no report-builder tools: the report-data API they called fails for every report, and the one endpoint that answers ignores the requested period.',
    alternative:
      'Altegio’s report builder is served by a separate MCP server, Altegio Analytics, for locations where it is enabled. When its tools (run_analytics_query) are in the session, use them for a table the curated reports lack and say which server each number came from. Otherwise use the stable curated reports, including the profit-and-loss statement, capacity heatmap, leakage analysis, team-member × service matrix and inventory reorder risks, and the metric tools for other supported questions.',
  },
  {
    topic: 'Custom report dimensions outside the curated stable reports',
    reason:
      'This server has no ad-hoc report tools: the report-builder data route they used ignores requested periods.',
    alternative:
      'When the Altegio Analytics tools (run_analytics_query) are in the session, use them for a dimension the curated reports do not have and say which server each number came from. Otherwise use analytics_get_client_sales, analytics_get_service_profitability, analytics_get_team_member_sales or analytics_get_team_member_service_matrix when their fixed dimensions fit; otherwise compute the dimension in code from tool rows that carry it, joined on the shared ids in altegio://analytics/data-model, and name the gap only when no tool returns it.',
  },
  {
    topic: 'Team member dynamics over time',
    reason: 'The dedicated page is web-only.',
    alternative:
      'analytics_get_daily_series for the location trend, plus analytics_get_overview per team member across the two periods.',
  },
  {
    topic: 'Custom client retention cohorts',
    reason:
      'No report builds cohorts other than the fixed team-member retention report.',
    alternative:
      'analytics_get_client_retention reports new, returning and eligible clients by team member, optionally for one service. Other cohorts are computed in code: clients_get_segment_report gives each client’s first and last visit dates, which join appointment rows and client sales on the client id.',
  },
  {
    topic: 'Reviews and ratings analytics',
    reason: 'No owner-side endpoint exists.',
    alternative: 'None through this server.',
  },
  {
    topic: 'Stable identity in the per-client forecast export',
    reason:
      'The source workbook contains names and optional contacts but no client id; the server never guesses one.',
    alternative:
      'analytics_get_client_forecast returns the factors with client_id=null; analytics_get_forecast gives aggregate forecast versus actuals.',
  },
  {
    topic: 'Finance dashboard and account balances',
    reason: 'Balances have no endpoint.',
    alternative:
      'analytics_get_day_end_report shows takings per account, analytics_get_cash_flow_breakdown shows signed period movements, and analytics_get_profit_and_loss_statement shows the posted operating ledger and service contribution; none is an account-balance statement.',
  },
  {
    topic: 'Complete statutory profit, tax and cash-flow statements',
    reason:
      'The sources cannot prove that taxes, rent, external payroll, retail product cost and unposted expenses are complete.',
    alternative:
      'analytics_get_profit_and_loss_statement labels the available result as tracked operating result, exposes included and missing cost classes, and never mislabels it as net profit.',
  },
  {
    topic: 'Inventory valuation, reservations and last-sale dates',
    reason:
      'The turnover source exposes stock and sales movement but not authorized unit cost, reserved stock, available stock or last-sale date.',
    alternative:
      'analytics_get_inventory_reorder_risks provides velocity, days of cover and reorder recommendations while marking unavailable turnover fields explicitly; analytics_get_product_sales provides authorized product-sale cost and code fields where available.',
  },
  {
    topic: 'Payroll period sheets',
    reason: 'Only per-team-member payroll is exposed, and not by this pack.',
    alternative: 'None through this server.',
  },
  {
    topic: 'Online booking funnel',
    reason: 'No funnel data exists anywhere in the product.',
    alternative:
      'analytics_get_appointments_breakdown by source, and the online-booking series of analytics_get_daily_series, are the closest proxies.',
  },
  {
    topic: 'Altegio’s own location segments',
    reason:
      'The segments API classifies locations for Altegio’s internal marketing and is restricted to Altegio’s own team.',
    alternative:
      'For client segments use clients_search, and clients_get_segment_report for per-client lifetime value rows.',
  },
  {
    topic: 'Chain-level analytics across locations',
    reason: 'Out of scope for this pack.',
    alternative:
      'Call the tools once per location. Add amounts only across locations with the same currency; otherwise report each location in its own currency.',
  },
] as const;
