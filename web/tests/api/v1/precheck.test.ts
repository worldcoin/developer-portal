import { POST } from "@/api/v1/precheck/[app_id]/index";
import { Nullifier } from "@/graphql/graphql";
import { APPS_WITH_CUSTOM_EXTERNAL_NULLIFIER } from "@/lib/constants";
import { NextRequest } from "next/server";

type _Nullifier = Pick<Nullifier, "nullifier_hash" | "uses" | "__typename">;
const appPayload = {
  id: "app_staging_6d1c9fb86751a40d952749022db1c1",
  is_staging: true,
  is_banned: false,
  engine: "cloud",
  app_metadata: [
    {
      name: "The Yellow App",
      logo_img_url: "",
    },
  ],
  verified_app_metadata: [
    {
      name: "The Yellow App Verified",
      logo_img_url: "logo_img.png",
    },
  ],
  rp_registration: [] as { rp_id: string; status: string }[],
  actions: [
    {
      name: "Swag Pack 2022",
      action: "swag_pack_2022",
      description: "Receive our Swag Pack 2022",
      external_nullifier:
        "0x2a6f11552fe9073280e1dc38358aa6b23ec4c14ab56046d4d97695b21b166690",
      max_verifications: 1,
      max_accounts_per_user: 1,
      nullifiers: [] as [_Nullifier] | [],
      post_action_deep_link_android: null as string | null | undefined,
      post_action_deep_link_ios: null as string | null | undefined,
    },
  ],
};

const exampleValidRequestPayload = {
  action: "swag_pack_2022",
  external_nullifier:
    "0x2a6f11552fe9073280e1dc38358aa6b23ec4c14ab56046d4d97695b21b166690",
};

