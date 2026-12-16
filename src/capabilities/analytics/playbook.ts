/**
 * Analytics playbook — the reasoning layer over the analytics pack.
 *
 * The metric registry says what each number *is*; this module says how to
 * *reason* with the numbers when analysing a location: how metrics decompose
 * into one another, which tool answers which question, what to slice by, and the
 * order to investigate a symptom in. It exists because a weak model can read a
 * revenue figure and still have no idea that revenue moved because traffic
 * moved, not because the average check did — the identities and decision trees
 * below make that decomposition explicit instead of leaving it to be guessed.
 *
 * It is data plus one renderer, exactly like the metric registry, so the
 * `altegio://analytics/playbook` resource and any tool description quote the
 * same wording, and the terminology test can scan it for legacy vocabulary.
 *
 * Canonical vocabulary only. Every metric key referenced here also appears in
 * `metrics-registry.ts`; the two are kept consistent by hand and by the
 * `playbook.test.ts` cross-check.
 */

/**
 * An identity or near-identity between metrics. The point is decomposition: when
 * one side moves, the analyst knows which parts to look at to explain it.
 */
export interface MetricRelationship {
  /** Short name of the relationship. */
  readonly title: string;
  /** The identity, written with canonical field keys. */
  readonly identity: string;
  /** What the decomposition tells an analyst to do. */
  readonly use: string;
}

export const METRIC_RELATIONSHIPS: readonly MetricRelationship[] = [
  {
    title: 'Revenue splits into traffic and spend',
    identity:
      'revenue_total ≈ clients_active × average_check  (money = how many came × how much each left)',
    use: 'When revenue moves, decide first whether it was traffic (clients_active, visits_count) or spend (average_check). They move independently, and the fix differs: traffic is a marketing and retention problem, average check is a pricing, up-sell and service-mix problem.',
  },
  {
    title: 'Revenue splits into what was sold',
    identity:
      'revenue_total = revenue_services + revenue_products + client_account_top_ups  (memberships and gift cards sold are inside revenue_products; revenue_services also holds auto-paid appointments not marked arrived, which revenue_total leaves out)',
    use: 'A revenue change with a flat average check is usually a mix change. Run analytics_get_service_profitability (or analytics_get_service_mix_trend for month-by-month delivered value) and analytics_get_product_sales to see which line moved, and watch average_services_check next to average_check so product sales do not disguise a drop in service spend.',
  },
  {
    title: 'Appointments are not visits',
    identity:
      'appointments_total = completed (arrived) + pending (waiting, confirmed) + cancelled (deleted appointments and no-shows)  ·  attendance_rate_percent = visits_count / appointments_with_client_count × 100',
    use: 'Only arrived appointments become revenue. A healthy appointment count with weak revenue points at the attendance gap: check cancelled_count in analytics_get_overview and the no_show share in analytics_get_appointments_breakdown by visit_status, which leaves deleted appointments out, before blaming price or traffic.',
  },
  {
    title: 'Occupancy is booked time over scheduled time',
    identity:
      'occupancy_percent = booked_hours / scheduled_hours × 100  ·  idle_hours = scheduled_hours − booked_hours',
    use: 'Low occupancy on a full schedule is a demand problem (fill it with marketing, online booking, promotions). Zero occupancy with no schedule is a data problem, not idleness — a team member with no work schedule contributes no scheduled time at all. Always read occupancy next to scheduled_hours. Each tool fills booked_hours by its own rule: analytics_get_overview counts arrived time only, analytics_get_team_member_occupancy and analytics_get_team_workload count every visit status; compare occupancy only within one tool.',
  },
  {
    title: 'Active clients split into new and returning',
    identity:
      'clients_active = new_clients_count + returning_clients_count  ·  new_clients_share_percent = new_clients_count / clients_active × 100',
    use: 'Growth from new clients and growth from returning clients need opposite actions. A high new share with flat revenue means poor retention — cross-check analytics_get_client_retention by team member. lost_clients is measured against the whole client base, not against active clients, so it moves slowly; it counts the clients who crossed the lost-client threshold during the period.',
  },
  {
    title: 'The front desk drives next period’s returning clients',
    identity:
      'returning_clients (next period) ← rebooked_after_visit  ·  recovered clients ← rebooked_after_no_show',
    use: 'Rebooking is the lever between this period’s visits and next period’s traffic. Weak returning-client numbers with healthy visits usually trace back to a low rebooking rate at checkout — see analytics_get_receptionist_performance.',
  },
  {
    title: 'Money taken splits from money earned',
    identity:
      'takings_by_account (cash vs non-cash, per account, by payment date) and write_offs (discounts, loyalty points, loyalty-program discounts, gift cards) do not add up to revenue_total',
    use: 'revenue_total is already net of discounts and of loyalty, gift-card, membership and client-account settlements, so they do not explain a light till; it runs ahead of takings when arrived visits are unpaid or paid on another day. When "we sold a lot but the till is light", read analytics_get_day_end_report — takings_by_account is real money in by payment date, write_offs is value settled without money and already left out of revenue_total. Membership settlements and client-account payments are in neither list, and revenue_total counts services by appointment date, products by sale date and top-ups by payment date, so the gap is explained item by item, not as a balance.',
  },
] as const;

