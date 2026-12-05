import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateBy,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { DeliveryMethod, PaymentMethod } from '@prisma/client';
import { AddressDto } from './address.dto';
import { GuestContactDto } from './guest-contact.dto';

/**
 * Contact details for an order the OPERATOR takes over the phone (TASK-426).
 *
 * ── What differs from {@link GuestContactDto}, and only that ──────────────────
 * EMAIL IS OPTIONAL HERE. Everything else — the phone rule, the name rule, the
 * normalisation — is inherited, so the two paths cannot drift apart.
 *
 * A self-service guest checkout genuinely needs the address: the confirmation
 * letter carries the order-status link, which is the buyer's ONLY way back to
 * their order. An operator taking an order by phone has the customer on the line
 * and often has no email at all, and demanding one produced exactly the outcome
 * the field was meant to prevent — a made-up address, or no order. The phone
 * number is what the courier dials and is therefore the required contact here.
 *
 * ── Why a subclass rather than loosening the public DTO ────────────────────────
 * `GuestContactDto` is the PUBLIC guest-checkout contract. Making `email`
 * optional there would let a shopper place an order we can never send a status
 * link for, silently, and the storefront could not even tell them why their
 * confirmation never arrived. So the manual path narrows its own copy instead.
 *
 * ── Why the property type still says `string` ──────────────────────────────────
 * `ManualOrderParams.guest` (`order/order.types.ts`) is a `GuestContact`, whose
 * `email` is `string` because the guest-CHECKOUT path truly requires one. At
 * runtime this field may be absent; `Order.guestEmail` is nullable
 * (`guest_email String?`), so Prisma writes NULL and nothing downstream reads it
 * for a manual order (no confirmation mail is enqueued for one). Widening
 * `GuestContact.email` instead would push `string | undefined` into the
 * guest-checkout code that hashes the access token and addresses the letter,
 * where the email is not optional at all.
 */
export class ManualOrderContactDto extends GuestContactDto {
  @ApiProperty({
    description:
      'Email, if the customer has one. OPTIONAL on an operator-created order (TASK-426) — ' +
      'unlike guest checkout, where it carries the order-status link. Validated when present.',
    required: false,
    example: 'olena@example.com',
    maxLength: 254,
  })
  // An operator's empty field arrives as `''`, which @IsOptional does NOT skip
  // (it skips null/undefined only) — so `''` would fail @IsEmail and 400 an order
  // whose customer simply has no email. Mapped to undefined, i.e. "not given".
  // The inherited trim/lowercase transform also runs; both are order-independent.
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' && value.trim() === '' ? undefined : value,
  )
  @IsOptional()
  email!: string;
}

/** One line of an operator-created order (TASK-341). */
export class ManualOrderItemDto {
  @ApiProperty({ description: 'Product to sell', format: 'uuid' })
  @IsUUID('loose')
  productId!: string;

  @ApiProperty({ description: 'How many units', minimum: 1, example: 1 })
  @IsInt()
  @Min(1)
  quantity!: number;
}

/**
 * An order the operator places on the customer's behalf — a phone order
 * (TASK-341).
 *
 * There is deliberately NO price field. An operator-created order is still a sale
 * at the shop's price; accepting a price here would make every discount a matter
 * of whoever happens to be on the phone, and would leave no record that a
 * discount was even given.
 */
export class CreateManualOrderDto {
  @ApiProperty({
    description:
      'Existing customer account this order belongs to. Omit for a walk-in, and supply ' +
      '`contact` instead.',
    required: false,
    format: 'uuid',
  })
  @IsOptional()
  @IsUUID('loose')
  userId?: string;

  @ApiProperty({
    description:
      'Contact details when there is no account. Required unless `userId` is given — an order ' +
      'nobody can be reached about is not a sale. Phone is required, email optional ' +
      '(TASK-426): see ManualOrderContactDto.',
    type: ManualOrderContactDto,
    required: false,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => ManualOrderContactDto)
  contact?: ManualOrderContactDto;

  @ApiProperty({ description: 'Where the parcel goes', type: AddressDto })
  @ValidateNested()
  @Type(() => AddressDto)
  shippingAddress!: AddressDto;

  @ApiProperty({ description: 'Lines to sell', type: [ManualOrderItemDto] })
  @IsArray()
  @ArrayMinSize(1, { message: 'An order must contain at least one item' })
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => ManualOrderItemDto)
  items!: ManualOrderItemDto[];

  @ApiProperty({
    description:
      'How the customer will pay. BANK_TRANSFER («Переказ на рахунок ФОП») is admin-only — ' +
      'any delivery method admits it here, the storefront checkout never does; it carries no ' +
      'reservation deadline. The money is recorded on the order (POST …/money/in).',
    enum: PaymentMethod,
    required: false,
    default: PaymentMethod.ON_DELIVERY,
  })
  @IsOptional()
  @IsEnum(PaymentMethod)
  paymentMethod?: PaymentMethod;

  /**
   * How the phone order is delivered (TASK-1973). Optional for backward
   * compatibility: absent, it is read off the address exactly as before —
   * `npCityRef` → NOVA_POSHTA, otherwise OTHER.
   */
  @ApiPropertyOptional({
    description:
      'Delivery method (TASK-1973). Omitted → derived from the address: ' +
      'shippingAddress.npCityRef present → NOVA_POSHTA, otherwise OTHER. Refused (400) when the ' +
      'method is switched off in the delivery settings, a PICKUP has no active pickupPointId, a ' +
      'NOVA_POSHTA has no npCityRef, or the admin delivery × payment matrix forbids the payment ' +
      'method. Nova Poshta is paid by the buyer at the branch and is never added to the total ' +
      '(B-13); PICKUP is free; COURIER uses the flat courier price.',
    enum: DeliveryMethod,
    enumName: 'DeliveryMethod',
  })
  @IsOptional()
  @IsEnum(DeliveryMethod)
  deliveryMethod?: DeliveryMethod;

