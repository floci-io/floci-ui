import {render, screen} from "@testing-library/react";
import {describe, expect, test} from "vitest";
import {AzureWebAppPanel} from "@/components/AzureWebAppPanel";
import type {CloudResource} from "@/types/resource";

const app = (metadata: Record<string, unknown>): CloudResource => ({
  id: "web/shop", name: "shop", cloud: "azure", service: "webapps", type: "web-app",
  region: "eastus", createdAt: null, status: "Running", metadata,
});

describe("AzureWebAppPanel", () => {
  test("renders nothing for another cloud or service", () => {
    const {container} = render(<AzureWebAppPanel resource={{...app({}), cloud: "aws"}}/>);
    expect(container).toBeEmptyDOMElement();
    const other = render(<AzureWebAppPanel resource={{...app({}), service: "containers"}}/>);
    expect(other.container).toBeEmptyDOMElement();
  });

  test("states mocked mode as a host status, not as an error", () => {
    render(<AzureWebAppPanel resource={app({
      hostStatus: "mocked", hostStatusMessage: "Floci-AZ runs App Service in mocked mode.", appSettingNames: [], slots: [],
    })}/>);
    expect(screen.getByText("Host: Mocked mode")).toBeInTheDocument();
    expect(screen.getByText(/runs App Service in mocked mode/)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("lists setting names without values and the slots", () => {
    render(<AzureWebAppPanel resource={app({
      hostStatus: "serving", hostStatusMessage: null, appSettingNames: ["API_KEY", "WEBSITES_PORT"],
      slots: [{name: "staging", state: "Running", defaultHostName: "shop-staging.azurewebsites.net"}],
    })}/>);
    expect(screen.getByText("Host: Serving requests")).toBeInTheDocument();
    expect(screen.getByText("API_KEY")).toBeInTheDocument();
    expect(screen.getByText("WEBSITES_PORT")).toBeInTheDocument();
    expect(screen.getByText("staging")).toBeInTheDocument();
    expect(screen.getByText("shop-staging.azurewebsites.net")).toBeInTheDocument();
  });

  test("shows empty states for a web app with no settings or slots", () => {
    render(<AzureWebAppPanel resource={app({hostStatus: "serving", appSettingNames: [], slots: []})}/>);
    expect(screen.getByText(/No app settings/)).toBeInTheDocument();
    expect(screen.getByText("No deployment slots")).toBeInTheDocument();
  });

  test("does not claim a host status before the detail has been read", () => {
    render(<AzureWebAppPanel resource={app({})}/>);
    expect(screen.queryByText(/^Host:/)).toBeNull();
  });

  test("says so when the detail could not be read, instead of vanishing", () => {
    render(<AzureWebAppPanel selected={app({})} detailError={new Error("runtime down")}/>);
    expect(screen.getByRole("alert")).toHaveTextContent("runtime down");
    expect(screen.getByText("shop")).toBeInTheDocument();
  });

  test("shows nothing while the detail is still being read", () => {
    const {container} = render(<AzureWebAppPanel selected={app({})} detailError={null}/>);
    expect(container).toBeEmptyDOMElement();
  });
});
