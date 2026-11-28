import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateHomeBlockDto } from './create-home-block.dto';
import { UpdateHomeBlockDto } from './update-home-block.dto';
import { ReorderHomeBlocksDto } from './reorder-home-blocks.dto';

// Mirrors the global ValidationPipe behaviour from `main.ts`.
const UUID = '550e8400-e29b-41d4-a716-446655440000';
const UUID2 = '550e8400-e29b-41d4-a716-446655440001';

const errorsOf = async (body: Record<string, unknown>) =>
  (
    await validate(plainToInstance(CreateHomeBlockDto, body, { enableImplicitConversion: true }))
  ).map((error) => error.property);

describe('CreateHomeBlockDto — fields per type (TASK-661)', () => {
  it('accepts a CAROUSEL block with a carouselId', async () => {
    expect(await errorsOf({ type: 'CAROUSEL', carouselId: UUID })).toEqual([]);
  });

  it('requires carouselId for CAROUSEL', async () => {
    expect(await errorsOf({ type: 'CAROUSEL' })).toContain('carouselId');
  });

  it('rejects title and tabs on a CAROUSEL block', async () => {
    const errors = await errorsOf({ type: 'CAROUSEL', carouselId: UUID, title: 'X', tabs: [UUID] });
    expect(errors).toEqual(expect.arrayContaining(['title', 'tabs']));
  });

  it('accepts a TABS block with a title and tabs', async () => {
    expect(await errorsOf({ type: 'TABS', title: 'Аксесуари', tabs: [UUID, UUID2] })).toEqual([]);
  });

  it('requires title and at least one tab for TABS', async () => {
    expect(await errorsOf({ type: 'TABS' })).toEqual(expect.arrayContaining(['title', 'tabs']));
    expect(await errorsOf({ type: 'TABS', title: 'X', tabs: [] })).toContain('tabs');
    expect(await errorsOf({ type: 'TABS', title: '   ', tabs: [UUID] })).toContain('title');
  });

  it('rejects carouselId on a TABS block and a repeated tab', async () => {
    expect(await errorsOf({ type: 'TABS', title: 'X', tabs: [UUID], carouselId: UUID })).toContain(
      'carouselId',
    );
    expect(await errorsOf({ type: 'TABS', title: 'X', tabs: [UUID, UUID] })).toContain('tabs');
  });

  it('refuses to create a singleton type', async () => {
    expect(await errorsOf({ type: 'HERO' })).toContain('type');
  });

  it('accepts an optional non-negative position', async () => {
    expect(await errorsOf({ type: 'CAROUSEL', carouselId: UUID, position: 0 })).toEqual([]);
    expect(await errorsOf({ type: 'CAROUSEL', carouselId: UUID, position: -1 })).toContain(
      'position',
    );
  });
});

/** TASK-2537: every edit carries the `updatedAt` its dialog loaded. */
const LOADED_AT = '2026-11-28T10:15:30.123Z';

/** Validate an edit WITHOUT adding the token — what a client that forgets it sends. */
const rawUpdateErrorsOf = async (body: Record<string, unknown>) =>
  (
    await validate(plainToInstance(UpdateHomeBlockDto, body, { enableImplicitConversion: true }))
  ).map((error) => error.property);

const updateErrorsOf = (body: Record<string, unknown>) =>
  rawUpdateErrorsOf({ expectedUpdatedAt: LOADED_AT, ...body });

const FUTURE = '2099-01-01T09:00:00.000Z';

// TASK-2547: the order the tab loaded is what lets the server refuse a second tab's save.
describe('ReorderHomeBlocksDto — expectedIds', () => {
  const reorderErrorsOf = async (body: Record<string, unknown>) =>
    (await validate(plainToInstance(ReorderHomeBlocksDto, body))).map((error) => error.property);

  it('accepts orderedIds with the loaded order', async () => {
    expect(
      await reorderErrorsOf({ orderedIds: [UUID2, UUID], expectedIds: [UUID, UUID2] }),
    ).toEqual([]);
  });

  it('requires expectedIds', async () => {
    expect(await reorderErrorsOf({ orderedIds: [UUID] })).toEqual(['expectedIds']);
  });

  it('rejects a non-UUID or oversized expectedIds', async () => {
    expect(await reorderErrorsOf({ orderedIds: [UUID], expectedIds: ['nope'] })).toEqual([
      'expectedIds',
    ]);
    expect(
      await reorderErrorsOf({ orderedIds: [UUID], expectedIds: Array(501).fill(UUID) }),
    ).toEqual(['expectedIds']);
  });
});