  @ApiPropertyOptional({
    description:
      'Pickup point id (an active one, from GET /api/delivery/methods). Required for PICKUP; ' +
      'ignored for every other method.',
    format: 'uuid',
  })
  @IsOptional()
  @IsUUID('loose', { message: 'pickupPointId must be a valid UUID' })
  pickupPointId?: string;

  /**
   * The shipping cost the operator agreed with the customer — «Інша доставка»
   * only (TASK-1019). Unlike item prices this IS the operator's to set: OTHER
   * has no tariff, and the alternative is the «уточнить оператор» placeholder.
   */
  @ApiPropertyOptional({
    description:
      'Agreed shipping cost, UAH (0–100000, at most 2 decimals). Allowed ONLY with ' +
      'deliveryMethod OTHER (400 DELIVERY_SHIPPING_COST_NOT_ALLOWED otherwise); added to the ' +
      'total. Omitted on an OTHER order → booked 0 and flagged «to be quoted» ' +
      '(shippingAddress.shippingCostPending).',
    example: 150,
    minimum: 0,
    maximum: 100000,
  })
  // Not @IsOptional: it skips null too, and a null cost would book an OTHER
  // order at 0 ₴ WITHOUT the «to be quoted» flag. Only an ABSENT key is skipped.
  @ValidateIf((o: CreateManualOrderDto) => o.shippingCost !== undefined)
  @IsNumber({ maxDecimalPlaces: 2, allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(100000)
  shippingCost?: number;

  @ApiProperty({ description: 'Notes shown to the customer', required: false, maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;

  @ApiProperty({ description: 'Operator-only notes', required: false, maxLength: 2000 })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  internalNotes?: string;

  /**
   * «Створити копію» (TASK-2048): the order this one copies. The copy links back
   * to it, and money the original holds moves over as «Залік» once it is
   * cancelled (here, or before).
   */
  @ApiPropertyOptional({
    description:
      'TASK-2048 «Створити копію»: the order this one is a copy of (404 if unknown). The new ' +
      'order links to it (`copiedFromId`). When the original is cancelled — by `cancelOriginal` ' +
      'or already — what it holds (paid − refunded), capped by the new total, moves over as a ' +
      'pair of OFFSET money entries. Prices still come from the catalogue; no promo is copied.',
    format: 'uuid',
  })
  @IsOptional()
  @IsUUID('loose', { message: 'copyOfOrderId must be a valid UUID' })
  copyOfOrderId?: string;

  @ApiPropertyOptional({
    description:
      'With `copyOfOrderId`: cancel the original in the SAME transaction («Скасувати #старе — ' +
      'замінено»), releasing its stock before the copy reserves — so the last unit can move to ' +
      'the copy. 409 ORDER_COPY_ORIGINAL_NOT_CANCELLABLE when the original is no longer ' +
      'PENDING/CONFIRMED/PROCESSING. Refused (400) without `copyOfOrderId`.',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  @ValidateBy({
    name: 'cancelNeedsCopy',
    validator: {
      validate: (value: unknown, args) =>
        value !== true || Boolean((args?.object as CreateManualOrderDto).copyOfOrderId),
      defaultMessage: () => 'cancelOriginal needs copyOfOrderId',
    },
  })
  cancelOriginal?: boolean;

  /**
   * «Заміна із заліком» (TASK-2049): the return this order replaces the goods
   * of. The return's credit pays for it as «Залік»; a replacement is not a copy,
   * so the two origins exclude each other.
   */
  @ApiPropertyOptional({
    description:
      'TASK-2049 «Заміна із заліком»: the return this order replaces the goods of (404 ' +
      'RETURN_NOT_FOUND if unknown). The return must be decided REPLACEMENT and be APPROVED or ' +
      'RECEIVED (409 RETURN_NOT_REPLACEABLE), have no replacement yet (409 ' +
      'RETURN_REPLACEMENT_EXISTS), and the order must keep the customer of the original (409 ' +
      'ORDER_COPY_CUSTOMER_CHANGED). What the return still owes (credit − paid out), capped by ' +
      'what the original holds, moves over as a pair of OFFSET money entries: equal to the new ' +
      'total → PAID; less → PARTIALLY_PAID, the rest is an ordinary debt; more → 409 ' +
      'REPLACEMENT_CHEAPER_UNSUPPORTED. Refused (400) together with `copyOfOrderId` or ' +
      '`cancelOriginal`.',
    format: 'uuid',
  })
  @IsOptional()
  @IsUUID('loose', { message: 'replacementOfReturnId must be a valid UUID' })
  @ValidateBy({
    name: 'replacementExcludesCopy',
    validator: {
      validate: (_value: unknown, args) => {
        const body = args?.object as CreateManualOrderDto;
        return !body.copyOfOrderId && body.cancelOriginal !== true;
      },
      defaultMessage: () =>
        'replacementOfReturnId cannot be combined with copyOfOrderId or cancelOriginal',
    },
  })
  replacementOfReturnId?: string;
}
