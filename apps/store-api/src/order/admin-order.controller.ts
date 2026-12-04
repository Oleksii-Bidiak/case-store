import {
  Controller,
  Get,
  Post,
  Patch,
  Param,
  Query,
  Body,
  HttpCode,
  HttpStatus,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUser } from '../auth';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiParam,
  ApiProperty,
  ApiQuery,
  ApiProduces,
  ApiExtraModels,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { OrderStatus } from '@prisma/client';
import { OrderService } from './order.service';
import {
  OrderEntity,
  OrderItemEntity,
  OrderCustomerData,
  OrderStatusHistoryEntity,
  OrderCopyDraftEntity,
  ORDER_LINES_REFUSED_400,
  ORDER_LINES_REFUSED_409,
  OrderLinesRefusedErrorBody,
  ORDER_BALANCE_CHANGE_UNCONFIRMED_409,
  OrderBalanceChangeErrorBody,
} from './entities';
import {
  AdminOrderListQueryDto,
  UpdateOrderStatusDto,
  RefuseParcelDto,
  UpdateOrderDetailsDto,
  CreateManualOrderDto,
} from './dto';
// The export query narrows the list query and is declared beside it; it is not
// part of the module's DTO barrel because only this route ever names it.
import { AdminOrderExportQueryDto } from './dto/admin-order-list-query.dto';
import {
  CurrentActor,
  PermissionGuard,
  RequirePermission,
  type PermissionActor,
} from '../auth/permissions';

/**
 * Pagination metadata for paginated admin order lists.
 */
class AdminOrderPaginationMeta {
  @ApiProperty({ description: 'Total number of items', example: 42 })
  total!: number;

  @ApiProperty({ description: 'Current page (1-based)', example: 1 })
  page!: number;

  @ApiProperty({ description: 'Items per page', example: 10 })
  limit!: number;

  @ApiProperty({ description: 'Total number of pages', example: 5 })
  totalPages!: number;
}

/**
 * Response envelope for a paginated admin order list.
 *
 * Declared as a decorated class (not a bare interface) so Swagger emits a
 * schema and Orval generates a typed client hook for `GET /api/admin/orders`.
 */
class AdminOrderListResponse {
  @ApiProperty({ type: [OrderEntity], description: 'Orders for the current page (all users)' })
  data!: OrderEntity[];

  @ApiProperty({ type: AdminOrderPaginationMeta })
  meta!: AdminOrderPaginationMeta;
}

/**
 * Response envelope for a single order.
 *
 * Decorated class (not a bare interface) so Swagger emits a `{ data }` schema
 * matching the runtime payload, and Orval generates a typed client hook.
 */
class AdminOrderResponseEnvelope {
  @ApiProperty({ type: OrderEntity })
  data!: OrderEntity;
}

/**
 * The one-time buyer link that comes back with a freshly-created phone order
 * (TASK-484).
 *
 * It rides in `meta` rather than on the order because it is NOT a property of
 * the order: the order keeps only a SHA-256, and this string exists for the
 * duration of this response. Putting it on `OrderEntity` would invite the next
 * read path to expect it there, and every one of them would answer null.
 */
class AdminOrderCreatedMeta {
  @ApiProperty({
    description:
      'Absolute order-status link for the buyer, shown to the operator ONCE — the server ' +
      'keeps only its hash. Null when STORE_CLIENT_URL is unconfigured.',
    type: String,
    nullable: true,
    example: 'https://shop.example.com/orders/guest/2f1a…',
  })
  accessUrl!: string | null;
}

class AdminOrderCreatedResponseEnvelope {
  @ApiProperty({ type: OrderEntity })
  data!: OrderEntity;

  @ApiProperty({ type: AdminOrderCreatedMeta })
  meta!: AdminOrderCreatedMeta;
}

/**
 * A freshly issued order-access link (TASK-484).
 *
 * Same one-shot contract as {@link AdminOrderCreatedMeta}: this response is the
 * only place the raw token will ever appear, and issuing this one retired
 * whatever link the buyer had before.
 */
class AdminOrderAccessLink {
  @ApiProperty({
    description: 'Absolute order-status link for the buyer — shown once, never retrievable again',
    example: 'https://shop.example.com/orders/guest/2f1a…',
  })
  url!: string;

