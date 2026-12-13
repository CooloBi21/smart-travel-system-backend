const assert = require('node:assert/strict');
const fs = require('node:fs');
const { test } = require('node:test');
const {
  BadRequestException,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} = require('@nestjs/common');

const {
  BookingsService,
} = require('../dist/bookings/bookings.service.js');
const {
  BookingsRepository,
} = require('../dist/bookings/repositories/bookings.repository.js');
const {
  CreateBookingDto,
} = require('../dist/bookings/dto/create-booking.dto.js');
const {
  PaymentsService,
} = require('../dist/payments/payments.service.js');
const {
  ToursService,
} = require('../dist/tours/tours.service.js');
const {
  ToursRepository,
} = require('../dist/tours/repositories/tours.repository.js');
const {
  TourItinerariesRepository,
} = require('../dist/tours/repositories/tour-itineraries.repository.js');
const {
  TourServicesRepository,
} = require('../dist/tours/repositories/tour-services.repository.js');
const {
  TourImagesRepository,
} = require('../dist/tours/repositories/tour-images.repository.js');
const {
  ReplaceTourServicesDto,
} = require('../dist/tours/dto/replace-tour-services.dto.js');
const {
  ReplaceTourImagesDto,
} = require('../dist/tours/dto/replace-tour-images.dto.js');
const {
  ToursController,
} = require('../dist/tours/tours.controller.js');
const {
  DeparturesService,
} = require('../dist/departures/departures.service.js');
const {
  DeparturesRepository,
} = require('../dist/departures/repositories/departures.repository.js');
const {
  ReviewsService,
} = require('../dist/reviews/reviews.service.js');
const {
  ReviewsRepository,
} = require('../dist/reviews/repositories/reviews.repository.js');
const {
  ReviewsController,
} = require('../dist/reviews/reviews.controller.js');
const {
  AnalyticsService,
} = require('../dist/analytics/analytics.service.js');
const {
  AnalyticsRepository,
} = require('../dist/analytics/repositories/analytics.repository.js');
const {
  CompaniesService,
} = require('../dist/companies/companies.service.js');
const {
  CompaniesRepository,
} = require('../dist/companies/repositories/companies.repository.js');
const {
  BookingsController,
} = require('../dist/bookings/bookings.controller.js');
const {
  PaymentsController,
} = require('../dist/payments/payments.controller.js');
const {
  RecommendationController,
} = require('../dist/recommendation/recommendation.controller.js');
const {
  RecommendationService,
} = require('../dist/recommendation/recommendation.service.js');
const {
  RecommendationScoring,
} = require('../dist/recommendation/recommendation.scoring.js');
const {
  OpenAiEmbeddingsService,
} = require('../dist/ai/openai-embeddings.service.js');
const {
  EmbeddingProviderService,
} = require('../dist/ai/embedding-provider.service.js');
const {
  GeminiEmbeddingsService,
} = require('../dist/ai/gemini-embeddings.service.js');
const {
  ChatbotController,
} = require('../dist/chatbot/chatbot.controller.js');
const {
  AuthService,
} = require('../dist/auth/auth.service.js');
const {
  AuthController,
} = require('../dist/auth/auth.controller.js');
const {
  UsersRepository,
} = require('../dist/auth/repositories/users.repository.js');
const bcrypt = require('bcryptjs');
const { plainToInstance } = require('class-transformer');
const { validate } = require('class-validator');
const {
  parseMode: parseDemoSeedMode,
  validateCatalog: validateDemoCatalog,
  createSummary: createDemoSeedSummary,
  runTransaction: runDemoSeedTransaction,
  processTour: processDemoTour,
} = require('../database/seeds/seed-sts-demo-travel.js');
const {
  COMPANIES: DEMO_COMPANIES,
  TOURS: DEMO_TOURS,
} = require('../database/seeds/sts-demo-catalog.js');

test('customer account mutation endpoints require the CUSTOMER role', () => {
  for (const methodName of ['updateMyProfile', 'changeMyPassword']) {
    assert.deepEqual(
      Reflect.getMetadata(
        'roles',
        AuthController.prototype[methodName],
      ),
      ['CUSTOMER'],
    );
  }
});

test('customer booking cancellation endpoint requires the CUSTOMER role', () => {
  assert.deepEqual(
    Reflect.getMetadata(
      'roles',
      BookingsController.prototype.cancelMyBooking,
    ),
    ['CUSTOMER'],
  );
});

test('customer profile SQL scopes ownership and cannot mass assign protected fields', async () => {
  let queryText;
  let queryParams;
  const repository = new UsersRepository({
    query: async (text, params) => {
      queryText = text;
      queryParams = params;
      return { rows: [] };
    },
  });

  await repository.updateCustomerProfile(7, {
    fullName: 'Updated customer',
    phone: null,
    avatarUrl: 'https://example.test/avatar.png',
  });

  const setClause = queryText.split('FROM public.roles')[0];
  assert.match(queryText, /WHERE u\.id = \$1/);
  assert.match(queryText, /r\.code = 'CUSTOMER'/);
  assert.match(queryText, /u\.is_active = TRUE/);
  assert.doesNotMatch(setClause, /role_id\s*=/);
  assert.doesNotMatch(setClause, /password_hash\s*=/);
  assert.doesNotMatch(setClause, /is_active\s*=/);
  assert.equal(queryParams[0], 7);
});

test('customer profile update returns public fields and uses authenticated user id', async () => {
  let updatedUserId;
  const service = new AuthService(
    {
      updateCustomerProfile: async (userId, input) => {
        updatedUserId = userId;
        return {
          id: userId,
          email: 'customer@example.test',
          passwordHash: 'secret-hash',
          fullName: input.fullName,
          phone: input.phone,
          avatarUrl: input.avatarUrl,
          isActive: true,
          roleCode: 'CUSTOMER',
        };
      },
    },
    {},
    {},
  );

  const result = await service.updateCustomerProfile(
    { id: 7, roleCode: 'CUSTOMER' },
    { fullName: 'Updated customer', phone: '', avatarUrl: '' },
  );

  assert.equal(updatedUserId, 7);
  assert.equal(result.fullName, 'Updated customer');
  assert.equal(result.phone, null);
  assert.equal(result.avatarUrl, null);
  assert.equal('passwordHash' in result, false);
  assert.equal('isActive' in result, false);
});

test('customer profile service rejects invalid data without writing', async () => {
  let updateAttempted = false;
  const service = new AuthService(
    {
      updateCustomerProfile: async () => {
        updateAttempted = true;
      },
    },
    {},
    {},
  );

  await assert.rejects(
    service.updateCustomerProfile(
      { id: 7, roleCode: 'CUSTOMER' },
      { fullName: '   ' },
    ),
    BadRequestException,
  );
  assert.equal(updateAttempted, false);
});

test('customer password SQL requires ownership, role, active state, and old hash', async () => {
  let queryText;
  let queryParams;
  const repository = new UsersRepository({
    query: async (text, params) => {
      queryText = text;
      queryParams = params;
      return { rows: [{ id: 7 }] };
    },
  });

  const updated = await repository.updateCustomerPasswordHash(
    7,
    'new-hash',
    'old-hash',
  );

  assert.equal(updated, true);
  assert.match(queryText, /WHERE u\.id = \$1/);
  assert.match(queryText, /r\.code = 'CUSTOMER'/);
  assert.match(queryText, /u\.is_active = TRUE/);
  assert.match(queryText, /u\.password_hash = \$3/);
  assert.deepEqual(queryParams, [7, 'new-hash', 'old-hash']);
});

test('customer password change rejects an incorrect current password', async () => {
  const oldHash = await bcrypt.hash('old-password', 4);
  const service = new AuthService(
    {
      findById: async () => ({
        id: 7,
        passwordHash: oldHash,
        isActive: true,
        roleCode: 'CUSTOMER',
      }),
    },
    {},
    {},
  );

  await assert.rejects(
    service.changeCustomerPassword(
      { id: 7, roleCode: 'CUSTOMER' },
      { currentPassword: 'wrong-password', newPassword: 'new-password' },
    ),
    (error) => error?.status === 401,
  );
});

test('customer password change rejects reuse of the current password', async () => {
  const oldHash = await bcrypt.hash('old-password', 4);
  const service = new AuthService(
    {
      findById: async () => ({
        id: 7,
        passwordHash: oldHash,
        isActive: true,
        roleCode: 'CUSTOMER',
      }),
    },
    {},
    {},
  );

  await assert.rejects(
    service.changeCustomerPassword(
      { id: 7, roleCode: 'CUSTOMER' },
      { currentPassword: 'old-password', newPassword: 'old-password' },
    ),
    BadRequestException,
  );
});

test('customer password change stores a hash with authenticated ownership', async () => {
  const oldHash = await bcrypt.hash('old-password', 4);
  let updateArgs;
  const service = new AuthService(
    {
      findById: async () => ({
        id: 7,
        passwordHash: oldHash,
        isActive: true,
        roleCode: 'CUSTOMER',
      }),
      updateCustomerPasswordHash: async (...args) => {
        updateArgs = args;
        return true;
      },
    },
    {},
    {},
  );

  const result = await service.changeCustomerPassword(
    { id: 7, roleCode: 'CUSTOMER' },
    { currentPassword: 'old-password', newPassword: 'new-password' },
  );

  assert.equal(updateArgs[0], 7);
  assert.notEqual(updateArgs[1], 'new-password');
  assert.equal(await bcrypt.compare('new-password', updateArgs[1]), true);
  assert.equal(updateArgs[2], oldHash);
  assert.deepEqual(result, { message: 'Password changed successfully.' });
});

test('customer transactional endpoints require the CUSTOMER role', () => {
  for (const methodName of [
    'getMyBookings',
    'getMyBookingById',
    'createBooking',
  ]) {
    assert.deepEqual(
      Reflect.getMetadata(
        'roles',
        BookingsController.prototype[methodName],
      ),
      ['CUSTOMER'],
    );
  }

  for (const controller of [
    PaymentsController,
    RecommendationController,
    ChatbotController,
  ]) {
    assert.deepEqual(
      Reflect.getMetadata('roles', controller),
      ['CUSTOMER'],
    );
  }
});

test('customer recommendation preferences remain CUSTOMER-only', () => {
  assert.deepEqual(
    Reflect.getMetadata('roles', RecommendationController),
    ['CUSTOMER'],
  );
  assert.equal(typeof RecommendationController.prototype.getPreferences, 'function');
  assert.equal(typeof RecommendationController.prototype.updatePreferences, 'function');
});

test('recommendation preferences reject an invalid budget range before write', async () => {
  let writes = 0;
  const service = new RecommendationService({
    areActiveReferences: async () => true,
    upsertUserPreferences: async () => { writes += 1; },
  });
  await assert.rejects(
    service.updatePreferences(7, { budgetMin: 5000000, budgetMax: 1000000 }),
    BadRequestException,
  );
  assert.equal(writes, 0);
});

test('recommendation ranking score changes with customer preferences', () => {
  const candidate = {
    tourId: 1,
    categoryId: 2,
    destinationId: 3,
    durationDays: 4,
    travelStyle: 'BEACH',
    minPrice: 2500000,
  };
  const base = {
    budgetMin: 0,
    completedTourIds: [],
    historyDestinationIds: [],
    historyCategoryIds: [],
    historyTravelStyles: [],
    favoriteTourIds: [],
    behaviorTourScores: new Map(),
  };
  const matching = RecommendationScoring.calculate(candidate, {
    ...base,
    preferredCategoryId: 2,
    preferredDestinationId: 3,
    budgetMax: 3000000,
    preferredDurationDays: 4,
    travelStyle: 'BEACH',
  }, []);
  const different = RecommendationScoring.calculate(candidate, {
    ...base,
    preferredCategoryId: 9,
    preferredDestinationId: 8,
    budgetMax: 1000000,
    preferredDurationDays: 10,
    travelStyle: 'CULTURE',
  }, []);
  assert.ok(matching.finalScore > different.finalScore);
});

test('recommendation scoring strongly penalizes over-budget and duration mismatch', () => {
  const candidate = {
    tourId: 5,
    categoryId: 2,
    destinationId: 3,
    durationDays: 5,
    travelStyle: 'BEACH',
    minPrice: 2990000,
  };
  const profile = {
    preferredCategoryId: 2,
    preferredDestinationId: 3,
    budgetMin: 500000,
    budgetMax: 2000000,
    preferredDurationDays: 3,
    travelStyle: 'BEACH',
    completedTourIds: [],
    historyDestinationIds: [],
    historyCategoryIds: [],
    historyTravelStyles: [],
    favoriteTourIds: [],
    behaviorTourScores: new Map(),
  };
  const breakdown = RecommendationScoring.calculate(candidate, profile, []);
  assert.ok(breakdown.budget < 0.05);
  assert.ok(breakdown.duration < 0.34);

  const service = new RecommendationService({});
  const reason = service.buildRecommendationReason(candidate, breakdown, {
    ...profile,
    travelWith: null,
    completedHistory: [],
  });
  assert.match(reason, /vượt ngân sách mong muốn/);
  assert.match(reason, /5 ngày khác mức 3 ngày/);
  assert.doesNotMatch(reason, /nằm trong khoảng ngân sách/);
});

test('semantic recommendation remains constrained by budget and duration scores', () => {
  const hybrid = RecommendationScoring.applySemanticScore({
    preference: 1,
    budget: 0,
    duration: 0,
    destination: 1,
    tourHistory: 0.5,
    behavior: 0,
    finalScore: 0.4,
  }, 1);

  assert.equal(hybrid.semantic, 1);
  assert.equal(hybrid.ruleBasedScore, 0.4);
  assert.equal(hybrid.finalScore, 0.42);
  assert.ok(hybrid.finalScore < 0.5);
});

test('OpenAI embeddings adapter returns ordered real-provider vectors without exposing its key', async () => {
  const originalFetch = global.fetch;
  let authorizationHeader = '';
  global.fetch = async (_url, options) => {
    authorizationHeader = options.headers.Authorization;
    return {
      ok: true,
      json: async () => ({
        data: [
          { index: 1, embedding: [0, 1] },
          { index: 0, embedding: [1, 0] },
        ],
      }),
    };
  };

  try {
    const service = new OpenAiEmbeddingsService({
      get: (key) => ({
        OPENAI_API_KEY: 'test-secret',
        OPENAI_EMBEDDING_MODEL: 'text-embedding-3-small',
      })[key],
    });
    const result = await service.embed(['beach tour', 'culture tour']);
    assert.deepEqual(result.embeddings, [[1, 0], [0, 1]]);
    assert.equal(result.model, 'text-embedding-3-small');
    assert.equal(authorizationHeader, 'Bearer test-secret');
    assert.equal(JSON.stringify(result).includes('test-secret'), false);
  } finally {
    global.fetch = originalFetch;
  }
});

test('embedding provider defaults to Gemini and forwards retrieval task types', async () => {
  const calls = [];
  const provider = new EmbeddingProviderService(
    { get: () => undefined },
    {
      isConfigured: () => false,
      getModel: () => 'text-embedding-3-small',
      embed: async () => { throw new Error('OpenAI must not be selected'); },
    },
    {
      isConfigured: () => true,
      getModel: () => 'gemini-embedding-001',
      embed: async (input, taskType) => {
        calls.push({ input, taskType });
        return input === 'profile' ? [1, 0] : [0, 1];
      },
    },
  );

  const result = await provider.embed(['profile'], 'RETRIEVAL_QUERY');
  assert.equal(provider.isConfigured(), true);
  assert.equal(provider.getModel(), 'gemini:gemini-embedding-001:d768:retrieval-v1');
  assert.deepEqual(result.embeddings, [[1, 0]]);
  assert.deepEqual(calls, [{ input: 'profile', taskType: 'RETRIEVAL_QUERY' }]);
});

