import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { ReorderAttributeDefinitionsDto } from '../../attribute-definition/dto/reorder-attribute-definitions.dto';
import { ReorderBannersDto } from '../../banners/dto/reorder-banners.dto';
import { ReorderBlogCategoriesDto } from '../../blog/dto/reorder-blog-categories.dto';
import { ReorderCarouselsDto } from '../../carousels/dto/reorder-carousels.dto';
import { ReorderPickupPointsDto } from '../../delivery/dto/pickup-point-admin.dto';
import { ReorderDeviceBrandsDto } from '../../device/dto/reorder-device-brands.dto';
import { ReorderFaqItemsDto } from '../../faq/dto/reorder-faq-items.dto';
import { ReorderHomeBlocksDto } from '../../home-block/dto/reorder-home-blocks.dto';
import { ReorderPagesDto } from '../../pages/dto/reorder-pages.dto';

/**
 * Every flat reorder carries the order the tab LOADED (TASK-2606, after the home blocks'
 * TASK-2547): without it a second tab that only permuted the same rows would silently
 * overwrite the first one's order. A body without `expectedIds` is a 400 (the global
 * ValidationPipe), never a reorder applied blind.
 */
describe('flat reorder DTOs — expectedIds is required (TASK-2606)', () => {
  const A = '550e8400-e29b-41d4-a716-446655440001';
  const B = '550e8400-e29b-41d4-a716-446655440002';

  const dtos: [string, new () => object, Record<string, unknown>][] = [
    ['pages', ReorderPagesDto, {}],
    ['banners', ReorderBannersDto, { placement: 'HERO_SLIDE' }],
    ['FAQ', ReorderFaqItemsDto, {}],
    ['device brands', ReorderDeviceBrandsDto, {}],
    ['blog categories', ReorderBlogCategoriesDto, {}],
    ['carousels', ReorderCarouselsDto, {}],
    ['pickup points', ReorderPickupPointsDto, {}],
    ['category attributes', ReorderAttributeDefinitionsDto, {}],
    ['home blocks', ReorderHomeBlocksDto, {}],
  ];

  const invalidFields = (dto: new () => object, payload: object): string[] =>
    validateSync(plainToInstance(dto, payload), { whitelist: true }).map((e) => e.property);

  it.each(dtos)('%s: accepts orderedIds with the loaded order', (_name, dto, extra) => {
    expect(invalidFields(dto, { ...extra, orderedIds: [B, A], expectedIds: [A, B] })).toEqual([]);
  });

  it.each(dtos)('%s: rejects a body without expectedIds', (_name, dto, extra) => {
    expect(invalidFields(dto, { ...extra, orderedIds: [B, A] })).toEqual(['expectedIds']);
  });

  it.each(dtos)('%s: rejects an expectedIds that is not a list of ids', (_name, dto, extra) => {
    expect(invalidFields(dto, { ...extra, orderedIds: [A], expectedIds: ['nope'] })).toEqual([
      'expectedIds',
    ]);
  });
});
