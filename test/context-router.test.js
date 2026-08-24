import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  loadRegistries,
  resolveContextPlan,
  sourceVerificationState,
} from "../scripts/generate-context.mjs";

const fixture = JSON.parse(
  await readFile(new URL("./fixtures/context-router-acceptance.json", import.meta.url), "utf8"),
);

test("all 20 required context questions resolve to bounded focused plans", async (t) => {
  assert.equal(fixture.version, 1);
  assert.equal(fixture.cases.length, 20);
  const registries = await loadRegistries();
  const routesById = new Map(registries.routes.routes.map((route) => [route.id, route]));

  for (const acceptance of fixture.cases) {
    await t.test(acceptance.id, async () => {
      const plan = await resolveContextPlan(acceptance.question, {
        projectToken: fixture.projectToken,
      });
      assert.equal(plan.projectToken, fixture.projectToken);
      assert.equal(plan.question, acceptance.question);
      assert.equal(plan.classification.topLevelClass, acceptance.expectedTopLevelClass);
      assert.equal(plan.classification.questionType, acceptance.expectedQuestionType);
      const selectedRouteIds = plan.routes.map((route) => route.id);
      for (const routeId of acceptance.requiredRoutes) {
        assert.ok(
          selectedRouteIds.includes(routeId),
          `missing required route ${routeId}: ${selectedRouteIds.join(", ")}`,
        );
      }
      for (const routeId of acceptance.optionalRoutes) {
        assert.ok(
          selectedRouteIds.includes(routeId),
          `missing expected optional route ${routeId}: ${selectedRouteIds.join(", ")}`,
        );
      }
      for (const routeId of acceptance.forbiddenRoutes) {
        assert.ok(!selectedRouteIds.includes(routeId), `unrelated route ${routeId} was selected`);
      }
      assert.equal(plan.entities.length, acceptance.expectedEntityCount);
      for (const expected of acceptance.unknownContains) {
        assert.ok(
          plan.unknowns.some((unknown) => unknown.includes(expected)),
          `missing unknown containing ${JSON.stringify(expected)}`,
        );
      }

      assert.ok(plan.routes.length <= registries.routes.limits.maxSelectedRoutes);
      assert.ok(plan.entities.length <= registries.routes.limits.maxSelectedEntities);
      assert.ok(plan.documents.length <= registries.routes.limits.maxSelectedDocuments);
      assert.ok(plan.sections.length <= registries.routes.limits.maxSelectedSections);
      assert.ok(plan.codeSearches.length <= registries.routes.limits.codeSearchResults);
      assert.ok(plan.tests.length <= registries.routes.limits.testSearchResults);
      assert.ok(plan.officialSources.length <= registries.routes.limits.officialSourceExcerpts);
      assert.ok(plan.conflicts.length <= registries.routes.limits.maxConflicts);
      assert.ok(plan.unknowns.length <= registries.routes.limits.maxUnknowns);
      assert.ok(
        Buffer.byteLength(JSON.stringify(plan), "utf8") <= registries.routes.limits.maxPlanBytes,
      );
      assert.ok(plan.documents.some((document) => document.id === "context.router"));
      assert.ok(plan.documents.some((document) => document.id === "context.source-of-truth"));
      assert.ok(
        plan.documents.filter((document) => document.reason.startsWith("Required by route "))
          .length <= registries.routes.limits.requiredDomainDocuments,
      );
      assert.ok(
        plan.documents.filter((document) =>
          document.reason.startsWith("Required by confirmed entity "),
        ).length <= registries.routes.limits.entityDocuments,
      );
      assert.ok(
        plan.documents.filter((document) =>
          document.reason.startsWith("Optional evidence for route "),
        ).length <= registries.routes.limits.optionalProjectDocuments,
      );
      for (const routeId of selectedRouteIds) {
        const route = routesById.get(routeId);
        assert.ok(
          plan.documents.filter((document) => document.reason.includes(`route ${routeId}.`))
            .length <= route.maxDocuments,
          `route ${routeId} exceeded maxDocuments`,
        );
      }
      for (const section of plan.sections) {
        assert.ok(
          plan.documents.some((document) => document.id === section.documentId),
          `section ${section.documentId}#${section.sectionId} has no selected document`,
        );
      }
      for (const source of plan.officialSources) {
        assert.ok(
          ["verified", "partial", "requires_verification", "unknown"].includes(
            source.verificationState,
          ),
        );
      }
      assert.ok(
        ["verified", "partial", "requires_verification", "unknown"].includes(
          plan.verificationState,
        ),
      );

      assert.equal(new Set(plan.routes.map((route) => route.id)).size, plan.routes.length);
      assert.equal(
        new Set(plan.documents.map((document) => document.id)).size,
        plan.documents.length,
      );
      assert.equal(
        new Set(plan.sections.map((section) => `${section.documentId}#${section.sectionId}`)).size,
        plan.sections.length,
      );
      for (const selection of [
        ...plan.routes,
        ...plan.documents,
        ...plan.sections,
        ...plan.codeSearches,
        ...plan.tests,
        ...plan.officialSources,
      ]) {
        assert.equal(typeof selection.reason, "string");
        assert.ok(selection.reason.length > 0);
      }

      const allowedDocumentIds = new Set(["context.router", "context.source-of-truth"]);
      for (const routeId of selectedRouteIds) {
        const route = routesById.get(routeId);
        for (const documentId of [...route.requiredDocuments, ...route.optionalDocuments]) {
          allowedDocumentIds.add(documentId);
        }
      }
      for (const document of plan.documents) {
        assert.ok(
          allowedDocumentIds.has(document.id),
          `document flood selected unrelated ${document.id}`,
        );
      }
      assert.doesNotMatch(JSON.stringify(plan), /[A-Za-z]:\\\\Users\\\\/);
    });
  }
});

