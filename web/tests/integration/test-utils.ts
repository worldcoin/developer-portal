import {
  generateAPIKeyJWT,
  generateServiceJWT,
  generateUserJWT,
} from "@/api/helpers/jwts";
import { ApolloClient, InMemoryCache, createHttpLink } from "@apollo/client";
import { setContext } from "@apollo/client/link/context";
import { integrationDBExecuteQuery } from "./setup";

const httpLink = createHttpLink({
  uri: process.env.NEXT_PUBLIC_GRAPHQL_API_URL,
});

export const testGetDefaultApp = async () => {
  const response = await integrationDBExecuteQuery(
    "SELECT * FROM app limit 1;",
  );
  return response.rows[0].id;
};

export const getAPIUserClient = async (params?: {
  user_id?: string;
}): Promise<ApolloClient> => {
  const user_id = params?.user_id ?? "usr_a78f59e547fa5bd3d76bc1a1817c6d89";

  const authLink = setContext(async (_, { headers }) => ({
    headers: {
      ...headers,
      authorization: `Bearer ${(await generateUserJWT(user_id)).token}`,
    },
  }));

  return new ApolloClient({
    link: authLink.concat(httpLink),
    cache: new InMemoryCache(),
    defaultOptions: {
      query: {
        fetchPolicy: "no-cache",
      },
    },
  });
};

export const getAPIClient = async (params?: {
  team_id: string;
}): Promise<ApolloClient> => {
  const team_id = params?.team_id ?? "team_d7cde14f17eda7e0ededba7ded6b4467"; // cspell: disable-line

  const authLink = setContext(async (_, { headers }) => ({
    headers: {
      ...headers,
      authorization: `Bearer ${await generateAPIKeyJWT(team_id)}`,
    },
  }));

  return new ApolloClient({
    link: authLink.concat(httpLink),
    cache: new InMemoryCache(),
    defaultOptions: {
      query: {
        fetchPolicy: "no-cache",
      },
    },
  });
};

/**
 * Returns an Apollo Client to interact with GraphQL's API with a service token
 */
export const getAPIServiceClient = async (): Promise<ApolloClient> => {
  const authLink = setContext(async (_, { headers }) => ({
    headers: {
      ...headers,
      authorization: `Bearer ${await generateServiceJWT()}`,
    },
  }));

  return new ApolloClient({
    link: authLink.concat(httpLink),
    cache: new InMemoryCache(),
    defaultOptions: {
      query: {
        fetchPolicy: "no-cache",
      },
    },
  });
};
