import { HttpException } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { PublishStatus } from '@prisma/client';
import { randomUUID } from 'crypto';
import { BlogRepository } from '../src/blog/blog.repository';
import { BlogService } from '../src/blog/blog.service';
import { PrismaService } from '../src/prisma';
import { SlugRedirectRepository } from '../src/slug-redirect';

/**
 * The blog editors from two admin tabs (TASK-2537) — the REAL service and repository
 * against a REAL Postgres: posts and blog categories. Both operators load, A saves, B
 * saves what B loaded → 409 STALE_WRITE and A's data stays; a stale post save neither
 * records a slug redirect nor re-links the author.
 *
 * Requires an isolated `*_test` database (forced by setup-int.ts).
 */
describe('blog admin edits — a stale save never overwrites a newer one (integration)', () => {
  let prisma: PrismaService;
  let blog: BlogService;

  const tag = randomUUID().slice(0, 8);
  let categoryId: string;
  let postId: string;

  /** Any method, any argument: resolves to nothing. Revalidation, indexer, logger. */
  const inert = (): never =>
    new Proxy({}, { get: () => () => Promise.resolve(undefined) }) as never;

  beforeAll(async () => {
    const url = process.env.DATABASE_URL ?? '';
    if (!/test/i.test(url)) {
      throw new Error(`Refusing to run integration tests against a non-test database: "${url}"`);
    }

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true })],
      providers: [PrismaService, SlugRedirectRepository, BlogRepository],
    }).compile();

    prisma = moduleRef.get(PrismaService);
    blog = new BlogService(moduleRef.get(BlogRepository), inert(), inert(), inert());
  });

  beforeEach(async () => {
    await clean();
    categoryId = (
      await prisma.blogCategory.create({
        data: { name: `Guides ${tag}`, slug: `guides-${tag}`, sortOrder: 900 },
      })
    ).id;
    postId = (
      await prisma.blogPost.create({
        data: {
          slug: `post-${tag}`,
          title: 'Як обрати чохол',
          excerpt: 'v1',
          content: '<p>v1</p>',
          authorName: `Олена ${tag}`,
          categoryId,
          status: PublishStatus.PUBLISHED,
          publishedAt: new Date(),
        },
      })
    ).id;
  });

  afterAll(async () => {
    await clean();
    await prisma.$disconnect();
  });

  async function clean(): Promise<void> {
    await prisma.slugRedirect.deleteMany({ where: { oldSlug: { endsWith: `-${tag}` } } });
    await prisma.blogPost.deleteMany({ where: { slug: { endsWith: `-${tag}` } } });
    await prisma.blogCategory.deleteMany({ where: { slug: { endsWith: `-${tag}` } } });
    await prisma.author.deleteMany({ where: { name: { endsWith: tag } } });
  }

  const iso = (value: Date | string): string => new Date(value).toISOString();

  function expectStale(caught: unknown): void {
    expect(caught).toBeInstanceOf(HttpException);
    expect((caught as HttpException).getStatus()).toBe(409);
    expect((caught as HttpException).getResponse()).toMatchObject({ error: 'STALE_WRITE' });
  }

  // ─── PUT /admin/blog/posts/:id ────────────────────────────────────────────────

  describe('post', () => {
    const load = async () => iso((await blog.findByIdAdmin(postId)).updatedAt);

    it('refuses B’s save over A’s — 409 STALE_WRITE, A’s title stays', async () => {
      const version = await load();

      await blog.update(postId, { title: 'From A' }, version);
      const caught = await blog
        .update(postId, { excerpt: 'From B' }, version)
        .catch((e: unknown) => e);

      expectStale(caught);
      const row = await prisma.blogPost.findUniqueOrThrow({ where: { id: postId } });
      expect(row.title).toBe('From A');
      expect(row.excerpt).toBe('v1');
    });

    it('a stale rename of a live post records no redirect; a stale byline re-links nobody', async () => {
      const version = await load();

      await blog.update(postId, { title: 'From A' }, version);
      const caught = await blog
        .update(postId, { slug: `moved-${tag}`, authorName: `Ігор ${tag}` }, version)
        .catch((e: unknown) => e);

      expectStale(caught);
      const row = await prisma.blogPost.findUniqueOrThrow({ where: { id: postId } });
      expect(row.slug).toBe(`post-${tag}`);
      expect(row.authorName).toBe(`Олена ${tag}`);
      expect(await prisma.slugRedirect.count({ where: { oldSlug: `post-${tag}` } })).toBe(0);
      expect(await prisma.author.count({ where: { name: `Ігор ${tag}` } })).toBe(0);
    });

    it('lets a save from the current version through; the echo carries the version it produced', async () => {
      const version = await load();

      const saved = await blog.update(
        postId,
        { slug: `renamed-${tag}`, authorName: `Ігор ${tag}` },
        version,
      );

      expect(saved.slug).toBe(`renamed-${tag}`);
      expect(iso(saved.updatedAt)).not.toBe(version);
      const row = await prisma.blogPost.findUniqueOrThrow({ where: { id: postId } });
      expect(iso(saved.updatedAt)).toBe(iso(row.updatedAt));
      expect(row.authorId).not.toBeNull();
    });
  });

  // ─── PATCH /admin/blog/posts/:id/publish | /unpublish (TASK-2673) ─────────────

  describe('post publish / unpublish from the list row', () => {
    const load = async () => iso((await blog.findByIdAdmin(postId)).updatedAt);
    const statusOf = async () =>
      (await prisma.blogPost.findUniqueOrThrow({ where: { id: postId } })).status;

    it('refuses B’s publish over A’s unpublish — 409 STALE_WRITE, the post stays a draft', async () => {
      const version = await load();

      await blog.unpublish(postId, version);
      const caught = await blog.publish(postId, version).catch((e: unknown) => e);

      expectStale(caught);
      expect(await statusOf()).toBe(PublishStatus.DRAFT);
    });

    it('refuses B’s unpublish over A’s publish — 409 STALE_WRITE, the post stays live', async () => {
      await prisma.blogPost.update({
        where: { id: postId },
        data: { status: PublishStatus.DRAFT, publishedAt: null },
      });
      const version = await load();

      await blog.publish(postId, version);
      const caught = await blog.unpublish(postId, version).catch((e: unknown) => e);

      expectStale(caught);
      expect(await statusOf()).toBe(PublishStatus.PUBLISHED);
    });

    it('lets a row action from the current version through; a re-publish keeps publishedAt', async () => {
      const before = await prisma.blogPost.findUniqueOrThrow({ where: { id: postId } });
      const version = iso(before.updatedAt);

      const again = await blog.publish(postId, version);
      expect(again.status).toBe(PublishStatus.PUBLISHED);
      expect(iso(again.updatedAt)).not.toBe(version);
      expect(again.publishedAt && iso(again.publishedAt)).toBe(before.publishedAt?.toISOString());

      const hidden = await blog.unpublish(postId, iso(again.updatedAt));
      expect(hidden.status).toBe(PublishStatus.DRAFT);
      const row = await prisma.blogPost.findUniqueOrThrow({ where: { id: postId } });
      expect(iso(hidden.updatedAt)).toBe(iso(row.updatedAt));
    });

    it('a post deleted meanwhile is a 404, not a 409', async () => {
      const version = await load();
      await prisma.blogPost.delete({ where: { id: postId } });

      const caught = await blog.unpublish(postId, version).catch((e: unknown) => e);

      expect(caught).toBeInstanceOf(HttpException);
      expect((caught as HttpException).getStatus()).toBe(404);
    });
  });

  // ─── PUT /admin/blog/categories/:id ───────────────────────────────────────────

  describe('category', () => {
    const load = async () => iso((await blog.findCategoryById(categoryId)).updatedAt);

    it('refuses B’s save over A’s — 409 STALE_WRITE, A’s name stays', async () => {
      const version = await load();

      await blog.updateCategory(categoryId, { name: `From A ${tag}` }, version);
      const caught = await blog
        .updateCategory(categoryId, { slug: `moved-${tag}` }, version)
        .catch((e: unknown) => e);

      expectStale(caught);
      const row = await prisma.blogCategory.findUniqueOrThrow({ where: { id: categoryId } });
      expect(row.name).toBe(`From A ${tag}`);
      expect(row.slug).toBe(`guides-${tag}`);
    });

    it('lets a save from the current version through and moves the version on', async () => {
      const version = await load();

      const saved = await blog.updateCategory(categoryId, { name: `Renamed ${tag}` }, version);

      expect(saved.name).toBe(`Renamed ${tag}`);
      expect(iso(saved.updatedAt)).not.toBe(version);
    });
  });
});
