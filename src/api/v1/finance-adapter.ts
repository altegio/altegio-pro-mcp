/**
 * Adapter for the `FinanceApi` port over V1.
 *
 * V2 has no finance operation, and the V3 ones (`listAccounts` and the
 * transaction and payroll operations) are still `planned` in the spec and not
 * served, so every call here is V1 (the product owner's rule of 2026-09-29: V2
 * first, V1 only where V2 has nothing). The port speaks the product glossary;
 * the wire names stop here: `deposit`, `expense`, `master`, `salary`, `kkm`.
 *
 * Client accounts are called on the spec's `client_account*` URLs, which the
 * backend serves as aliases of its legacy `deposit*` routes (RND-4905, live
 * since 2026-11-05): `/chains/{id}/client_accounts[/phone/{phone}|/{id}/history]`
 * and `/locations/{id}/client_account_operations`, whose body takes
 * `client_account_id` for the legacy `deposit_id`. The per-client read keeps
 * `/deposits/company/{location_id}/client/{client_id}`, which has no alias.
 * Responses keep the legacy keys (`deposit`, `deposit_type`,
 * `deposits_transactions`, `deposit_transaction`).
 * The visit and its payments are the `VisitsApi` port (`./visits-adapter.ts`).
 *
 * Contract details verified live on the test location (2026-10-19):
 *
 * - A financial transaction's sign follows its payment item: an expense item
 *   stores a positive amount as negative, an income item stores any amount as
 *   positive. The tools therefore take a positive amount.
 * - `PUT /finance_transactions/{id}` replaces every field — an omitted team
 *   member, client, supplier or document is cleared — so an update reads the
 *   transaction first and sends every field back.
 * - Create stores `date` as server wall time and update converts it from the
 *   location's; see `./server-time.ts`.
 * - The payroll period read answers 416 when no payroll scheme applies to the
 *   team member; that is reported as "no calculation", not as a failure.
 * - V1 reads and writes money as decimal major units; a write's `Money` is sent
 *   as `majorOf(money)`.
 * - V1 has no idempotency header, so the write methods ignore the
 *   `idempotency_key` of their `WriteOptions` (`../write-options.ts`).
 */
import { httpFromClient, type AltegioHttp } from '../altegio-http.js';
import type { AltegioClient } from '../../providers/altegio-client.js';
import { majorOf } from '../money.js';
import {
  FinanceInputError,
  mapFinanceHttpError,
  type FinanceErrorHints,
} from '../../capabilities/finance/errors.js';
import { knownLocationTimezone } from '../../capabilities/analytics/location-timezone.js';
import {
  V1_SERVER_TIMEZONE,
  instantOfWallTime,
  v1DateForLocation,
  wallTime,
} from './server-time.js';
import {
  asRow,
  flag,
  id,
  num,
  rows,
  text,
  v1Call,
  v1Read,
  type Row,
  type V1CallOptions,
  type V1Envelope,
} from './envelope.js';
import type {
  CashRegisterOrAccount,
  ChainClientAccount,
  ChainClientAccountPage,
  ClientAccount,
  ClientAccountMovement,
  ClientAccountDepositRequest,
  ClientAccountDepositResult,
  FinanceApi,
  FinancialTransaction,
  FinancialTransactionFields,
  FinancialTransactionQuery,
  IncomeExpenseCategory,
  LastMinuteTransactions,
  PaymentItem,
  PayrollCalculation,
  PayrollReport,
  PayrollSettlements,
  SavedPayrollCalculation,
} from '../finance-api.js';

/** Saved payroll calculations listed next to the period's payroll. */
const SAVED_CALCULATIONS_SHOWN = 20;

/**
 * The last-minute scan reads newest first through the day after `date_to`;
 * this many pages of this size bound it (a day busier than that stops it).
 */
const LAST_MINUTE_PAGE_SIZE = 200;
const LAST_MINUTE_PAGES = 5;