jest.mock("@/api/helpers/graphql", () => ({
  getAPIServiceGraphqlClient: jest.fn(),
}));
jest.mock("@/lib/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
const AppPrecheckQuery = jest.fn();
const AppPrecheckByActionQuery = jest.fn();
jest.mock("@/api/v1/precheck/[app_id]/graphql/app-precheck.generated", () => ({
  getSdk: () => ({
    AppPrecheckQuery,
  }),
}));
jest.mock(
  "@/api/v1/precheck/[app_id]/graphql/app-precheck-by-action.generated",
  () => ({
    getSdk: () => ({
      AppPrecheckByActionQuery,
    }),
  }),
);

beforeEach(() => {
  jest.clearAllMocks();
  global.ParameterStore = undefined;
});

describe("/api/v1/precheck/[app_id]", () => {
  test.each(["ordinary", "custom"])(
    "encodes the checked number into the existing text lookup for %s actions",
    async (kind) => {
      const appId =
        kind === "custom"
          ? APPS_WITH_CUSTOM_EXTERNAL_NULLIFIER[0]
          : appPayload.id;
      AppPrecheckQuery.mockResolvedValue({ app: [appPayload] });
      AppPrecheckByActionQuery.mockResolvedValue({ app: [appPayload] });
      const request = new NextRequest("http://localhost/api/v1/precheck", {
        method: "POST",
        body: JSON.stringify({
          ...exampleValidRequestPayload,
          nullifier_hash: "0X0010",
        }),
      });
      const result = await POST(request, {
        params: Promise.resolve({ app_id: appId }),
      });
      expect(result.status).toBe(200);
      const query =
        kind === "custom" ? AppPrecheckByActionQuery : AppPrecheckQuery;
      expect(query).toHaveBeenCalledWith(
        expect.objectContaining({
          nullifier_hash: `0x${"0".repeat(62)}10`,
        }),
      );
    },
  );

  test("keeps advisory precheck available for an invalid nullifier", async () => {
    AppPrecheckQuery.mockResolvedValue({ app: [appPayload] });
    const result = await POST(
      new NextRequest("http://localhost/api/v1/precheck", {
        method: "POST",
        body: JSON.stringify({
          ...exampleValidRequestPayload,
          nullifier_hash: "invalid",
        }),
      }),
      { params: Promise.resolve({ app_id: appPayload.id }) },
    );
    expect(result.status).toBe(200);
    expect(AppPrecheckQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        nullifier_hash: "invalid",
      }),
    );
  });

  test("can fetch precheck response verified", async () => {
    const getParameter = jest.fn().mockResolvedValue([]);
    global.ParameterStore = {
      getParameter,
    } as unknown as NonNullable<typeof global.ParameterStore>;

    const request = new NextRequest(
      "http://localhost:3000/api/v1/precheck/app_staging_6d1c9fb86751a40d952749022db1c1",
      {
        method: "POST",
        body: JSON.stringify(exampleValidRequestPayload),
      },
    );

    AppPrecheckQuery.mockResolvedValue({
      app: [
        {
          ...appPayload,
          rp_registration: [
            { rp_id: "rp_0123456789abcdef", status: "registered" },
          ],
        },
      ],
    });

    const response = await POST(request, {
      params: Promise.resolve({
        app_id: "app_staging_6d1c9fb86751a40d952749022db1c1",
      }),
    });

    expect(response.status).toBe(200);
    const responseBody = await response.json();
    expect(responseBody).toMatchObject({
      id: "app_staging_6d1c9fb86751a40d952749022db1c1",
      rp_id: "rp_0123456789abcdef",
      name: "The Yellow App Verified",
      is_verified: true,
      is_staging: true,
      engine: "cloud",
      verified_app_logo:
        "https://cdn.test.com/app_staging_6d1c9fb86751a40d952749022db1c1/logo_img.png",
      enable_face_check: false,
      credential_request: { subtype: null },
      sign_in_with_world_id: false,
      is_sign_in: false,
      can_user_verify: "undetermined", // Because no `nullifier_hash` was provided
      action: {
        action: "swag_pack_2022",
        name: "Swag Pack 2022",
        description: "Receive our Swag Pack 2022",
        max_verifications: 1,
        max_accounts_per_user: 1,
      },
    });
    expect(getParameter).toHaveBeenCalledWith(
      "whitelisted-apps/grant-claiming",
      [],
      { cacheNotFound: true },
    );
  });

  test("preserves legacy sign-in flags for an empty action", async () => {
    AppPrecheckQuery.mockResolvedValue({ app: [appPayload] });

    const response = await POST(
      new NextRequest(
        `http://localhost:3000/api/v1/precheck/${appPayload.id}`,
        {
          method: "POST",
          body: JSON.stringify({ action: "" }),
        },
      ),
      { params: Promise.resolve({ app_id: appPayload.id }) },
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      sign_in_with_world_id: true,
      is_sign_in: true,
    });
  });

  test("returns the registered RP ID for apps with custom external nullifiers", async () => {
    const appId = "app_1f7f2c379f20307a414f6cf8b544ec8a";
    const action = "humanity";
    AppPrecheckByActionQuery.mockResolvedValue({
      app: [
        {
          ...appPayload,
          id: appId,
          actions: [{ ...appPayload.actions[0], action }],
          rp_registration: [
            { rp_id: "rp_0123456789abcdef", status: "registered" },
          ],
        },
      ],
    });

    const response = await POST(
      new NextRequest(`http://localhost:3000/api/v1/precheck/${appId}`, {
        method: "POST",
        body: JSON.stringify({ action }),
      }),
      { params: Promise.resolve({ app_id: appId }) },
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      id: appId,
      rp_id: "rp_0123456789abcdef",
      action: { action },
    });
  });

  test("does not expose an RP ID before the registration is active", async () => {
    const appId = appPayload.id;
    AppPrecheckQuery.mockResolvedValue({
      app: [
        {
          ...appPayload,
          rp_registration: [
            { rp_id: "rp_0123456789abcdef", status: "pending" },
          ],
        },
      ],
    });

    const response = await POST(
      new NextRequest(`http://localhost:3000/api/v1/precheck/${appId}`, {
        method: "POST",
        body: JSON.stringify(exampleValidRequestPayload),
      }),
      { params: Promise.resolve({ app_id: appId }) },
    );

    expect(response.status).toBe(200);
    expect(await response.json()).not.toHaveProperty("rp_id");
  });

  // #region Grant-claiming subtype
  test("tags an allowlisted app as grant claiming", async () => {
    const appId = appPayload.id;
    const getParameter = jest.fn().mockResolvedValue([appId]);
    global.ParameterStore = {
      getParameter,
    } as unknown as NonNullable<typeof global.ParameterStore>;
    AppPrecheckQuery.mockResolvedValue({ app: [appPayload] });

    const response = await POST(
      new NextRequest(`http://localhost:3000/api/v1/precheck/${appId}`, {
        method: "POST",
        body: JSON.stringify(exampleValidRequestPayload),
      }),
      { params: Promise.resolve({ app_id: appId }) },
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      credential_request: { subtype: "grant_claiming" },
    });
    expect(getParameter).toHaveBeenCalledWith(
      "whitelisted-apps/grant-claiming",
      [],
      { cacheNotFound: true },
    );
  });

  test("returns a null subtype when the allowlist parameter is missing", async () => {
    const appId = appPayload.id;
    const getParameter = jest.fn().mockResolvedValue(undefined);
    global.ParameterStore = {
      getParameter,
    } as unknown as NonNullable<typeof global.ParameterStore>;
    AppPrecheckQuery.mockResolvedValue({ app: [appPayload] });

    const response = await POST(
      new NextRequest(`http://localhost:3000/api/v1/precheck/${appId}`, {
        method: "POST",
        body: JSON.stringify(exampleValidRequestPayload),
      }),
      { params: Promise.resolve({ app_id: appId }) },
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      credential_request: { subtype: null },
    });
  });

  test("includes the grant-claiming subtype with a synthetic action", async () => {
    const appId = appPayload.id;
    const getParameter = jest.fn().mockResolvedValue([appId]);
    global.ParameterStore = {
      getParameter,
    } as unknown as NonNullable<typeof global.ParameterStore>;
    AppPrecheckQuery.mockResolvedValue({
      app: [
        {
          ...appPayload,
          actions: [],
          rp_registration: [
            { rp_id: "rp_0123456789abcdef", status: "registered" },
          ],
        },
      ],
    });

    const response = await POST(
      new NextRequest(`http://localhost:3000/api/v1/precheck/${appId}`, {
        method: "POST",
        body: JSON.stringify(exampleValidRequestPayload),
      }),
      { params: Promise.resolve({ app_id: appId }) },
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      credential_request: { subtype: "grant_claiming" },
      action: { action: exampleValidRequestPayload.action },
      rp_id: "rp_0123456789abcdef",
    });
  });
  // #endregion

  test("can fetch precheck response unverified", async () => {
    const request = new NextRequest(
      "http://localhost:3000/api/v1/precheck/app_staging_6d1c9fb86751a40d952749022db1c1",
      {
        method: "POST",
        body: JSON.stringify(exampleValidRequestPayload),
      },
    );

    AppPrecheckQuery.mockResolvedValue({
      app: [{ ...appPayload, verified_app_metadata: [] }],
    });

    const response = await POST(request, {
      params: Promise.resolve({
        app_id: "app_staging_6d1c9fb86751a40d952749022db1c1",
      }),
    });

    expect(response.status).toBe(200);
    const responseBody = await response.json();
    expect(responseBody).toMatchObject({
      id: "app_staging_6d1c9fb86751a40d952749022db1c1",
      name: "The Yellow App",
      is_verified: false,
      is_staging: true,
      engine: "cloud",
      verified_app_logo: "",
      enable_face_check: false,
      credential_request: { subtype: null },
      can_user_verify: "undetermined", // Because no `nullifier_hash` was provided
      action: {
        action: "swag_pack_2022",
        name: "Swag Pack 2022",
        description: "Receive our Swag Pack 2022",
        max_verifications: 1,
        max_accounts_per_user: 1,
      },
    });
  });

  test("creates action on the fly when it does not exist", async () => {
    // TODO
  });

  test.each([
    { allowlist: [appPayload.id], enabled: true },
    { allowlist: ["app_0123456789abcdef0123456789abcdef"], enabled: false },
    { allowlist: [], enabled: false },
    { allowlist: appPayload.id, enabled: false },
    { allowlist: undefined, enabled: false },
  ])(
    "gates face check using the SSM app allowlist: $enabled",
    async ({ allowlist, enabled }) => {
      const getParameter = jest
        .fn()
        .mockImplementation((name: string) =>
          Promise.resolve(
            name === "whitelisted-apps/face-check" ? allowlist : [],
          ),
        );
      global.ParameterStore = {
        getParameter,
      } as unknown as NonNullable<typeof global.ParameterStore>;
      AppPrecheckQuery.mockResolvedValue({ app: [{ ...appPayload }] });

      const response = await POST(
        new NextRequest(
          `http://localhost:3000/api/v1/precheck/${appPayload.id}`,
          {
            method: "POST",
            body: JSON.stringify(exampleValidRequestPayload),
          },
        ),
        { params: Promise.resolve({ app_id: appPayload.id }) },
      );

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        enable_face_check: enabled,
      });
      expect(getParameter).toHaveBeenCalledWith(
        "whitelisted-apps/face-check",
        [],
        { cacheNotFound: true, timeoutMs: 3000 },
      );
    },
  );

  test("can fetch precheck response with nullifier", async () => {
    // This is used to check if a specific person has already verified for an action
    const request = new NextRequest(
      "http://localhost:3000/api/v1/precheck/app_staging_6d1c9fb86751a40d952749022db1c1",
      {
        method: "POST",
        body: JSON.stringify({
          ...exampleValidRequestPayload,
          nullifier_hash: "0x123",
        }),
      },
    );

    const mockedResponse = { ...appPayload };
    mockedResponse.actions[0].nullifiers = [
      { nullifier_hash: "0x123", uses: 1 },
    ];

    AppPrecheckQuery.mockResolvedValue({
      app: [mockedResponse],
    });

    const response = await POST(request, {
      params: Promise.resolve({
        app_id: "app_staging_6d1c9fb86751a40d952749022db1c1",
      }),
    });

    expect(response.status).toBe(200);
    const responseBody = await response.json();
    expect(responseBody).toMatchObject({
      id: "app_staging_6d1c9fb86751a40d952749022db1c1",
      engine: "cloud",
      can_user_verify: "no", // Person has already verified for this action
      action: {
        max_verifications: 1,
      },
    });
  });

  test("can fetch precheck response without nullifier", async () => {
    // This is used to check if a specific person has already verified for an action
    const request = new NextRequest(
      "http://localhost:3000/api/v1/precheck/app_staging_6d1c9fb86751a40d952749022db1c1",
      {
        method: "POST",
        body: JSON.stringify({
          ...exampleValidRequestPayload,
          nullifier_hash: undefined,
        }),
      },
    );

    const mockedResponse = { ...appPayload };
    mockedResponse.actions[0].nullifiers = [];

    AppPrecheckQuery.mockResolvedValue({
      app: [mockedResponse],
    });

    const response = await POST(request, {
      params: Promise.resolve({
        app_id: "app_staging_6d1c9fb86751a40d952749022db1c1",
      }),
    });

    expect(response.status).toBe(200);
    const responseBody = await response.json();
    expect(responseBody).toMatchObject({
      id: "app_staging_6d1c9fb86751a40d952749022db1c1",
      engine: "cloud",
      can_user_verify: "undetermined",
      action: {
        max_verifications: 1,
      },
    });
  });

  test("can fetch precheck response with external_nullifier=null", async () => {
    // For broader compatibility we accept empty strings as well as `null`. World ID App on Android in particular requires this.
    const request = new NextRequest(
      "http://localhost:3000/api/v1/precheck/app_staging_6d1c9fb86751a40d952749022db1c1",
      {
        method: "POST",
        body: JSON.stringify({
          ...exampleValidRequestPayload,
          external_nullifier: null,
        }),
      },
    );

    const mockedResponse = { ...appPayload };
    mockedResponse.actions[0].nullifiers = [
      { nullifier_hash: "0x123", uses: 1 },
    ];

    AppPrecheckQuery.mockResolvedValue({
      app: [mockedResponse],
    });

    const response = await POST(request, {
      params: Promise.resolve({
        app_id: "app_staging_6d1c9fb86751a40d952749022db1c1",
      }),
    });

    expect(response.status).toBe(200);
    const responseBody = await response.json();
    expect(responseBody).toMatchObject({
      id: "app_staging_6d1c9fb86751a40d952749022db1c1",
      engine: "cloud",
      action: {
        max_verifications: 1,
        external_nullifier:
          "0x2a6f11552fe9073280e1dc38358aa6b23ec4c14ab56046d4d97695b21b166690",
      },
    });
  });

  test("precheck with nullifier and below max number of verifications", async () => {
    const request = new NextRequest(
      "http://localhost:3000/api/v1/precheck/app_staging_6d1c9fb86751a40d952749022db1c1",
      {
        method: "POST",
        body: JSON.stringify({
          ...exampleValidRequestPayload,
          nullifier_hash: "0x123",
        }),
      },
    );

    const mockedResponse = { ...appPayload };
    mockedResponse.actions[0].nullifiers = [
      { nullifier_hash: "0x123", uses: 1 },
    ];
    mockedResponse.actions[0].max_verifications = 2;

    AppPrecheckQuery.mockResolvedValue({
      app: [mockedResponse],
    });

    const response = await POST(request, {
      params: Promise.resolve({
        app_id: "app_staging_6d1c9fb86751a40d952749022db1c1",
      }),
    });

    expect(response.status).toBe(200);
    const responseBody = await response.json();
    expect(responseBody).toMatchObject({
      id: "app_staging_6d1c9fb86751a40d952749022db1c1",
      engine: "cloud",
      can_user_verify: "yes", // Person has already verified for this action, but this action supports multiple verifications
      action: {
        max_verifications: 2,
      },
    });
  });

  test("precheck with nullifier and max number of verifications met", async () => {
    const request = new NextRequest(
      "http://localhost:3000/api/v1/precheck/app_staging_6d1c9fb86751a40d952749022db1c1",
      {
        method: "POST",
        body: JSON.stringify({
          ...exampleValidRequestPayload,
          nullifier_hash: "0x123",
        }),
      },
    );

    const mockedResponse = { ...appPayload };
    mockedResponse.actions[0].nullifiers = [
      { nullifier_hash: "0x123", uses: 2 },
    ];
    mockedResponse.actions[0].max_verifications = 2;

    AppPrecheckQuery.mockResolvedValue({
      app: [mockedResponse],
    });

    const response = await POST(request, {
      params: Promise.resolve({
        app_id: "app_staging_6d1c9fb86751a40d952749022db1c1",
      }),
    });

    expect(response.status).toBe(200);
    const responseBody = await response.json();
    expect(responseBody).toMatchObject({
      id: "app_staging_6d1c9fb86751a40d952749022db1c1",
      engine: "cloud",
      can_user_verify: "no", // Maximum number of verifications reached
      action: {
        max_verifications: 2,
      },
    });
  });

  test("precheck response includes return_to fields when action has them", async () => {
    const request = new NextRequest(
      "http://localhost:3000/api/v1/precheck/app_staging_6d1c9fb86751a40d952749022db1c1",
      {
        method: "POST",
        body: JSON.stringify(exampleValidRequestPayload),
      },
    );

    const mockedResponse = {
      ...appPayload,
      actions: [
        {
          ...appPayload.actions[0],
          max_verifications: 1,
          post_action_deep_link_android: "https://example.com/return/android",
          post_action_deep_link_ios: "https://example.com/return/ios",
        },
      ],
    };

    AppPrecheckQuery.mockResolvedValue({
      app: [mockedResponse],
    });

    const response = await POST(request, {
      params: Promise.resolve({
        app_id: "app_staging_6d1c9fb86751a40d952749022db1c1",
      }),
    });

    expect(response.status).toBe(200);
    const responseBody = await response.json();
    expect(responseBody).toMatchObject({
      id: "app_staging_6d1c9fb86751a40d952749022db1c1",
      action: {
        action: "swag_pack_2022",
        name: "Swag Pack 2022",
        description: "Receive our Swag Pack 2022",
        max_verifications: 1,
        max_accounts_per_user: 1,
        post_action_deep_link_android: "https://example.com/return/android",
        post_action_deep_link_ios: "https://example.com/return/ios",
      },
    });
  });

  test("precheck response handles null return_to fields", async () => {
    const request = new NextRequest(
      "http://localhost:3000/api/v1/precheck/app_staging_6d1c9fb86751a40d952749022db1c1",
      {
        method: "POST",
        body: JSON.stringify(exampleValidRequestPayload),
      },
    );

    const mockedResponse = {
      ...appPayload,
      actions: [
        {
          ...appPayload.actions[0],
          max_verifications: 1,
          post_action_deep_link_android: null,
          post_action_deep_link_ios: null,
        },
      ],
    };

    AppPrecheckQuery.mockResolvedValue({
      app: [mockedResponse],
    });

    const response = await POST(request, {
      params: Promise.resolve({
        app_id: "app_staging_6d1c9fb86751a40d952749022db1c1",
      }),
    });

    expect(response.status).toBe(200);
    const responseBody = await response.json();
    expect(responseBody).toMatchObject({
      id: "app_staging_6d1c9fb86751a40d952749022db1c1",
      action: {
        action: "swag_pack_2022",
        name: "Swag Pack 2022",
        description: "Receive our Swag Pack 2022",
        max_verifications: 1,
        max_accounts_per_user: 1,
        post_action_deep_link_android: null,
        post_action_deep_link_ios: null,
      },
    });
  });

  test("precheck response handles undefined return_to fields", async () => {
    const request = new NextRequest(
      "http://localhost:3000/api/v1/precheck/app_staging_6d1c9fb86751a40d952749022db1c1",
      {
        method: "POST",
        body: JSON.stringify(exampleValidRequestPayload),
      },
    );

    const mockedResponse = {
      ...appPayload,
      actions: [
        {
          ...appPayload.actions[0],
          max_verifications: 1,
          post_action_deep_link_android: undefined,
          post_action_deep_link_ios: undefined,
        },
      ],
    };

    AppPrecheckQuery.mockResolvedValue({
      app: [mockedResponse],
    });

    const response = await POST(request, {
      params: Promise.resolve({
        app_id: "app_staging_6d1c9fb86751a40d952749022db1c1",
      }),
    });

    expect(response.status).toBe(200);
    const responseBody = await response.json();
    // When undefined, fields may be omitted or null depending on GraphQL serialization
    const action = responseBody.action || {};
    expect(
      action.post_action_deep_link_android === undefined ||
        action.post_action_deep_link_android === null,
    ).toBe(true);
    expect(
      action.post_action_deep_link_ios === undefined ||
        action.post_action_deep_link_ios === null,
    ).toBe(true);
  });
});