test('Gemini embeddings sends retrieval configuration accepted by the v1beta REST endpoint', async () => {
  const originalFetch = global.fetch;
  let requestBody = null;
  global.fetch = async (_url, options) => {
    requestBody = JSON.parse(options.body);
    return {
      ok: true,
      status: 200,
      json: async () => ({ embedding: { values: Array(768).fill(0.01) } }),
    };
  };

  try {
    const service = new GeminiEmbeddingsService({
      get: (key) => ({
        GEMINI_API_KEY: 'test-secret',
        GEMINI_EMBEDDING_MODEL: 'gemini-embedding-001',
      })[key],
    });
    const embedding = await service.embed('tour document', 'RETRIEVAL_DOCUMENT');

    assert.equal(embedding.length, 768);
    assert.equal(requestBody.taskType, 'RETRIEVAL_DOCUMENT');
    assert.equal(requestBody.outputDimensionality, 768);
    assert.equal(requestBody.embedContentConfig, undefined);
  } finally {
    global.fetch = originalFetch;
  }
});

test('embedding provider uses OpenAI only when explicitly selected', async () => {
  let openAiInputs = null;
  const provider = new EmbeddingProviderService(
    { get: (key) => key === 'AI_EMBEDDING_PROVIDER' ? 'openai' : undefined },
    {
      isConfigured: () => true,
      getModel: () => 'text-embedding-3-small',
      embed: async (inputs) => {
        openAiInputs = inputs;
        return { embeddings: [[0.2, 0.8]], model: 'text-embedding-3-small' };
      },
    },
    {
      isConfigured: () => true,
      getModel: () => 'gemini-embedding-001',
      embed: async () => { throw new Error('Gemini must not be selected'); },
    },
  );

  const result = await provider.embed(['tour']);
  assert.equal(provider.getModel(), 'openai:text-embedding-3-small:v1');
  assert.deepEqual(openAiInputs, ['tour']);
  assert.deepEqual(result.embeddings, [[0.2, 0.8]]);
});

test('recommendations fall back to rule scoring when embeddings provider fails', async () => {
  let storedAlgorithm = null;
  const candidate = {
    tourId: 7,
    companyId: 1,
    companyName: 'Company',
    companySlug: 'company',
    destinationId: 2,
    destinationName: 'Da Nang',
    categoryId: 3,
    categoryCode: 'BEACH',
    title: 'Beach tour',
    slug: 'beach-tour',
    description: 'A coastal trip',
    itineraryText: 'Visit the beach',
    servicesText: 'Hotel included',
    durationDays: 3,
    travelStyle: 'RELAXATION',
    status: 'PUBLISHED',
    minPrice: 1500000,
    primaryImageUrl: null,
    popularityCount: 0,
  };
  const repository = {
    getUserPreferences: async () => null,
    getCompletedTourHistory: async () => [],
    getFavoriteTours: async () => [],
    getBehaviorSignals: async () => [],
    getCandidateTours: async () => [candidate],
    getTourEmbeddingCache: async () => null,
    createRecommendationRunWithItems: async (run) => {
      storedAlgorithm = run.algorithmCode;
      return 1;
    },
  };
  const embeddings = {
    isConfigured: () => true,
    getModel: () => 'text-embedding-3-small',
    embed: async () => { throw new Error('provider unavailable'); },
  };
  const result = await new RecommendationService(repository, embeddings)
    .generateRecommendations(42, 10);

  assert.equal(result.meta.algorithm, 'RULE_BASED_HYBRID_FALLBACK');
  assert.equal(storedAlgorithm, 'RULE_BASED_HYBRID_FALLBACK');
  assert.equal(result.items.length, 1);
});

test('STS demo catalog has stable ownership keys and internally consistent tour content', () => {
  assert.doesNotThrow(() => validateDemoCatalog(new Date('2026-10-23T00:00:00+07:00')));
  assert.equal(DEMO_COMPANIES.length, 3);
  assert.equal(DEMO_TOURS.length, 15);
  assert.equal(new Set(DEMO_COMPANIES.map((item) => item.slug)).size, 3);
  assert.equal(new Set(DEMO_TOURS.map((item) => `${item.companySlug}/${item.slug}`)).size, 15);
  for (const tour of DEMO_TOURS) {
    assert.equal(tour.itinerary.length, tour.durationDays);
    assert.equal(tour.departures.length, 3);
    assert.ok(tour.images.every((image) => image.url.startsWith('https://images.unsplash.com/')));
    if (tour.categoryCode === 'DAY_TOUR') assert.equal(tour.durationDays, 1);
  }
});

test('STS demo seed defaults to dry-run and rejects ambiguous mode flags', () => {
  assert.deepEqual(parseDemoSeedMode([]), { apply: false, dryRun: true, confirmed: false });
  assert.throws(() => parseDemoSeedMode(['--dry-run', '--apply']), /either --dry-run or --apply/);
});

test('STS demo dry-run transaction is read-only and always rolls back its planning transaction', async () => {
  const statements = [];
  const client = { query: async (sql) => { statements.push(sql); return { rows: [] }; } };
  const result = await runDemoSeedTransaction(
    client,
    { apply: false, dryRun: true, confirmed: false },
    async () => ({ planned: true }),
  );
  assert.deepEqual(result, { planned: true });
  assert.equal(statements[0], 'BEGIN TRANSACTION READ ONLY');
  assert.equal(statements.at(-1), 'ROLLBACK');
});

test('STS demo apply transaction rolls back when any seed operation fails', async () => {
  const statements = [];
  const client = { query: async (sql) => { statements.push(sql); return { rows: [] }; } };
  await assert.rejects(
    runDemoSeedTransaction(
      client,
      { apply: true, dryRun: false, confirmed: true },
      async () => { throw new Error('seed write failed'); },
    ),
    /seed write failed/,
  );
  assert.deepEqual(statements, ['BEGIN', 'ROLLBACK']);
});

test('STS demo seed skips every child mutation when a seed tour has booking history', async () => {
  let queryCount = 0;
  const client = {
    query: async (sql) => {
      queryCount += 1;
      if (sql.includes('FROM public.tours t')) return { rows: [{ id: 501, has_history: false }] };
      if (sql.includes('FROM public.tour_departures') && sql.includes('FOR UPDATE')) return { rows: [{ id: 601 }] };
      if (sql.includes('SELECT EXISTS')) return { rows: [{ has_history: true }] };
      return { rows: [] };
    },
  };
  const summary = createDemoSeedSummary();
  const tour = DEMO_TOURS[0];
  await processDemoTour(client, 77, tour, summary, true);
  assert.equal(queryCount, 3);
  assert.equal(summary.SKIP.protectedTours, 1);
  assert.equal(summary.SKIP.images, tour.images.length);
  assert.equal(summary.SKIP.itineraryDays, tour.durationDays);
  assert.equal(summary.INSERT.departures, 0);
  assert.equal(summary.UPDATE.departures, 0);
});

test('customer registration rejects a whitespace-only full name', async () => {
  const service = new AuthService(
    {},
    {},
    { getSettings: async () => ({ allowCustomerRegistration: true }) },
  );

  await assert.rejects(
    service.register({
      email: 'customer@example.test',
      password: 'password123',
      fullName: '   ',
    }),
    BadRequestException,
  );
});

test('payment ownership failures do not reveal another customer booking', async () => {
  const service = new PaymentsService(
    {
      withTransaction: async (operation) => operation({
        query: async () => ({
          rows: [{
            id: 41,
            userId: 99,
            guestCount: 1,
            unitPrice: 100000,
            status: 'PENDING',
            departureDate: '2026-12-20',
          }],
        }),
      }),
    },
    {},
    { get: () => 'true' },
  );

  await assert.rejects(
    service.createPayment(7, 41),
    (error) =>
      error instanceof NotFoundException &&
      error.message === 'Booking not found.',
  );
  await assert.rejects(
    service.simulatePayment(7, 83, { result: 'SUCCESS' }),
    (error) =>
      error instanceof NotFoundException &&
      error.message === 'Payment not found.',
  );
});