/**
 * A symptom-driven investigation: the order of tool calls that explains a
 * business question, and what the result means once you have it.
 */
export interface DiagnosticPlay {
  /** The owner’s complaint or question, in their words. */
  readonly symptom: string;
  /** The ordered steps, each a tool call with the reason for it. */
  readonly steps: readonly string[];
  /** How to read the result — the conclusion the steps are meant to reach. */
  readonly read: string;
}

export const DIAGNOSTIC_PLAYS: readonly DiagnosticPlay[] = [
  {
    symptom: 'Revenue is down versus the previous period',
    steps: [
      'analytics_get_overview — read revenue_total, average_check and clients_active together, each against the previous period, to split the drop into traffic versus spend.',
      'analytics_get_daily_series with metric=revenue — was it one bad week or a steady decline? Name the worst days.',
      'analytics_get_appointments_breakdown by visit_status — did the no_show share rise and eat the revenue that was booked? Cancelled (deleted) appointments are not in this breakdown: cancelled_count of analytics_get_overview holds them together with no-shows, and analytics_get_revenue_leakage counts them on their own.',
      'analytics_get_team_member_service_matrix — identify the exact team-member × service cells that moved revenue and contribution; exclude cells below the requested minimum sample.',
    ],
    read: 'Attribute the change to one of: fewer clients (traffic), lower average check (spend), a worse attendance rate (leakage), or a shift in service mix. Report the absolute money next to the percentage — a 5% fall on the main service line matters more than a 40% fall on a tiny one.',
  },
  {
    symptom: 'The team looks busy but occupancy is low, or capacity is wasted',
    steps: [
      'analytics_get_capacity_heatmap — identify peak and underused weekday/hour buckets from scheduled, booked and completed-utilized time.',
      'analytics_get_team_member_capacity — scheduled, booked and idle hours and the period occupancy per person, for the whole team in one call.',
      'analytics_get_team_member_occupancy, up to ten ids at once — the day-by-day booked share of the people who stand out.',
      'analytics_get_daily_series with metric=occupancy — the location-wide booked share and the no-show share of working time.',
    ],
    read: 'Separate three causes: no schedule (occupancy is blank, fix the schedule, not the marketing), a full schedule with empty slots (demand — fill it), and time lost to no-shows (occupancy_no_show_percent — a front-desk and reminder problem). Idle hours are the size of the opportunity.',
  },
  {
    symptom: 'We are losing clients / retention feels weak',
    steps: [
      'analytics_get_overview — new_count, returning_count, active_count and lost_count together; is growth leaning on new clients while returning stalls?',
      'analytics_get_receptionist_performance — the rebooking rate after a visit and after a no-show, the lever that turns a visit into a return.',
    ],
    read: 'Low returning numbers with healthy new numbers is a retention leak, and the cheapest fix is usually rebooking at checkout, not more acquisition. Remember lost_clients is a share of the whole base and lags by the location’s inactivity threshold (60 days by default).',
  },
  {
    symptom: 'High no-show or cancellation rate',
    steps: [
      'analytics_get_appointments_breakdown by visit_status — the no_show share of non-deleted appointments; cancelled (deleted) appointments are in cancelled_count of analytics_get_overview, together with no-shows.',
      'analytics_get_daily_series with metric=occupancy — occupancy_no_show_percent shows how much scheduled time the no-shows burn.',
      'analytics_get_receptionist_performance — rebooked_after_no_show, whether the front desk wins those clients back.',
    ],
    read: 'Quantify the leak as lost working time and lost revenue (no_show share × average_check × visits). No-shows are a reminder-and-advance-payment problem; cancellations that get rebooked are far less costly than ones that do not.',
  },
  {
    symptom: 'Where do bookings come from / is online booking growing',
    steps: [
      'analytics_get_appointments_breakdown by source — online booking, the client app, a receptionist, the API.',
      'analytics_get_daily_series with metric=appointments — the online-booking series against the total over time.',
    ],
    read: 'A rising receptionist share and flat online share means self-service is not catching on — a booking-channel problem, not a demand problem. There is no online-booking funnel anywhere in the product, so this split by source is the closest proxy for it.',
  },
  {
    symptom: 'Full location health check (no specific complaint)',
    steps: [
      'analytics_get_overview for the period — the headline: revenue, average check, occupancy, appointment outcomes, client mix, each versus the previous period.',
      'analytics_get_daily_series with metric=revenue — the shape of the period and its weekly rhythm.',
      'analytics_get_appointments_breakdown by source, then by visit_status — where demand comes from and how much of it leaks.',
      'analytics_get_profit_and_loss_statement — reconcile posted income and expenses with the service contribution view; keep its tracked operating result separate from unproven net profit.',
      'analytics_get_revenue_leakage — quantify no-shows, cancellations, unpaid-risk signals, discounts and optional unbooked-capacity opportunity without adding unlike estimates together.',
      'analytics_get_team_member_service_matrix — find the team-member × service cells behind the headline.',
    ],
    read: 'Close with three to five sentences an owner can act on: what grew, what shrank, what is leaking (no-shows, cancellations, idle time), and the single change with the largest expected effect. Say plainly when a module is off or an access right is missing rather than guessing a number.',
  },
] as const;