describe("/api/v1/precheck/[action_id] [error cases]", () => {
  test("returns not found when app is excluded from active app lookup", async () => {
    const request = new NextRequest(
      "http://localhost:3000/api/v1/precheck/app_staging_6d1c9fb86751a40d952749022db1c1",
      {
        method: "POST",
        body: JSON.stringify(exampleValidRequestPayload),
      },
    );

    AppPrecheckQuery.mockResolvedValue({
      app: [],
    });

    const response = await POST(request, {
      params: Promise.resolve({
        app_id: "app_staging_6d1c9fb86751a40d952749022db1c1",
      }),
    });

    expect(response.status).toBe(404);
    const responseBody = await response.json();
    expect(responseBody).toEqual(
      expect.objectContaining({ code: "not_found" }),
    );
  });

  test("does not synthesize a migrated action without an active app registration", async () => {
    const request = new NextRequest(
      "http://localhost:3000/api/v1/precheck/app_staging_6d1c9fb86751a40d952749022db1c1",
      {
        method: "POST",
        body: JSON.stringify(exampleValidRequestPayload),
      },
    );

    AppPrecheckQuery.mockResolvedValue({
      app: [{ ...appPayload, actions: [] }],
    });

    const response = await POST(request, {
      params: Promise.resolve({
        app_id: "app_staging_6d1c9fb86751a40d952749022db1c1",
      }),
    });

    expect(response.status).toBe(400);
    const responseBody = await response.json();
    expect(responseBody).toEqual(
      expect.objectContaining({ code: "required", attribute: "action" }),
    );
  });

  test("non-existent action", async () => {
    const request = new NextRequest(
      "http://localhost:3000/api/v1/precheck/app_id_do_not_exist",
      {
        method: "POST",
        body: JSON.stringify(exampleValidRequestPayload),
      },
    );

    AppPrecheckQuery.mockResolvedValue({
      app: [],
    });

    const response = await POST(request, {
      params: Promise.resolve({
        app_id: "app_staging_6d1c9fb86751a40d952749022db1c1",
      }),
    });

    expect(response.status).toBe(404);
    const responseBody = await response.json();
    expect(responseBody).toEqual(
      expect.objectContaining({ code: "not_found" }),
    );
  });
});