describe('UpdateHomeBlockDto', () => {
  it('accepts an empty body and partial fields', async () => {
    expect(await updateErrorsOf({})).toEqual([]);
    expect(await updateErrorsOf({ status: 'DRAFT' })).toEqual([]);
    expect(await updateErrorsOf({ tabs: [] })).toContain('tabs');
  });

  // W1: `@IsOptional()` treated `null` as "absent" — `{ tabs: null }` answered 500.
  it.each(['carouselId', 'title', 'tabs', 'status', 'scheduledAt'])(
    'rejects null for %s',
    async (field) => {
      expect(await updateErrorsOf({ [field]: null })).toContain(field);
    },
  );

  // S3: a date without SCHEDULED used to be dropped silently.
  it('accepts scheduledAt only together with status SCHEDULED', async () => {
    expect(await updateErrorsOf({ status: 'SCHEDULED', scheduledAt: FUTURE })).toEqual([]);
    expect(await updateErrorsOf({ scheduledAt: FUTURE })).toContain('scheduledAt');
    expect(await updateErrorsOf({ status: 'DRAFT', scheduledAt: FUTURE })).toContain('scheduledAt');
    expect(await updateErrorsOf({ status: 'PUBLISHED', scheduledAt: FUTURE })).toContain(
      'scheduledAt',
    );
  });
});

describe('CreateHomeBlockDto — null and schedule (TASK-661)', () => {
  const carouselBlock = { type: 'CAROUSEL', carouselId: UUID };

  it.each(['position', 'status', 'scheduledAt'])('rejects null for %s', async (field) => {
    expect(await errorsOf({ ...carouselBlock, [field]: null })).toContain(field);
  });

  it('rejects null for carouselId, title and tabs', async () => {
    expect(await errorsOf({ type: 'CAROUSEL', carouselId: null })).toContain('carouselId');
    expect(await errorsOf({ type: 'TABS', title: null, tabs: [UUID] })).toContain('title');
    expect(await errorsOf({ type: 'TABS', title: 'X', tabs: null })).toContain('tabs');
  });

  it('accepts scheduledAt only together with status SCHEDULED', async () => {
    expect(await errorsOf({ ...carouselBlock, status: 'SCHEDULED', scheduledAt: FUTURE })).toEqual(
      [],
    );
    expect(await errorsOf({ ...carouselBlock, scheduledAt: FUTURE })).toContain('scheduledAt');
    expect(await errorsOf({ ...carouselBlock, status: 'DRAFT', scheduledAt: FUTURE })).toContain(
      'scheduledAt',
    );
  });
});

/**
 * TASK-2537 / TASK-1906: the edit carries the `updatedAt` its dialog loaded, and it is
 * REQUIRED — an optional token would let any client that forgets it overwrite silently.
 * A missing or malformed one is a 400 naming the field, before the service is reached.
 */
describe('UpdateHomeBlockDto — the stale-write token is required (TASK-2537)', () => {
  it('refuses an edit without expectedUpdatedAt, or with a malformed one', async () => {
    expect(await rawUpdateErrorsOf({ title: 'Аксесуари' })).toEqual(['expectedUpdatedAt']);
    expect(await rawUpdateErrorsOf({ title: 'Аксесуари', expectedUpdatedAt: 'yesterday' })).toEqual(
      ['expectedUpdatedAt'],
    );
  });

  it('accepts the updatedAt the read handed out', async () => {
    expect(await updateErrorsOf({ tabs: [UUID, UUID2] })).toEqual([]);
  });
});
