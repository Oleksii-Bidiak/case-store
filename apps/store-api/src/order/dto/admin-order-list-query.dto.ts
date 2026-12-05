import { ApiProperty, OmitType } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { DeliveryMethod, OrderStatus, PaymentMethod, PaymentStatus } from '@prisma/client';
import { PENDING_STALE_HOURS } from '../../dashboard';
import { OrderListQueryDto, toOrderStatusList } from './order-list-query.dto';

/**
 * Query parameters for the admin order list.
 *
 * Extends the customer {@link OrderListQueryDto} (pagination) with admin-only
 * filters: an arbitrary `userId` (admins see every user's orders), an optional
 * created-at date range, and sorting.
 *
 * The `status` filter is **multi-value** (TASK-250) to power the lifecycle
 * preset tabs — notably "В обробці" (CONFIRMED + PROCESSING), an OR a
 * single-value param cannot express. Since TASK-217 the customer
 * `OrderListQueryDto` / `GET /api/orders` filter is multi-value too, and both
 * parse it with the same {@link toOrderStatusList} transform and validators.
 * This DTO still `OmitType`s the base `status` and redeclares its own because
 * the two OpenAPI contracts differ on purpose: here `status` is documented as
 * one CSV string (the admin panel's generated hooks send exactly that), while
 * the customer route documents an enum array. Inheriting the base declaration
 * would silently retype the admin's generated `status` param.
 */
export class AdminOrderListQueryDto extends OmitType(OrderListQueryDto, ['status'] as const) {
  @ApiProperty({
    description:
      'Filter by one or more order statuses (comma-separated). A single value ' +
      '(`PENDING`) or CSV (`CONFIRMED,PROCESSING`) are both accepted; absent means all statuses.',
    type: String,
    required: false,
    example: 'CONFIRMED,PROCESSING',
  })
  // Shared with the customer DTO (TASK-217) — reads the ORIGINAL value from
  // `obj` because of `enableImplicitConversion`; see its docblock.
  @Transform(toOrderStatusList)
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(Object.keys(OrderStatus).length)
  @IsEnum(OrderStatus, { each: true })
  status?: OrderStatus[];

  @ApiProperty({ description: 'Filter by owning user ID', required: false, format: 'uuid' })
  @IsOptional()
  @IsUUID('loose')
  userId?: string;

