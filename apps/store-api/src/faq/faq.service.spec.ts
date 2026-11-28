import { Test, TestingModule } from '@nestjs/testing';
import { NotFoundException } from '@nestjs/common';
import { FaqRepository } from './faq.repository';
import { FaqService } from './faq.service';
import { FaqItemEntity } from './entities';
import { RevalidationNotifier } from '../publishing';
import { ReorderNotFoundError, ReorderStaleError } from '../common/reorder';

/** TASK-2537: every admin edit echoes the `updatedAt` its form loaded. */
const LOADED_AT = '2026-01-01T00:00:00.000Z';

const mockFaq = {
  id: 'faq-uuid-1',
  question: 'Скільки коштує доставка?',
  answer: 'Безкоштовно від 1 000 ₴.',
  sortOrder: 0,
  isActive: true,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
};

const repositoryMock = {
  findAllActive: jest.fn(),
  findAllAdmin: jest.fn(),
  findById: jest.fn(),
  create: jest.fn(),
  update: jest.fn(),
  delete: jest.fn(),
  reorderAll: jest.fn(),
};

const revalidationMock = {
  revalidate: jest.fn(),
};

describe('FaqService', () => {
  let service: FaqService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        FaqService,
        { provide: FaqRepository, useValue: repositoryMock },
        { provide: RevalidationNotifier, useValue: revalidationMock },
      ],
    }).compile();

    service = module.get<FaqService>(FaqService);
    jest.clearAllMocks();
    revalidationMock.revalidate.mockResolvedValue(undefined);
  });

  describe('findAllActive', () => {
    it('maps active items into entities', async () => {
      repositoryMock.findAllActive.mockResolvedValue([mockFaq]);

      const result = await service.findAllActive();

      expect(result).toHaveLength(1);
      expect(result[0]).toBeInstanceOf(FaqItemEntity);
      expect(result[0].question).toBe('Скільки коштує доставка?');
    });
  });

  describe('findAllAdmin', () => {
    it('maps all items into entities', async () => {
      repositoryMock.findAllAdmin.mockResolvedValue({ items: [mockFaq], total: 1 });

      const result = await service.findAllAdmin();

      expect(result.items[0]).toBeInstanceOf(FaqItemEntity);
    });

    // TASK-357: an unpaginated read still reports a truthful count.
    it('reports the whole list as one page when page/limit are omitted', async () => {
      repositoryMock.findAllAdmin.mockResolvedValue({ items: [mockFaq], total: 1 });

      const result = await service.findAllAdmin({});

      expect(result.meta).toEqual({ total: 1, page: 1, limit: 1, totalPages: 1 });
    });

    it('forwards pagination and search, and reports the page the caller asked for', async () => {
      repositoryMock.findAllAdmin.mockResolvedValue({ items: [mockFaq], total: 25 });

      const result = await service.findAllAdmin({ page: 3, limit: 10, search: 'достав' });

      expect(repositoryMock.findAllAdmin).toHaveBeenCalledWith({
        page: 3,
        limit: 10,
        search: 'достав',
      });
      expect(result.meta).toEqual({ total: 25, page: 3, limit: 10, totalPages: 3 });
    });
  });

  describe('findById', () => {
    it('returns the entity when found', async () => {
      repositoryMock.findById.mockResolvedValue(mockFaq);

      const result = await service.findById('faq-uuid-1');

      expect(result).toBeInstanceOf(FaqItemEntity);
      expect(result.id).toBe('faq-uuid-1');
    });

    it('throws NotFoundException when missing', async () => {
      repositoryMock.findById.mockResolvedValue(null);

      await expect(service.findById('ghost')).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('create', () => {
    it('creates, maps the entity, and revalidates the faq tag', async () => {
      repositoryMock.create.mockResolvedValue(mockFaq);

      const result = await service.create({ question: 'Q', answer: 'A' });

      expect(repositoryMock.create).toHaveBeenCalledWith({
        question: 'Q',
        answer: 'A',
        sortOrder: undefined,
        isActive: undefined,
      });
      expect(revalidationMock.revalidate).toHaveBeenCalledWith({ tags: ['faq'] });
      expect(result).toBeInstanceOf(FaqItemEntity);
    });
  });

  describe('update', () => {
    it('updates an existing item and revalidates the faq tag', async () => {
      repositoryMock.findById.mockResolvedValue(mockFaq);
      repositoryMock.update.mockResolvedValue({ ...mockFaq, isActive: false });

      const result = await service.update('faq-uuid-1', { isActive: false }, LOADED_AT);

      expect(repositoryMock.update).toHaveBeenCalledWith(
        'faq-uuid-1',
        {
          question: undefined,
          answer: undefined,
          sortOrder: undefined,
          isActive: false,
        },
        LOADED_AT,
      );
      expect(revalidationMock.revalidate).toHaveBeenCalledWith({ tags: ['faq'] });
      expect(result.isActive).toBe(false);
    });

    it('throws NotFoundException when the item is missing (no revalidate)', async () => {
      repositoryMock.findById.mockResolvedValue(null);

      await expect(service.update('ghost', { question: 'X' }, LOADED_AT)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(repositoryMock.update).not.toHaveBeenCalled();
      expect(revalidationMock.revalidate).not.toHaveBeenCalled();
    });
  });

  describe('remove', () => {
    it('deletes an existing item, revalidates, and returns the id', async () => {
      repositoryMock.findById.mockResolvedValue(mockFaq);
      repositoryMock.delete.mockResolvedValue(mockFaq);

      const result = await service.remove('faq-uuid-1');

      expect(repositoryMock.delete).toHaveBeenCalledWith('faq-uuid-1');
      expect(revalidationMock.revalidate).toHaveBeenCalledWith({ tags: ['faq'] });
      expect(result).toEqual({ id: 'faq-uuid-1' });
    });

    it('throws NotFoundException when the item is missing (no delete)', async () => {
      repositoryMock.findById.mockResolvedValue(null);

      await expect(service.remove('ghost')).rejects.toBeInstanceOf(NotFoundException);
      expect(repositoryMock.delete).not.toHaveBeenCalled();
      expect(revalidationMock.revalidate).not.toHaveBeenCalled();
    });
  });

  // ─── reorder (TASK-428) ────────────────────────────────────────────────────

  describe('reorder', () => {
    it('returns the refreshed COMPLETE list with meta, and revalidates the faq tag', async () => {
      repositoryMock.reorderAll.mockResolvedValue({ items: [mockFaq], total: 1 });

      const result = await service.reorder({
        orderedIds: ['faq-uuid-1'],
        expectedIds: ['faq-uuid-1'],
      });

      expect(repositoryMock.reorderAll).toHaveBeenCalledWith(['faq-uuid-1'], ['faq-uuid-1']);
      expect(result.items[0]).toBeInstanceOf(FaqItemEntity);
      // The unpaginated shape: one page holding everything (the panel writes this
      // response straight into the list query's cache).
      expect(result.meta).toEqual({ total: 1, page: 1, limit: 1, totalPages: 1 });
      expect(revalidationMock.revalidate).toHaveBeenCalledWith({ tags: ['faq'] });
    });

    it('maps REORDER_STALE onto 409 with the stable code on the wire', async () => {
      repositoryMock.reorderAll.mockRejectedValue(new ReorderStaleError());

      await expect(
        service.reorder({ orderedIds: ['faq-uuid-1'], expectedIds: ['faq-uuid-1'] }),
      ).rejects.toMatchObject({
        status: 409,
        response: { error: 'REORDER_STALE' },
      });
      expect(revalidationMock.revalidate).not.toHaveBeenCalled();
    });

    it('maps REORDER_NOT_FOUND onto 404 with the stable code on the wire', async () => {
      repositoryMock.reorderAll.mockRejectedValue(new ReorderNotFoundError());

      await expect(
        service.reorder({ orderedIds: ['ghost'], expectedIds: ['ghost'] }),
      ).rejects.toMatchObject({
        status: 404,
        response: { error: 'REORDER_NOT_FOUND' },
      });
    });
  });
});