function createCompany(overrides = {}) {
  return {
    id: 3,
    accountUserId: 17,
    name: 'STS Travel',
    slug: 'sts-travel',
    description: null,
    logoUrl: null,
    contactEmail: null,
    contactPhone: null,
    status: 'ACTIVE',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

test('company profile update uses authenticated account ownership in SQL', async () => {
  let queryText;
  let queryParams;
  const repository = new CompaniesRepository({
    query: async (text, params) => {
      queryText = text;
      queryParams = params;
      return { rows: [] };
    },
  });

  await repository.updateProfileByAccountUserId(17, {
    name: 'Updated company',
  });

  assert.match(queryText, /WHERE account_user_id = \$1/);
  assert.match(queryText, /AND status = 'ACTIVE'/);
  const setClause = queryText.split('WHERE')[0];
  assert.doesNotMatch(setClause, /status\s*=/);
  assert.doesNotMatch(setClause, /slug\s*=/);
  assert.equal(queryParams[0], 17);
});

test('company profile update trims editable values and preserves protected fields', async () => {
  let receivedAccountId;
  let receivedInput;
  const service = new CompaniesService({
    updateProfileByAccountUserId: async (accountId, input) => {
      receivedAccountId = accountId;
      receivedInput = input;
      return createCompany({
        name: input.name,
        contactEmail: input.contactEmail,
      });
    },
  });

  const result = await service.updateMyCompany(
    { id: 17, roleCode: 'COMPANY_ADMIN' },
    {
      name: '  Updated company  ',
      description: '  Profile  ',
      logoUrl: '  https://example.test/logo.png  ',
      contactEmail: '  CONTACT@EXAMPLE.TEST  ',
      contactPhone: '  0900000000  ',
    },
  );

  assert.equal(receivedAccountId, 17);
  assert.deepEqual(receivedInput, {
    name: 'Updated company',
    description: 'Profile',
    logoUrl: 'https://example.test/logo.png',
    contactEmail: 'contact@example.test',
    contactPhone: '0900000000',
  });
  assert.equal(result.slug, 'sts-travel');
  assert.equal(result.status, 'ACTIVE');
});

test('company profile cannot be updated by another role', async () => {
  const service = new CompaniesService({
    updateProfileByAccountUserId: async () => createCompany(),
  });

  await assert.rejects(
    service.updateMyCompany(
      { id: 17, roleCode: 'CUSTOMER' },
      { name: 'Updated company' },
    ),
    (error) => error?.status === 403,
  );
});

test('company profile rejects an empty update and whitespace-only name', async () => {
  const service = new CompaniesService({
    updateProfileByAccountUserId: async () => createCompany(),
  });

  await assert.rejects(
    service.updateMyCompany(
      { id: 17, roleCode: 'COMPANY_ADMIN' },
      {},
    ),
    BadRequestException,
  );
  await assert.rejects(
    service.updateMyCompany(
      { id: 17, roleCode: 'COMPANY_ADMIN' },
      { name: '   ' },
    ),
    BadRequestException,
  );
});

test('company profile update conflicts when the owned company is no longer active', async () => {
  const service = new CompaniesService({
    updateProfileByAccountUserId: async () => null,
  });

  await assert.rejects(
    service.updateMyCompany(
      { id: 17, roleCode: 'COMPANY_ADMIN' },
      { name: 'Updated company' },
    ),
    ConflictException,
  );
});

function createCompanyBooking(status = 'PENDING') {
  return {
    id: 41,
    userId: 7,
    tourDepartureId: 12,
    tourId: 5,
    tourTitle: 'Test tour',
    durationDays: 3,
    departureDate: '2026-12-20',
    tourEndDate: '2026-12-22',
    canComplete: false,
    departurePrice: 100000,
    departureCapacity: 10,
    departureStatus: 'SCHEDULED',
    guestCount: 2,
    unitPrice: 100000,
    contactName: 'Test customer',
    contactEmail: 'customer@example.test',
    contactPhone: null,
    specialRequest: null,
    status,
    createdAt: new Date('2026-10-01T00:00:00Z'),
    updatedAt: new Date('2026-10-01T00:00:00Z'),
    paymentId: null,
    paymentStatus: null,
    paymentAmount: null,
    paymentMethod: null,
    paymentPaidAt: null,
  };
}

function createPaymentRow(overrides = {}) {
  return {
    id: 83,
    bookingId: 41,
    amount: '200000',
    currency: 'VND',
    paymentMethod: 'SIMULATED',
    status: 'PENDING',
    transactionReference: null,
    paidAt: null,
    failureReason: null,
    createdAt: new Date('2026-10-01T00:00:00Z'),
    updatedAt: new Date('2026-10-01T00:00:00Z'),
    userId: 7,
    departureDate: '2026-12-20',
    bookingStatus: 'PENDING',
    ...overrides,
  };
}

function createBookingPaymentContext(overrides = {}) {
  return {
    id: 41,
    userId: 7,
    guestCount: 2,
    unitPrice: 100000,
    departureDate: '2026-12-20',
    status: 'PENDING',
    ...overrides,
  };
}

function createTour(overrides = {}) {
  return {
    id: 5,
    companyId: 3,
    destinationId: 2,
    categoryId: 4,
    title: 'Test tour',
    slug: 'test-tour',
    description: 'Test description',
    durationDays: 3,
    travelStyle: 'EXPLORE',
    cancellationPolicy: 'Test policy',
    status: 'DRAFT',
    publishedAt: null,
    createdAt: new Date('2026-10-01T00:00:00Z'),
    updatedAt: new Date('2026-10-01T00:00:00Z'),
    ...overrides,
  };
}

function createDeparture(overrides = {}) {
  return {
    id: 12,
    tourId: 5,
    departureDate: '2026-12-20',
    pricePerPerson: 100000,
    capacity: 10,
    status: 'SCHEDULED',
    createdAt: '2026-10-01T00:00:00Z',
    updatedAt: '2026-10-01T00:00:00Z',
    ...overrides,
  };
}

function createDepartureRow(overrides = {}) {
  return {
    id: 12,
    tour_id: 5,
    departure_date: '2026-12-20',
    price_per_person: '100000',
    capacity: 10,
    status: 'SCHEDULED',
    created_at: '2026-10-01T00:00:00Z',
    updated_at: '2026-10-01T00:00:00Z',
    ...overrides,
  };
}

function createReview(overrides = {}) {
  return {
    id: 91,
    bookingId: 41,
    rating: 5,
    comment: 'Excellent tour',
    sentimentLabel: null,
    sentimentConfidence: null,
    sentimentModelVersion: null,
    sentimentAnalyzedAt: null,
    createdAt: new Date('2026-12-30T00:00:00Z'),
    updatedAt: new Date('2026-12-30T00:00:00Z'),
    ...overrides,
  };
}

test('platform overview separates booking value and deduplicated successful payments by method', async () => {
  let queryText;
  const repository = new AnalyticsRepository({
    query: async (text) => {
      queryText = text;
      return { rows: [{}] };
    },
  });

  await repository.getPlatformOverview();

  assert.match(queryText, /WITH successful_payments AS/);
  assert.match(queryText, /DISTINCT ON \(p\.booking_id\)/);
  assert.match(queryText, /p\.status = 'SUCCESS'/);
  assert.match(
    queryText,
    /SUM\(b\.guest_count \* b\.unit_price\)[\s\S]+AS total_booking_value/,
  );
  assert.match(queryText, /AS successful_payment_count/);
  assert.match(queryText, /p\.payment_method = 'SIMULATED'/);
  assert.match(queryText, /p\.payment_method = 'VNPAY'/);
});

test('platform analytics maps successful payment totals and method breakdown', async () => {
  const service = new AnalyticsService({
    getPlatformOverview: async () => ({
      total_bookings: '14',
      confirmed_bookings: '12',
      completed_bookings: '0',
      cancelled_bookings: '0',
      total_booking_value: '77400000',
      successful_payment_value: '69900000',
      successful_payment_count: '12',
      simulated_success_count: '10',
      simulated_success_amount: '60930000',
      vnpay_success_count: '2',
      vnpay_success_amount: '8970000',
      total_tours: '34',
      published_tours: '17',
      total_companies: '5',
      active_companies: '5',
      total_customers: '3',
    }),
    getBookingStatusStatistics: async () => [],
    getMonthlyBookings: async () => [],
  });

  const result = await service.getPlatformAnalytics();

  assert.equal(result.overview.totalBookingValue, 77400000);
  assert.equal(result.overview.successfulPaymentCount, 12);
  assert.equal(result.overview.totalSuccessfulPaymentValue, 69900000);
  assert.deepEqual(result.overview.successfulPaymentsByMethod, {
    SIMULATED: { count: 10, amount: 60930000 },
    VNPAY: { count: 2, amount: 8970000 },
  });
  assert.equal(result.overview.totalRevenue, null);
  assert.equal(result.overview.verifiedRealRevenue, null);
  assert.equal(result.overview.simulatedPaymentValue, 60930000);
});

test('company overview separates booking value from successful payment revenue', async () => {
  let queryText;
  let queryParams;
  const repository = new AnalyticsRepository({
    query: async (text, params) => {
      queryText = text;
      queryParams = params;
      return { rows: [{}] };
    },
  });

  await repository.getCompanyOverview(3);

  assert.match(
    queryText,
    /SUM\(b\.guest_count \* b\.unit_price\)[\s\S]+AS total_booking_value/,
  );
  assert.match(
    queryText,
    /SUM\(p\.amount\)[\s\S]+p\.status = 'SUCCESS'[\s\S]+AS successful_payment_value/,
  );
  assert.match(queryText, /AS successful_payment_count/);
  assert.match(
    queryText,
    /b\.status = 'PENDING'[\s\S]+NOT EXISTS[\s\S]+p\.status = 'SUCCESS'/,
  );
  assert.deepEqual(queryParams, [3]);
});

test('company analytics maps booking counts and paid revenue independently', async () => {
  const service = new AnalyticsService({
    getCompanyOverview: async () => ({
      total_bookings: '5',
      confirmed_bookings: '1',
      completed_bookings: '1',
      cancelled_bookings: '1',
      total_booking_value: '9000000',
      successful_payment_value: '2500000',
      simulated_success_amount: '2500000',
      simulated_success_count: '1',
      successful_payment_count: '1',
      pending_unpaid_bookings: '2',
      total_tours: '3',
      published_tours: '1',
    }),
    getCompanyBookingStatusStatistics: async () => [],
    getCompanyMonthlyBookings: async () => [],
  });

  const result = await service.getCompanyAnalytics(3);

  assert.equal(result.overview.totalBookings, 5);
  assert.equal(result.overview.totalBookingValue, 9000000);
  assert.equal(result.overview.totalRevenue, null);
  assert.equal(result.overview.verifiedRealRevenue, null);
  assert.equal(result.overview.totalSuccessfulPaymentValue, 2500000);
  assert.equal(result.overview.simulatedPaymentValue, 2500000);
  assert.equal(result.overview.successfulPaymentCount, 1);
  assert.equal(result.overview.pendingUnpaidBookings, 2);
});

test('company analytics returns numeric zeroes for an empty tenant', async () => {
  const service = new AnalyticsService({
    getCompanyOverview: async () => ({
      total_bookings: '0',
      confirmed_bookings: '0',
      completed_bookings: '0',
      cancelled_bookings: '0',
      total_booking_value: '0',
      successful_payment_value: '0',
      successful_payment_count: '0',
      pending_unpaid_bookings: '0',
      total_tours: '0',
      published_tours: '0',
    }),
    getCompanyBookingStatusStatistics: async () => [],
    getCompanyMonthlyBookings: async () => [],
  });

  const result = await service.getCompanyAnalytics(3);

  assert.equal(result.overview.totalBookings, 0);
  assert.equal(result.overview.totalRevenue, null);
  assert.equal(result.overview.totalSuccessfulPaymentValue, 0);
  assert.equal(result.overview.totalBookingValue, 0);
  assert.deepEqual(result.bookingStatuses, []);
  assert.deepEqual(result.monthlyBookings, []);
});

test('company monthly analytics uses booking created time and payment paid time in Vietnam', async () => {
  let queryText;
  let queryParams;
  const repository = new AnalyticsRepository({
    query: async (text, params) => {
      queryText = text;
      queryParams = params;
      return { rows: [] };
    },
  });

  await repository.getCompanyMonthlyBookings(3);

  assert.match(
    queryText,
    /b\.created_at AT TIME ZONE 'Asia\/Ho_Chi_Minh'/,
  );
  assert.match(
    queryText,
    /p\.paid_at AT TIME ZONE 'Asia\/Ho_Chi_Minh'/,
  );
  assert.match(queryText, /p\.status = 'SUCCESS'/);
  assert.match(queryText, /FULL OUTER JOIN monthly_revenue/);
  assert.deepEqual(queryParams, [3]);
});

test('all company analytics SQL paths are tenant scoped', async () => {
  const queries = [];
  const repository = new AnalyticsRepository({
    query: async (text, params) => {
      queries.push({ text, params });
      return { rows: text.includes('SELECT\n') ? [] : [{}] };
    },
  });

  await repository.getCompanyOverview(3);
  await repository.getCompanyBookingStatusStatistics(3);
  await repository.getCompanyMonthlyBookings(3);

  assert.equal(queries.length, 3);
  for (const query of queries) {
    assert.match(query.text, /t\.company_id\s*=\s*\$1/);
    assert.deepEqual(query.params, [3]);
  }
});

test('customer review endpoints require the CUSTOMER role', () => {
  for (const methodName of [
    'createReview',
    'getMyReviews',
    'getMyReviewById',
    'updateReview',
  ]) {
    const roles = Reflect.getMetadata(
      'roles',
      ReviewsController.prototype[methodName],
    );
    assert.deepEqual(roles, ['CUSTOMER']);
  }

  const companyRoles = Reflect.getMetadata(
    'roles',
    ReviewsController.prototype.getCompanyReviews,
  );
  assert.deepEqual(companyRoles, ['COMPANY_ADMIN']);
});

test('company reviews SQL is scoped only by authenticated company ownership', async () => {
  let queryText;
  let queryParams;
  const repository = new ReviewsRepository({
    query: async (text, params) => {
      queryText = text;
      queryParams = params;
      return { rows: [] };
    },
  });

  await repository.findByCompanyId(3);

  assert.match(queryText, /INNER JOIN public\.tours t/);
  assert.match(queryText, /WHERE t\.company_id\s*=\s*\$1/);
  assert.doesNotMatch(queryText, /t\.status\s*=\s*'PUBLISHED'/);
  assert.deepEqual(queryParams, [3]);
});

test('customer cannot review a booking owned by another user', async () => {
  let createAttempted = false;
  const service = new ReviewsService(
    {
      findByBookingId: async () => null,
      create: async () => {
        createAttempted = true;
      },
    },
    { findById: async () => ({ ...createCompanyBooking('COMPLETED'), userId: 8 }) },
    {},
  );

  await assert.rejects(
    service.createReview(7, {
      bookingId: 41,
      rating: 5,
      comment: 'Excellent tour',
    }),
    (error) => error instanceof NotFoundException,
  );
  assert.equal(createAttempted, false);
});

test('customer cannot review a booking before it is completed', async () => {
  let createAttempted = false;
  const service = new ReviewsService(
    {
      findByBookingId: async () => null,
      create: async () => {
        createAttempted = true;
      },
    },
    { findById: async () => createCompanyBooking('CONFIRMED') },
    {},
  );

  await assert.rejects(
    service.createReview(7, {
      bookingId: 41,
      rating: 5,
      comment: 'Excellent tour',
    }),
    (error) => error instanceof ConflictException,
  );
  assert.equal(createAttempted, false);
});

test('review INSERT rechecks customer ownership and completed status in SQL', async () => {
  let queryText;
  let queryParams;
  const repository = new ReviewsRepository({
    query: async (text, params) => {
      queryText = text;
      queryParams = params;
      return { rows: [createReview()] };
    },
  });

  await repository.create(41, 7, 5, 'Excellent tour');

  assert.match(queryText, /b\.id\s*=\s*\$1/);
  assert.match(queryText, /b\.user_id\s*=\s*\$2/);
  assert.match(queryText, /b\.status\s*=\s*'COMPLETED'/);
  assert.deepEqual(queryParams, [41, 7, 5, 'Excellent tour']);
});

test('create review returns analyzed data when sentiment succeeds', async () => {
  const review = createReview();
  let sentimentArgs;
  const service = new ReviewsService(
    {
      findByBookingId: async () => null,
      create: async () => review,
      updateSentiment: async (...args) => {
        sentimentArgs = args;
        return {
          ...review,
          sentimentLabel: 'POSITIVE',
          sentimentConfidence: 0.9,
        };
      },
    },
    { findById: async () => createCompanyBooking('COMPLETED') },
    {
      analyzeSentiment: async () => ({
        label: 'POSITIVE',
        confidence: 0.9,
        modelVersion: 'test-v1',
      }),
    },
  );

  const result = await service.createReview(7, {
    bookingId: 41,
    rating: 5,
    comment: 'Excellent tour',
  });

  assert.equal(result.sentimentLabel, 'POSITIVE');
  assert.deepEqual(sentimentArgs, [
    91,
    'POSITIVE',
    0.9,
    'test-v1',
    review.comment,
  ]);
});

test('create review remains successful when sentiment throws', async () => {
  const review = createReview();
  const service = new ReviewsService(
    {
      findByBookingId: async () => null,
      create: async () => review,
      updateSentiment: async () => {
        assert.fail('Sentiment must not be persisted after AI failure.');
      },
    },
    { findById: async () => createCompanyBooking('COMPLETED') },
    {
      analyzeSentiment: async () => {
        throw new Error('AI unavailable');
      },
    },
  );

  const result = await service.createReview(7, {
    bookingId: 41,
    rating: 5,
    comment: 'Excellent tour',
  });

  assert.deepEqual(result, review);
  assert.equal(result.sentimentLabel, null);
});

test('create review remains successful when sentiment times out', async () => {
  const review = createReview();
  const service = new ReviewsService(
    {
      findByBookingId: async () => null,
      create: async () => review,
      updateSentiment: async () => {
        assert.fail('Timed out sentiment must not be persisted.');
      },
    },
    { findById: async () => createCompanyBooking('COMPLETED') },
    { analyzeSentiment: async () => new Promise(() => {}) },
  );
  service.sentimentTimeoutMs = 5;

  const result = await service.createReview(7, {
    bookingId: 41,
    rating: 5,
    comment: 'Excellent tour',
  });

  assert.deepEqual(result, review);
});

test('create review still reports database insertion failures', async () => {
  const databaseError = new Error('database unavailable');
  const service = new ReviewsService(
    {
      findByBookingId: async () => null,
      create: async () => {
        throw databaseError;
      },
    },
    { findById: async () => createCompanyBooking('COMPLETED') },
    {},
  );

  await assert.rejects(
    service.createReview(7, {
      bookingId: 41,
      rating: 5,
      comment: 'Excellent tour',
    }),
    (error) => error === databaseError,
  );
});

test('duplicate review race is returned as conflict', async () => {
  const service = new ReviewsService(
    {
      findByBookingId: async () => null,
      create: async () => {
        throw { code: '23505' };
      },
    },
    { findById: async () => createCompanyBooking('COMPLETED') },
    {},
  );

  await assert.rejects(
    service.createReview(7, {
      bookingId: 41,
      rating: 5,
      comment: 'Excellent tour',
    }),
    (error) =>
      error instanceof ConflictException &&
      error.message.includes('already been reviewed'),
  );
});

test('review UPDATE keeps customer ownership and eligibility in SQL', async () => {
  let queryText;
  let queryParams;
  const repository = new ReviewsRepository({
    query: async (text, params) => {
      queryText = text;
      queryParams = params;
      return { rows: [] };
    },
  });

  await repository.update(91, 7, 4, 'Updated review');

  assert.match(queryText, /b\.id\s*=\s*reviews\.booking_id/);
  assert.match(queryText, /b\.user_id\s*=\s*\$2/);
  assert.match(queryText, /b\.status\s*=\s*'COMPLETED'/);
  assert.match(queryText, /sentiment_label\s*=\s*NULL/);
  assert.match(queryText, /sentiment_analyzed_at\s*=\s*NULL/);
  assert.deepEqual(queryParams, [91, 7, 4, 'Updated review']);
});

test('sentiment UPDATE only applies to the analyzed review version', async () => {
  let queryText;
  let queryParams;
  const expectedComment = 'Excellent tour';
  const repository = new ReviewsRepository({
    query: async (text, params) => {
      queryText = text;
      queryParams = params;
      return { rows: [] };
    },
  });

  const result = await repository.updateSentiment(
    91,
    'POSITIVE',
    0.9,
    'test-v1',
    expectedComment,
  );

  assert.equal(result, null);
  assert.match(queryText, /WHERE id = \$1/);
  assert.match(queryText, /comment\s*=\s*\$5/);
  assert.deepEqual(queryParams, [
    91,
    'POSITIVE',
    0.9,
    'test-v1',
    expectedComment,
  ]);
});

test('editing a review reruns sentiment analysis', async () => {
  const review = createReview();
  let sentimentArgs;
  const repository = {
    findByIdAndUserId: async () => review,
    update: async () => ({
      ...review,
      rating: 4,
      comment: 'Updated review',
    }),
    updateSentiment: async (...args) => {
      sentimentArgs = args;
      return {
        ...review,
        rating: 4,
        comment: 'Updated review',
        sentimentLabel: 'POSITIVE',
      };
    },
  };
  const service = new ReviewsService(
    repository,
    {},
    {
      analyzeSentiment: async ({ text }) => {
        assert.equal(text, 'Updated review');
        return {
          label: 'POSITIVE',
          confidence: 0.9,
          modelVersion: 'test-v1',
        };
      },
    },
  );

  const result = await service.updateReview(7, 91, {
    rating: 4,
    comment: 'Updated review',
  });

  assert.equal(result.sentimentLabel, 'POSITIVE');
  assert.deepEqual(sentimentArgs, [
    91,
    'POSITIVE',
    0.9,
    'test-v1',
    'Updated review',
  ]);
});

test('review update remains successful and clears old sentiment when AI fails', async () => {
  const review = createReview({
    sentimentLabel: 'NEGATIVE',
    sentimentConfidence: 0.8,
  });
  const persistedReview = {
    ...review,
    rating: 5,
    comment: 'Updated review',
    sentimentLabel: null,
    sentimentConfidence: null,
    sentimentModelVersion: null,
    sentimentAnalyzedAt: null,
    updatedAt: new Date('2026-12-31T00:00:00Z'),
  };
  const service = new ReviewsService(
    {
      findByIdAndUserId: async () => review,
      update: async () => persistedReview,
      updateSentiment: async () => {
        assert.fail('Sentiment must not update after AI failure.');
      },
    },
    {},
    {
      analyzeSentiment: async () => {
        throw new Error('AI unavailable');
      },
    },
  );

  const result = await service.updateReview(7, 91, {
    rating: 5,
    comment: 'Updated review',
  });

  assert.deepEqual(result, persistedReview);
  assert.equal(result.sentimentLabel, null);
});

test('stale sentiment result does not replace a newer review version', async () => {
  const oldVersion = createReview();
  const newerVersion = createReview({
    comment: 'Newest review',
    updatedAt: new Date('2027-01-01T00:00:00Z'),
  });
  let expectedVersion;
  const service = new ReviewsService(
    {
      findByIdAndUserId: async () => oldVersion,
      update: async () => oldVersion,
      updateSentiment: async (...args) => {
        expectedVersion = args[4];
        return null;
      },
      findById: async () => newerVersion,
    },
    {},
    {
      analyzeSentiment: async () => ({
        label: 'POSITIVE',
        confidence: 0.9,
        modelVersion: 'test-v1',
      }),
    },
  );

  const result = await service.updateReview(7, 91, {
    rating: 5,
    comment: oldVersion.comment,
  });

  assert.equal(result.comment, oldVersion.comment);
  assert.equal(result.sentimentLabel, null);
  assert.equal(expectedVersion, oldVersion.comment);
});

test('departure creation rejects a date that is not in the future', async () => {
  let createAttempted = false;
  const service = new DeparturesService(
    {
      create: async () => {
        createAttempted = true;
      },
    },
    { findByIdAndCompanyId: async () => createTour() },
  );

  await assert.rejects(
    service.createDeparture(
      { id: 3 },
      5,
      {
        tourId: 5,
        departureDate: '2000-01-01',
        pricePerPerson: 100000,
        capacity: 10,
      },
    ),
    (error) =>
      error instanceof BadRequestException &&
      error.message.includes('future'),
  );
  assert.equal(createAttempted, false);
});

test('departure capacity counts only pending and confirmed bookings in one transaction', async () => {
  const statements = [];
  const client = {
    query: async (text) => {
      statements.push(text);
      if (text.includes('FOR UPDATE')) {
        return { rows: [createDepartureRow()] };
      }
      if (text.includes('SUM(guest_count)')) {
        return { rows: [{ reserved_slots: 6 }] };
      }
      if (text.includes('UPDATE public.tour_departures')) {
        return { rows: [createDepartureRow({ capacity: 6 })] };
      }
      assert.fail(`Unexpected departure query: ${text}`);
    },
  };
  const repository = new DeparturesRepository({
    withTransaction: async (operation) => operation(client),
  });

  const result = await repository.updateWithCapacityCheck(
    12,
    5,
    { capacity: 6 },
  );

  assert.equal(result.capacityExceeded, false);
  assert.equal(result.reservedSlots, 6);
  assert.equal(result.departure.capacity, 6);
  assert.match(statements[0], /FOR UPDATE/);
  assert.match(
    statements[1],
    /status IN \('PENDING', 'CONFIRMED'\)/,
  );
});

test('departure capacity cannot be reduced below reserved seats', async () => {
  let updateAttempted = false;
  const client = {
    query: async (text) => {
      if (text.includes('FOR UPDATE')) {
        return { rows: [createDepartureRow()] };
      }
      if (text.includes('SUM(guest_count)')) {
        return { rows: [{ reserved_slots: 7 }] };
      }
      if (text.includes('UPDATE public.tour_departures')) {
        updateAttempted = true;
      }
      assert.fail(`Unexpected departure query: ${text}`);
    },
  };
  const repository = new DeparturesRepository({
    withTransaction: async (operation) => operation(client),
  });

  const result = await repository.updateWithCapacityCheck(
    12,
    5,
    { capacity: 6 },
  );

  assert.equal(result.capacityExceeded, true);
  assert.equal(result.reservedSlots, 7);
  assert.equal(updateAttempted, false);
});

test('booking stores the departure price as an immutable unit price snapshot', async () => {
  let bookingInsertParams;
  let bookingInsertSql;
  const client = {
    query: async (text, params) => {
      if (text.includes('t.id AS tour_id')) {
        return { rows: [{ tour_id: 5, company_id: 3 }] };
      }
      if (text.includes('FROM public.companies')) {
        return { rows: [{ id: 3, status: 'ACTIVE' }] };
      }
      if (text.includes('t.status AS tour_status')) {
        return {
          rows: [{
            ...createDepartureRow(),
            tour_status: 'PUBLISHED',
          }],
        };
      }
      if (text.includes('SUM(guest_count)')) {
        return { rows: [{ reserved_slots: 0 }] };
      }
      if (text.includes('INSERT INTO public.bookings')) {
        bookingInsertParams = params;
        bookingInsertSql = text;
        return {
          rows: [{
            id: 41,
            user_id: 7,
            tour_departure_id: 12,
            guest_count: 2,
            unit_price: 100000,
            contact_name: 'Test customer',
            contact_email: 'customer@example.test',
            contact_phone: '0900000000',
            special_request: null,
            status: 'PENDING',
            created_at: new Date(),
            updated_at: new Date(),
            tour_title_snapshot: 'Fixture tour',
            company_name_snapshot: 'Fixture company',
            departure_date_snapshot: '2026-12-20',
            duration_days_snapshot: 3,
            currency_snapshot: 'VND',
            snapshot_version: 1,
          }],
        };
      }
      assert.fail(`Unexpected booking snapshot query: ${text}`);
    },
  };
  const service = new BookingsService(
    { withTransaction: async (operation) => operation(client) },
    {},
    { emitToUser() {} },
    {},
  );

  const result = await service.createBooking(7, {
    tourDepartureId: 12,
    guestCount: 2,
    contactName: 'Test customer',
    contactEmail: 'customer@example.test',
    contactPhone: '0900000000',
  });

  assert.equal(bookingInsertParams[3], 'Test customer');
  assert.match(bookingInsertSql, /td\.price_per_person/);
  assert.match(bookingInsertSql, /tour_title_snapshot/);
  assert.match(bookingInsertSql, /company_name_snapshot/);
  assert.match(bookingInsertSql, /departure_date_snapshot/);
  assert.match(bookingInsertSql, /duration_days_snapshot/);
  assert.match(bookingInsertSql, /currency_snapshot/);
  assert.match(bookingInsertSql, /snapshot_version/);
  assert.equal(result.booking.unitPrice, 100000);
  assert.equal(result.booking.historicalDataSource, 'SNAPSHOT_V1');
  assert.equal(result.totalAmount, 200000);
});

test('booking snapshot migration is additive and does not backfill legacy rows', () => {
  const sql = fs.readFileSync(
    'database/migrations/013_booking_snapshot.sql',
    'utf8',
  );

  assert.match(sql, /ADD COLUMN tour_title_snapshot VARCHAR\(255\)/);
  assert.match(sql, /ADD COLUMN company_name_snapshot VARCHAR\(255\)/);
  assert.match(sql, /ADD COLUMN departure_date_snapshot DATE/);
  assert.match(sql, /ADD COLUMN duration_days_snapshot INTEGER/);
  assert.match(sql, /ADD COLUMN currency_snapshot VARCHAR\(3\)/);
  assert.match(sql, /ADD COLUMN snapshot_version SMALLINT/);
  assert.match(sql, /snapshot_version = 1/);
  assert.match(sql, /currency_snapshot = 'VND'/);
  assert.doesNotMatch(sql, /\bDEFAULT\b/i);
  assert.doesNotMatch(sql, /\bUPDATE\s+public\.bookings\b/i);
});

test('booking snapshot fields cannot be mass assigned by the customer DTO', async () => {
  const dto = plainToInstance(CreateBookingDto, {
    tourDepartureId: 12,
    guestCount: 1,
    contactName: 'Snapshot customer',
    contactEmail: 'snapshot@example.test',
    contactPhone: '0900000000',
    tourTitleSnapshot: 'Forged title',
    snapshotVersion: 1,
  });
  const errors = await validate(dto, {
    whitelist: true,
    forbidNonWhitelisted: true,
  });

  assert.ok(errors.some((error) => error.property === 'tourTitleSnapshot'));
  assert.ok(errors.some((error) => error.property === 'snapshotVersion'));
});

test('booking history SQL prefers snapshots and labels legacy fallback', async () => {
  let queryText;
  const repository = new BookingsRepository({
    query: async (text) => {
      queryText = text;
      return { rows: [] };
    },
  });

  await repository.findById(41);

  assert.match(queryText, /COALESCE\(b\.tour_title_snapshot, t\.title\)/);
  assert.match(queryText, /COALESCE\(b\.company_name_snapshot, c\.name\)/);
  assert.match(queryText, /COALESCE\(b\.departure_date_snapshot, td\.departure_date\)/);
  assert.match(queryText, /WHEN b\.snapshot_version = 1 THEN 'SNAPSHOT_V1'/);
  assert.match(queryText, /ELSE 'LEGACY_LIVE'/);
});

test('departure date can change when no booking history exists', async () => {
  const client = {
    query: async (text) => {
      if (text.includes('FOR UPDATE')) {
        return { rows: [createDepartureRow()] };
      }
      if (text.includes('AS has_bookings')) {
        return {
          rows: [{ reserved_slots: 0, has_bookings: false }],
        };
      }
      if (text.includes('UPDATE public.tour_departures')) {
        assert.match(text, /NOT EXISTS/);
        return {
          rows: [createDepartureRow({ departure_date: '2026-12-21' })],
        };
      }
      assert.fail(`Unexpected departure query: ${text}`);
    },
  };
  const repository = new DeparturesRepository({
    withTransaction: async (operation) => operation(client),
  });

  const result = await repository.updateWithCapacityCheck(
    12,
    5,
    { departureDate: '2026-12-21' },
  );

  assert.equal(result.dateChangeBlocked, false);
  assert.equal(result.departure.departureDate, '2026-12-21');
});

test('departure date cannot change after any booking history exists', async () => {
  let updateAttempted = false;
  const client = {
    query: async (text) => {
      if (text.includes('FOR UPDATE')) {
        return { rows: [createDepartureRow()] };
      }
      if (text.includes('AS has_bookings')) {
        return {
          rows: [{ reserved_slots: 0, has_bookings: true }],
        };
      }
      if (text.includes('UPDATE public.tour_departures')) {
        updateAttempted = true;
      }
      assert.fail(`Unexpected departure query: ${text}`);
    },
  };
  const repository = new DeparturesRepository({
    withTransaction: async (operation) => operation(client),
  });

  const result = await repository.updateWithCapacityCheck(
    12,
    5,
    { departureDate: '2026-12-21' },
  );

  assert.equal(result.dateChangeBlocked, true);
  assert.equal(updateAttempted, false);
});

for (const status of ['CANCELLED', 'COMPLETED']) {
  test(`departure fields cannot be edited while status is ${status}`, async () => {
    const client = {
      query: async (text) => {
        if (text.includes('FOR UPDATE')) {
          return { rows: [createDepartureRow({ status })] };
        }
        if (text.includes('AS has_bookings')) {
          return {
            rows: [{ reserved_slots: 0, has_bookings: false }],
          };
        }
        assert.fail(`Unexpected terminal departure query: ${text}`);
      },
    };
    const repository = new DeparturesRepository({
      withTransaction: async (operation) => operation(client),
    });

    const result = await repository.updateWithCapacityCheck(
      12,
      5,
      { pricePerPerson: 200000 },
    );

    assert.equal(result.terminalStatus, status);
  });
}

test('departure with booking history cannot be cancelled', async () => {
  let updateAttempted = false;
  const service = new DeparturesService(
    {
      findByIdAndTourId: async () => createDeparture(),
      hasBookings: async () => true,
      updateStatus: async () => {
        updateAttempted = true;
        return null;
      },
    },
    { findByIdAndCompanyId: async () => createTour() },
  );

  await assert.rejects(
    service.updateDepartureStatus({ id: 3 }, 5, 12, 'CANCELLED'),
    (error) =>
      error instanceof ConflictException &&
      error.message.includes('refund workflow'),
  );
  assert.equal(updateAttempted, false);
});

test('departure cannot complete before the tour end date', async () => {
  const service = new DeparturesService(
    {
      findByIdAndTourId: async () => createDeparture(),
      canComplete: async () => false,
      updateStatus: async () => null,
    },
    { findByIdAndCompanyId: async () => createTour() },
  );

  await assert.rejects(
    service.updateDepartureStatus({ id: 3 }, 5, 12, 'COMPLETED'),
    (error) =>
      error instanceof ConflictException &&
      error.message.includes('after the tour has ended'),
  );
});

test('departure can complete after the tour end date', async () => {
  const departure = createDeparture();
  let updateArgs;
  const service = new DeparturesService(
    {
      findByIdAndTourId: async () => departure,
      canComplete: async () => true,
      updateStatus: async (...args) => {
        updateArgs = args;
        return { ...departure, status: 'COMPLETED' };
      },
    },
    { findByIdAndCompanyId: async () => createTour() },
  );

  const result = await service.updateDepartureStatus(
    { id: 3 },
    5,
    12,
    'COMPLETED',
  );

  assert.equal(result.status, 'COMPLETED');
  assert.deepEqual(updateArgs, [12, 5, 'COMPLETED', 'SCHEDULED']);
});

test('departure status SQL protects tour ownership and expected status', async () => {
  const queries = [];
  const client = {
    query: async (text, params) => {
      queries.push({ text, params });
      if (text.includes('FOR UPDATE OF t, td')) {
        return { rows: [createDepartureRow()] };
      }
      if (text.includes('UPDATE public.tour_departures')) {
        return { rows: [] };
      }
      assert.fail(`Unexpected status query: ${text}`);
    },
  };
  const repository = new DeparturesRepository({
    withTransaction: async (operation) => operation(client),
  });

  await repository.updateStatus(12, 5, 'CLOSED', 'SCHEDULED');

  const lockQuery = queries[0];
  const updateQuery = queries[1];

  assert.match(lockQuery.text, /FOR UPDATE OF t, td/);
  assert.deepEqual(lockQuery.params, [12, 5]);
  assert.match(updateQuery.text, /tour_id\s*=\s*\$3/);
  assert.match(updateQuery.text, /status\s*=\s*\$4/);
  assert.match(updateQuery.text, /\$1 <> 'CANCELLED'[\s\S]+NOT EXISTS/);
  assert.match(
    updateQuery.text,
    /\$1 <> 'COMPLETED'[\s\S]+Asia\/Ho_Chi_Minh/,
  );
  assert.deepEqual(updateQuery.params, [
    'CLOSED',
    12,
    5,
    'SCHEDULED',
  ]);
});

test('departure status race returns conflict instead of a null success', async () => {
  const service = new DeparturesService(
    {
      findByIdAndTourId: async () => createDeparture(),
      updateStatus: async () => null,
    },
    { findByIdAndCompanyId: async () => createTour() },
  );

  await assert.rejects(
    service.updateDepartureStatus({ id: 3 }, 5, 12, 'CLOSED'),
    (error) => error instanceof ConflictException,
  );
});

test('departure with any booking history cannot be deleted', async () => {
  let deleteAttempted = false;
  const service = new DeparturesService(
    {
      findByIdAndTourId: async () => createDeparture(),
      hasBookings: async () => true,
      delete: async () => {
        deleteAttempted = true;
        return true;
      },
    },
    { findByIdAndCompanyId: async () => createTour() },
  );

  await assert.rejects(
    service.deleteDeparture({ id: 3 }, 5, 12),
    (error) =>
      error instanceof ConflictException &&
      error.message.includes('booking history'),
  );
  assert.equal(deleteAttempted, false);
});

test('departure delete SQL retains a final booking-history guard', async () => {
  let queryText;
  const repository = new DeparturesRepository({
    query: async (text) => {
      queryText = text;
      return { rows: [], rowCount: 0 };
    },
  });

  await repository.delete(12, 5);

  assert.match(queryText, /tour_id\s*=\s*\$2/);
  assert.match(queryText, /NOT EXISTS/);
  assert.match(queryText, /b\.tour_departure_id\s*=\s*tour_departures\.id/);
});

test('another company cannot read or mutate a departure through its tour route', async () => {
  let departureRead = false;
  const service = new DeparturesService(
    {
      findByIdAndTourId: async () => {
        departureRead = true;
        return createDeparture();
      },
    },
    { findByIdAndCompanyId: async () => null },
  );

  await assert.rejects(
    service.getDeparture({ id: 99 }, 5, 12),
    (error) => error instanceof NotFoundException,
  );
  assert.equal(departureRead, false);
});

test('tour status SQL protects company ownership and expected status', async () => {
  let queryText;
  let queryParams;
  const repository = new ToursRepository({
    query: async (text, params) => {
      queryText = text;
      queryParams = params;
      return { rows: [] };
    },
  });

  await repository.updateStatusByIdAndCompanyId(
    5,
    3,
    'PUBLISHED',
    'DRAFT',
  );

  assert.match(queryText, /company_id\s*=\s*\$2/);
  assert.match(queryText, /status\s*=\s*\$4::varchar/);
  assert.match(queryText, /FROM public\.destinations d/);
  assert.match(queryText, /d\.status\s*=\s*'ACTIVE'/);
  assert.match(queryText, /FROM public\.tour_categories tc/);
  assert.match(queryText, /tc\.is_active\s*=\s*TRUE/);
  assert.deepEqual(queryParams, [5, 3, 'PUBLISHED', 'DRAFT']);
});

test('tour from another company is not available for status changes', async () => {
  let updateAttempted = false;
  const repository = {
    findByIdAndCompanyId: async () => null,
    updateStatusByIdAndCompanyId: async () => {
      updateAttempted = true;
      return null;
    },
  };
  const service = new ToursService(repository);

  await assert.rejects(
    service.pauseMyTour({ id: 99 }, 5),
    (error) => error instanceof NotFoundException,
  );
  assert.equal(updateAttempted, false);
});

function createTourUpdateService({
  currentTour = createTour(),
  updateResult,
}) {
  let updateInput;
  let findCount = 0;
  const repository = {
    findByIdAndCompanyId: async () => {
      findCount += 1;
      return currentTour;
    },
    isActiveDestination: async () => true,
    isActiveCategory: async () => true,
    findByCompanyAndSlug: async () => null,
    updateByIdAndCompanyId: async (_id, _companyId, input) => {
      updateInput = input;
      return updateResult === undefined
        ? { ...currentTour, ...input }
        : updateResult;
    },
  };

  return {
    service: new ToursService(repository),
    getUpdateInput: () => updateInput,
    getFindCount: () => findCount,
  };
}

test('tour without booking history can change duration', async () => {
  const context = createTourUpdateService({});

  const result = await context.service.updateMyTour(
    { id: 3 },
    5,
    { durationDays: 5 },
  );

  assert.equal(result.durationDays, 5);
  assert.equal(context.getUpdateInput().durationDays, 5);
});

test('another company cannot update tour duration', async () => {
  let updateAttempted = false;
  const service = new ToursService({
    findByIdAndCompanyId: async () => null,
    updateByIdAndCompanyId: async () => {
      updateAttempted = true;
      return null;
    },
  });

  await assert.rejects(
    service.updateMyTour(
      { id: 99 },
      5,
      { durationDays: 5 },
    ),
    NotFoundException,
  );
  assert.equal(updateAttempted, false);
});

for (const bookingStatus of [
  'PENDING',
  'CONFIRMED',
  'CANCELLED',
  'COMPLETED',
]) {
  test(`tour duration change is blocked when ${bookingStatus} history exists`, async () => {
    const context = createTourUpdateService({ updateResult: null });

    await assert.rejects(
      context.service.updateMyTour(
        { id: 3 },
        5,
        { durationDays: 5 },
      ),
      (error) =>
        error instanceof ConflictException &&
        error.message.includes('snapshot'),
    );
    assert.equal(context.getFindCount(), 2);
  });
}

test('tour with booking history can update other fields when duration is unchanged', async () => {
  const currentTour = createTour();
  const context = createTourUpdateService({
    currentTour,
    updateResult: {
      ...currentTour,
      title: 'Updated title',
    },
  });

  const result = await context.service.updateMyTour(
    { id: 3 },
    5,
    { title: 'Updated title' },
  );

  assert.equal(result.title, 'Updated title');
  assert.equal(context.getUpdateInput().durationDays, 3);
});

test('tour update transaction locks ownership and protects duration history race', async () => {
  const statements = [];
  const client = {
    query: async (text, params) => {
      statements.push({ text, params });

      if (text.includes('SELECT id') && text.includes('FOR UPDATE')) {
        return { rows: [{ id: 5, travel_style: 'EXPLORE' }] };
      }
      if (text.includes('UPDATE public.tours AS tour')) {
        return { rows: [] };
      }

      assert.fail(`Unexpected tour update query: ${text}`);
    },
  };
  const repository = new ToursRepository({
    withTransaction: async (operation) => operation(client),
  });

  const result = await repository.updateByIdAndCompanyId(
    5,
    3,
    {
      destinationId: 2,
      categoryId: 4,
      title: 'Test tour',
      slug: 'test-tour',
      description: 'Test description',
      durationDays: 5,
      travelStyle: 'EXPLORE',
      cancellationPolicy: 'Test policy',
    },
  );

  const lock = statements[0];
  const update = statements[1];
  assert.equal(result, null);
  assert.match(lock.text, /company_id\s*=\s*\$2/);
  assert.match(lock.text, /FOR UPDATE/);
  assert.deepEqual(lock.params, [5, 3]);
  assert.match(update.text, /company_id\s*=\s*\$2/);
  assert.match(update.text, /tour\.duration_days\s*=\s*\$8/);
  assert.match(update.text, /NOT EXISTS/);
  assert.match(update.text, /INNER JOIN public\.bookings b/);
  assert.doesNotMatch(update.text, /b\.status\s*=/);
});

test('tour cannot be published with an inactive destination or category', async () => {
  let updateAttempted = false;
  const repository = {
    findByIdAndCompanyId: async () => createTour(),
    isActiveDestination: async () => true,
    isActiveCategory: async () => false,
    updateStatusByIdAndCompanyId: async () => {
      updateAttempted = true;
      return null;
    },
  };
  const service = new ToursService(repository);

  await assert.rejects(
    service.publishMyTour({ id: 3 }, 5),
    (error) =>
      error instanceof ConflictException &&
      error.message.includes('inactive'),
  );
  assert.equal(updateAttempted, false);
});

test('publishing a valid tour preserves the checked source status', async () => {
  const tour = createTour({ status: 'PAUSED' });
  let updateArgs;
  const repository = {
    findByIdAndCompanyId: async () => tour,
    isActiveDestination: async () => true,
    isActiveCategory: async () => true,
    updateStatusByIdAndCompanyId: async (...args) => {
      updateArgs = args;
      return { ...tour, status: 'PUBLISHED' };
    },
  };
  const service = new ToursService(repository);

  const result = await service.publishMyTour({ id: 3 }, 5);

  assert.equal(result.status, 'PUBLISHED');
  assert.deepEqual(updateArgs, [5, 3, 'PUBLISHED', 'PAUSED']);
});

for (const tourStatus of ['PAUSED', 'ARCHIVED', 'DRAFT']) {
  test(`a ${tourStatus} tour cannot accept a new booking`, async () => {
    let insertAttempted = false;
    const client = {
      query: async (text) => {
        if (text.includes('t.id AS tour_id')) {
          return { rows: [{ tour_id: 5, company_id: 3 }] };
        }
        if (text.includes('FROM public.companies')) {
          return { rows: [{ id: 3, status: 'ACTIVE' }] };
        }
        if (text.includes('t.status AS tour_status')) {
          return {
            rows: [{
              id: 12,
              tour_id: 5,
              departure_date: '2026-12-20',
              price_per_person: '100000',
              capacity: 10,
              status: 'SCHEDULED',
              tour_status: tourStatus,
            }],
          };
        }

        if (text.includes('INSERT INTO public.bookings')) {
          insertAttempted = true;
        }

        assert.fail(`Unexpected booking query: ${text}`);
      },
    };
    const service = new BookingsService(
      { withTransaction: async (operation) => operation(client) },
      {},
      { emitToUser() {} },
      {},
    );

    await assert.rejects(
      service.createBooking(7, {
        tourDepartureId: 12,
        guestCount: 1,
        contactName: 'Test customer',
        contactEmail: 'customer@example.test',
        contactPhone: '0900000000',
      }),
      (error) =>
        error instanceof ConflictException &&
        error.message.includes('not accepting new bookings'),
    );
    assert.equal(insertAttempted, false);
  });
}

test('booking creation locks company before tour and departure', async () => {
  const statements = [];
  const client = {
    query: async (text) => {
      statements.push(text);
      if (text.includes('t.id AS tour_id')) {
        return { rows: [{ tour_id: 5, company_id: 3 }] };
      }
      if (text.includes('FROM public.companies')) {
        return { rows: [{ id: 3, status: 'ACTIVE' }] };
      }
      return { rows: [] };
    },
  };
  const service = new BookingsService(
    { withTransaction: async (operation) => operation(client) },
    {},
    { emitToUser() {} },
    {},
  );

  await assert.rejects(
    service.createBooking(7, { tourDepartureId: 12 }),
    (error) => error instanceof NotFoundException,
  );
  assert.match(statements[0], /t\.id AS tour_id/);
  assert.match(statements[1], /FROM public\.companies/);
  assert.match(statements[1], /FOR UPDATE/);
  assert.match(statements[2], /FOR UPDATE OF t, td/);
});

for (const companyStatus of ['SUSPENDED', 'PENDING', 'ARCHIVED']) {
  test(`a ${companyStatus} company cannot accept a new booking`, async () => {
    let laterQueryAttempted = false;
    const client = {
      query: async (text) => {
        if (text.includes('t.id AS tour_id')) {
          return { rows: [{ tour_id: 5, company_id: 3 }] };
        }
        if (text.includes('FROM public.companies')) {
          return { rows: [{ id: 3, status: companyStatus }] };
        }
        laterQueryAttempted = true;
        return { rows: [] };
      },
    };
    const service = new BookingsService(
      { withTransaction: async (operation) => operation(client) },
      {},
      { emitToUser() {} },
      {},
    );

    await assert.rejects(
      service.createBooking(7, { tourDepartureId: 12 }),
      (error) =>
        error instanceof ConflictException &&
        error.message.includes('not active'),
    );
    assert.equal(laterQueryAttempted, false);
  });
}

test('a missing tour company cannot accept a new booking', async () => {
  const client = {
    query: async (text) => {
      if (text.includes('t.id AS tour_id')) {
        return { rows: [{ tour_id: 5, company_id: 999 }] };
      }
      if (text.includes('FROM public.companies')) {
        return { rows: [] };
      }
      assert.fail(`Unexpected booking query: ${text}`);
    },
  };
  const service = new BookingsService(
    { withTransaction: async (operation) => operation(client) },
    {},
    { emitToUser() {} },
    {},
  );

  await assert.rejects(
    service.createBooking(7, { tourDepartureId: 12 }),
    ConflictException,
  );
});

test('booking INSERT rechecks company, tour, and departure availability', async () => {
  let insertSql;
  const client = {
    query: async (text, params) => {
      if (text.includes('t.id AS tour_id')) {
        return { rows: [{ tour_id: 5, company_id: 3 }] };
      }
      if (text.includes('FROM public.companies')) {
        return { rows: [{ id: 3, status: 'ACTIVE' }] };
      }
      if (text.includes('t.status AS tour_status')) {
        return { rows: [{ ...createDepartureRow(), tour_status: 'PUBLISHED' }] };
      }
      if (text.includes('SUM(guest_count)')) {
        return { rows: [{ reserved_slots: 0 }] };
      }
      if (text.includes('INSERT INTO public.bookings')) {
        insertSql = text;
        return { rows: [] };
      }
      assert.fail(`Unexpected booking query: ${text} ${params}`);
    },
  };
  const service = new BookingsService(
    { withTransaction: async (operation) => operation(client) },
    {},
    { emitToUser() {} },
    {},
  );

  await assert.rejects(
    service.createBooking(7, {
      tourDepartureId: 12,
      guestCount: 1,
      contactName: 'Test customer',
      contactEmail: 'customer@example.test',
    }),
    ConflictException,
  );
  assert.match(insertSql, /c\.status = 'ACTIVE'/);
  assert.match(insertSql, /t\.status = 'PUBLISHED'/);
  assert.match(insertSql, /td\.status = 'SCHEDULED'/);
});

test('customer booking history remains readable without company status filtering', async () => {
  let requestedUserId;
  const service = new BookingsService(
    {},
    {
      findByUserId: async (userId) => {
        requestedUserId = userId;
        return [{
          id: 41,
          userId,
          tourDepartureId: 12,
          guestCount: 2,
          unitPrice: 100000,
          contactName: 'Test customer',
          contactEmail: 'customer@example.test',
          contactPhone: null,
          specialRequest: null,
          status: 'CONFIRMED',
          companyName: 'STS Travel Company 01',
          paymentId: 8,
          paymentStatus: 'SUCCESS',
          paymentAmount: 200000,
          paymentMethod: 'SIMULATED',
          paymentPaidAt: new Date('2026-10-12T00:00:00Z'),
          createdAt: new Date(),
          updatedAt: new Date(),
        }];
      },
    },
    { emitToUser() {} },
    {},
  );

  const history = await service.getMyBookings(7);
  assert.equal(requestedUserId, 7);
  assert.equal(history.length, 1);
  assert.equal(history[0].totalAmount, 200000);
  assert.deepEqual(history[0].payment, {
    id: 8,
    status: 'SUCCESS',
    amount: 200000,
    paymentMethod: 'SIMULATED',
    paidAt: new Date('2026-10-12T00:00:00Z'),
  });
});

test('company admin cannot confirm a booking without successful payment', async () => {
  let updateAttempted = false;
  const booking = createCompanyBooking();
  const repository = {
    findByIdAndCompanyId: async () => ({ ...booking }),
    hasSuccessfulPaymentByIdAndCompanyId: async () => false,
    updateStatusByCompany: async () => {
      updateAttempted = true;
      return null;
    },
  };
  const service = new BookingsService(
    {},
    repository,
    { emitToUser() {} },
  );

  await assert.rejects(
    service.updateCompanyBookingStatus(3, booking.id, 'CONFIRMED'),
    (error) =>
      error instanceof ConflictException &&
      error.message.includes('after successful payment'),
  );
  assert.equal(updateAttempted, false);
});

test('a concurrent payment confirmation wins over a stale company status update', async () => {
  const booking = createCompanyBooking();
  let currentStatus = 'PENDING';
  const repository = {
    findByIdAndCompanyId: async () => ({
      ...booking,
      status: currentStatus,
    }),
    hasSuccessfulPaymentByIdAndCompanyId: async () => true,
    updateStatusByCompany: async (
      bookingId,
      companyId,
      targetStatus,
      expectedStatus,
    ) => {
      assert.equal(bookingId, booking.id);
      assert.equal(companyId, 3);
      assert.equal(targetStatus, 'CONFIRMED');
      assert.equal(expectedStatus, 'PENDING');

      currentStatus = 'CONFIRMED';
      return null;
    },
  };
  const service = new BookingsService(
    {},
    repository,
    { emitToUser() {} },
  );

  await assert.rejects(
    service.updateCompanyBookingStatus(3, booking.id, 'CONFIRMED'),
    (error) =>
      error instanceof ConflictException &&
      error.message.includes('status changed to CONFIRMED'),
  );
});

test('company status UPDATE requires successful payment in the SQL predicate', async () => {
  let queryText;
  let queryParams;
  const repository = new BookingsRepository({
    query: async (text, params) => {
      queryText = text;
      queryParams = params;
      return { rows: [] };
    },
  });

  await repository.updateStatusByCompany(
    41,
    3,
    'CONFIRMED',
    'PENDING',
  );

  assert.match(queryText, /p\.status\s*=\s*'SUCCESS'/);
  assert.match(queryText, /EXISTS\s*\(\s*SELECT 1\s+FROM public\.payments p/s);
  assert.deepEqual(queryParams, [41, 3, 'CONFIRMED', 'PENDING']);
});

test('company booking detail scopes payment selection to the owning company', async () => {
  const queries = [];
  const repository = new BookingsRepository({
    query: async (text, params) => {
      queries.push({ text, params });
      return { rows: [] };
    },
  });

  await repository.findByCompanyId(3);
  await repository.findByIdAndCompanyId(41, 3);

  assert.equal(queries.length, 2);

  for (const query of queries) {
    assert.match(query.text, /LEFT JOIN LATERAL/);
    assert.match(query.text, /p\.booking_id\s*=\s*b\.id/);
    assert.match(
      query.text,
      /CASE WHEN p\.status = 'SUCCESS' THEN 0 ELSE 1 END/,
    );
  }

  assert.match(queries[0].text, /t\.company_id\s*=\s*\$1/);
  assert.deepEqual(queries[0].params, [3]);
  assert.match(queries[1].text, /b\.id\s*=\s*\$1/);
  assert.match(queries[1].text, /t\.company_id\s*=\s*\$2/);
  assert.deepEqual(queries[1].params, [41, 3]);
});

test('company booking maps the selected payment without inferring from booking status', async () => {
  const booking = {
    ...createCompanyBooking('CONFIRMED'),
    paymentId: 8,
    paymentStatus: 'SUCCESS',
    paymentAmount: '2500000',
    paymentMethod: 'SIMULATED',
    paymentPaidAt: new Date('2026-10-18T10:00:00Z'),
  };
  const repository = {
    findByIdAndCompanyId: async (bookingId, companyId) => {
      assert.equal(bookingId, 41);
      assert.equal(companyId, 3);
      return booking;
    },
  };
  const service = new BookingsService(
    {},
    repository,
    { emitToUser() {} },
    {},
  );

  const result = await service.getCompanyBookingById(3, 41);

  assert.deepEqual(result.payment, {
    id: 8,
    status: 'SUCCESS',
    amount: 2500000,
    paymentMethod: 'SIMULATED',
    paidAt: booking.paymentPaidAt,
  });
  assert.equal(result.status, 'CONFIRMED');
  assert.equal(result.totalAmount, 200000);
  assert.equal('paymentId' in result, false);
});

test('company booking returns a four-day tour end as the calendar date 2026-11-28', async () => {
  const booking = {
    ...createCompanyBooking('CONFIRMED'),
    durationDays: 4,
    departureDate: '2026-11-25',
    tourEndDate: '2026-11-28',
    canComplete: false,
  };
  const repository = {
    findByIdAndCompanyId: async () => booking,
  };
  const service = new BookingsService(
    {},
    repository,
    { emitToUser() {} },
    {},
  );

  const result = await service.getCompanyBookingById(3, 41);

  assert.equal(result.durationDays, 4);
  assert.equal(result.departureDate, '2026-11-25');
  assert.equal(result.tourEndDate, '2026-11-28');
  assert.equal(result.canComplete, false);
});

test('company booking SQL serializes tour end dates without a timezone conversion', async () => {
  const queries = [];
  const repository = new BookingsRepository({
    query: async (text) => {
      queries.push(text);
      return { rows: [] };
    },
  });

  await repository.findByCompanyId(3);
  await repository.findByIdAndCompanyId(41, 3);

  for (const query of queries) {
    assert.match(
      query,
      /TO_CHAR\(\s*COALESCE\(b\.departure_date_snapshot, td\.departure_date\)\s*\+ COALESCE\(b\.duration_days_snapshot, t\.duration_days\) - 1,\s*'YYYY-MM-DD'\s*\) AS "tourEndDate"/s,
    );
    assert.match(
      query,
      /CURRENT_TIMESTAMP AT TIME ZONE 'Asia\/Ho_Chi_Minh'/,
    );
  }
});

test('company cannot complete a four-day tour during its end date', async () => {
  const booking = {
    ...createCompanyBooking('CONFIRMED'),
    durationDays: 4,
    departureDate: '2026-11-25',
    tourEndDate: '2026-11-28',
    canComplete: false,
  };
  let updateAttempted = false;
  const repository = {
    findByIdAndCompanyId: async () => booking,
    updateStatusByCompany: async () => {
      updateAttempted = true;
      return null;
    },
  };
  const service = new BookingsService(
    {},
    repository,
    { emitToUser() {} },
    {},
  );

  await assert.rejects(
    service.updateCompanyBookingStatus(3, 41, 'COMPLETED'),
    (error) => error instanceof ConflictException,
  );
  assert.equal(updateAttempted, false);
});

test('company can complete a four-day tour from the day after its end date', async () => {
  const booking = {
    ...createCompanyBooking('CONFIRMED'),
    durationDays: 4,
    departureDate: '2026-11-25',
    tourEndDate: '2026-11-28',
    canComplete: true,
  };
  const repository = {
    findByIdAndCompanyId: async () => booking,
    updateStatusByCompany: async () => ({
      ...booking,
      status: 'COMPLETED',
    }),
  };
  const service = new BookingsService(
    {},
    repository,
    { emitToUser() {} },
    {},
  );

  const result = await service.updateCompanyBookingStatus(
    3,
    41,
    'COMPLETED',
  );

  assert.equal(result.status, 'COMPLETED');
  assert.equal(result.tourEndDate, '2026-11-28');
});

test('company cannot complete a booking before the tour starts', async () => {
  let updateAttempted = false;
  const booking = {
    ...createCompanyBooking('CONFIRMED'),
    departureDate: '2026-11-25',
    tourEndDate: '2026-11-27',
    canComplete: false,
  };
  const repository = {
    findByIdAndCompanyId: async () => booking,
    updateStatusByCompany: async () => {
      updateAttempted = true;
      return null;
    },
  };
  const service = new BookingsService(
    {},
    repository,
    { emitToUser() {} },
    {},
  );

  await assert.rejects(
    service.updateCompanyBookingStatus(3, booking.id, 'COMPLETED'),
    (error) =>
      error instanceof ConflictException &&
      error.message.includes('after the tour has ended'),
  );
  assert.equal(updateAttempted, false);
});

test('company cannot complete a booking while the tour is in progress', async () => {
  let updateAttempted = false;
  const booking = {
    ...createCompanyBooking('CONFIRMED'),
    departureDate: '2026-10-18',
    durationDays: 3,
    tourEndDate: '2026-10-20',
    canComplete: false,
  };
  const repository = {
    findByIdAndCompanyId: async () => booking,
    updateStatusByCompany: async () => {
      updateAttempted = true;
      return null;
    },
  };
  const service = new BookingsService(
    {},
    repository,
    { emitToUser() {} },
    {},
  );

  await assert.rejects(
    service.updateCompanyBookingStatus(3, booking.id, 'COMPLETED'),
    (error) =>
      error instanceof ConflictException &&
      error.message.includes('after the tour has ended'),
  );
  assert.equal(updateAttempted, false);
});

test('company can complete its confirmed booking after the tour has ended', async () => {
  const booking = {
    ...createCompanyBooking('CONFIRMED'),
    departureDate: '2026-10-10',
    durationDays: 3,
    tourEndDate: '2026-10-12',
    canComplete: true,
  };
  let updateArgs;
  const repository = {
    findByIdAndCompanyId: async () => booking,
    updateStatusByCompany: async (...args) => {
      updateArgs = args;
      return { ...booking, status: 'COMPLETED' };
    },
  };
  const service = new BookingsService(
    {},
    repository,
    { emitToUser() {} },
    {},
  );

  const result = await service.updateCompanyBookingStatus(
    3,
    booking.id,
    'COMPLETED',
  );

  assert.equal(result.status, 'COMPLETED');
  assert.deepEqual(updateArgs, [41, 3, 'COMPLETED', 'CONFIRMED']);

  let queryText;
  const sqlRepository = new BookingsRepository({
    query: async (text) => {
      queryText = text;
      return { rows: [] };
    },
  });

  await sqlRepository.updateStatusByCompany(
    41,
    3,
    'COMPLETED',
    'CONFIRMED',
  );

  assert.match(
    queryText,
    /COALESCE\(b\.departure_date_snapshot, td\.departure_date\)\s*\+ COALESCE\(b\.duration_days_snapshot, t\.duration_days\) - 1 <\s+\(CURRENT_TIMESTAMP AT TIME ZONE 'Asia\/Ho_Chi_Minh'\)::date/,
  );
  assert.match(queryText, /t\.company_id\s*=\s*\$2/);
  assert.match(queryText, /b\.status\s*=\s*\$4/);
});

test('company cannot complete a booking from the wrong status', async () => {
  let updateAttempted = false;
  const booking = {
    ...createCompanyBooking('PENDING'),
    canComplete: true,
  };
  const repository = {
    findByIdAndCompanyId: async () => booking,
    updateStatusByCompany: async () => {
      updateAttempted = true;
      return null;
    },
  };
  const service = new BookingsService(
    {},
    repository,
    { emitToUser() {} },
    {},
  );

  await assert.rejects(
    service.updateCompanyBookingStatus(3, booking.id, 'COMPLETED'),
    (error) =>
      error instanceof ConflictException &&
      error.message.includes('from PENDING to COMPLETED'),
  );
  assert.equal(updateAttempted, false);
});

test('company cannot complete a booking owned by another company', async () => {
  let updateAttempted = false;
  const repository = {
    findByIdAndCompanyId: async () => null,
    updateStatusByCompany: async () => {
      updateAttempted = true;
      return null;
    },
  };
  const service = new BookingsService(
    {},
    repository,
    { emitToUser() {} },
    {},
  );

  await assert.rejects(
    service.updateCompanyBookingStatus(99, 41, 'COMPLETED'),
    (error) => error instanceof NotFoundException,
  );
  assert.equal(updateAttempted, false);
});

function createCancellationService({ booking, hasSuccessfulPayment = false }) {
  let cancellationArgs;
  const repository = {
    findByIdAndCompanyId: async () => booking,
    hasSuccessfulPaymentByIdAndCompanyId: async () => hasSuccessfulPayment,
    cancelPendingByCompany: async (...args) => {
      cancellationArgs = args;
      return { ...booking, status: 'CANCELLED' };
    },
  };
  const service = new BookingsService(
    {},
    repository,
    { emitToUser() {} },
    {},
  );

  return {
    service,
    getCancellationArgs: () => cancellationArgs,
  };
}

test('company can cancel a pending booking without a successful payment', async () => {
  const booking = createCompanyBooking('PENDING');
  const context = createCancellationService({ booking });

  const result = await context.service.updateCompanyBookingStatus(
    3,
    booking.id,
    'CANCELLED',
  );

  assert.equal(result.status, 'CANCELLED');
  assert.deepEqual(context.getCancellationArgs(), [41, 3, 'PENDING']);
});

for (const paymentStatus of ['FAILED', 'CANCELLED']) {
  test(`company can cancel a pending booking whose selected payment is ${paymentStatus}`, async () => {
    const booking = {
      ...createCompanyBooking('PENDING'),
      paymentId: 83,
      paymentStatus,
    };
    const context = createCancellationService({ booking });

    const result = await context.service.updateCompanyBookingStatus(
      3,
      booking.id,
      'CANCELLED',
    );

    assert.equal(result.status, 'CANCELLED');
    assert.deepEqual(context.getCancellationArgs(), [41, 3, 'PENDING']);
  });
}

test('company cannot cancel a pending booking with a successful payment', async () => {
  const successfulPayment = createPaymentRow({ status: 'SUCCESS' });
  const booking = createCompanyBooking('PENDING');
  const context = createCancellationService({
    booking,
    hasSuccessfulPayment: true,
  });

  await assert.rejects(
    context.service.updateCompanyBookingStatus(3, booking.id, 'CANCELLED'),
    (error) =>
      error instanceof ConflictException &&
      error.message.includes('successful payment'),
  );
  assert.equal(context.getCancellationArgs(), undefined);
  assert.equal(successfulPayment.status, 'SUCCESS');
});

for (const hasSuccessfulPayment of [true, false]) {
  test(`company cannot cancel a confirmed booking when successful payment is ${hasSuccessfulPayment}`, async () => {
    const booking = createCompanyBooking('CONFIRMED');
    const context = createCancellationService({
      booking,
      hasSuccessfulPayment,
    });

    await assert.rejects(
      context.service.updateCompanyBookingStatus(3, booking.id, 'CANCELLED'),
      (error) =>
        error instanceof ConflictException &&
        error.message.includes('refund workflow'),
    );
    assert.equal(context.getCancellationArgs(), undefined);
  });
}

for (const status of ['CANCELLED', 'COMPLETED']) {
  test(`company cannot cancel a booking that is already ${status}`, async () => {
    const booking = createCompanyBooking(status);
    const context = createCancellationService({ booking });

    await assert.rejects(
      context.service.updateCompanyBookingStatus(3, booking.id, 'CANCELLED'),
      (error) => error instanceof ConflictException,
    );
    assert.equal(context.getCancellationArgs(), undefined);
  });
}

test('company cannot cancel a booking owned by another company', async () => {
  let cancellationAttempted = false;
  const repository = {
    findByIdAndCompanyId: async () => null,
    cancelPendingByCompany: async () => {
      cancellationAttempted = true;
      return null;
    },
  };
  const service = new BookingsService(
    {},
    repository,
    { emitToUser() {} },
    {},
  );

  await assert.rejects(
    service.updateCompanyBookingStatus(99, 41, 'CANCELLED'),
    (error) => error instanceof NotFoundException,
  );
  assert.equal(cancellationAttempted, false);
});

async function runCancellationTransaction() {
  const statements = [];
  const client = {
    query: async (text, params) => {
      statements.push({ text, params });

      if (text.includes('SELECT b.id') && text.includes('FOR UPDATE OF b')) {
        return { rows: [{ id: 41 }] };
      }

      if (text.includes('UPDATE public.bookings b')) {
        return { rows: [{ ...createCompanyBooking(), status: 'CANCELLED' }] };
      }

      if (
        text.includes('SELECT p.id') &&
        text.includes('FOR UPDATE OF p')
      ) {
        return { rows: [] };
      }

      if (text.includes('UPDATE public.payments')) {
        return { rows: [] };
      }

      assert.fail(`Unexpected cancellation transaction query: ${text}`);
    },
  };
  const repository = new BookingsRepository({
    withTransaction: async (operation) => operation(client),
  });

  const result = await repository.cancelPendingByCompany(41, 3, 'PENDING');
  return { result, statements };
}

test('cancellation SQL protects ownership, expected status, and successful payment', async () => {
  const outcome = await runCancellationTransaction();
  const bookingUpdate = outcome.statements.find(({ text }) =>
    text.includes('UPDATE public.bookings b'),
  );
  const paymentUpdate = outcome.statements.find(({ text }) =>
    text.includes('UPDATE public.payments'),
  );

  assert.equal(outcome.result.status, 'CANCELLED');
  assert.deepEqual(bookingUpdate.params, [41, 3, 'PENDING']);
  assert.match(bookingUpdate.text, /owned_tour\.company_id\s*=\s*\$2/);
  assert.match(bookingUpdate.text, /b\.status\s*=\s*\$3/);
  assert.match(bookingUpdate.text, /\$3\s*=\s*'PENDING'/);
  assert.match(bookingUpdate.text, /NOT EXISTS[\s\S]+status\s*=\s*'SUCCESS'/);
  assert.deepEqual(paymentUpdate.params, [41]);
  assert.match(paymentUpdate.text, /status\s*=\s*'CANCELLED'/);
  assert.match(paymentUpdate.text, /status\s*=\s*'PENDING'/);
});

test('cancellation closes pending payment attempts after cancelling the booking in one transaction', async () => {
  const outcome = await runCancellationTransaction();
  const bookingLockIndex = outcome.statements.findIndex(({ text }) =>
    text.includes('FOR UPDATE OF b'),
  );
  const bookingUpdateIndex = outcome.statements.findIndex(({ text }) =>
    text.includes('UPDATE public.bookings b'),
  );
  const paymentLockIndex = outcome.statements.findIndex(({ text }) =>
    text.includes('FOR UPDATE OF p'),
  );
  const paymentUpdateIndex = outcome.statements.findIndex(({ text }) =>
    text.includes('UPDATE public.payments'),
  );

  assert.ok(bookingLockIndex < paymentLockIndex);
  assert.ok(paymentLockIndex < bookingUpdateIndex);
  assert.ok(bookingUpdateIndex < paymentUpdateIndex);
});

function createCustomerCancellationService({
  booking,
  successfulPayment = null,
  cancellationResult,
}) {
  let cancellationArgs;
  const repository = {
    findById: async () => booking,
    cancelPendingByUser: async (...args) => {
      cancellationArgs = args;
      return cancellationResult === undefined
        ? { ...booking, status: 'CANCELLED' }
        : cancellationResult;
    },
  };
  const service = new BookingsService(
    {},
    repository,
    { emitToUser() {} },
    {
      findSuccessfulByBookingId: async () => successfulPayment,
    },
  );

  return {
    service,
    getCancellationArgs: () => cancellationArgs,
  };
}

test('customer can cancel own pending booking without payment', async () => {
  const booking = createCompanyBooking('PENDING');
  const context = createCustomerCancellationService({ booking });

  const result = await context.service.cancelMyBooking(
    booking.userId,
    booking.id,
  );

  assert.equal(result.status, 'CANCELLED');
  assert.deepEqual(context.getCancellationArgs(), [41, 7, 'PENDING']);
});

for (const paymentStatus of ['FAILED', 'CANCELLED', 'PENDING']) {
  test(`customer can cancel pending booking with ${paymentStatus} attempt`, async () => {
    const booking = {
      ...createCompanyBooking('PENDING'),
      paymentStatus,
    };
    const context = createCustomerCancellationService({ booking });

    const result = await context.service.cancelMyBooking(7, 41);

    assert.equal(result.status, 'CANCELLED');
  });
}

test('customer cannot cancel pending booking with successful payment', async () => {
  const booking = createCompanyBooking('PENDING');
  const context = createCustomerCancellationService({
    booking,
    successfulPayment: createPaymentRow({ status: 'SUCCESS' }),
  });

  await assert.rejects(
    context.service.cancelMyBooking(7, 41),
    (error) =>
      error instanceof ConflictException &&
      error.message.includes('successful payment'),
  );
  assert.equal(context.getCancellationArgs(), undefined);
});

for (const status of ['CONFIRMED', 'COMPLETED', 'CANCELLED']) {
  test(`customer cannot cancel ${status} booking`, async () => {
    const context = createCustomerCancellationService({
      booking: createCompanyBooking(status),
    });

    await assert.rejects(
      context.service.cancelMyBooking(7, 41),
      (error) => error instanceof ConflictException,
    );
    assert.equal(context.getCancellationArgs(), undefined);
  });
}

test('customer cannot cancel another customer booking', async () => {
  const context = createCustomerCancellationService({
    booking: createCompanyBooking('PENDING'),
  });

  await assert.rejects(
    context.service.cancelMyBooking(99, 41),
    (error) => error instanceof NotFoundException,
  );
  assert.equal(context.getCancellationArgs(), undefined);
});

test('customer cancellation SQL protects ownership, state, and payments in one transaction', async () => {
  const statements = [];
  const client = {
    query: async (text, params) => {
      statements.push({ text, params });

      if (text.includes('FOR UPDATE OF b')) {
        return { rows: [{ id: 41 }] };
      }
      if (text.includes('FOR UPDATE OF p')) {
        return { rows: [{ id: 83 }] };
      }
      if (text.includes('UPDATE public.bookings b')) {
        return {
          rows: [{ ...createCompanyBooking(), status: 'CANCELLED' }],
        };
      }
      if (text.includes('UPDATE public.payments')) {
        return { rows: [] };
      }

      assert.fail(`Unexpected customer cancellation query: ${text}`);
    },
  };
  const repository = new BookingsRepository({
    withTransaction: async (operation) => operation(client),
  });

  const result = await repository.cancelPendingByUser(41, 7, 'PENDING');
  const bookingLock = statements.find(({ text }) =>
    text.includes('FOR UPDATE OF b'),
  );
  const paymentLockIndex = statements.findIndex(({ text }) =>
    text.includes('FOR UPDATE OF p'),
  );
  const bookingUpdateIndex = statements.findIndex(({ text }) =>
    text.includes('UPDATE public.bookings b'),
  );
  const bookingUpdate = statements[bookingUpdateIndex];
  const paymentUpdate = statements.find(({ text }) =>
    text.includes('UPDATE public.payments'),
  );

  assert.equal(result.status, 'CANCELLED');
  assert.deepEqual(bookingLock.params, [41, 7]);
  assert.match(bookingLock.text, /b\.user_id\s*=\s*\$2/);
  assert.deepEqual(bookingUpdate.params, [41, 7, 'PENDING']);
  assert.match(bookingUpdate.text, /b\.user_id\s*=\s*\$2/);
  assert.match(bookingUpdate.text, /b\.status\s*=\s*\$3/);
  assert.match(bookingUpdate.text, /NOT EXISTS[\s\S]+status\s*=\s*'SUCCESS'/);
  assert.match(paymentUpdate.text, /status\s*=\s*'PENDING'/);
  assert.ok(paymentLockIndex < bookingUpdateIndex);
});

test('customer booking list prioritizes successful payment attempts', async () => {
  let queryText;
  const repository = new BookingsRepository({
    query: async (text) => {
      queryText = text;
      return { rows: [] };
    },
  });

  await repository.findByUserId(7);

  assert.match(
    queryText,
    /CASE WHEN p\.status = 'SUCCESS' THEN 0 ELSE 1 END/,
  );
  assert.match(queryText, /selected_payment\.payment_method AS "paymentMethod"/);
  assert.match(queryText, /selected_payment\.paid_at AS "paymentPaidAt"/);
  assert.match(
    queryText,
    /COALESCE\(b\.company_name_snapshot, c\.name\) AS "companyName"/,
  );
  assert.match(queryText, /WHERE b\.user_id = \$1/);
  assert.doesNotMatch(queryText, /t\.status\s*=/);
  assert.doesNotMatch(queryText, /c\.status\s*=/);
});

async function runPaymentSimulation({ bookingUpdateSucceeds }) {
  const statements = [];
  let committed = false;
  let rolledBack = false;
  const client = {
    query: async (text) => {
      statements.push(text);

      if (text.includes("payment_method = 'VNPAY'") && text.includes('SELECT id')) return { rows: [] };

      if (
        text.includes('FROM public.bookings b') &&
        text.includes('FOR UPDATE OF b')
      ) {
        return { rows: [createBookingPaymentContext()] };
      }

      if (
        text.includes('FROM public.payments') &&
        text.includes('FOR UPDATE')
      ) {
        return { rows: [createPaymentRow()] };
      }

      if (text.includes('UPDATE public.payments')) {
        return {
          rows: [
            createPaymentRow({
              status: 'SUCCESS',
              transactionReference: 'SIM-TEST-83',
              paidAt: new Date('2026-10-12T00:00:00Z'),
            }),
          ],
        };
      }

      if (text.includes('UPDATE public.bookings')) {
        return {
          rows: bookingUpdateSucceeds ? [{ id: 41 }] : [],
        };
      }

      assert.fail(`Unexpected payment transaction query: ${text}`);
    },
  };
  const databaseService = {
    withTransaction: async (operation) => {
      try {
        const result = await operation(client);
        committed = true;
        return result;
      } catch (error) {
        rolledBack = true;
        throw error;
      }
    },
  };
  const service = new PaymentsService(databaseService, {}, { get: () => 'true' });

  return {
    result: await service.simulatePayment(7, 83, { result: 'SUCCESS' }),
    statements,
    committed,
    rolledBack,
  };
}

test('expired booking cannot create a payment', async () => {
  const statements = [];
  let rolledBack = false;
  const client = {
    query: async (text) => {
      statements.push(text);
      assert.match(text, /FROM public\.bookings b/);
      return {
        rows: [
          {
            id: 41,
            userId: 7,
            guestCount: 2,
            unitPrice: 100000,
            departureDate: '2026-10-15',
            status: 'PENDING',
          },
        ],
      };
    },
  };
  const databaseService = {
    withTransaction: async (operation) => {
      try {
        return await operation(client);
      } catch (error) {
        rolledBack = true;
        throw error;
      }
    },
  };
  const service = new PaymentsService(databaseService, {}, { get: () => 'true' });

  await assert.rejects(
    service.createPayment(7, 41),
    (error) =>
      error instanceof BadRequestException &&
      error.message.includes('departure date has passed'),
  );
  assert.equal(rolledBack, true);
  assert.equal(
    statements.some((sql) => sql.includes('INSERT INTO public.payments')),
    false,
  );
});

test('expired booking payment cannot be simulated as successful', async () => {
  const statements = [];
  let rolledBack = false;
  const client = {
    query: async (text) => {
      statements.push(text);

      if (
        text.includes('FROM public.bookings b') &&
        text.includes('FOR UPDATE OF b')
      ) {
        return {
          rows: [
            createBookingPaymentContext({
              departureDate: '2026-10-15',
            }),
          ],
        };
      }

      assert.fail(`Unexpected expired payment query: ${text}`);
    },
  };
  const databaseService = {
    withTransaction: async (operation) => {
      try {
        return await operation(client);
      } catch (error) {
        rolledBack = true;
        throw error;
      }
    },
  };
  const service = new PaymentsService(databaseService, {}, { get: () => 'true' });

  await assert.rejects(
    service.simulatePayment(7, 83, { result: 'SUCCESS' }),
    (error) =>
      error instanceof BadRequestException &&
      error.message.includes('departure date has passed'),
  );
  assert.equal(rolledBack, true);
  assert.equal(
    statements.some((sql) => sql.includes('UPDATE public.payments')),
    false,
  );
  assert.equal(
    statements.some((sql) => sql.includes('UPDATE public.bookings')),
    false,
  );
});

test('successful payment and booking confirmation complete in the same transaction', async () => {
  const outcome = await runPaymentSimulation({
    bookingUpdateSucceeds: true,
  });

  assert.equal(outcome.result.status, 'SUCCESS');
  assert.equal(outcome.committed, true);
  assert.equal(outcome.rolledBack, false);
  assert.ok(
    outcome.statements.findIndex((sql) => sql.includes('UPDATE public.payments')) <
      outcome.statements.findIndex((sql) => sql.includes('UPDATE public.bookings')),
  );
  assert.match(
    outcome.statements.find((sql) => sql.includes('UPDATE public.bookings')),
    /RETURNING id/,
  );
});

test('payment and cancellation use the same booking-first lock order in mocked transactions', async () => {
  const paymentOutcome = await runPaymentSimulation({
    bookingUpdateSucceeds: true,
  });
  const cancellationOutcome = await runCancellationTransaction();
  const paymentBookingLock = paymentOutcome.statements.findIndex((sql) =>
    sql.includes('FOR UPDATE OF b'),
  );
  const paymentRowLock = paymentOutcome.statements.findIndex(
    (sql) => sql.includes('FROM public.payments') && sql.includes('FOR UPDATE'),
  );
  const cancellationBookingLock = cancellationOutcome.statements.findIndex(
    ({ text }) => text.includes('FOR UPDATE OF b'),
  );
  const cancellationPaymentWrite = cancellationOutcome.statements.findIndex(
    ({ text }) => text.includes('UPDATE public.payments'),
  );

  assert.ok(paymentBookingLock >= 0);
  assert.ok(paymentBookingLock < paymentRowLock);
  assert.ok(cancellationBookingLock >= 0);
  assert.ok(cancellationBookingLock < cancellationPaymentWrite);
});

test('payment success rolls back if its booking cannot be confirmed', async () => {
  const statements = [];
  let rolledBack = false;
  const client = {
    query: async (text) => {
      statements.push(text);

      if (text.includes("payment_method = 'VNPAY'") && text.includes('SELECT id')) return { rows: [] };

      if (
        text.includes('FROM public.bookings b') &&
        text.includes('FOR UPDATE OF b')
      ) {
        return { rows: [createBookingPaymentContext()] };
      }

      if (
        text.includes('FROM public.payments') &&
        text.includes('FOR UPDATE')
      ) {
        return { rows: [createPaymentRow()] };
      }

      if (text.includes('UPDATE public.payments')) {
        return {
          rows: [
            createPaymentRow({
              status: 'SUCCESS',
              transactionReference: 'SIM-TEST-83',
              paidAt: new Date('2026-10-12T00:00:00Z'),
            }),
          ],
        };
      }

      if (text.includes('UPDATE public.bookings')) {
        return { rows: [] };
      }

      assert.fail(`Unexpected payment transaction query: ${text}`);
    },
  };
  const databaseService = {
    withTransaction: async (operation) => {
      try {
        return await operation(client);
      } catch (error) {
        rolledBack = true;
        throw error;
      }
    },
  };
  const service = new PaymentsService(databaseService, {}, { get: () => 'true' });

  await assert.rejects(
    service.simulatePayment(7, 83, { result: 'SUCCESS' }),
    (error) =>
      error instanceof BadRequestException &&
      error.message.includes('could not be confirmed'),
  );
  assert.equal(rolledBack, true);
  assert.equal(
    statements.some((sql) => sql.includes('UPDATE public.payments')),
    true,
  );
  assert.equal(
    statements.some((sql) => sql.includes('UPDATE public.bookings')),
    true,
  );
});

test('company itinerary write endpoint requires COMPANY_ADMIN', () => {
  assert.deepEqual(
    Reflect.getMetadata(
      'roles',
      ToursController.prototype.replaceMyTourItinerary,
    ),
    ['COMPANY_ADMIN'],
  );
});

test('company cannot read itinerary for another tenant tour', async () => {
  const service = new ToursService({}, {
    findByTourAndCompany: async () => null,
  });

  await assert.rejects(
    service.getMyTourItinerary({ id: 22 }, 91),
    (error) => error instanceof NotFoundException,
  );
});

test('duplicate itinerary day is rejected before transaction write', async () => {
  let called = false;
  const service = new ToursService({}, {
    replaceByTourAndCompany: async () => {
      called = true;
    },
  });

  await assert.rejects(
    service.replaceMyTourItinerary(
      { id: 4 },
      12,
      {
        days: [
          { dayNumber: 1, title: 'A', description: 'A' },
          { dayNumber: 1, title: 'B', description: 'B' },
        ],
      },
    ),
    (error) => error instanceof ConflictException,
  );
  assert.equal(called, false);
});

test('itinerary day cannot exceed tour duration', async () => {
  const service = new ToursService({}, {
    replaceByTourAndCompany: async () => ({
      outcome: 'DAY_OUT_OF_RANGE',
      durationDays: 3,
    }),
  });

  await assert.rejects(
    service.replaceMyTourItinerary(
      { id: 4 },
      12,
      { days: [{ dayNumber: 4, title: 'Day 4', description: 'Too late' }] },
    ),
    (error) =>
      error instanceof BadRequestException &&
      error.message.includes('3 ngày'),
  );
});

test('published and archived tours cannot change itinerary', async () => {
  for (const status of ['PUBLISHED', 'ARCHIVED']) {
    const service = new ToursService({}, {
      replaceByTourAndCompany: async () => ({
        outcome: 'INVALID_STATUS',
        status,
      }),
    });

    await assert.rejects(
      service.replaceMyTourItinerary({ id: 4 }, 12, { days: [] }),
      (error) => error instanceof ConflictException,
    );
  }
});

test('tour with booking history cannot change itinerary', async () => {
  const service = new ToursService({}, {
    replaceByTourAndCompany: async () => ({
      outcome: 'HAS_BOOKING_HISTORY',
    }),
  });

  await assert.rejects(
    service.replaceMyTourItinerary({ id: 4 }, 12, { days: [] }),
    (error) =>
      error instanceof ConflictException &&
      error.message.includes('lịch sử booking'),
  );
});

test('draft tour itinerary replacement locks ownership and keeps final SQL guards', async () => {
  const statements = [];
  const client = {
    query: async (text, params) => {
      statements.push({ text, params });
      if (text.includes('FROM public.tours') && text.includes('FOR UPDATE')) {
        return { rows: [{ id: 12, duration_days: 3, status: 'DRAFT' }] };
      }
      if (text.includes('SELECT EXISTS')) return { rows: [{ exists: false }] };
      if (text.includes('DELETE FROM public.tour_itineraries')) return { rows: [], rowCount: 0 };
      if (text.includes('INSERT INTO public.tour_itineraries')) return { rows: [], rowCount: 1 };
      if (text.includes('FROM public.tour_itineraries')) {
        return {
          rows: [{
            id: 7,
            tour_id: 12,
            day_number: 1,
            title: 'Arrival',
            description: 'Check in',
            created_at: new Date(),
            updated_at: new Date(),
          }],
        };
      }
      assert.fail(`Unexpected itinerary query: ${text}`);
    },
  };
  const repository = new TourItinerariesRepository({
    withTransaction: async (operation) => operation(client),
  });

  const result = await repository.replaceByTourAndCompany(
    12,
    4,
    [{ dayNumber: 1, title: 'Arrival', description: 'Check in' }],
  );

  assert.equal(result.outcome, 'SUCCESS');
  assert.equal(result.itinerary[0].dayNumber, 1);
  assert.match(statements[0].text, /company_id = \$2[\s\S]*FOR UPDATE/);
  assert.match(
    statements.find(({ text }) => text.includes('INSERT INTO public.tour_itineraries')).text,
    /company_id = \$2[\s\S]*status IN \('DRAFT', 'PAUSED'\)[\s\S]*NOT EXISTS/,
  );
});

test('public itinerary is scoped to active company and published tour and ordered by day', async () => {
  const statements = [];
  const repository = new TourItinerariesRepository({
    query: async (text) => {
      statements.push(text);
      if (text.includes('INNER JOIN public.companies')) return { rows: [{ id: 12 }] };
      return { rows: [] };
    },
  });

  const result = await repository.findPublicByTourSlugs('company-a', 'tour-a');
  assert.deepEqual(result, []);
  assert.match(statements[0], /c\.status = 'ACTIVE'/);
  assert.match(statements[0], /t\.status = 'PUBLISHED'/);
  assert.match(statements[1], /ORDER BY day_number ASC/);
});

test('itinerary transaction propagates write failure for rollback', async () => {
  let rolledBack = false;
  const client = {
    query: async (text) => {
      if (text.includes('FOR UPDATE')) {
        return { rows: [{ id: 12, duration_days: 2, status: 'DRAFT' }] };
      }
      if (text.includes('SELECT EXISTS')) return { rows: [{ exists: false }] };
      if (text.includes('DELETE FROM public.tour_itineraries')) return { rows: [], rowCount: 0 };
      if (text.includes('INSERT INTO public.tour_itineraries')) throw new Error('write failed');
      assert.fail(`Unexpected itinerary rollback query: ${text}`);
    },
  };
  const repository = new TourItinerariesRepository({
    withTransaction: async (operation) => {
      try {
        return await operation(client);
      } catch (error) {
        rolledBack = true;
        throw error;
      }
    },
  });

  await assert.rejects(
    repository.replaceByTourAndCompany(
      12,
      4,
      [{ dayNumber: 1, title: 'Arrival', description: 'Check in' }],
    ),
    /write failed/,
  );
  assert.equal(rolledBack, true);
});

test('company services write endpoint requires COMPANY_ADMIN', () => {
  assert.deepEqual(
    Reflect.getMetadata(
      'roles',
      ToursController.prototype.replaceMyTourServices,
    ),
    ['COMPANY_ADMIN'],
  );
});

test('tour services DTO rejects blank names and invalid contract values', async () => {
  const dto = plainToInstance(ReplaceTourServicesDto, {
    services: [{
      name: '   ',
      category: 'AIRLINE',
      isIncluded: 'yes',
      displayOrder: 0,
    }],
  });
  const errors = await validate(dto);
  assert.ok(errors.length > 0);
  assert.ok(errors[0].children.length > 0);
});

test('company cannot read services for another tenant tour', async () => {
  const service = new ToursService({}, {}, {
    findByTourAndCompany: async () => null,
  });

  await assert.rejects(
    service.getMyTourServices({ id: 22 }, 91),
    (error) => error instanceof NotFoundException,
  );
});

test('missing tour services migration is reported as unavailable', async () => {
  const service = new ToursService({}, {}, {
    findPublicByTourSlugs: async () => {
      const error = new Error('relation does not exist');
      error.code = '42P01';
      throw error;
    },
  });

  await assert.rejects(
    service.getPublishedTourServices('company-a', 'tour-a'),
    (error) =>
      error instanceof ServiceUnavailableException &&
      error.message.includes('chưa được kích hoạt'),
  );
});

test('published archived and booking-history tours cannot change services', async () => {
  for (const outcome of [
    { outcome: 'INVALID_STATUS', status: 'PUBLISHED' },
    { outcome: 'INVALID_STATUS', status: 'ARCHIVED' },
    { outcome: 'HAS_BOOKING_HISTORY' },
  ]) {
    const service = new ToursService({}, {}, {
      replaceByTourAndCompany: async () => outcome,
    });
    await assert.rejects(
      service.replaceMyTourServices({ id: 4 }, 12, { services: [] }),
      (error) => error instanceof ConflictException,
    );
  }
});

test('draft tour services replace included and excluded rows in display order', async () => {
  const statements = [];
  const client = {
    query: async (text, params) => {
      statements.push({ text, params });
      if (text.includes('FROM public.tours') && text.includes('FOR UPDATE')) {
        return { rows: [{ id: 12, status: 'DRAFT' }] };
      }
      if (text.includes('SELECT EXISTS')) return { rows: [{ exists: false }] };
      if (text.includes('DELETE FROM public.tour_services')) return { rows: [], rowCount: 0 };
      if (text.includes('INSERT INTO public.tour_services')) return { rows: [], rowCount: 1 };
      if (text.includes('FROM public.tour_services')) {
        return { rows: [
          {
            id: 1, tour_id: 12, name: 'Coach', description: null,
            category: 'TRANSPORTATION', is_included: true, display_order: 1,
            created_at: new Date(), updated_at: new Date(),
          },
          {
            id: 2, tour_id: 12, name: 'Personal expenses', description: null,
            category: 'OTHER', is_included: false, display_order: 2,
            created_at: new Date(), updated_at: new Date(),
          },
        ] };
      }
      assert.fail(`Unexpected services query: ${text}`);
    },
  };
  const repository = new TourServicesRepository({
    withTransaction: async (operation) => operation(client),
  });
  const result = await repository.replaceByTourAndCompany(12, 4, [
    { name: 'Coach', description: null, category: 'TRANSPORTATION', isIncluded: true, displayOrder: 1 },
    { name: 'Personal expenses', description: null, category: 'OTHER', isIncluded: false, displayOrder: 2 },
  ]);

  assert.equal(result.outcome, 'SUCCESS');
  assert.deepEqual(result.services.map(({ isIncluded }) => isIncluded), [true, false]);
  assert.deepEqual(result.services.map(({ displayOrder }) => displayOrder), [1, 2]);
  assert.match(statements[0].text, /company_id = \$2[\s\S]*FOR UPDATE/);
  assert.match(
    statements.find(({ text }) => text.includes('INSERT INTO public.tour_services')).text,
    /company_id = \$2[\s\S]*status IN \('DRAFT', 'PAUSED'\)[\s\S]*NOT EXISTS/,
  );
});

test('public services require active company and published tour and preserve ordering', async () => {
  const statements = [];
  const repository = new TourServicesRepository({
    query: async (text) => {
      statements.push(text);
      if (text.includes('INNER JOIN public.companies')) return { rows: [{ id: 12 }] };
      return { rows: [] };
    },
  });
  assert.deepEqual(
    await repository.findPublicByTourSlugs('company-a', 'tour-a'),
    [],
  );
  assert.match(statements[0], /c\.status = 'ACTIVE'/);
  assert.match(statements[0], /t\.status = 'PUBLISHED'/);
  assert.match(statements[1], /ORDER BY display_order ASC/);
});

test('duplicate service display order is rejected before repository write', async () => {
  let called = false;
  const service = new ToursService({}, {}, {
    replaceByTourAndCompany: async () => {
      called = true;
    },
  });
  await assert.rejects(
    service.replaceMyTourServices({ id: 4 }, 12, {
      services: [
        { name: 'A', category: 'OTHER', isIncluded: true, displayOrder: 1 },
        { name: 'B', category: 'OTHER', isIncluded: false, displayOrder: 1 },
      ],
    }),
    (error) => error instanceof ConflictException,
  );
  assert.equal(called, false);
});

test('tour services bulk replace propagates failure for transaction rollback', async () => {
  let rolledBack = false;
  const client = {
    query: async (text) => {
      if (text.includes('FOR UPDATE')) return { rows: [{ id: 12, status: 'DRAFT' }] };
      if (text.includes('SELECT EXISTS')) return { rows: [{ exists: false }] };
      if (text.includes('DELETE FROM public.tour_services')) return { rows: [], rowCount: 0 };
      if (text.includes('INSERT INTO public.tour_services')) throw new Error('service write failed');
      assert.fail(`Unexpected services rollback query: ${text}`);
    },
  };
  const repository = new TourServicesRepository({
    withTransaction: async (operation) => {
      try {
        return await operation(client);
      } catch (error) {
        rolledBack = true;
        throw error;
      }
    },
  });

  await assert.rejects(
    repository.replaceByTourAndCompany(12, 4, [
      { name: 'Coach', description: null, category: 'TRANSPORTATION', isIncluded: true, displayOrder: 1 },
    ]),
    /service write failed/,
  );
  assert.equal(rolledBack, true);
});

test('company image write endpoint requires COMPANY_ADMIN', () => {
  assert.deepEqual(
    Reflect.getMetadata('roles', ToursController.prototype.replaceMyTourImages),
    ['COMPANY_ADMIN'],
  );
});

test('tour image DTO rejects non-http URL and oversized gallery', async () => {
  const dto = plainToInstance(ReplaceTourImagesDto, {
    images: Array.from({ length: 13 }, (_, index) => ({
      imageUrl: index === 0 ? 'javascript:alert(1)' : `https://example.com/${index}.jpg`,
      isPrimary: index === 0,
      sortOrder: index,
    })),
  });
  const errors = await validate(dto);
  assert.ok(errors.length > 0);
});

test('company cannot read images for another tenant tour', async () => {
  const service = new ToursService({}, {}, {}, {
    findByTourAndCompany: async () => null,
  });
  await assert.rejects(
    service.getMyTourImages({ id: 22 }, 91),
    (error) => error instanceof NotFoundException,
  );
});

test('tour images require one primary and unique URLs', async () => {
  let called = false;
  const service = new ToursService({}, {}, {}, {
    replaceByTourAndCompany: async () => { called = true; },
  });
  await assert.rejects(
    service.replaceMyTourImages({ id: 4 }, 12, {
      images: [
        { imageUrl: 'https://example.com/a.jpg', isPrimary: false, sortOrder: 0 },
        { imageUrl: 'https://example.com/a.jpg', isPrimary: false, sortOrder: 1 },
      ],
    }),
    (error) => error instanceof ConflictException,
  );
  assert.equal(called, false);
});

test('tour image replacement is tenant scoped atomic and ordered', async () => {
  const statements = [];
  const client = {
    query: async (text, params) => {
      statements.push({ text, params });
      if (text.includes('FROM public.tours') && text.includes('FOR UPDATE')) {
        return { rows: [{ id: 12, status: 'PUBLISHED' }] };
      }
      if (text.includes('DELETE FROM public.tour_images')) return { rows: [], rowCount: 2 };
      if (text.includes('INSERT INTO public.tour_images')) return { rows: [{ id: 9 }], rowCount: 1 };
      if (text.includes('FROM public.tour_images')) {
        return { rows: [{
          id: 9, tour_id: 12, image_url: 'https://example.com/main.jpg',
          alt_text: 'Main', is_primary: true, sort_order: 0,
        }] };
      }
      assert.fail(`Unexpected image query: ${text}`);
    },
  };
  const repository = new TourImagesRepository({
    withTransaction: async (operation) => operation(client),
  });
  const result = await repository.replaceByTourAndCompany(12, 4, [{
    imageUrl: 'https://example.com/main.jpg', altText: 'Main',
    isPrimary: true, sortOrder: 0,
  }]);
  assert.equal(result.outcome, 'SUCCESS');
  assert.equal(result.images[0].isPrimary, true);
  assert.match(statements[0].text, /company_id = \$2[\s\S]*FOR UPDATE/);
  assert.match(statements[1].text, /t\.company_id = \$2[\s\S]*status <> 'ARCHIVED'/);
  assert.match(statements[2].text, /t\.company_id = \$2[\s\S]*status <> 'ARCHIVED'/);
  assert.match(statements[3].text, /ORDER BY is_primary DESC, sort_order ASC/);
});

test('public tour images require active company and published tour', async () => {
  const statements = [];
  const repository = new TourImagesRepository({
    query: async (text) => {
      statements.push(text);
      if (text.includes('INNER JOIN public.companies')) return { rows: [{ id: 12 }] };
      return { rows: [] };
    },
  });
  assert.deepEqual(await repository.findPublicByTourSlugs('a', 'b'), []);
  assert.match(statements[0], /c\.status = 'ACTIVE'/);
  assert.match(statements[0], /t\.status = 'PUBLISHED'/);
});

test('archived tour cannot replace images', async () => {
  const repository = new TourImagesRepository({
    withTransaction: async (operation) => operation({
      query: async () => ({ rows: [{ id: 12, status: 'ARCHIVED' }] }),
    }),
  });
  assert.deepEqual(
    await repository.replaceByTourAndCompany(12, 4, []),
    { outcome: 'ARCHIVED' },
  );
});

test('public tour list selects one primary image without joining duplicate rows', async () => {
  let sql = '';
  const repository = new ToursRepository({
    query: async (text) => { sql = text; return { rows: [] }; },
  });
  assert.deepEqual(await repository.findAllPublished(), []);
  assert.match(sql, /LEFT JOIN LATERAL/);
  assert.match(sql, /ORDER BY ti\.is_primary DESC, ti\.sort_order ASC/);
  assert.match(sql, /LIMIT 1/);
  assert.doesNotMatch(sql, /INNER JOIN public\.tour_images/);
  assert.match(sql, /MIN\(td\.price_per_person\) AS min_price/);
  assert.match(sql, /td\.status = 'SCHEDULED'/);
  assert.match(sql, /AT TIME ZONE 'Asia\/Ho_Chi_Minh'/);
  assert.match(sql, /b\.status IN \('PENDING', 'CONFIRMED'\)/);
  assert.match(sql, /td\.capacity > COALESCE/);
});

test('public departures return only future scheduled departures with free capacity', async () => {
  let sql = '';
  let params;
  const repository = new DeparturesRepository({
    query: async (text, values) => {
      sql = text;
      params = values;
      return { rows: [] };
    },
  });

  assert.deepEqual(await repository.findBookableByTourId(12), []);
  assert.deepEqual(params, [12]);
  assert.match(sql, /status = 'SCHEDULED'/);
  assert.match(sql, /departure_date >[\s\S]*AT TIME ZONE 'Asia\/Ho_Chi_Minh'/);
  assert.match(sql, /b\.status IN \('PENDING', 'CONFIRMED'\)/);
  assert.match(sql, /capacity > COALESCE/);
});

test('tour image transaction propagates write failure for rollback', async () => {
  let rolledBack = false;
  const repository = new TourImagesRepository({
    withTransaction: async (operation) => {
      try {
        return await operation({
          query: async (text) => {
            if (text.includes('FOR UPDATE')) return { rows: [{ id: 12, status: 'DRAFT' }] };
            if (text.includes('DELETE FROM public.tour_images')) return { rows: [] };
            if (text.includes('INSERT INTO public.tour_images')) throw new Error('image write failed');
            assert.fail(`Unexpected image rollback query: ${text}`);
          },
        });
      } catch (error) {
        rolledBack = true;
        throw error;
      }
    },
  });
  await assert.rejects(
    repository.replaceByTourAndCompany(12, 4, [{
      imageUrl: 'https://example.com/a.jpg', altText: null,
      isPrimary: true, sortOrder: 0,
    }]),
    /image write failed/,
  );
  assert.equal(rolledBack, true);
});
require('./vnpay-payment.test.cjs');