  @ApiProperty({
    description:
      'Free-text search across order number, email and phone — for account AND guest ' +
      'orders (TASK-336). This is what an operator actually has when a customer rings up: ' +
      '"my order 10045", or a phone number. Never a UUID. The number is the human one ' +
      '(TASK-2051) or the 8-character id prefix of an older order, and may be pasted as the ' +
      'admin prints it — "#10045", "#0871A795": surrounding spaces and a leading "#" are ' +
      'dropped, and the id is matched case-insensitively (TASK-1976).',
    required: false,
    maxLength: 120,
    example: '10045',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  // Read the ORIGINAL value from `obj` — the same enableImplicitConversion guard
  // the rest of this DTO uses — then trim, and collapse an all-whitespace search
  // to undefined so "no filter" cannot arrive disguised as an empty string.
  //
  // TASK-1976: the admin prints an order number as "#0871A795", so that is what
  // an operator copies back into the search. The leading "#" is presentation,
  // not part of any id, email or phone — strip it (and any space after it) so
  // the id arm's `startsWith` sees "0871A795". The repository lowercases that
  // arm itself and the email/phone arms are case-insensitive or digit-only, so
  // the case is deliberately left alone here.
  @Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => {
    const raw = obj[key];
    if (typeof raw !== 'string') return undefined;
    const normalised = raw.trim().replace(/^#+\s*/, '');
    return normalised === '' ? undefined : normalised;
  })
  search?: string;

  @ApiProperty({
    description:
      'Include orders created on or after the START of this calendar day in Kyiv (Europe/Kyiv)',
    required: false,
    example: '2026-01-01',
  })
  @IsOptional()
  @IsDateString()
  dateFrom?: string;

  @ApiProperty({
    description:
      'Include orders created on or before the END of this calendar day in Kyiv (Europe/Kyiv) — dateFrom = dateTo = a day returns that whole day',
    required: false,
    example: '2026-12-31',
  })
  @IsOptional()
  @IsDateString()
  dateTo?: string;

  @ApiProperty({
    description: 'Sort field (createdAt, total, status)',
    required: false,
    default: 'createdAt',
    example: 'createdAt',
  })
  @IsOptional()
  @IsString()
  @IsIn(['createdAt', 'total', 'status'], {
    message: 'sortBy must be one of: createdAt, total, status',
  })
  sortBy?: string = 'createdAt';

  @ApiProperty({
    description: 'Sort order (asc or desc)',
    required: false,
    default: 'desc',
    example: 'desc',
  })
  @IsOptional()
  @IsString()
  @IsIn(['asc', 'desc'], { message: 'sortOrder must be asc or desc' })
  sortOrder?: 'asc' | 'desc' = 'desc';

  @ApiProperty({
    description:
      'Filter to active-but-unpaid ("in-transit") orders — paymentStatus != PAID AND ' +
      'status NOT IN (CANCELLED, REFUNDED). Deep-link target for the dashboard ' +
      'needs-action widget (TASK-248).',
    example: true,
    required: false,
  })
  @IsOptional()
  // Read the ORIGINAL query value from `obj`, not the `value` argument: the global
  // ValidationPipe runs with `enableImplicitConversion: true`, which coerces the
  // raw string to Boolean BEFORE this transform — and `Boolean('false')` is `true`,
  // so `?unpaidInTransit=false` would otherwise flip to `true`. Same guard as
  // ProductListQueryDto.isActive (TASK-150-B5 / TASK-230).
  @Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => {
    const raw = obj[key];
    if (raw === true || raw === 'true') return true;
    if (raw === false || raw === 'false') return false;
    return undefined;
  })
  @IsBoolean({ message: 'unpaidInTransit must be true or false' })
  unpaidInTransit?: boolean;

  @ApiProperty({
    description:
      'Filter by payment status (TASK-425). Single-valued, unlike `status`: the queue is read ' +
      'as "show me the unpaid ones", never as a union of two payment states.',
    enum: PaymentStatus,
    required: false,
    example: PaymentStatus.PENDING,
  })
  @IsOptional()
  @IsEnum(PaymentStatus, {
    message: `paymentStatus must be one of: ${Object.values(PaymentStatus).join(', ')}`,
  })
  paymentStatus?: PaymentStatus;

  @ApiProperty({
    description:
      'Filter by how the customer chose to pay (TASK-425) — the difference between a card ' +
      'order whose money never arrived and a cash-on-delivery order that is simply unpaid ' +
      'until the courier hands it over.',
    enum: PaymentMethod,
    required: false,
    example: PaymentMethod.ON_DELIVERY,
  })
  @IsOptional()
  @IsEnum(PaymentMethod, {
    message: `paymentMethod must be one of: ${Object.values(PaymentMethod).join(', ')}`,
  })
  paymentMethod?: PaymentMethod;

  @ApiProperty({
    description:
      'Filter by one or more delivery methods (comma-separated, TASK-648) — the same CSV ' +
      'shape as `status`: `PICKUP` or `PICKUP,COURIER`; absent means every method.',
    type: String,
    required: false,
    example: 'PICKUP,COURIER',
  })
  // The `status` list parser, shared rather than re-typed: it is a generic
  // "CSV / repeated param → trimmed string[]" that reads the ORIGINAL value from
  // `obj` (enableImplicitConversion would coerce it first). Unknown values pass
  // through to `@IsEnum`, which answers 400.
  @Transform(toOrderStatusList)
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(Object.keys(DeliveryMethod).length)
  @IsEnum(DeliveryMethod, {
    each: true,
    message: `deliveryMethod must be one of: ${Object.values(DeliveryMethod).join(', ')}`,
  })
  deliveryMethod?: DeliveryMethod[];

  @ApiProperty({
    description:
      'Filter to orders collected at one pickup point (TASK-648). Orders whose point was ' +
      'deleted no longer carry its id (the FK is SetNull) and do not match.',
    required: false,
    format: 'uuid',
  })
  @IsOptional()
  // 'loose' like `userId` above: seeded ids are not RFC-4122 v4 (wave 193).
  @IsUUID('loose')
  pickupPointId?: string;

  @ApiProperty({
    description:
      `Filter to PENDING orders created more than ${PENDING_STALE_HOURS} hours ago — the ` +
      '"waiting too long" queue (TASK-425). Deliberately a SERVER filter reusing the ' +
      "dashboard's PENDING_STALE_HOURS, so the list chip and the dashboard tile cannot " +
      'drift apart.',
    example: true,
    required: false,
  })
  @IsOptional()
  // Same `obj`-reading guard as `unpaidInTransit` above: `enableImplicitConversion`
  // coerces the raw string first, and `Boolean('false')` is `true`.
  @Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => {
    const raw = obj[key];
    if (raw === true || raw === 'true') return true;
    if (raw === false || raw === 'false') return false;
    return undefined;
  })
  @IsBoolean({ message: 'pendingOverdue must be true or false' })
  pendingOverdue?: boolean;

  /**
   * ── The derived-mark filters (TASK-470 / 471) ──────────────────────────────
   *
   * Four booleans rather than one `?mark=` enum, because they are independent
   * predicates and an operator legitimately asks for two at once ("delivered,
   * unpaid AND missing a position"). Each is the EXACT condition of the mark it
   * names in the B-1 catalogue, evaluated server-side — a client-side filter
   * over the current page would silently answer "how many on this page", which
   * is the wrong number every time the list is longer than one page.
   *
   * All four carry the same `obj`-reading `@Transform` as `unpaidInTransit`:
   * `enableImplicitConversion` coerces the raw string first and
   * `Boolean('false')` is `true`, so turning a chip OFF would turn it on.
   */

