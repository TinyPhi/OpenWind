import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isNoChangeError,
  planOidcAppUpdate,
  planProjectUpdate,
  updateIfChanged,
} from "./zitadel-config.js";

const DESIRED = {
  redirectUris: [
    "http://localhost:3001/auth/callback",
    "http://localhost:3000/auth/callback",
  ],
  postLogoutRedirectUris: [
    "http://localhost:3001",
    "http://localhost:3001/login",
  ],
  responseTypes: ["OIDC_RESPONSE_TYPE_CODE"],
  grantTypes: [
    "OIDC_GRANT_TYPE_AUTHORIZATION_CODE",
    "OIDC_GRANT_TYPE_REFRESH_TOKEN",
  ],
  appType: "OIDC_APP_TYPE_WEB",
  authMethodType: "OIDC_AUTH_METHOD_TYPE_NONE",
  accessTokenType: "OIDC_TOKEN_TYPE_JWT",
  accessTokenRoleAssertion: true,
  idTokenRoleAssertion: true,
  idTokenUserinfoAssertion: true,
  // Not a field the update call accepts: must never be sent back.
  accessTokenLifetime: "900s",
};

describe("planOidcAppUpdate (#1390)", () => {
  it("keeps a redirect address added in the console and adds the missing ones", () => {
    const plan = planOidcAppUpdate(
      {
        ...DESIRED,
        redirectUris: [
          "https://demo.example.test/auth/callback",
          "http://localhost:3001/auth/callback",
        ],
        grantTypes: ["OIDC_GRANT_TYPE_AUTHORIZATION_CODE"],
      },
      DESIRED,
    );
    assert.ok(plan);
    assert.deepEqual(plan.body["redirectUris"], [
      "https://demo.example.test/auth/callback",
      "http://localhost:3001/auth/callback",
      "http://localhost:3000/auth/callback",
    ]);
    assert.deepEqual(plan.body["grantTypes"], DESIRED.grantTypes);
  });

  it("keeps an extra post-logout address too", () => {
    const plan = planOidcAppUpdate(
      {
        ...DESIRED,
        postLogoutRedirectUris: ["https://demo.example.test"],
        grantTypes: ["OIDC_GRANT_TYPE_AUTHORIZATION_CODE"],
      },
      DESIRED,
    );
    assert.ok(plan);
    assert.deepEqual(plan.body["postLogoutRedirectUris"], [
      "https://demo.example.test",
      "http://localhost:3001",
      "http://localhost:3001/login",
    ]);
  });

  it("leaves fields bootstrap does not set as the app has them", () => {
    const plan = planOidcAppUpdate(
      {
        ...DESIRED,
        devMode: true,
        additionalOrigins: ["https://other.example.test"],
        grantTypes: ["OIDC_GRANT_TYPE_AUTHORIZATION_CODE"],
      },
      DESIRED,
    );
    assert.ok(plan);
    assert.equal(plan.body["devMode"], true);
    assert.deepEqual(plan.body["additionalOrigins"], [
      "https://other.example.test",
    ]);
  });

  it("never sends a field the update call does not accept", () => {
    const plan = planOidcAppUpdate(
      {
        ...DESIRED,
        clientId: "123",
        version: "OIDC_VERSION_1_0",
        grantTypes: [],
      },
      DESIRED,
    );
    assert.ok(plan);
    assert.equal("clientId" in plan.body, false);
    assert.equal("version" in plan.body, false);
    assert.equal("accessTokenLifetime" in plan.body, false);
  });

  it("returns null when the app already has everything", () => {
    assert.equal(planOidcAppUpdate(DESIRED, DESIRED), null);
    assert.equal(
      planOidcAppUpdate(
        {
          ...DESIRED,
          redirectUris: [
            ...DESIRED.redirectUris,
            "https://demo.example.test/auth/callback",
          ],
        },
        DESIRED,
      ),
      null,
    );
  });

  it("treats a field Zitadel left out (its default value) as unchanged", () => {
    const { appType: _appType, ...withoutAppType } = DESIRED;
    assert.equal(planOidcAppUpdate(withoutAppType, DESIRED), null);
  });

  it("still changes a field that is absent when bootstrap wants a non-default value", () => {
    const { accessTokenType: _t, ...withoutType } = DESIRED;
    const plan = planOidcAppUpdate(withoutType, DESIRED);
    assert.ok(plan);
    assert.equal(plan.body["accessTokenType"], "OIDC_TOKEN_TYPE_JWT");
  });

  it("says what it changed", () => {
    const plan = planOidcAppUpdate(
      { ...DESIRED, grantTypes: ["OIDC_GRANT_TYPE_AUTHORIZATION_CODE"] },
      DESIRED,
    );
    assert.ok(plan);
    assert.equal(plan.changes.length, 1);
    assert.match(plan.changes[0] ?? "", /grantTypes/);
  });
});

describe("planProjectUpdate (#1390)", () => {
  it("changes nothing when role assertion is already on", () => {
    assert.equal(
      planProjectUpdate(
        {
          name: "OpenWind",
          projectRoleAssertion: true,
          projectRoleCheck: true,
        },
        "OpenWind",
      ),
      null,
    );
  });

  it("turns role assertion on and keeps a check an operator enabled", () => {
    const plan = planProjectUpdate(
      {
        name: "OpenWind",
        projectRoleAssertion: false,
        projectRoleCheck: true,
        hasProjectCheck: true,
        privateLabelingSetting:
          "PRIVATE_LABELING_SETTING_ENFORCE_PROJECT_RESOURCE_OWNER_POLICY",
      },
      "OpenWind",
    );
    assert.ok(plan);
    assert.equal(plan.body["projectRoleAssertion"], true);
    assert.equal(plan.body["projectRoleCheck"], true);
    assert.equal(plan.body["hasProjectCheck"], true);
    assert.equal(
      plan.body["privateLabelingSetting"],
      "PRIVATE_LABELING_SETTING_ENFORCE_PROJECT_RESOURCE_OWNER_POLICY",
    );
  });

  it("defaults the checks to off when the project does not report them", () => {
    const plan = planProjectUpdate({ name: "OpenWind" }, "OpenWind");
    assert.ok(plan);
    assert.equal(plan.body["projectRoleCheck"], false);
    assert.equal(plan.body["hasProjectCheck"], false);
  });
});

describe("isNoChangeError", () => {
  it("recognises Zitadel's 'no changes' answer and nothing else", () => {
    assert.equal(
      isNoChangeError(
        new Error('PUT /x → 400: {"message":"No changes (COMMAND-1m88i)"}'),
      ),
      true,
    );
    assert.equal(
      isNoChangeError(new Error("PUT /x → 405: Method Not Allowed")),
      false,
    );
  });
});

describe("updateIfChanged", () => {
  it("is true when the update was applied", async () => {
    assert.equal(await updateIfChanged(() => Promise.resolve({})), true);
  });

  it("is false when Zitadel says nothing would change, so a second run succeeds", async () => {
    const answer = 'PUT /x -> 400 {"message":"No changes (COMMAND-1m88i)"}';
    assert.equal(
      await updateIfChanged(() => Promise.reject(new Error(answer))),
      false,
    );
  });

  it("throws any other error", async () => {
    await assert.rejects(
      updateIfChanged(() => Promise.reject(new Error("PUT /x -> 403 denied"))),
      /403 denied/,
    );
  });
});
