import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import { clearBridge, installBridge, makeBridge, readySnapshot } from "./test/codex-fixtures";
import {
  contextDocumentToken,
  contextEntityToken,
  contextSuccess,
  makeControlBridge,
  projectToken,
  readyContextPreviewPlan,
  readyControlSnapshot,
} from "./test/control-fixtures";

const originalClipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");

afterEach(() => {
  clearBridge();
  if (originalClipboardDescriptor === undefined) {
    Reflect.deleteProperty(navigator, "clipboard");
  } else {
    Object.defineProperty(navigator, "clipboard", originalClipboardDescriptor);
  }
});

async function openContext() {
  const codex = makeBridge(readySnapshot(1));
  const control = makeControlBridge(readyControlSnapshot(1));
  installBridge({ codex, control });
  const user = userEvent.setup();
  render(<App />);
  await screen.findAllByText("Roblox Toolchain Smoke");
  await user.click(screen.getByRole("button", { name: "Context" }));
  return { codex, control, user };
}

describe("read-only Context Inspector", () => {
  it("requests only one bounded preview and renders every plan field without starting Codex", async () => {
    const { codex, control, user } = await openContext();
    const plan = readyContextPreviewPlan({
      entities: [
        {
          token: contextEntityToken,
          id: "smoke-vehicle",
          entityType: "vehicle",
          displayName: "Smoke Vehicle",
          status: "confirmed",
          reason: "Confirmed fixture evidence matched the entity alias.",
        },
      ],
      conflicts: [
        {
          id: "packaging-runtime-conflict",
          claim: "A build is not evidence that the packaged runtime was accepted.",
          confidence: "high",
          blockingImpact: "blocking",
          nextVerificationAction: "Run the packaged-runtime smoke gate.",
        },
      ],
    });
    vi.mocked(control.previewContext).mockResolvedValue(contextSuccess(plan));

    const question = screen.getByRole("textbox", { name: "Question for route preview" });
    await user.type(question, plan.question);
    await user.keyboard("{Control>}{Enter}{/Control}");

    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Context plan" })).toHaveFocus(),
    );
    expect(control.previewContext).toHaveBeenCalledTimes(1);
    expect(control.previewContext).toHaveBeenCalledWith({ projectToken, question: plan.question });
    expect(screen.getByText("packaging", { selector: "strong" })).not.toBeNull();
    expect(screen.getByText("harness.packaging")).not.toBeNull();
    expect(screen.getByText("Smoke Vehicle")).not.toBeNull();
    expect(screen.getByText("Packaging Context")).not.toBeNull();
    expect(screen.getByText("packaging-context#windows-desktop")).not.toBeNull();
    expect(screen.getByText("electron-builder build.files extraResources")).not.toBeNull();
    expect(screen.getByText("control-main-integration packaging inputs")).not.toBeNull();
    expect(screen.getByText("Roblox Creator documentation agent index")).not.toBeNull();
    expect(screen.getByText("packaging-runtime-conflict")).not.toBeNull();
    expect(screen.getByText("PACKAGED_RUNTIME_NOT_ACCEPTED")).not.toBeNull();
    expect(screen.getByText("Read-only host observation")).not.toBeNull();
    expect(screen.getByText("Codex prompts remain blocked")).not.toBeNull();
    expect(
      screen.getByText(plan.question, { selector: ".context-plan-question p" }),
    ).not.toBeNull();
    expect(codex.createThread).not.toHaveBeenCalled();
    expect(codex.sendMessage).not.toHaveBeenCalled();
  });

  it("retires a prior plan when a later preview fails", async () => {
    const { control, user } = await openContext();
    const firstPlan = readyContextPreviewPlan();
    vi.mocked(control.previewContext)
      .mockResolvedValueOnce(contextSuccess(firstPlan))
      .mockResolvedValueOnce({
        ok: false,
        error: {
          code: "RBX_CONTEXT_NOT_FOUND",
          message: "The requested reviewed context is not available for this project.",
          retryable: false,
        },
      });
    const question = screen.getByRole("textbox", { name: "Question for route preview" });

    await user.type(question, firstPlan.question);
    await user.click(screen.getByRole("button", { name: "Preview context plan" }));
    await screen.findByRole("heading", { name: "Context plan" });
    expect(
      screen.getByText(firstPlan.question, { selector: ".context-plan-question p" }),
    ).not.toBeNull();

    await user.clear(question);
    await user.type(question, "Which unavailable context applies to this second request?");
    await user.click(screen.getByRole("button", { name: "Preview context plan" }));
    await screen.findByRole("alert");

    expect(screen.queryByRole("heading", { name: "Context plan" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Copy safe context plan" })).toBeNull();
    expect(screen.queryByText(firstPlan.question)).toBeNull();
  });

  it("keeps the preview disabled without a project and rejects UTF-8 overflow locally", async () => {
    const noProject = readyControlSnapshot(1, { selectedProject: null });
    const control = makeControlBridge(noProject);
    installBridge({ codex: makeBridge(readySnapshot(1)), control });
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByRole("button", { name: "Context" }));

    expect(screen.getAllByText("No project selected")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Preview context plan" })).toBeDisabled();

    fireEvent.change(screen.getByRole("textbox", { name: "Question for route preview" }), {
      target: { value: "🚗".repeat(300) },
    });
    expect(screen.getByText(/exceeds the reviewed 1,024-byte/u)).not.toBeNull();
    expect(screen.getByRole("button", { name: "Preview context plan" })).toBeDisabled();
    expect(control.previewContext).not.toHaveBeenCalled();
  });

  it("copies only safe stable identifiers and a bounded plan without opaque tokens", async () => {
    const { control, user } = await openContext();
    const writeText = vi.fn(async (_value: string) => undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const sensitiveQuestion =
      "Inspect C:\\private\\context.txt, https://example.invalid/private, PID 4242, project_0123456789abcdef, and 01234567-89ab-4cde-8fab-0123456789ab";
    const basePlan = readyContextPreviewPlan();
    const baseRoute = basePlan.routes[0];
    if (baseRoute === undefined) throw new Error("The context fixture requires one route.");
    const plan = {
      ...basePlan,
      question: sensitiveQuestion,
      routes: [
        {
          ...baseRoute,
          reason:
            "Inspect C:\\Users\\owner\\secret.txt and https://example.invalid/evidence for PID 9911.",
        },
      ],
    };
    vi.mocked(control.previewContext).mockResolvedValue(contextSuccess(plan));
    await user.type(
      screen.getByRole("textbox", { name: "Question for route preview" }),
      plan.question,
    );
    await user.click(screen.getByRole("button", { name: "Preview context plan" }));
    await screen.findByRole("heading", { name: "Context plan" });

    const routeCard = screen.getByRole("heading", { name: "Selected routes" }).closest("section");
    expect(routeCard).not.toBeNull();
    await user.click(
      within(routeCard as HTMLElement).getByRole("button", { name: "Copy route ID" }),
    );
    expect(writeText).toHaveBeenLastCalledWith("harness.packaging");

    await user.click(screen.getByRole("button", { name: "Copy safe context plan" }));
    expect(await screen.findByText("Copied bounded context plan.")).not.toBeNull();
    const copiedPlan = String(writeText.mock.calls.at(-1)?.[0]);
    expect(copiedPlan).toContain("RBX Control bounded context plan");
    expect(copiedPlan).not.toContain(projectToken);
    expect(copiedPlan).not.toContain(contextDocumentToken);
    expect(copiedPlan).not.toMatch(/\b[A-Za-z]:[\\/]/u);
    expect(copiedPlan).not.toContain("4242");
    expect(copiedPlan).not.toContain("9911");
    expect(copiedPlan).not.toContain("http://");
    expect(copiedPlan).not.toContain("https://");
    expect(copiedPlan).not.toContain("project_0123456789abcdef");
    expect(copiedPlan).not.toContain("01234567-89ab-4cde-8fab-0123456789ab");
    expect(copiedPlan).toContain("[local path]");
    expect(copiedPlan).toContain("[web address]");
    expect(copiedPlan).toContain("process identifier [redacted]");
    expect(copiedPlan).toContain("[opaque token]");
    expect(new TextEncoder().encode(copiedPlan).byteLength).toBeLessThanOrEqual(65_536);
  });

  it("fails closed on injected source paths or extra context response fields", async () => {
    const { control, user } = await openContext();
    const injected = {
      ...readyContextPreviewPlan(),
      rawRoot: "C:\\private\\project",
    };
    vi.mocked(control.previewContext).mockResolvedValue({
      ok: true,
      value: injected,
    } as never);
    await user.type(
      screen.getByRole("textbox", { name: "Question for route preview" }),
      readyContextPreviewPlan().question,
    );
    await user.click(screen.getByRole("button", { name: "Preview context plan" }));

    const alert = await screen.findByRole("alert");
    expect(
      within(alert).getByText(
        "The Roblox control service returned data outside the renderer contract.",
      ),
    ).not.toBeNull();
    expect(screen.queryByText("C:\\private\\project")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Context plan" })).toBeNull();
  });

  it("fails closed on a schema-invalid semantic context ID", async () => {
    const { control, user } = await openContext();
    const basePlan = readyContextPreviewPlan();
    const baseRoute = basePlan.routes[0];
    if (baseRoute === undefined) throw new Error("The context fixture requires one route.");
    const invalidPlan = {
      ...basePlan,
      routes: [{ ...baseRoute, id: "project_0123456789abcdef" }],
    };
    vi.mocked(control.previewContext).mockResolvedValue(contextSuccess(invalidPlan));
    await user.type(
      screen.getByRole("textbox", { name: "Question for route preview" }),
      invalidPlan.question,
    );
    await user.click(screen.getByRole("button", { name: "Preview context plan" }));

    expect(await screen.findByRole("alert")).not.toBeNull();
    expect(screen.queryByText("project_0123456789abcdef")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Context plan" })).toBeNull();
  });
});
