import { Test, TestingModule } from '@nestjs/testing';
import { UserRole } from '@prisma/client';
import { DashboardService } from './dashboard.service';
import { DashboardRepository } from './dashboard.repository';
import { PermissionRepository, PermissionService, type PermissionActor } from '../auth/permissions';
import type {
  DashboardSummaryBase,
  LaunchChecklistCounts,
  RevenueMetrics,
} from './dashboard.types';

/**
 * Where the money is cut out of the dashboard (TASK-684, plan 188).
 *
 * The admin panel is a public bundle: anything the API sends, the browser's
 * network tab shows, whatever the component decides to render. So the question
 * "may this person see revenue?" is answered HERE, in the service, and the
 * answer "no" has to mean the key is ABSENT from the object — not `null`, not
 * zeros, and not a top-products list still ordered by a revenue it no longer
 * prints (ordering is a ranking of money, and a ranking is information).
 *
 * `PermissionService` is the real one, not a mock: its level rules (owner and
 * admin hold every key without a row, a customer holds none) are exactly what
 * this split relies on, and a mocked `actorHasPermission` would test a rule of
 * our own invention instead.
 */
describe('DashboardService — the revenue split (TASK-684)', () => {
  let service: DashboardService;

  const baseFixture = (): DashboardSummaryBase => ({
    orders: { totalOrders: 3, ordersByStatus: [], ordersByDay: [] },
    users: { totalUsers: 2, newUsersByDay: [] },
    customers: { repeatBuyerRate: 0.5, repeatBuyerRateLast90Days: 0.5 },
    products: {
      totalProducts: 3,
      activeProducts: 3,
      // Ordered by revenue, as the revenue ranking returns them: the cheap
      // cable sold the most units, the expensive case earned the most money.
      topProducts: [
        { productId: 'p-case', name: 'Case', totalRevenue: 900, unitsSold: 1 },
        { productId: 'p-glass', name: 'Glass', totalRevenue: 400, unitsSold: 4 },
        { productId: 'p-cable', name: 'Cable', totalRevenue: 300, unitsSold: 10 },
      ],
    },
    inventory: { lowStockProducts: [] },
    operations: { averageProcessingHoursLast30Days: 12 },
  });

  const revenueFixture: RevenueMetrics = {
    totalRevenue: 1600,
    revenueLast30Days: 1600,
    unrealizedRevenue: 0,
    unrealizedRevenueLast30Days: 0,
    averageOrderValueLast30Days: 533.33,
    revenueByDay: [{ date: '2026-09-26', value: 1600 }],
  };

  const repositoryMock = {
    getSummary: jest.fn(),
    getRevenueMetrics: jest.fn(),
    getNeedsAction: jest.fn(),
  };

  const actor = (overrides: Partial<PermissionActor>): PermissionActor => ({
    id: 'u-1',
    email: 'u@example.com',
    role: UserRole.MANAGER,
    isOwner: false,
    permissions: new Set<string>(),
    ...overrides,
  });

  const operationsOnly = actor({ permissions: new Set(['analytics:read']) });
  const withRevenue = actor({ permissions: new Set(['analytics:read', 'analytics:revenue']) });

  beforeEach(async () => {
    jest.clearAllMocks();
    repositoryMock.getSummary.mockImplementation(async () => baseFixture());
    repositoryMock.getRevenueMetrics.mockResolvedValue(revenueFixture);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DashboardService,
        PermissionService,
        { provide: DashboardRepository, useValue: repositoryMock },
        // PermissionService's own dependency; `actorHasPermission` never reads it.
        { provide: PermissionRepository, useValue: {} },
      ],
    }).compile();

    service = module.get(DashboardService);
  });

  describe('a manager holding analytics:read only', () => {
    it('never computes the revenue metrics at all', async () => {
      await service.getSummary(operationsOnly);

      // Not "computed and then dropped": a query that never runs cannot leak
      // through a future refactor that forgets the drop.
      expect(repositoryMock.getRevenueMetrics).not.toHaveBeenCalled();
    });

    it('omits the revenue KEY, rather than sending it empty', async () => {
      const result = await service.getSummary(operationsOnly);

      expect('revenue' in result).toBe(false);
      expect(JSON.stringify(result)).not.toContain('revenue');
    });

    it('strips the money from every top product', async () => {
      const result = await service.getSummary(operationsOnly);

      for (const product of result.products.topProducts) {
        expect('totalRevenue' in product).toBe(false);
      }
    });

    it('ranks the top products by units sold, never by the revenue it no longer shows', async () => {
      const result = await service.getSummary(operationsOnly);

      // A list still ordered case > glass > cable would tell the reader which
      // product earns the most — the one fact the missing key was withholding.
      expect(result.products.topProducts).toEqual([
        { productId: 'p-cable', name: 'Cable', unitsSold: 10 },
        { productId: 'p-glass', name: 'Glass', unitsSold: 4 },
        { productId: 'p-case', name: 'Case', unitsSold: 1 },
      ]);
      expect(repositoryMock.getSummary).toHaveBeenCalledWith({ topProductsRankedBy: 'units' });
    });

    it('keeps every operational block exactly as it was', async () => {
      const result = await service.getSummary(operationsOnly);
      const base = baseFixture();

      expect(result.orders).toEqual(base.orders);
      expect(result.users).toEqual(base.users);
      expect(result.customers).toEqual(base.customers);
      expect(result.inventory).toEqual(base.inventory);
      expect(result.operations).toEqual(base.operations);
    });
  });

  describe('a manager holding analytics:revenue too', () => {
    it('gets the revenue block and the money in the top products, ranked by revenue', async () => {
      const result = await service.getSummary(withRevenue);

      expect(repositoryMock.getRevenueMetrics).toHaveBeenCalledTimes(1);
      expect(repositoryMock.getSummary).toHaveBeenCalledWith({ topProductsRankedBy: 'revenue' });
      expect(result.revenue).toEqual(revenueFixture);
      expect(result.products.topProducts.map((product) => product.productId)).toEqual([
        'p-case',
        'p-glass',
        'p-cable',
      ]);
      expect(result.products.topProducts[0]).toEqual({
        productId: 'p-case',
        name: 'Case',
        totalRevenue: 900,
        unitsSold: 1,
      });
    });
  });

  describe('by level, without a row', () => {
    it.each([
      ['the owner', actor({ role: UserRole.ADMIN, isOwner: true })],
      ['a deputy admin', actor({ role: UserRole.ADMIN, isOwner: false })],
    ])('%s sees the money', async (_label, levelled) => {
      const result = await service.getSummary(levelled);

      expect(result.revenue).toEqual(revenueFixture);
      expect(result.products.topProducts[0].totalRevenue).toBe(900);
    });
  });
});

