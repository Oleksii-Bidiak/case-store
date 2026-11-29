import { Test, TestingModule } from '@nestjs/testing';
import { PermissionGuard } from '../auth/permissions';
import { BlogController } from './blog.controller';
import { AdminBlogController } from './admin-blog.controller';
import { BlogService } from './blog.service';
import { PreviewTokenService } from '../preview-token';

const serviceMock = {
  findAll: jest.fn(),
  findAllCategories: jest.fn(),
  findPublishedBySlug: jest.fn(),
  suggest: jest.fn(),
  findAllAdmin: jest.fn(),
  findByIdAdmin: jest.fn(),
  create: jest.fn(),
  update: jest.fn(),
  publish: jest.fn(),
  unpublish: jest.fn(),
  delete: jest.fn(),
  findCategoryById: jest.fn(),
  createCategory: jest.fn(),
  updateCategory: jest.fn(),
  deleteCategory: jest.fn(),
};

describe('Blog controllers', () => {
  let publicCtrl: BlogController;
  let adminCtrl: AdminBlogController;

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      controllers: [BlogController, AdminBlogController],
      providers: [
        { provide: BlogService, useValue: serviceMock },
        // No preview token on these requests (TASK-668).
        { provide: PreviewTokenService, useValue: { validScope: () => Promise.resolve(null) } },
      ],
    })
      .overrideGuard(PermissionGuard)
      .useValue({ canActivate: () => true })
      .compile();

    publicCtrl = module.get(BlogController);
    adminCtrl = module.get(AdminBlogController);
  });

  describe('public', () => {
    it('findAll builds the paginated { data, meta } envelope from the service page', async () => {
      const posts = [{ id: 'p1' }];
      const meta = { total: 1, page: 1, limit: 9, totalPages: 1 };
      serviceMock.findAll.mockResolvedValue({ items: posts, meta });

      const result = await publicCtrl.findAll({ page: 1, limit: 9 });

      expect(result).toEqual({ data: posts, meta });
      expect(serviceMock.findAll).toHaveBeenCalled();
    });

    it('findCategories wraps the list in a data envelope', async () => {
      serviceMock.findAllCategories.mockResolvedValue([{ slug: 'guides' }]);

      const result = await publicCtrl.findCategories();

      expect(result).toEqual({ data: [{ slug: 'guides' }] });
    });

    it('suggest forwards q and limit and wraps the rows in a data envelope (TASK-543)', async () => {
      const rows = [{ id: 'p1', slug: 's', title: 'T', coverImageUrl: null }];
      serviceMock.suggest.mockResolvedValue(rows);

      const result = await publicCtrl.suggest({ q: 'чохол', limit: 3 });

      expect(result).toEqual({ data: rows });
      expect(serviceMock.suggest).toHaveBeenCalledWith('чохол', 3);
    });

    it('findBySlug wraps the post in a data envelope', async () => {
      serviceMock.findPublishedBySlug.mockResolvedValue({ slug: 'x' });

      const result = await publicCtrl.findBySlug('x', undefined, {
        setHeader: jest.fn(),
      } as unknown as Parameters<BlogController['findBySlug']>[2]);

      expect(result).toEqual({ data: { slug: 'x' } });
      expect(serviceMock.findPublishedBySlug).toHaveBeenCalledWith('x');
    });
  });

  describe('admin', () => {
    it('create delegates to the service and wraps the post', async () => {
      serviceMock.create.mockResolvedValue({ id: 'p1' });

      const result = await adminCtrl.create({
        title: 'T',
        excerpt: 'e',
        content: '<p>x</p>',
        categoryId: 'c1',
        authorName: 'A',
      });

      expect(result).toEqual({ data: { id: 'p1' } });
    });

    it('publish delegates to the service', async () => {
      serviceMock.publish.mockResolvedValue({ id: 'p1' });

      const result = await adminCtrl.publish('p1', {
        expectedUpdatedAt: '2026-01-01T00:00:00.000Z',
      });

      expect(result).toEqual({ data: { id: 'p1' } });
      expect(serviceMock.publish).toHaveBeenCalledWith('p1', '2026-01-01T00:00:00.000Z');
    });

    it('deleteCategory delegates to the service', async () => {
      serviceMock.deleteCategory.mockResolvedValue(undefined);

      await adminCtrl.deleteCategory('c1');

      expect(serviceMock.deleteCategory).toHaveBeenCalledWith('c1');
    });
  });
});