// #region Banned apps
describe("/api/v1/precheck [banned apps]", () => {
  it.each(["ordinary", "custom"])(
    "rejects banned apps for %s actions",
    async (kind) => {
      const appId =
        kind === "custom"
          ? APPS_WITH_CUSTOM_EXTERNAL_NULLIFIER[0]
          : "app_0123456789abcdef0123456789abcdef";
      AppPrecheckQuery.mockResolvedValue({
        app: [{ ...appPayload, is_banned: true }],
      });
      AppPrecheckByActionQuery.mockResolvedValue({
        app: [{ ...appPayload, is_banned: true }],
      });
      const response = await POST(
        new NextRequest("http://localhost/api/v1/precheck", {
          method: "POST",
          body: JSON.stringify(exampleValidRequestPayload),
        }),
        { params: Promise.resolve({ app_id: appId }) },
      );
      expect(response.status).toBe(404);
      const body = await response.json();
      expect(body).toMatchObject({ code: "not_found" });
      expect(body).not.toHaveProperty("name");
      expect(body).not.toHaveProperty("is_verified");
      expect(
        kind === "custom" ? AppPrecheckByActionQuery : AppPrecheckQuery,
      ).toHaveBeenCalled();
      expect(
        kind === "custom" ? AppPrecheckQuery : AppPrecheckByActionQuery,
      ).not.toHaveBeenCalled();
    },
  );
});
// #endregion