  @ApiProperty({
    description:
      'Filter to orders carrying a debt — status = DELIVERED AND paymentStatus NOT IN ' +
      '(PAID, REFUNDED). The «Борг N ₴» mark (TASK-470 / B-1): delivered goods nobody has ' +
      'paid for.',
    example: true,
    required: false,
  })
  @IsOptional()
  @Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => {
    const raw = obj[key];
    if (raw === true || raw === 'true') return true;
    if (raw === false || raw === 'false') return false;
    return undefined;
  })
  @IsBoolean({ message: 'hasDebt must be true or false' })
  hasDebt?: boolean;

  @ApiProperty({
    description:
      'Filter to orders the shop owes money back — balanceKop < 0, any status (TASK-2395). ' +
      'The «Переплата» side of the money flow report: what the order list shows behind its ' +
      '«owed to customers» number.',
    example: true,
    required: false,
  })
  @IsOptional()
  @Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => {
    const raw = obj[key];
    if (raw === true || raw === 'true') return true;
    if (raw === false || raw === 'false') return false;
    return undefined;
  })
  @IsBoolean({ message: 'owedToCustomer must be true or false' })
  owedToCustomer?: boolean;

  @ApiProperty({
    description:
      'Filter to orders still within their payment window — paymentMethod IN (ONLINE, ' +
      'INSTALLMENTS) AND paymentStatus = PENDING AND reservationExpiresAt in the future. ' +
      'The «Очікує оплати · N хв» mark (TASK-471). BNPL is included because it holds a ' +
      'timed reservation too and the auto-cancel worker acts on the same set.',
    example: true,
    required: false,
  })
  @IsOptional()
  @Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => {
    const raw = obj[key];
    if (raw === true || raw === 'true') return true;
    if (raw === false || raw === 'false') return false;
    return undefined;
  })
  @IsBoolean({ message: 'awaitingPayment must be true or false' })
  awaitingPayment?: boolean;

  @ApiProperty({
    description:
      'Filter to orders whose payment window has closed — the same triple as ' +
      '`awaitingPayment` with `reservationExpiresAt` in the past. The «Резерв сплив» mark ' +
      '(TASK-471). Deliberately a separate flag, not a tri-state: the two are opposite ' +
      'answers to the same question and an operator acts differently on each.',
    example: true,
    required: false,
  })
  @IsOptional()
  @Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => {
    const raw = obj[key];
    if (raw === true || raw === 'true') return true;
    if (raw === false || raw === 'false') return false;
    return undefined;
  })
  @IsBoolean({ message: 'reservationExpired must be true or false' })
  reservationExpired?: boolean;

  @ApiProperty({
    description:
      'Filter to open orders holding at least one line that can no longer be supplied — the ' +
      'product is deleted, unpublished or oversold, or the order lost its reservation to the ' +
      'TTL worker (TASK-470). Deep-link target of the dashboard «Недоступні позиції» tile, ' +
      'and the same predicate it counts.',
    example: true,
    required: false,
  })
  @IsOptional()
  @Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => {
    const raw = obj[key];
    if (raw === true || raw === 'true') return true;
    if (raw === false || raw === 'false') return false;
    return undefined;
  })
  @IsBoolean({ message: 'hasUnavailableItems must be true or false' })
  hasUnavailableItems?: boolean;

  @ApiProperty({
    description:
      'Filter to orders paid AFTER they were cancelled — still CANCELLED, payment PAID, with the ' +
      'PAID_AFTER_CANCEL history note (a late LiqPay success after the reservation lapsed). ' +
      'Deep-link target of the dashboard «Оплачено після скасування» tile and the same ' +
      'predicate it counts (TASK-352). The operator decides: revive the order or refund.',
    example: true,
    required: false,
  })
  @IsOptional()
  @Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => {
    const raw = obj[key];
    if (raw === true || raw === 'true') return true;
    if (raw === false || raw === 'false') return false;
    return undefined;
  })
  @IsBoolean({ message: 'paidAfterCancel must be true or false' })
  paidAfterCancel?: boolean;
}

/**
 * Query parameters for the admin order CSV export (TASK-425).
 *
 * The SAME filters as the list, minus pagination and sorting — the export is
 * "what I am currently looking at", not "this page of it", and a spreadsheet
 * sorts better than we do. Declared by subtraction from
 * {@link AdminOrderListQueryDto} rather than re-listed, so a filter added to the
 * list is exported by construction instead of by remembering to.
 *
 * The row cap is NOT a query parameter: it is the server's own memory guard, and
 * a caller raising it is exactly what the guard exists to prevent (see
 * `ORDER_EXPORT_MAX_ROWS` in the service).
 */
export class AdminOrderExportQueryDto extends OmitType(AdminOrderListQueryDto, [
  'page',
  'limit',
  'sortBy',
  'sortOrder',
] as const) {}