  @ApiProperty({
    description: 'When this link was issued; its expiry window is counted from here',
    example: '2026-09-14T10:15:30.000Z',
  })
  issuedAt!: Date;
}

class AdminOrderAccessLinkResponse {
  @ApiProperty({ type: AdminOrderAccessLink })
  data!: AdminOrderAccessLink;
}

/** Envelope for the «Створити копію» prefill (TASK-2048). */
class AdminOrderCopyDraftResponse {
  @ApiProperty({ type: OrderCopyDraftEntity })
  data!: OrderCopyDraftEntity;
}

/**
 * Response envelope for an order's status/payment-status history timeline
 * (TASK-251). Oldest-first list of {@link OrderStatusHistoryEntity} rows.
 */
class AdminOrderHistoryResponse {
  @ApiProperty({
    type: [OrderStatusHistoryEntity],
    description: 'Status/payment-status history for the order, oldest-first',
  })
  data!: OrderStatusHistoryEntity[];
}

/**
 * Response envelope for the transitions an order may currently make (TASK-332).
 *
 * `updatedAt` is part of the answer, not decoration: it is the optimistic-lock
 * token the client hands straight back on the follow-up PATCH, so read-decide-write
 * is guarded without a second round trip.
 */
class AdminOrderAllowedTransitions {
  @ApiProperty({ description: "The order's current status", enum: OrderStatus })
  current!: OrderStatus;

  @ApiProperty({
    description: 'Statuses the order may legally move to right now',
    enum: OrderStatus,
    isArray: true,
  })
  allowed!: OrderStatus[];

  @ApiProperty({
    description:
      "The order's current `updatedAt` — send it back as `expectedUpdatedAt` on the " +
      'status PATCH to detect a concurrent edit.',
    example: '2026-07-28T10:15:30.000Z',
  })
  updatedAt!: Date;
}

class AdminOrderAllowedTransitionsResponse {
  @ApiProperty({ type: AdminOrderAllowedTransitions })
  data!: AdminOrderAllowedTransitions;
}

/**
 * Orders per delivery method (TASK-648). All four keys are always present, 0
 * when nothing matches — the admin chips are fixed and read a missing key as
 * "unknown".
 */
class AdminOrderDeliveryMethodCounts {
  @ApiProperty({ example: 12 })
  NOVA_POSHTA!: number;

  @ApiProperty({ example: 3 })
  PICKUP!: number;

  @ApiProperty({ example: 0 })
  COURIER!: number;

  @ApiProperty({ example: 1 })
  OTHER!: number;
}

class AdminOrderFacetsData {
  @ApiProperty({
    type: AdminOrderDeliveryMethodCounts,
    description:
      'Orders per delivery method under every active filter EXCEPT `deliveryMethod` itself',
  })
  deliveryMethod!: AdminOrderDeliveryMethodCounts;
}

/** Response envelope for `GET /api/admin/orders/facets` (TASK-648). */
class AdminOrderFacetsResponse {
  @ApiProperty({ type: AdminOrderFacetsData })
  data!: AdminOrderFacetsData;
}

/**
 * Controller for admin order management endpoints.
 *
 * Admin endpoints (ADMIN role required):
 *   POST   /admin/orders                              — Operator-created (phone) order (341)
 *   GET    /admin/orders                              — List all orders across all users
 *   GET    /admin/orders/export                       — CSV of the current filter set (425)
 *   GET    /admin/orders/facets                       — Per-delivery-method counts (648)
 *   GET    /admin/orders/:orderId                     — Get any order by ID
 *   GET    /admin/orders/:orderId/allowed-transitions — Legal next statuses (TASK-332)
 *   PATCH  /admin/orders/:orderId                     — Waybill / internal notes (335, 336)
 *   PATCH  /admin/orders/:orderId/status              — Update an order's status
 *   (money — receipts, payouts, reversals — is AdminOrderMoneyController, R2 A3)
 *   POST   /admin/orders/:orderId/access-link         — Issue a new buyer link (TASK-484)
 *
 * Separate from the customer-facing {@link OrderController} (`/api/orders`),
 * which scopes every route to the authenticated user. Mirrors the
 * AdminCategoryController vs CategoryController split.
 */