/**
 * A common owner question mapped to the tool that answers it directly, so the
 * model reaches for the curated tool instead of the executor or a guess.
 */
export interface QuestionRoute {
  readonly question: string;
  readonly tool: string;
}

/*
 * An arbitrary table or a complete statutory cash-flow statement still has no
 * answer through this server: the ad-hoc report builder is switched off (see
 * `src/tools/disabled-tools.ts`).
 */
export const QUESTION_ROUTES: readonly QuestionRoute[] = [
  {
    question: 'How did we do last month / is revenue up',
    tool: 'analytics_get_overview',
  },
  {
    question: 'What is our average check (average ticket)',
    tool: 'analytics_get_overview',
  },
  {
    question: 'How many new clients did we get',
    tool: 'analytics_get_overview',
  },
  {
    question: 'Which day was busiest / how did sales move through the month',
    tool: 'analytics_get_daily_series',
  },
  {
    question: 'How much of our time do no-shows burn',
    tool: 'analytics_get_daily_series (metric=occupancy)',
  },
  {
    question: 'What is our no-show or cancellation rate',
    tool: 'analytics_get_appointments_breakdown (group_by=visit_status)',
  },
  {
    question: 'How many bookings came from the website',
    tool: 'analytics_get_appointments_breakdown (group_by=source)',
  },
  {
    question: 'Who at the front desk books the most / do we rebook clients',
    tool: 'analytics_get_receptionist_performance',
  },
  {
    question: 'Is the loyalty program bringing people back',
    tool: 'analytics_get_loyalty_program_results',
  },
  {
    question: 'Are we on track this month / what should we expect',
    tool: 'analytics_get_forecast',
  },
  {
    question: 'What did we take today / how much cash is in the till',
    tool: 'analytics_get_day_end_report',
  },
  {
    question: 'Who has free capacity this week / is anyone overloaded',
    tool: 'analytics_get_capacity_heatmap',
  },
  {
    question:
      'How busy was each team member over the period / occupancy per person',
    tool: 'analytics_get_team_member_capacity',
  },
  {
    question: 'How full is a given team member day by day',
    tool: 'analytics_get_team_member_occupancy',
  },
  {
    question:
      'Which working days are quiet for the selected visible active team / when to consider a promotion',
    tool: 'analytics_get_team_workload',
  },
  {
    question:
      'What was booked, completed and received on one day / compact daily business summary',
    tool: 'analytics_get_daily_summary',
  },
  {
    question: 'Is this client reliable / how much have they spent',
    tool: 'analytics_get_client_visit_stats',
  },
  {
    question: 'Who are our top clients / revenue by client',
    tool: 'analytics_get_client_sales',
  },
  {
    question: 'Which team members retain clients best',
    tool: 'analytics_get_client_retention',
  },
  {
    question: 'Which clients are forecast to return / predicted client revenue',
    tool: 'analytics_get_client_forecast',
  },
  {
    question: 'Which services or categories are most profitable',
    tool: 'analytics_get_service_profitability',
  },
  {
    question:
      'How is our service mix changing month by month / delivered value by device or resource',
    tool: 'analytics_get_service_mix_trend',
  },
  {
    question:
      'How many clients use a service or device / who is a cross-sell candidate for it',
    tool: 'analytics_get_client_service_penetration',
  },
  {
    question: 'Which team members have idle hours or spare capacity',
    tool: 'analytics_get_team_member_capacity',
  },
  {
    question: 'Which inactive clients should we reactivate',
    tool: 'analytics_get_client_reactivation_candidates',
  },
  {
    question: 'Are group events filling and do participants attend and pay',
    tool: 'analytics_get_group_event_performance',
  },
  {
    question:
      'Which products sell and what are their total cost and total markup',
    tool: 'analytics_get_product_sales',
  },
  {
    question: 'Where did cash move by account and payment item',
    tool: 'analytics_get_cash_flow_breakdown',
  },
  {
    question:
      'How much cash did clients pay in each month, by services, products, top-ups and other streams',
    tool: 'analytics_get_client_cash_receipts',
  },
  {
    question: 'Who are our top paying clients by cash received',
    tool: 'analytics_get_client_payer_cohorts',
  },
  {
    question: 'Revenue by team member',
    tool: 'analytics_get_team_member_sales',
  },
  {
    question: 'What is our operating result / profit and loss for the period',
    tool: 'analytics_get_profit_and_loss_statement',
  },
  {
    question:
      'How much revenue is leaking through no-shows, cancellations or discounts',
    tool: 'analytics_get_revenue_leakage',
  },
  {
    question: 'Which team-member and service combinations perform best',
    tool: 'analytics_get_team_member_service_matrix',
  },
  {
    question: 'What inventory should we reorder now',
    tool: 'analytics_get_inventory_reorder_risks',
  },
] as const;

