"use server";

import { errorFormAction } from "@/api/helpers/errors";
import { getAPIServiceGraphqlClient } from "@/api/helpers/graphql";
import { logger } from "@/lib/logger";
import { getIsUserAllowedToUpdateApp } from "@/lib/permissions";
import { FormActionResult } from "@/lib/types";
import { getSdk } from "@/scenes/common/Teams/TeamId/Apps/AppId/WorldIdActions/ActionId/Danger/page/graphql/server/delete-action-v4.generated";
import { getSdk as getActionWithAppSdk } from "@/scenes/common/Teams/TeamId/Apps/AppId/WorldIdActions/ActionId/Settings/UpdateActionV4Form/server/graphql/server/get-action-v4-with-app.generated";

// `wid/waf/<window>/<index>`, with `/<epoch>` after an emergency key rotation.
// Keep in sync with the pattern in get-rp-usage.graphql.
const BOT_PREVENTION_ACTION_PATTERN = /^wid\/waf\/[0-9]+\/[0-9]+(\/[0-9]+)?$/;

export async function deleteActionV4ServerSide(
  actionId: string,
  appId: string,
): Promise<FormActionResult> {
  const isAllowed = await getIsUserAllowedToUpdateApp(appId);

  if (!isAllowed) {
    return errorFormAction({
      message: "You don't have permission to delete this action",
    });
  }

  const client = await getAPIServiceGraphqlClient();
  const { action_v4_by_pk } = await getActionWithAppSdk(
    client,
  ).GetActionV4WithApp({
    action_id: actionId,
  });

  if (!action_v4_by_pk) {
    logger.warn("Action not found during delete", {
      action_id: actionId,
      app_id: appId,
    });
    return errorFormAction({
      message: "Action not found",
    });
  }

  if (action_v4_by_pk.rp_registration.app_id !== appId) {
    logger.warn("IDOR attempt detected - action does not belong to app", {
      action_id: actionId,
      expected_app_id: appId,
      actual_app_id: action_v4_by_pk.rp_registration.app_id,
    });
    return errorFormAction({
      message: "Unauthorized",
    });
  }

  if (action_v4_by_pk.environment !== "production") {
    logger.warn("Attempted to delete non-production action", {
      action_id: actionId,
      environment: action_v4_by_pk.environment,
      app_id: appId,
    });
    return errorFormAction({
      message: "Only production actions can be deleted",
    });
  }

  // Deleting an action cascades to its nullifiers, which World ID Bot Prevention
  // bills from. Only 4.0 nullifiers are billed, so an action without them, such
  // as one created only by 3.0 proofs, can still be deleted.
  if (
    BOT_PREVENTION_ACTION_PATTERN.test(action_v4_by_pk.action) &&
    action_v4_by_pk.billed_nullifiers.length > 0
  ) {
    logger.warn("Attempted to delete World ID Bot Prevention action", {
      action_id: actionId,
      app_id: appId,
    });
    return errorFormAction({
      message: "World ID Bot Prevention actions can't be deleted",
    });
  }

  try {
    await getSdk(client).DeleteActionV4({
      id: actionId,
    });

    return {
      success: true,
      message: "Action deleted successfully",
    };
  } catch (error: unknown) {
    logger.error("Failed to delete action_v4", {
      error,
      action_id: actionId,
      app_id: appId,
    });

    return errorFormAction({
      error: error as Error,
      message: "Failed to delete action",
      additionalInfo: {
        app_id: appId,
        action_id: actionId,
      },
      logLevel: "error",
    });
  }
}