@ApiTags('Admin Orders')
@ApiExtraModels(
  OrderEntity,
  OrderItemEntity,
  OrderCustomerData,
  OrderStatusHistoryEntity,
  AdminOrderListResponse,
  AdminOrderPaginationMeta,
  AdminOrderResponseEnvelope,
  AdminOrderHistoryResponse,
  AdminOrderAllowedTransitions,
  AdminOrderAllowedTransitionsResponse,
  AdminOrderCreatedMeta,
  AdminOrderCreatedResponseEnvelope,
  AdminOrderAccessLink,
  AdminOrderAccessLinkResponse,
  AdminOrderDeliveryMethodCounts,
  AdminOrderFacetsData,
  AdminOrderFacetsResponse,
)
@Controller('admin/orders')
@UseGuards(PermissionGuard)
@RequirePermission('orders:read')
export class AdminOrderController {
  constructor(private readonly orderService: OrderService) {}

  /**
   * GET /api/admin/orders
   *
   * Returns a paginated list of all orders across all users. Supports
   * filtering by status, user, and created-at date range. Admin-only.
   */
  @Get()
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'List all orders (admin)', operationId: 'adminOrderControllerFindAll' })
  @ApiQuery({
    name: 'sortBy',
    required: false,
    description: 'Sort field: createdAt | total | status',
  })
  @ApiQuery({ name: 'sortOrder', required: false, description: 'Sort order: asc | desc' })
  @ApiResponse({
    status: 200,
    description: 'Paginated list of orders',
    type: AdminOrderListResponse,
  })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async findAll(@Query() query: AdminOrderListQueryDto): Promise<AdminOrderListResponse> {
    const page = await this.orderService.adminGetAllOrders(query);
    return { data: page.items, meta: page.meta };
  }

  /**
   * POST /api/admin/orders
   *
   * Create an order on the customer's behalf — a phone order (TASK-341). Prices
   * come from the live catalogue, never from the request.
   */
  @Post()
  // Integration fix: WT-A wrote this route while WT-C was migrating the guards,
  // so it arrived carrying only the class-level `orders:read`. Creating an order
  // on someone's behalf — taking their money and their stock — is emphatically a
  // write, and inheriting a read permission would have handed it to every role
  // allowed merely to LOOK at orders.
  @RequirePermission('orders:write')
  @HttpCode(HttpStatus.CREATED)
  @ApiBearerAuth('access-token')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @ApiOperation({
    summary: 'Create an order on behalf of a customer (admin)',
    operationId: 'adminOrderControllerCreate',
  })
  @ApiResponse({
    status: 201,
    description: 'Order created; `meta.accessUrl` is the buyer link, returned once',
    type: AdminOrderCreatedResponseEnvelope,
  })
  @ApiResponse({
    status: 400,
    type: OrderLinesRefusedErrorBody,
    description:
      'No customer identified, or a DELIVERY_* refusal ' +
      '(method switched off, payment not admitted, NP without city ref, pickup point missing or ' +
      'inactive, shipping cost on a method other than OTHER). ' +
      ORDER_LINES_REFUSED_400,
  })
  @ApiResponse({
    status: 409,
    type: OrderLinesRefusedErrorBody,
    description:
      ORDER_LINES_REFUSED_409 + ' Also the copy refusals of `copyOfOrderId` (TASK-2048).',
  })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async create(
    @Body() dto: CreateManualOrderDto,
    // Recorded as the history row's changedBy: unlike a self-service order, this
    // one has an acting user, and that is the point of auditing manual orders.
    @CurrentUser('id') adminUserId: string,
  ): Promise<AdminOrderCreatedResponseEnvelope> {
    // TASK-484: `accessUrl` is the raw buyer link and this is its only
    // appearance — the operator copies it into the chat they took the order in,
    // or issues a new one later from the order card.
    const { order, accessUrl } = await this.orderService.adminCreateOrder(dto, adminUserId);

    return { data: order, meta: { accessUrl } };
  }

  /**
   * POST /api/admin/orders/:orderId/access-link
   *
   * Issue a fresh order-status link for the buyer, retiring the previous one
   * (TASK-484).
   *
   * There is no GET counterpart, and there cannot be: the database holds only
   * the SHA-256 of the token, so "show me the link again" is not a question the
   * server is able to answer. Issuing a new one is the only move, which is why
   * this is a POST and why the admin UI warns before calling it.
   *
   * `orders:write` rather than the class-level `orders:read`: it invalidates a
   * credential the customer is currently holding. The global `AuditInterceptor`
   * records the call because the route is permission-guarded and mutating — and
   * it records the ORDER id, never the token.
   *
   * Guest orders only (TASK-623): an order with a `userId` answers 409 — the
   * account holder reads it in their cabinet, and a 60-day bearer link pasted
   * into a chat would only widen who can read the address.
   */
  @Post(':orderId/access-link')
  @RequirePermission('orders:write')
  @HttpCode(HttpStatus.CREATED)
  @ApiBearerAuth('access-token')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @ApiOperation({
    summary: 'Issue a new buyer link for an order (admin)',
    operationId: 'adminOrderControllerIssueAccessLink',
  })
  @ApiParam({ name: 'orderId', description: 'Order UUID' })
  @ApiResponse({
    status: 201,
    description: 'A new link; the previous one stops working',
    type: AdminOrderAccessLinkResponse,
  })
  @ApiResponse({ status: 400, description: 'The storefront address is not configured' })
  @ApiResponse({ status: 403, description: 'Forbidden — orders:write required' })
  @ApiResponse({ status: 404, description: 'Order not found' })
  @ApiResponse({
    status: 409,
    description:
      'The order belongs to an account (userId is set) — links are issued for guest orders ' +
      'only; the customer sees the order in their account cabinet (TASK-623)',
  })
  async issueAccessLink(@Param('orderId') orderId: string): Promise<AdminOrderAccessLinkResponse> {
    return { data: await this.orderService.issueOrderAccessLink(orderId) };
  }

  /**
   * GET /api/admin/orders/export
   *
   * CSV of the orders matching the CURRENT filters (TASK-425) — the selection,
   * not the page. Capped at `ORDER_EXPORT_MAX_ROWS` newest-first rows; see the
   * service for why the cap exists and why it is not a query parameter.
   *
   * Declared BEFORE `:orderId`: routes match in declaration order, so the other
   * way round `/admin/orders/export` is read as an order whose id is "export"
   * and answers 404.
   *
   * Reading orders is the permission it needs — the class-level `orders:read` —
   * because that is exactly what it does. It is throttled separately from the
   * list: this is the one admin GET that can ask the database for thousands of
   * rows at once.
   */
  @Get('export')
  @ApiBearerAuth('access-token')
  @ApiProduces('text/csv')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @ApiOperation({
    summary: 'Export the filtered orders as CSV (admin)',
    operationId: 'adminOrderControllerExport',
  })
  @ApiResponse({
    status: 200,
    description: 'CSV of the filtered orders, newest first',
    content: { 'text/csv': { schema: { type: 'string' } } },
  })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async export(@Query() query: AdminOrderExportQueryDto, @Res() response: Response): Promise<void> {
    const csv = await this.orderService.adminExportOrdersCsv(query);

    response.setHeader('Content-Type', 'text/csv; charset=utf-8');
    response.setHeader('Content-Disposition', 'attachment; filename="orders.csv"');
    response.send(csv);
  }

  /**
   * GET /api/admin/orders/facets (TASK-648)
   *
   * Counts behind the delivery-method chips of the order list: the SAME query
   * as the list (it is the list's filter set that is being counted), answered
   * per method with every filter applied except the method filter itself.
   * Pagination/sort params are accepted and ignored, so the admin can pass its
   * list query through unchanged.
   *
   * Declared BEFORE `:orderId`, like `export` — otherwise "facets" is read as an
   * order id and answers 404. Class-level `orders:read`, same as the list.
   */
  @Get('facets')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Count the filtered orders per delivery method (admin)',
    operationId: 'adminOrderControllerFacets',
  })
  @ApiResponse({
    status: 200,
    description: 'Per-method counts; all four methods always present',
    type: AdminOrderFacetsResponse,
  })
  @ApiResponse({ status: 400, description: 'Invalid filter value' })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async facets(@Query() query: AdminOrderListQueryDto): Promise<AdminOrderFacetsResponse> {
    return { data: await this.orderService.adminGetOrderFacets(query) };
  }

  /**
   * GET /api/admin/orders/:orderId
   *
   * Returns any single order by ID (no ownership check). Admin-only.
   */
  @Get(':orderId')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Get order by ID (admin)', operationId: 'adminOrderControllerFindById' })
  @ApiParam({ name: 'orderId', description: 'Order UUID' })
  @ApiResponse({ status: 200, description: 'Order found', type: AdminOrderResponseEnvelope })
  @ApiResponse({ status: 404, description: 'Order not found' })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async findById(@Param('orderId') orderId: string): Promise<AdminOrderResponseEnvelope> {
    const order = await this.orderService.adminGetOrder(orderId);

    return { data: order };
  }

  /**
   * GET /api/admin/orders/:orderId/copy-draft
   *
   * «Створити копію» (TASK-2048): the prefill of `/orders/new?copyOf=<id>`.
   * `orders:write`, not the class-level read — it exists only to create an
   * order, and a role that cannot create one has no use for it.
   */
  @Get(':orderId/copy-draft')
  @RequirePermission('orders:write')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Prefill for «Створити копію» (admin)',
    operationId: 'adminOrderControllerGetCopyDraft',
  })
  @ApiParam({ name: 'orderId', description: 'Order UUID of the original' })
  @ApiResponse({
    status: 200,
    description:
      'Customer, delivery and lines at today’s price; `dropped` lists lines not copied whole',
    type: AdminOrderCopyDraftResponse,
  })
  @ApiResponse({ status: 403, description: 'Forbidden — orders:write required' })
  @ApiResponse({ status: 404, description: 'Order not found' })
  async getCopyDraft(@Param('orderId') orderId: string): Promise<AdminOrderCopyDraftResponse> {
    return { data: await this.orderService.adminGetCopyDraft(orderId) };
  }

  /**
   * GET /api/admin/orders/:orderId/history
   *
   * Returns the order's full status/payment-status change timeline, oldest-first
   * (TASK-251). Admin-only. 404 when the order does not exist / is soft-deleted.
   */
  @Get(':orderId/history')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Get order status history (admin)',
    operationId: 'adminOrderControllerGetHistory',
  })
  @ApiParam({ name: 'orderId', description: 'Order UUID' })
  @ApiResponse({
    status: 200,
    description: 'Order status/payment-status history (oldest-first)',
    type: AdminOrderHistoryResponse,
  })
  @ApiResponse({ status: 404, description: 'Order not found' })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async getHistory(@Param('orderId') orderId: string): Promise<AdminOrderHistoryResponse> {
    const data = await this.orderService.getOrderHistory(orderId);

    return { data };
  }

  /**
   * GET /api/admin/orders/:orderId/allowed-transitions
   *
   * The statuses this order may legally move to right now (TASK-332), so the
   * admin UI offers exactly those instead of "every status except the current
   * one" and letting the operator discover the truth from a 409.
   */
  @Get(':orderId/allowed-transitions')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'List legal next statuses for an order (admin)',
    operationId: 'adminOrderControllerGetAllowedTransitions',
  })
  @ApiParam({ name: 'orderId', description: 'Order UUID' })
  @ApiResponse({
    status: 200,
    description: 'Current status, the legal targets, and the optimistic-lock token',
    type: AdminOrderAllowedTransitionsResponse,
  })
  @ApiResponse({ status: 404, description: 'Order not found' })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async getAllowedTransitions(
    @Param('orderId') orderId: string,
  ): Promise<AdminOrderAllowedTransitionsResponse> {
    const data = await this.orderService.getAllowedTransitions(orderId);

    return { data };
  }

  /**
   * PATCH /api/admin/orders/:orderId/status
   *
   * Update an order's status. Admin-only. TASK-332: the transition is validated
   * against the server-side state machine — an illegal move is refused with 409
   * `ORDER_TRANSITION_INVALID` and appends nothing to the order's history.
   * `expectedUpdatedAt` (from the order or the allowed-transitions read) is
   * REQUIRED (TASK-2537): a concurrent edit by another admin is 409 `ORDER_STALE`.
   */
  @Patch(':orderId/status')
  @RequirePermission('orders:write')
  @ApiBearerAuth('access-token')
  // Admin-only state mutation; throttle to blunt scripted misuse even from an
  // authenticated admin token.
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @ApiOperation({
    summary: 'Update order status (admin)',
    operationId: 'adminOrderControllerUpdateStatus',
  })
  @ApiParam({ name: 'orderId', description: 'Order UUID' })
  @ApiResponse({
    status: 200,
    description: 'Order status updated',
    type: AdminOrderResponseEnvelope,
  })
  @ApiResponse({ status: 404, description: 'Order not found' })
  @ApiResponse({
    status: 409,
    description:
      'ORDER_TRANSITION_INVALID — the state machine forbids this move; ORDER_STALE — ' +
      'another admin changed this order first; or ORDER_REVIVE_REFUNDED_PAYMENT — the ' +
      'order cannot return to a live status while its payment is recorded as fully refunded',
  })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async updateStatus(
    @Param('orderId') orderId: string,
    @Body() dto: UpdateOrderStatusDto,
    // TASK-251: the acting admin is recorded as the history row's changedBy.
    @CurrentUser('id') adminUserId: string,
  ): Promise<AdminOrderResponseEnvelope> {
    const order = await this.orderService.updateStatus(orderId, dto.status, adminUserId, {
      // The DTO carries an ISO string on purpose (see its docblock); this is the
      // single, explicit conversion.
      expectedUpdatedAt: new Date(dto.expectedUpdatedAt),
      ...(dto.confirmUnpaidShipment !== undefined
        ? { confirmUnpaidShipment: dto.confirmUnpaidShipment }
        : {}),
    });

    return { data: order };
  }

  /**
   * POST /api/admin/orders/:orderId/parcel-returned
   *
   * «Посилку повернуто на склад» (TASK-2575): the refused parcel of an order cancelled
   * after shipment came back — credit its units to stock, exactly once. The detail's
   * `canReturnParcel` says when the button applies. The handler name is the audit
   * action (`order.returnParcelToStock`, «Журнал дій»).
   */
  @Post(':orderId/parcel-returned')
  @RequirePermission('orders:write')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Return a refused parcel to stock (admin)',
    operationId: 'adminOrderControllerReturnParcelToStock',
  })
  @ApiParam({ name: 'orderId', description: 'Order UUID' })
  @ApiResponse({
    status: 200,
    description: 'Stock credited; the order stays CANCELLED with restockedAt set',
    type: AdminOrderResponseEnvelope,
  })
  @ApiResponse({ status: 403, description: 'Forbidden — orders:write required' })
  @ApiResponse({ status: 404, description: 'Order not found' })
  @ApiResponse({
    status: 409,
    description:
      'ORDER_NOT_CANCELLED_AFTER_SHIPMENT — the order is not CANCELLED, or its cancel came ' +
      'before shipment (that cancel restocked it); ORDER_PARCEL_ALREADY_RETURNED — the stock ' +
      'was already credited; ORDER_HAS_RETURN — a return that is not REJECTED owns the units',
  })
  async returnParcelToStock(
    @Param('orderId') orderId: string,
    @CurrentUser('id') adminUserId: string,
  ): Promise<AdminOrderResponseEnvelope> {
    const order = await this.orderService.returnParcelToStock(orderId, adminUserId);

    return { data: order };
  }

  /**
   * POST /api/admin/orders/:orderId/parcel-refused
   *
   * «Відмова / не забрав» (TASK-2050): the buyer refused a shipped parcel or never
   * came for it. The order becomes CANCELLED with the reason stored on it; stock is
   * NOT returned here — «Посилку повернуто на склад» does that once the parcel is
   * back. The handler name is the audit action (`order.refuseParcel`, «Журнал дій»).
   */
  @Post(':orderId/parcel-refused')
  @RequirePermission('orders:write')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Mark a shipped parcel as refused or not picked up (admin)',
    operationId: 'adminOrderControllerRefuseParcel',
  })
  @ApiParam({ name: 'orderId', description: 'Order UUID' })
  @ApiResponse({
    status: 200,
    description:
      'Order cancelled with the refusal recorded; stock untouched, `parcelReturning` is true',
    type: AdminOrderResponseEnvelope,
  })
  @ApiResponse({ status: 400, description: 'Validation error — reason or version missing' })
  @ApiResponse({ status: 403, description: 'Forbidden — orders:write required' })
  @ApiResponse({ status: 404, description: 'Order not found' })
  @ApiResponse({
    status: 409,
    description:
      'ORDER_NOT_SHIPPED — only a SHIPPED order can be refused; ORDER_STALE — another ' +
      'admin changed this order first',
  })
  async refuseParcel(
    @Param('orderId') orderId: string,
    @Body() dto: RefuseParcelDto,
    @CurrentUser('id') adminUserId: string,
  ): Promise<AdminOrderResponseEnvelope> {
    const order = await this.orderService.refuseParcel(orderId, adminUserId, {
      reason: dto.reason,
      note: dto.note ?? null,
      // The DTO carries an ISO string on purpose (see its docblock); this is the
      // single, explicit conversion.
      expectedUpdatedAt: new Date(dto.expectedUpdatedAt),
    });

    return { data: order };
  }

  /**
   * PATCH /api/admin/orders/:orderId
   *
   * Update the operator-editable fields that are not part of the order's
   * lifecycle: the Nova Poshta waybill (TASK-335) and the internal notes
   * (TASK-336). Admin-only.
   *
   * Entering a waybill on an order that has already SHIPPED sends the customer
   * their tracking notice — the second half of the "mark it gone, then get the
   * number from the courier" workflow.
   */
  @Patch(':orderId')
  // Same integration fix as POST above: a write that landed inheriting the
  // class-level read permission.
  @RequirePermission('orders:write')
  @ApiBearerAuth('access-token')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @ApiOperation({
    summary:
      'Update order tracking number / internal notes / delivery (method, pickup point, agreed cost, address) (admin)',
    operationId: 'adminOrderControllerUpdateDetails',
  })
  @ApiParam({ name: 'orderId', description: 'Order UUID' })
  @ApiResponse({
    status: 200,
    description: 'Order updated',
    type: AdminOrderResponseEnvelope,
  })
  @ApiResponse({
    status: 400,
    description:
      'DELIVERY_* — method switched off, payment not admitted, NP without city ref, pickup point ' +
      'missing or inactive, or a shipping cost on a method other than OTHER; or a validation ' +
      'error (expectedUpdatedAt is required for every edit — TASK-2537)',
  })
  @ApiResponse({ status: 404, description: 'Order not found' })
  @ApiResponse({
    status: 409,
    type: OrderBalanceChangeErrorBody,
    description:
      'ORDER_STALE — another admin changed this order first; ORDER_DELIVERY_LOCKED — the order ' +
      'has shipped; ORDER_PAYMENT_IN_PROGRESS — a live LiqPay link blocks a re-price; ' +
      ORDER_BALANCE_CHANGE_UNCONFIRMED_409,
  })
  @ApiResponse({
    status: 403,
    description:
      'Forbidden — orders:write required; or ORDER_PRICE_CHANGE_FORBIDDEN (TASK-2375) — the ' +
      'edit changes the total of an order with money received, which needs payments:correct',
  })
  async updateDetails(
    @Param('orderId') orderId: string,
    @Body() dto: UpdateOrderDetailsDto,
    // TASK-1973: a shipping-cost change recomputes the balance, and a payment
    // status it moves is recorded against the operator who quoted it.
    @CurrentUser('id') adminUserId: string,
    // TASK-2375: re-pricing an order with money received needs payments:correct.
    @CurrentActor() actor: PermissionActor,
  ): Promise<AdminOrderResponseEnvelope> {
    // TASK-786: one service call — address, delivery, waybill and notes are one
    // edit with one version check and one write, so it lands whole or not at all.
    const order = await this.orderService.adminUpdateDetails(
      orderId,
      {
        // Only forward keys the caller actually sent: an absent key leaves the
        // field alone, an explicit null clears it.
        ...(dto.shippingAddress ? { shippingAddress: dto.shippingAddress } : {}),
        ...(dto.deliveryMethod ? { deliveryMethod: dto.deliveryMethod } : {}),
        ...(dto.pickupPointId ? { pickupPointId: dto.pickupPointId } : {}),
        ...(dto.shippingCost !== undefined ? { shippingCost: dto.shippingCost } : {}),
        ...(dto.trackingNumber !== undefined ? { trackingNumber: dto.trackingNumber } : {}),
        ...(dto.internalNotes !== undefined ? { internalNotes: dto.internalNotes } : {}),
      },
      {
        expectedUpdatedAt: new Date(dto.expectedUpdatedAt),
        changedBy: adminUserId,
        actor,
        ...(dto.confirmBalanceChange !== undefined
          ? { confirmBalanceChange: dto.confirmBalanceChange }
          : {}),
      },
    );

    return { data: order };
  }
}
