/* eslint-disable import/no-relative-parent-imports -- auto generated file */
import * as Types from "@/graphql/graphql";

import { GraphQLClient, RequestOptions } from "graphql-request";
import gql from "graphql-tag";
type GraphQLClientRequestHeaders = RequestOptions["requestHeaders"];
export type UpdateShareLandingPageMutationVariables = Types.Exact<{
  id: Types.Scalars["String"]["input"];
  url?: Types.InputMaybe<Types.Scalars["String"]["input"]>;
}>;

export type UpdateShareLandingPageMutation = {
  __typename?: "mutation_root";
  update_app_by_pk?: { __typename?: "app"; id: string } | null;
};

export const UpdateShareLandingPageDocument = gql`
  mutation UpdateShareLandingPage($id: String!, $url: String) {
    update_app_by_pk(
      pk_columns: { id: $id }
      _set: { share_landing_page_url: $url }
    ) {
      id
    }
  }
`;

export type SdkFunctionWrapper = <T>(
  action: (requestHeaders?: Record<string, string>) => Promise<T>,
  operationName: string,
  operationType?: string,
  variables?: any,
) => Promise<T>;

const defaultWrapper: SdkFunctionWrapper = (
  action,
  _operationName,
  _operationType,
  _variables,
) => action();

export function getSdk(
  client: GraphQLClient,
  withWrapper: SdkFunctionWrapper = defaultWrapper,
) {
  return {
    UpdateShareLandingPage(
      variables: UpdateShareLandingPageMutationVariables,
      requestHeaders?: GraphQLClientRequestHeaders,
    ): Promise<UpdateShareLandingPageMutation> {
      return withWrapper(
        (wrappedRequestHeaders) =>
          client.request<UpdateShareLandingPageMutation>(
            UpdateShareLandingPageDocument,
            variables,
            { ...requestHeaders, ...wrappedRequestHeaders },
          ),
        "UpdateShareLandingPage",
        "mutation",
        variables,
      );
    },
  };
}
export type Sdk = ReturnType<typeof getSdk>;