test("context resolution is deterministic and rejects oversized questions", async () => {
  const question = "Why is a car's rear suspension bouncing?";
  const first = await resolveContextPlan(question, {
    projectToken: fixture.projectToken,
  });
  const second = await resolveContextPlan(question, {
    projectToken: fixture.projectToken,
  });
  assert.deepEqual(second, first);

  await assert.rejects(
    resolveContextPlan("x".repeat(1_025), {
      projectToken: fixture.projectToken,
    }),
    /exceeds 1024 UTF-8 bytes/,
  );
});

test("unconfirmed specific entities remain unknown instead of being invented", async () => {
  const registries = await loadRegistries();
  assert.deepEqual(registries.entities.entities, []);
  assert.equal(registries.entities.entityTypes.length, 19);
  for (const entityType of registries.entities.entityTypes) {
    const question = `What context applies to one specific ${entityType.replaceAll("-", " ")}?`;
    const plan = await resolveContextPlan(question, {
      projectToken: fixture.projectToken,
    });
    assert.deepEqual(plan.entities, []);
    assert.ok(plan.routes.some((route) => route.id === "game-entity.exact"));
    assert.ok(
      plan.unknowns.some((unknown) =>
        unknown.includes(`exact ${entityType} identity from project evidence`),
      ),
    );
  }
});

test("bounded selection reports omitted evidence instead of silently truncating", async () => {
  const registries = await loadRegistries();
  const phrases = [];
  for (const route of registries.routes.routes.filter((route) => route.status === "active")) {
    const phrase = route.keywords[0];
    if (typeof phrase !== "string") continue;
    const candidate = `Review ${[...phrases, phrase].join("; ")}.`;
    if (Buffer.byteLength(candidate, "utf8") > 900) break;
    phrases.push(phrase);
  }
  const plan = await resolveContextPlan(`Review ${phrases.join("; ")}.`, {
    projectToken: fixture.projectToken,
  });
  assert.equal(plan.routes.length, registries.routes.limits.maxSelectedRoutes);
  assert.ok(
    plan.unknowns.some((unknown) =>
      unknown.includes("TODO: Confirm omitted bounded context categories: routes"),
    ),
  );
  assert.equal(plan.verificationState, "partial");

  const sourceCappedPlan = await resolveContextPlan(
    "Review roblox.platform.deprecations roblox.platform.luau roblox.platform.open-cloud roblox.platform.physics and roblox release notes now.",
    { projectToken: fixture.projectToken },
  );
  assert.equal(
    sourceCappedPlan.officialSources.length,
    registries.routes.limits.officialSourceExcerpts,
  );
  assert.ok(
    sourceCappedPlan.unknowns.some((unknown) =>
      unknown.includes("omitted bounded context categories: official sources"),
    ),
  );

  const unknownCappedPlan = await resolveContextPlan(
    "Review roblox.platform.engine-api and one specific vehicle weapon ability item npc enemy boss quest remote.",
    { projectToken: fixture.projectToken },
  );
  assert.ok(unknownCappedPlan.unknowns.length <= registries.routes.limits.maxUnknowns);
  assert.ok(
    unknownCappedPlan.unknowns.some((unknown) =>
      unknown.includes("TODO: Confirm omitted bounded context categories:"),
    ),
  );
});

test("unknown capacity reports truncation without route overflow", async () => {
  const registries = await loadRegistries();
  const plan = await resolveContextPlan(
    "Review one specific boss enemy map zone service controller module data schema currency system now.",
    { projectToken: fixture.projectToken },
  );

  assert.deepEqual(
    plan.routes.map((route) => route.id),
    [
      "game.economy",
      "game.enemy-ai",
      "game.world",
      "project-architecture.current",
      "game-entity.exact",
    ],
  );
  assert.ok(plan.routes.length < registries.routes.limits.maxSelectedRoutes);
  assert.equal(plan.unknowns.length, registries.routes.limits.maxUnknowns);
  assert.ok(plan.unknowns.includes("TODO: Confirm omitted bounded context categories: unknowns."));
  assert.equal(plan.verificationState, "partial");
});

