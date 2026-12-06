import {QueryClient, QueryClientProvider} from "@tanstack/react-query";
import {render, screen} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {MemoryRouter} from "react-router-dom";
import {afterEach, describe, expect, test, vi} from "vitest";
import {ServerlessInvokePanel} from "@/components/ServerlessInvokePanel";
import type {CloudProvider} from "@/types/cloud";
import type {CloudResource} from "@/types/resource";

vi.mock("@/api/cloudProxyClient", () => ({invokeCloudResource: vi.fn()}));

function resource(type: string): CloudResource {
  return {
    id: `ocid1.${type}`,
    name: type,
    cloud: "oci",
    service: "serverless",
    type,
    region: "us-ashburn-1",
    createdAt: null,
    status: "ACTIVE",
    metadata: {},
  };
}

function renderPanel(selected: CloudResource | undefined, cloud: CloudProvider = "oci") {
  return render(
    <MemoryRouter>
      <QueryClientProvider client={new QueryClient()}>
        <ServerlessInvokePanel cloud={cloud} resource={selected} runtimeReachable={true} />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

describe("ServerlessInvokePanel", () => {
  test("asks for a function instead of reporting the runtime unavailable for an application", () => {
    renderPanel(resource("oci-function-application"));
    expect(screen.getByText("Select a serverless function")).toBeInTheDocument();
    expect(screen.queryByText("Runtime unavailable")).not.toBeInTheDocument();
  });

  test("is ready for a function when the runtime is reachable", () => {
    renderPanel(resource("oci-function"));
    expect(screen.getByText("Ready")).toBeInTheDocument();
  });

  test.each([
    ["aws", "Select a Lambda function to invoke it from Cloud Explorer."],
    ["azure", "Select an Azure Function to invoke it from Cloud Explorer."],
    ["gcp", "Select a Google Cloud Function to invoke it from Cloud Explorer."],
    ["oci", "Select an OCI function to invoke it from Cloud Explorer."],
  ] as const)("names only the %s function kind in the empty-state hint", (cloud, hint) => {
    renderPanel(undefined, cloud);
    const text = screen.getByText(hint).textContent ?? "";
    const otherKinds = ["Lambda", "Azure Function", "Google Cloud Function", "OCI function"]
      .filter((kind) => !hint.includes(kind));
    for (const kind of otherKinds) expect(text).not.toContain(kind);
  });
});

describe("ServerlessInvokePanel logs link", () => {
  test("links a Lambda function to its log group in the logs explorer", () => {
    renderPanel({...resource("lambda"), id: "orders-api", name: "orders-api", cloud: "aws"}, "aws");

    const link = screen.getByRole("link", {name: "/aws/lambda/orders-api"});
    expect(link).toHaveAttribute("href", "/cloud-explorer/aws/logs?resource=%2Faws%2Flambda%2Forders-api");
  });

  test("offers no Lambda log group outside AWS", () => {
    renderPanel(resource("oci-function"));
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });
});

describe("ServerlessInvokePanel invoke outcome", () => {
  test("keeps the response beside the payload, saying where it will appear before any invoke", () => {
    const {container} = renderPanel(resource("oci-function"));
    const editor = container.querySelector(".invoke-editor");
    const outcome = container.querySelector(".invoke-outcome");

    expect(editor?.parentElement).toBe(outcome?.parentElement);
    expect(outcome).toHaveTextContent("The response appears here after an invoke.");
    const actions = container.querySelector(".invoke-actions");
    expect(actions).toContainElement(screen.getByRole("button", {name: "Invoke"}));
    expect(actions).toContainElement(screen.getByRole("button", {name: /Format JSON/}));
  });

  const original = Element.prototype.scrollIntoView;
  afterEach(() => {
    Element.prototype.scrollIntoView = original;
  });

  test("brings the result into view once the invoke answers", async () => {
    const {invokeCloudResource} = await import("@/api/cloudProxyClient");
    vi.mocked(invokeCloudResource).mockResolvedValue({statusCode: 200, payload: "{}"} as never);
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    const user = userEvent.setup();
    renderPanel(resource("oci-function"));

    await user.click(screen.getByRole("button", {name: "Invoke"}));

    expect(await screen.findByText("Invocation Result")).toBeInTheDocument();
    expect(scrolled).toHaveBeenCalledWith({block: "nearest"});
  });

  test("brings a failed invoke's message into view", async () => {
    const {invokeCloudResource} = await import("@/api/cloudProxyClient");
    vi.mocked(invokeCloudResource).mockRejectedValue(new Error("function timed out"));
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    const user = userEvent.setup();
    renderPanel(resource("oci-function"));

    await user.click(screen.getByRole("button", {name: "Invoke"}));

    expect(await screen.findByText("function timed out")).toBeInTheDocument();
    expect(scrolled).toHaveBeenCalled();
  });

  test("scrolls to the new error, not the earlier response, when an invoke fails after one succeeded", async () => {
    const {invokeCloudResource} = await import("@/api/cloudProxyClient");
    vi.mocked(invokeCloudResource)
      .mockResolvedValueOnce({statusCode: 200, payload: "{}"} as never)
      .mockRejectedValueOnce(new Error("function timed out"));
    const scrolledElements: Element[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolledElements.push(this);
    };
    const user = userEvent.setup();
    renderPanel(resource("oci-function"));

    await user.click(screen.getByRole("button", {name: "Invoke"}));
    expect(await screen.findByText("Invocation Result")).toBeInTheDocument();
    await user.click(screen.getByRole("button", {name: "Invoke"}));
    const error = await screen.findByText("function timed out");

    expect(scrolledElements[scrolledElements.length - 1]).toBe(error);
  });
});