/**
 * The launch checklist «Запуск магазину» (TASK-2528): the repository counts, the
 * service decides what each count means. Every step is a boolean, and each rule below
 * is the owner-approved definition of «done» for that step.
 */
describe('DashboardService — the launch checklist (TASK-2528)', () => {
  let service: DashboardService;

  /** A shop where every step is done. Each test breaks exactly one thing. */
  const doneCounts = (): LaunchChecklistCounts => ({
    contactsFilled: 1,
    storeIdentityFilled: 1,
    requiredLegalPagesPublished: 2,
    legalPagesWithPlaceholders: 0,
    deliveryMethods: {
      npEnabled: true,
      pickupEnabled: false,
      courierEnabled: false,
      otherEnabled: false,
    },
    activePickupPoints: 0,
    liveCategories: 3,
    sellableProducts: 12,
    orders: 1,
    activeNonOwnerStaff: 1,
  });

  const allMethodsOff = {
    npEnabled: false,
    pickupEnabled: false,
    courierEnabled: false,
    otherEnabled: false,
  };

  const repositoryMock = {
    getLaunchChecklistCounts: jest.fn(),
    getLaunchChecklistHidden: jest.fn(),
    setLaunchChecklistHidden: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    repositoryMock.getLaunchChecklistCounts.mockResolvedValue(doneCounts());
    repositoryMock.getLaunchChecklistHidden.mockResolvedValue(false);
    repositoryMock.setLaunchChecklistHidden.mockResolvedValue(undefined);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DashboardService,
        PermissionService,
        { provide: DashboardRepository, useValue: repositoryMock },
        { provide: PermissionRepository, useValue: {} },
      ],
    }).compile();

    service = module.get(DashboardService);
  });

  async function stepsWith(overrides: Partial<LaunchChecklistCounts>) {
    repositoryMock.getLaunchChecklistCounts.mockResolvedValue({ ...doneCounts(), ...overrides });
    return (await service.getLaunchChecklist()).steps;
  }

  it('answers every step true for a shop that has done everything', async () => {
    const result = await service.getLaunchChecklist();

    expect(result).toEqual({
      hidden: false,
      steps: {
        contacts: true,
        storeIdentity: true,
        legalPages: true,
        delivery: true,
        category: true,
        product: true,
        firstOrder: true,
        secondStaff: true,
      },
    });
  });

  it('answers every step false for an empty shop with every delivery method off', async () => {
    const steps = await stepsWith({
      contactsFilled: 0,
      storeIdentityFilled: 0,
      requiredLegalPagesPublished: 0,
      legalPagesWithPlaceholders: 0,
      deliveryMethods: allMethodsOff,
      activePickupPoints: 0,
      liveCategories: 0,
      sellableProducts: 0,
      orders: 0,
      activeNonOwnerStaff: 0,
    });

    expect(Object.values(steps).every((done) => done === false)).toBe(true);
  });

  it.each([
    ['contacts', { contactsFilled: 0 }],
    ['storeIdentity', { storeIdentityFilled: 0 }],
    ['category', { liveCategories: 0 }],
    ['product', { sellableProducts: 0 }],
    ['firstOrder', { orders: 0 }],
    ['secondStaff', { activeNonOwnerStaff: 0 }],
  ] as const)('%s is false when its count is 0', async (step, overrides) => {
    const steps = await stepsWith(overrides);

    expect(steps[step]).toBe(false);
  });

  describe('legalPages', () => {
    it('is false while only one of the two required pages is published', async () => {
      expect((await stepsWith({ requiredLegalPagesPublished: 1 })).legalPages).toBe(false);
    });

    it('is false while any published legal page still holds a placeholder', async () => {
      expect((await stepsWith({ legalPagesWithPlaceholders: 1 })).legalPages).toBe(false);
    });
  });

  describe('delivery', () => {
    it('reads a never-written settings row as the defaults (NP + OTHER on) — done', async () => {
      expect((await stepsWith({ deliveryMethods: null })).delivery).toBe(true);
    });

    it('is false when every method is switched off', async () => {
      expect((await stepsWith({ deliveryMethods: allMethodsOff })).delivery).toBe(false);
    });

    it.each(['npEnabled', 'courierEnabled', 'otherEnabled'] as const)(
      'is true with %s alone',
      async (flag) => {
        const steps = await stepsWith({ deliveryMethods: { ...allMethodsOff, [flag]: true } });

        expect(steps.delivery).toBe(true);
      },
    );

    it('is true with pickup alone when an active pickup point exists', async () => {
      const steps = await stepsWith({
        deliveryMethods: { ...allMethodsOff, pickupEnabled: true },
        activePickupPoints: 1,
      });

      expect(steps.delivery).toBe(true);
    });

    it('is false with pickup alone and no active point', async () => {
      const steps = await stepsWith({
        deliveryMethods: { ...allMethodsOff, pickupEnabled: true },
        activePickupPoints: 0,
      });

      expect(steps.delivery).toBe(false);
    });

    it('is false when pickup is on without a point, even with Nova Poshta on too', async () => {
      // A customer can choose pickup at checkout and find nowhere to collect from.
      const steps = await stepsWith({
        deliveryMethods: { ...allMethodsOff, npEnabled: true, pickupEnabled: true },
        activePickupPoints: 0,
      });

      expect(steps.delivery).toBe(false);
    });
  });

  it('passes the hidden flag through', async () => {
    repositoryMock.getLaunchChecklistHidden.mockResolvedValue(true);

    expect((await service.getLaunchChecklist()).hidden).toBe(true);
  });

  it('writes the hidden flag and answers with the fresh state', async () => {
    repositoryMock.getLaunchChecklistHidden.mockResolvedValue(true);

    const result = await service.setLaunchChecklistHidden(true);

    expect(repositoryMock.setLaunchChecklistHidden).toHaveBeenCalledWith(true);
    expect(result.hidden).toBe(true);
    expect(result.steps.contacts).toBe(true);
    // The write lands before the read, or the answer would show the old flag.
    expect(repositoryMock.setLaunchChecklistHidden.mock.invocationCallOrder[0]).toBeLessThan(
      repositoryMock.getLaunchChecklistHidden.mock.invocationCallOrder[0],
    );
  });
});