function dayAfter(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

// ========== client accounts, accounts and cash registers ==========

function clientAccountFromWire(row: Row): ClientAccount {
  const account = asRow(row.deposit);
  const type = asRow(row.deposit_type);
  return {
    id: id(account.id) ?? 0,
    chain_id: id(account.salon_group_id) ?? id(type.salon_group_id),
    type_id: id(account.deposit_type_id) ?? id(type.id),
    type_title: text(type.title),
    balance: num(account.balance),
    reserved_balance: num(account.reserved_balance),
    initial_balance: num(account.initial_balance),
    blocked: flag(account.blocked) === true,
    created_at: text(account.date_create),
  };
}

function chainClientAccountFromWire(row: Row): ChainClientAccount {
  const person = asRow(row.client);
  const clientId = id(person.id);
  return {
    ...clientAccountFromWire(row),
    client:
      clientId === null
        ? null
        : {
            id: clientId,
            name: text(person.name),
            phone: text(person.phone),
          },
  };
}

function movementFromWire(row: Row): ClientAccountMovement {
  const movement = asRow(row.deposit_transaction);
  const kind = asRow(row.deposit_transaction_type);
  return {
    id: id(movement.id) ?? 0,
    amount: num(movement.amount),
    balance_after: num(movement.balance_after),
    reserved_balance_after: num(movement.reserved_balance_after),
    kind: text(kind.comment) ?? text(kind.title),
    comment: text(movement.comment),
    location_id: id(movement.salon_id),
    created_at: text(movement.date_create),
    deleted: flag(movement.deleted) === true,
  };
}

/** Digits only: the phone a path segment can carry. */
function phoneDigits(phone: string): string {
  return phone.replace(/\D/g, '');
}

function cashRegisterFromWire(row: Row): CashRegisterOrAccount {
  const slug = text(row.type_slug);
  const cash = slug ? slug === 'cash' : num(row.type) === 0;
  return {
    id: id(row.id) ?? 0,
    title: text(row.title),
    settlement: cash ? 'cash' : 'non_cash',
    acquiring: flag(row.is_acquiring) === true,
    comment: text(row.comment),
  };
}

// ========== financial transactions ==========

const CATEGORY_FROM_WIRE: Record<number, IncomeExpenseCategory> = {
  1: 'prime_cost',
  2: 'commercial',
  3: 'personnel',
  4: 'operational',
  5: 'taxes_and_fees',
  6: 'other_expenses',
  7: 'revenue',
};

function paymentItemFromWire(row: Row): PaymentItem {
  const category = CATEGORY_FROM_WIRE[num(row.type) ?? 0] ?? 'unknown';
  return {
    id: id(row.id) ?? 0,
    title: text(row.title),
    category,
    direction: category === 'revenue' ? 'income' : 'expense',
  };
}

function transactionFromWire(
  row: Row,
  zone: string | null
): FinancialTransaction {
  const amount = num(row.amount) ?? 0;
  const item = asRow(row.expense);
  const account = asRow(row.account);
  const team = row.master;
  const teamId = Array.isArray(team) ? null : id(asRow(team).id);
  return {
    id: id(row.id) ?? 0,
    date: v1DateForLocation(row.date, zone),
    amount,
    direction:
      amount < 0 || (amount === 0 && num(item.type) !== 7)
        ? 'expense'
        : 'income',
    payment_item_id: id(row.expense_id) ?? id(item.id),
    payment_item_title: text(item.title),
    account_id: id(row.account_id) ?? id(account.id),
    account_title: text(account.title),
    client_id: id(row.client_id) ?? id(asRow(row.client).id),
    team_member_id: id(row.master_id) ?? teamId,
    supplier_id: id(row.supplier_id) ?? id(asRow(row.supplier).id),
    document_id: id(row.document_id),
    appointment_id: id(row.record_id),
    visit_id: id(row.visit_id),
    comment: text(row.comment),
    changed_at: v1DateForLocation(row.last_change_date, zone),
  };
}

function transactionBody(
  fields: FinancialTransactionFields,
  date: string
): Row {
  return {
    expense_id: fields.payment_item_id,
    account_id: fields.account_id,
    amount: majorOf(fields.amount),
    date,
    comment: fields.comment,
    client_id: fields.client_id ?? 0,
    team_member_id: fields.team_member_id ?? 0,
    supplier_id: fields.supplier_id ?? 0,
    ...(fields.document_id ? { document_id: fields.document_id } : {}),
  };
}

// ========== payroll ==========

function payrollFromWire(row: Row): PayrollCalculation {
  return {
    working_days: num(row.working_days_count),
    working_hours: num(row.working_hours_count),
    services_count: num(row.services_count),
    group_services_count: num(row.group_services_count),
    services_amount: num(row.services_sum),
    product_sales_count: num(row.goods_sales_count),
    product_sales_amount: num(row.goods_sales_sum),
    revenue_amount: num(row.total_sum),
    payroll_amount: num(row.salary),
    guaranteed_minimum_amount: num(row.guaranteed_minimum_sum),
    bonus_count: num(row.bonus_count),
    bonus_amount: num(row.bonus_sum),
    penalty_count: num(row.penalty_count),
    penalty_amount: num(row.penalty_sum),
  };
}

function settlementsFromWire(row: Row): PayrollSettlements {
  const total = asRow(row.total_sum);
  const paid = num(total.expense);
  return {
    accrued_amount: num(total.income),
    paid_amount: paid === null ? null : Math.abs(paid),
    balance: num(total.balance),
  };
}

function savedCalculationFromWire(row: Row): SavedPayrollCalculation {
  return {
    id: id(row.id) ?? 0,
    date_from: text(row.date_from),
    date_to: text(row.date_to),
    amount: num(row.amount),
    status: text(row.status),
  };
}

// ========== the adapter ==========

export type ZoneResolver = (locationId: number) => Promise<string | null>;

export class FinanceAdapter implements FinanceApi {
  constructor(
    private readonly http: AltegioHttp,
    private readonly zoneOf: ZoneResolver = async () => null,
    private readonly now: () => number = Date.now
  ) {}

  static forClient(client: AltegioClient): FinanceAdapter {
    return new FinanceAdapter(httpFromClient(client), (locationId) =>
      knownLocationTimezone(client, locationId)
    );
  }

  private async call(
    path: string,
    context: string,
    options: V1CallOptions<FinanceErrorHints> = {}
  ): Promise<V1Envelope | null> {
    return v1Call(this.http, path, context, mapFinanceHttpError, options);
  }

  private async read(
    path: string,
    context: string,
    options: V1CallOptions<FinanceErrorHints> = {}
  ): Promise<V1Envelope> {
    return v1Read(this.http, path, context, mapFinanceHttpError, options);
  }

  // ----- client accounts -----

  async listClientAccounts(
    locationId: number,
    clientId: number
  ): Promise<ClientAccount[]> {
    const { data } = await this.read(
      `/deposits/company/${locationId}/client/${clientId}`,
      `list the client accounts of client ${clientId}`,
      {
        hints: {
          notFound:
            'Check the client id with clients_lookup or clients_search for this location.',
        },
      }
    );
    return rows(data)
      .map(clientAccountFromWire)
      .filter((account) => account.id > 0);
  }

  async listChainClientAccounts(
    chainId: number,
    page: { page: number; page_size: number }
  ): Promise<ChainClientAccountPage> {
    const { data, meta } = await this.read(
      `/chains/${chainId}/client_accounts`,
      `list the client accounts of chain ${chainId}`,
      {
        query: { page: page.page, limit: page.page_size },
        hints: {
          forbidden:
            'Reading every client account of a chain needs the chain-level client account report right; ask the chain owner, or read one client with client_accounts_list_for_client.',
          notFound: 'Check the chain id with memberships_list_chains.',
        },
      }
    );
    return {
      items: rows(data)
        .map(chainClientAccountFromWire)
        .filter((account) => account.id > 0),
      total: num(meta.count),
    };
  }

  async findChainClientAccountsByPhone(
    chainId: number,
    phone: string
  ): Promise<ClientAccount[]> {
    const { data } = await this.read(
      `/chains/${chainId}/client_accounts/phone/${phoneDigits(phone)}`,
      `find the client accounts of a phone number in chain ${chainId}`,
      {
        hints: {
          forbidden:
            'Reading client accounts of a chain needs the chain-level client account right; ask the chain owner, or read one client with client_accounts_list_for_client.',
          notFound: 'Check the chain id with memberships_list_chains.',
        },
      }
    );
    return rows(data)
      .map(clientAccountFromWire)
      .filter((account) => account.id > 0);
  }

  async listClientAccountMovements(
    chainId: number,
    clientAccountId: number
  ): Promise<ClientAccountMovement[]> {
    const { data } = await this.read(
      `/chains/${chainId}/client_accounts/${clientAccountId}/history`,
      `read the history of client account ${clientAccountId} in chain ${chainId}`,
      {
        hints: {
          forbidden:
            'The history needs the chain-level client account operations right, and the client account must belong to this chain (client_accounts_list_for_client reports its chain_id).',
          notFound:
            'Check the client account id with client_accounts_list_for_client and the chain id it reports.',
        },
      }
    );
    return rows(data)
      .map(movementFromWire)
      .filter((movement) => movement.id > 0);
  }

  async deposit(
    locationId: number,
    request: ClientAccountDepositRequest
  ): Promise<ClientAccountDepositResult> {
    const { data } = await this.read(
      `/locations/${locationId}/client_account_operations`,
      `deposit money to client account ${request.client_account_id}`,
      {
        method: 'POST',
        body: {
          client_id: request.client_id,
          client_account_id: request.client_account_id,
          amount: majorOf(request.amount),
          account_id: request.account_id,
          ...(request.team_member_id !== undefined
            ? { team_member_id: request.team_member_id }
            : {}),
        },
        hints: {
          invalid:
            'Take client_account_id from client_accounts_list_for_client for this client and account_id from accounts_and_cash_registers_list; the amount must be above zero.',
        },
      }
    );
    const body = asRow(data);
    const movement =
      rows(body.deposits_transactions).find(
        (row) => id(row.deposit_id) === request.client_account_id
      ) ?? rows(body.deposits_transactions)[0];
    const money = rows(body.payment_transactions)[0];
    return {
      client_account_id: request.client_account_id,
      amount: num(movement?.amount) ?? majorOf(request.amount),
      balance_after: num(movement?.balance_after),
      reserved_balance_after: num(movement?.reserved_balance_after),
      financial_transaction_id: money ? id(money.id) : null,
    };
  }

  // ----- accounts and cash registers -----

  async listCashRegistersAndAccounts(
    locationId: number
  ): Promise<CashRegisterOrAccount[]> {
    const { data } = await this.read(
      `/accounts/${locationId}`,
      'list the accounts and cash registers of this location'
    );
    return rows(data)
      .map(cashRegisterFromWire)
      .filter((account) => account.id > 0);
  }

  // ----- financial transactions -----

  async listPaymentItems(locationId: number): Promise<PaymentItem[]> {
    const { data } = await this.read(
      `/references/expenses/${locationId}`,
      'list the payment items of this location'
    );
    return rows(data)
      .map(paymentItemFromWire)
      .filter((item) => item.id > 0);
  }

  async listFinancialTransactions(
    locationId: number,
    query: FinancialTransactionQuery
  ): Promise<FinancialTransaction[]> {
    const [{ data }, zone] = await Promise.all([
      this.read(
        `/transactions/${locationId}`,
        'list the financial transactions of this location',
        {
          query: {
            start_date: query.date_from,
            end_date: query.date_to,
            account_id: query.account_id,
            client_id: query.client_id,
            team_member_id: query.team_member_id,
            supplier_id: query.supplier_id,
            page: query.page,
            count: query.page_size,
          },
        }
      ),
      this.zoneOf(locationId),
    ]);
    return rows(data).map((row) => transactionFromWire(row, zone));
  }

  /**
   * `/transactions` ends a period at `end_date` 23:59 in the location's time
   * (`date <= …23:59:00`, biz.erp `PageApiTransactionsController`), so a
   * transaction in the last 59 seconds of `date_to` is never listed. Read
   * them by running one day past `date_to`, newest first (the endpoint's only
   * order), and stop at the first row at or before 23:59:00 of `date_to`.
   */
  async listLastMinuteTransactions(
    locationId: number,
    query: Omit<FinancialTransactionQuery, 'date_from' | 'page' | 'page_size'>
  ): Promise<LastMinuteTransactions> {
    const zone = await this.zoneOf(locationId);
    // Without the zone the rows' wall time is the server's, not the cut's.
    if (zone === null) return { items: [], complete: false };
    const cut = `${query.date_to}T23:59:00`;
    const end = `${dayAfter(query.date_to)}T00:00:00`;
    const items: FinancialTransaction[] = [];
    for (let page = 1; page <= LAST_MINUTE_PAGES; page += 1) {
      const { data } = await this.read(
        `/transactions/${locationId}`,
        'list the financial transactions of this location',
        {
          query: {
            start_date: query.date_to,
            end_date: dayAfter(query.date_to),
            account_id: query.account_id,
            client_id: query.client_id,
            team_member_id: query.team_member_id,
            supplier_id: query.supplier_id,
            page,
            count: LAST_MINUTE_PAGE_SIZE,
          },
        }
      );
      const found = rows(data).map((row) => transactionFromWire(row, zone));
      for (const transaction of found) {
        const local = transaction.date?.slice(0, 19);
        if (local === undefined) continue;
        if (local <= cut) return { items, complete: true };
        if (local < end) items.push(transaction);
      }
      if (found.length < LAST_MINUTE_PAGE_SIZE)
        return { items, complete: true };
    }
    return { items, complete: false };
  }

  async getFinancialTransaction(
    locationId: number,
    transactionId: number
  ): Promise<FinancialTransaction> {
    const [{ data }, zone] = await Promise.all([
      this.read(
        `/finance_transactions/${locationId}/${transactionId}`,
        `read financial transaction ${transactionId}`,
        {
          hints: {
            notFound:
              'Check the id with financial_transactions_list; a deleted transaction is not found.',
          },
        }
      ),
      this.zoneOf(locationId),
    ]);
    return transactionFromWire(asRow(data), zone);
  }

  async createFinancialTransaction(
    locationId: number,
    fields: FinancialTransactionFields
  ): Promise<FinancialTransaction> {
    const zone = await this.zoneOf(locationId);
    if (zone === null) {
      throw new FinanceInputError(
        `The time zone of location ${locationId} is unknown, so the transaction date cannot be placed. The transaction was not saved. Retry once; if it repeats, ask the user to check the time zone in the location settings in Altegio.`
      );
    }
    const instant = instantOfWallTime(fields.local_date, zone) ?? this.now();
    const { data } = await this.read(
      `/finance_transactions/${locationId}`,
      'create a financial transaction',
      {
        method: 'POST',
        body: transactionBody(fields, wallTime(instant, V1_SERVER_TIMEZONE)),
        hints: TRANSACTION_WRITE_HINTS,
      }
    );
    return transactionFromWire(asRow(data), zone);
  }

  async updateFinancialTransaction(
    locationId: number,
    transactionId: number,
    fields: FinancialTransactionFields
  ): Promise<FinancialTransaction> {
    const zone = await this.zoneOf(locationId);
    const { data } = await this.read(
      `/finance_transactions/${locationId}/${transactionId}`,
      `update financial transaction ${transactionId}`,
      {
        method: 'PUT',
        // The update converts `date` from location time itself.
        body: transactionBody(fields, fields.local_date),
        hints: TRANSACTION_WRITE_HINTS,
      }
    );
    return transactionFromWire(asRow(data), zone);
  }

  async deleteFinancialTransaction(
    locationId: number,
    transactionId: number
  ): Promise<void> {
    await this.read(
      `/finance_transactions/${locationId}/${transactionId}`,
      `delete financial transaction ${transactionId}`,
      {
        method: 'DELETE',
        hints: {
          notFound:
            'Check the id with financial_transactions_list; it may already be deleted.',
        },
      }
    );
  }

  /**
   * The route carries no location: the caller reads the document at its
   * location first, so a document of another location never gets here.
   */
  async listDocumentTransactions(
    locationId: number,
    documentId: number
  ): Promise<FinancialTransaction[]> {
    const [{ data }, zone] = await Promise.all([
      this.read(
        `/storage_operations/documents/finance_transactions/${documentId}`,
        `read the financial transactions of document ${documentId}`,
        {
          hints: {
            forbidden:
              'Reading the payments of a document needs the Finances access rights at the location; ask the location owner for them.',
          },
          scopedCompany: locationId,
        }
      ),
      this.zoneOf(locationId),
    ]);
    return rows(data).map((row) => transactionFromWire(row, zone));
  }

  // ----- payroll -----

  async getPayroll(
    locationId: number,
    teamMemberId: number,
    period: { date_from: string; date_to: string }
  ): Promise<PayrollReport> {
    const base = `/locations/${locationId}/salary`;
    const query = { date_from: period.date_from, date_to: period.date_to };
    const hints: FinanceErrorHints = {
      notFound:
        'Check the team member id with team_members_list for this location.',
      forbidden:
        'Payroll needs the Payroll right at this location (or the right to see this team member’s own payroll); ask the location owner for it.',
    };
    const [calculation, settlements, saved] = await Promise.all([
      this.call(
        `${base}/period/team_members/${teamMemberId}`,
        `read the payroll of team member ${teamMemberId}`,
        { query, hints, tolerate: [416] }
      ),
      this.read(
        `${base}/calculation/team_members/${teamMemberId}`,
        `read the settlements with team member ${teamMemberId}`,
        { query, hints }
      ),
      this.read(
        `${base}/payroll/team_members/${teamMemberId}/calculation`,
        `list the saved payroll calculations of team member ${teamMemberId}`,
        { query, hints }
      ),
    ]);
    const savedRows = rows(saved.data);
    return {
      calculation: calculation
        ? payrollFromWire(asRow(calculation.data))
        : null,
      settlements: settlementsFromWire(asRow(settlements.data)),
      saved_calculations: savedRows
        .slice(0, SAVED_CALCULATIONS_SHOWN)
        .map(savedCalculationFromWire),
      saved_calculations_total: num(saved.meta.count) ?? savedRows.length,
    };
  }
}

const TRANSACTION_WRITE_HINTS: FinanceErrorHints = {
  invalid:
    'Take account_id from accounts_and_cash_registers_list, payment_item_id from financial_transactions_list_payment_items and supplier_id from suppliers_and_partners_list; the amount must be above zero, and a user may be limited to some accounts, payment items or recent days.',
};
