// Deleting an action cascades to its nullifiers. World ID Bot Prevention bills
// from the 4.0 nullifiers of its `wid/waf/<window>/<index>[/<epoch>]` actions,
// so those actions must not be deletable once they have any.

// #region Mocks
jest.mock("@/api/helpers/graphql", () => ({
  getAPIServiceGraphqlClient: jest.fn().mockResolvedValue({}),
}));

const DeleteActionV4 = jest.fn();
jest.mock(
  "@/scenes/common/Teams/TeamId/Apps/AppId/WorldIdActions/ActionId/Danger/page/graphql/server/delete-action-v4.generated",
  () => ({ getSdk: () => ({ DeleteActionV4 }) }),
);

const GetActionV4WithApp = jest.fn();
jest.mock(
  "@/scenes/common/Teams/TeamId/Apps/AppId/WorldIdActions/ActionId/Settings/UpdateActionV4Form/server/graphql/server/get-action-v4-with-app.generated",
  () => ({ getSdk: () => ({ GetActionV4WithApp }) }),
);

jest.mock("@/lib/permissions", () => ({
  getIsUserAllowedToUpdateApp: jest.fn().mockResolvedValue(true),
}));

jest.mock("@/api/helpers/errors", () => ({
  errorFormAction: ({ message }: { message: string }) => ({
    success: false,
    message,
  }),
}));

jest.mock("@/lib/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

import { deleteActionV4ServerSide } from "@/scenes/PortalV3/Teams/TeamId/Apps/AppId/WorldIdActions/ActionId/page/DeleteAction/server";
// #endregion

// #region Test Data
const APP_ID = "app_0123456789abcdef0123456789abcdef";
const ACTION_ID = "action_v4_1";

const actionRecord = (action: string, billed = true) => ({
  action_v4_by_pk: {
    id: ACTION_ID,
    action,
    environment: "production",
    billed_nullifiers: billed ? [{ id: "nullifier_v4_1" }] : [],
    rp_registration: { app_id: APP_ID },
  },
});
// #endregion

beforeEach(() => {
  jest.clearAllMocks();
  DeleteActionV4.mockResolvedValue({
    delete_action_v4_by_pk: { id: ACTION_ID },
  });
});

// #region World ID Bot Prevention guard
describe("deleteActionV4ServerSide [World ID Bot Prevention guard]", () => {
  it.each([
    ["window action", "wid/waf/600/2989728"],
    ["window action after an emergency key rotation", "wid/waf/600/2989728/1"],
  ])("refuses to delete a World ID Bot Prevention %s", async (_, action) => {
    GetActionV4WithApp.mockResolvedValue(actionRecord(action));

    const result = await deleteActionV4ServerSide(ACTION_ID, APP_ID);

    expect(result).toEqual({
      success: false,
      message: "World ID Bot Prevention actions can't be deleted",
    });
    expect(DeleteActionV4).not.toHaveBeenCalled();
  });

  it.each([
    "wid/waf/signup",
    "wid/waf/600/2989728/",
    "wid/waf/600/2989728/1/2",
  ])("still deletes the customer action %s", async (action) => {
    GetActionV4WithApp.mockResolvedValue(actionRecord(action));

    const result = await deleteActionV4ServerSide(ACTION_ID, APP_ID);

    expect(result).toEqual({
      success: true,
      message: "Action deleted successfully",
    });
    expect(DeleteActionV4).toHaveBeenCalledWith({ id: ACTION_ID });
  });

  // Anyone can create such an action with 3.0 proofs, which are never billed.
  it("deletes a World ID Bot Prevention action without billed nullifiers", async () => {
    GetActionV4WithApp.mockResolvedValue(
      actionRecord("wid/waf/600/2989728", false),
    );

    const result = await deleteActionV4ServerSide(ACTION_ID, APP_ID);

    expect(result).toEqual({
      success: true,
      message: "Action deleted successfully",
    });
    expect(DeleteActionV4).toHaveBeenCalledWith({ id: ACTION_ID });
  });
});
// #endregion