test("composite entity identity scopes exact-entity searches and tests", async () => {
  const registries = structuredClone(await loadRegistries());
  const baseEntity = {
    id: "shared-alpha",
    displayName: "Shared Alpha",
    aliases: ["shared alpha"],
    tags: [],
    configurationPaths: [],
    dataModelPaths: [],
    documents: ["context.entity"],
    owner: null,
    status: "confirmed",
    lastIndexedCommit: null,
  };
  registries.entities.entities.push(
    {
      ...baseEntity,
      entityType: "weapon",
      sourcePaths: ["src/weapon/shared-alpha.luau"],
      configurationPaths: ["config/weapon/shared-alpha.json"],
      tests: ["test/weapon/shared-alpha.test.luau"],
    },
    {
      ...baseEntity,
      entityType: "ability",
      aliases: ["shared alpha", "alpha"],
      sourcePaths: ["src/ability/shared-alpha.luau"],
      configurationPaths: ["config/ability/shared-alpha.json"],
      tests: ["test/ability/shared-alpha.test.luau"],
    },
  );

  const plan = await resolveContextPlan(
    "Review one specific weapon named shared alpha plus harness.preload game.combat.damage game.combat.melee game.combat.ranged game.combat.projectiles game.combat.hit-detection.",
    {
      projectToken: fixture.projectToken,
      registryOverride: registries,
    },
  );
  assert.deepEqual(
    plan.entities.map((entity) => `${entity.entityType}:${entity.id}`),
    ["weapon:shared-alpha"],
  );
  assert.ok(plan.codeSearches.some((search) => search.query.includes("src/weapon/")));
  assert.ok(plan.codeSearches.some((search) => search.query.includes("config/weapon/")));
  assert.ok(plan.tests.some((search) => search.query.includes("test/weapon/")));
  assert.deepEqual(
    plan.codeSearches.slice(0, 2).map((search) => search.query),
    ["src/weapon/shared-alpha.luau", "config/weapon/shared-alpha.json"],
  );
  assert.equal(plan.tests[0]?.query, "test/weapon/shared-alpha.test.luau");
  assert.equal(plan.classification.topLevelClass, "game-entity");
  assert.doesNotMatch(JSON.stringify(plan), /(?:src|config|test)\/ability\//u);

  const aliasPlan = await resolveContextPlan("Review alpha.", {
    projectToken: fixture.projectToken,
    registryOverride: registries,
  });
  assert.deepEqual(
    aliasPlan.entities.map((entity) => `${entity.entityType}:${entity.id}`),
    ["ability:shared-alpha"],
  );
  assert.ok(aliasPlan.routes.some((route) => route.id === "game.abilities"));
  assert.ok(aliasPlan.routes.some((route) => route.id === "game-entity.exact"));
  assert.deepEqual(
    aliasPlan.codeSearches.slice(0, 2).map((search) => search.query),
    ["src/ability/shared-alpha.luau", "config/ability/shared-alpha.json"],
  );
  assert.equal(aliasPlan.tests[0]?.query, "test/ability/shared-alpha.test.luau");
  assert.equal(aliasPlan.classification.topLevelClass, "game-entity");

  const ambiguousPlan = await resolveContextPlan("Review shared alpha.", {
    projectToken: fixture.projectToken,
    registryOverride: registries,
  });
  assert.deepEqual(ambiguousPlan.entities, []);
  assert.ok(
    ambiguousPlan.unknowns.some((unknown) =>
      unknown.includes('TODO: Confirm ambiguous entity alias "shared alpha"'),
    ),
  );
});

test("no-match fallback remains explicitly unverified", async () => {
  const plan = await resolveContextPlan("nonsense zxqv blort", {
    projectToken: fixture.projectToken,
  });
  assert.deepEqual(
    plan.routes.map((route) => route.id),
    ["documentation.context-system"],
  );
  assert.deepEqual(plan.entities, []);
  assert.equal(plan.classification.topLevelClass, "documentation");
  assert.ok(
    plan.unknowns.some((unknown) =>
      unknown.includes("TODO: Confirm an authored context route for this question"),
    ),
  );
  assert.equal(plan.verificationState, "unknown");
});

test("documentation verification statuses map exhaustively to protocol states", () => {
  assert.equal(sourceVerificationState("verified-current"), "verified");
  assert.equal(sourceVerificationState("verified-with-limitations"), "partial");
  assert.equal(sourceVerificationState("needs-review"), "requires_verification");
  assert.equal(sourceVerificationState("not-applicable"), "unknown");
  assert.throws(() => sourceVerificationState("arbitrary"), /canonical vocabulary/);
});