/**
 * What an analytics answer can be sliced by, and the constraints on the slice.
 * These are the filters the analytics tools accept, gathered in one place so the
 * model does not have to reconstruct them from individual tool schemas.
 */
export interface SlicingNote {
  readonly dimension: string;
  readonly how: string;
}

export const SLICING_NOTES: readonly SlicingNote[] = [
  {
    dimension: 'Period',
    how: 'Most tools take either a preset (today, yesterday, this_week, last_week, this_month, last_month, last_30_days, this_quarter, last_quarter, this_year) or an explicit date_from + date_to in YYYY-MM-DD. Presets resolve in the location’s own timezone. At most 365 days per call. Prefer a preset over hand-computed dates. analytics_get_client_cash_receipts and analytics_get_client_payer_cohorts take only explicit whole local calendar months, at most 12.',
  },
  {
    dimension: 'Comparison',
    how: 'Results that carry previous_period — analytics_get_overview, the daily series, the appointments breakdown, team-member occupancy, receptionist performance, loyalty-program results and the day-end report — name the period of equal length immediately before: a 7-day period compares with the 7 days before, never the same week last year. Only analytics_get_overview (previous values and change_percent) and receptionist performance return that period’s values; the others return only its dates, so compare them with a second call for those dates. Rankings and tables without previous_period (client, product and team-member sales, service profitability, capacity) cover their own period only; compare them with a second call for the base period. For a year-on-year or seasonal comparison, call the tool twice with explicit date_from/date_to (this year and last year) and compare the results yourself.',
  },
  {
    dimension: 'Team member',
    how: 'team_member_id narrows most tools to one person; position_id narrows to everyone holding a position (every stylist, say), except the daily series and analytics_get_appointments_breakdown, which ignore it. analytics_get_team_member_occupancy takes up to ten ids at once.',
  },
  {
    dimension: 'Receptionist / creator',
    how: 'created_by_user_id restricts to appointments a single location user created — the way front-desk performance is attributed, and the way a receptionist without the Analytics right reads only their own numbers.',
  },
  {
    dimension: 'Group-by',
    how: 'Curated grouped tables exist for client sales, client retention, service profitability, team-member sales and the team-member × service matrix. A dimension those tables do not group by can still be computed from tool results that carry it — revenue by weekday from the daily series, appointments by hour of day or online share from the appointment list, revenue per scheduled hour from team-member sales and capacity, any split of rows joined across tools on the shared ids in altegio://analytics/data-model — stated as a calculation with its formula. This server has no ad-hoc report builder: a dimension no tool result here carries comes from the Altegio Analytics tools when they are in the session, and is otherwise named as a gap rather than approximated.',
  },
  {
    dimension: 'Scope',
    how: 'Everything is one location; there is no chain-wide roll-up. For several locations call the tools once per location with the same period and definitions. Each location reports money in its own currency (the currency field): add or average amounts only across locations with the same currency, and otherwise report each location’s amounts in its own currency. Counts and percentages compare directly.',
  },
] as const;

/**
 * Analysis technique and traps that are specific to *reasoning*, beyond the
 * per-metric rules in the glossary (previous period, money units, phone
 * deduplication, the lost-client threshold, occupancy source, timezone, day-end
 * clamping — all in `altegio://analytics/glossary`).
 */
export interface AnalysisNote {
  readonly title: string;
  readonly text: string;
}

/**
 * Observed spread of a few metrics across real locations, to calibrate what a
 * value means — deliberately a distribution, not a target. A weak model asked
 * "is 8% no-show bad?" needs to know that most locations sit lower but a big
 * minority run higher, and that the honest comparison is a location against its
 * own previous period, not against a global number.
 */
export interface Benchmark {
  readonly metric: string;
  /** The observed distribution, in words. */
  readonly observed: string;
  /** How to use it without over-reading. */
  readonly read: string;
}

/** What the spread was measured over — keep it next to the numbers so they age honestly. */
export const BENCHMARKS_AS_OF =
  'Observed across ~8,500 locations with at least 50 individual appointments in August 2026. Distributions vary strongly by vertical (clinic vs barbershop vs fitness) and country, so treat them as calibration, never as a pass/fail line.';

export const BENCHMARKS: readonly Benchmark[] = [
  {
    metric: 'No-show rate (of resolved appointments)',
    observed:
      'Most locations sit low — about 41% at or under 2%, another 21% between 2% and 5% — but a long tail runs high: roughly 24% are above 10%. The average is about 7%.',
    read: 'Low single digits is normal; above 10% puts a location in the worst quarter and is worth acting on. Compare a location to its own previous period, because the spread across locations is mostly vertical and reminder discipline, not performance.',
  },
  {
    metric: 'Online-booking share',
    observed:
      'Extremely dispersed, almost two-humped: about 38% of locations are at or under 5% (front-desk-driven) while about 24% are over 40%. The average is about 23%.',
    read: 'A low share is headroom to grow self-service, not a verdict — many healthy locations book almost everything at the front desk. Read the trend of this location, not its distance from the average.',
  },
  {
    metric: 'Attendance marking discipline',
    observed:
      'About one past appointment in eight is never marked arrived or no-show — it stays waiting or confirmed forever.',
    read: 'Attendance-based rates (no-show, attendance rate) therefore undercount: they are a floor, not an exact figure. When the unmarked share is large, say the numbers are indicative and lean on revenue and visit counts, which do not depend on marking.',
  },
] as const;

export const ANALYSIS_NOTES: readonly AnalysisNote[] = [
  {
    title: 'Decompose before you conclude',
    text: 'Never report a headline movement without splitting it with the identities above. "Revenue is down 12%" is not an insight; "revenue is down 12% because visits fell 15% while the average check held" is.',
  },
  {
    title: 'Absolute next to relative',
    text: 'A big percentage on a small base is not the same story as a small percentage on the main revenue line. Always report the money next to the percent, and a change_percent of null means the previous value was zero, so no percentage exists.',
  },
  {
    title: 'A change is not a cause',
    text: 'The tools show what moved, not why. When two metrics move together, name the likely mechanism from the relationships above and, where you can, confirm it with a second tool rather than asserting causation.',
  },
  {
    title: 'Missing is not zero',
    text: 'A switched-off module (forecast), a missing access right (day-end report, Analytics), or an absent work schedule (occupancy) returns nothing or a clamped value, not a true zero. Say so plainly instead of reporting the empty result as a bad number.',
  },
  {
    title: 'Curated metrics, derived calculations',
    text: 'Take each metric from the curated tool that returns it, including profit-and-loss, cash-flow, capacity, leakage, team-member × service, product-sales and inventory-risk views: it applies Altegio’s own inclusion rules. Derive everything else in code from those results — ratios, growth, mixes, concentration, weekday patterns — and state the formula; combine averages and percentages through their numerators and denominators. Never improvise a complete statutory statement.',
  },
  {
    title: 'Computable is not unavailable',
    text: 'That no report splits a figure the asked way does not make it unavailable. When tool rows carry its inputs, from one tool or several joined on shared ids, compute it with its formula so it means exactly what its name says. Call a figure unavailable only when no tool returns its inputs, and then name the missing data or the exact read that failed.',
  },
] as const;
