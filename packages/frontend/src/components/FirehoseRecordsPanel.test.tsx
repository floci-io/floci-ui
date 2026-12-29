import {render, screen} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {afterEach, describe, expect, test, vi} from "vitest";
import {putStreamMessages} from "@/api/cloudProxyClient";
import {FirehoseRecordsPanel} from "@/components/FirehoseRecordsPanel";
import {DEFAULT_ACCOUNT_ID, setAccountId} from "@/lib/accountStore";
import type {CloudResource} from "@/types/resource";

vi.mock("@/api/cloudProxyClient", () => ({
  putStreamMessages: vi.fn(),
}));

const deliveryStream: CloudResource = {
  id: "orders",
  name: "orders",
  cloud: "aws",
  service: "firehose",
  type: "firehose-delivery-stream",
  region: "us-east-1",
  createdAt: null,
  metadata: {provider: "aws"},
};

afterEach(() => {
  vi.clearAllMocks();
  setAccountId(DEFAULT_ACCOUNT_ID);
});

describe("FirehoseRecordsPanel", () => {
  test("puts a record on the firehose service and says it was accepted", async () => {
    vi.mocked(putStreamMessages).mockResolvedValue({failures: 0, entries: [{}]});
    const user = userEvent.setup();

    render(<FirehoseRecordsPanel cloud="aws" resource={deliveryStream} runtimeReachable={true}/>);

    await user.type(screen.getByLabelText("Record data"), "hello");
    await user.click(screen.getByRole("button", {name: "Put record"}));

    expect(putStreamMessages).toHaveBeenCalledWith("aws", "firehose", "orders", [{value: "hello"}]);
    expect(await screen.findByText(/accepted and buffered/)).toBeInTheDocument();
    expect(screen.getByLabelText("Record data")).toHaveValue("");
  });

  test("shows the reason when Firehose rejects the record", async () => {
    vi.mocked(putStreamMessages).mockResolvedValue({
      failures: 1,
      entries: [{error: "ServiceUnavailableException", errorMessage: "Slow down"}],
    });
    const user = userEvent.setup();

    render(<FirehoseRecordsPanel cloud="aws" resource={deliveryStream} runtimeReachable={true}/>);

    await user.type(screen.getByLabelText("Record data"), "hello");
    await user.click(screen.getByRole("button", {name: "Put record"}));

    expect(await screen.findByText("Slow down")).toBeInTheDocument();
    expect(screen.queryByText(/accepted and buffered/)).not.toBeInTheDocument();
    expect(screen.getByLabelText("Record data")).toHaveValue("hello");
  });

  test("shows the failure when the request itself fails", async () => {
    vi.mocked(putStreamMessages).mockRejectedValue(new Error("Runtime unavailable"));
    const user = userEvent.setup();

    render(<FirehoseRecordsPanel cloud="aws" resource={deliveryStream} runtimeReachable={true}/>);

    await user.type(screen.getByLabelText("Record data"), "hello");
    await user.click(screen.getByRole("button", {name: "Put record"}));

    expect(await screen.findByText("Runtime unavailable")).toBeInTheDocument();
  });

  test("keeps the button disabled with no record data or no runtime", async () => {
    const {rerender} = render(<FirehoseRecordsPanel cloud="aws" resource={deliveryStream} runtimeReachable={true}/>);
    expect(screen.getByRole("button", {name: "Put record"})).toBeDisabled();

    rerender(<FirehoseRecordsPanel cloud="aws" resource={deliveryStream} runtimeReachable={false}/>);
    expect(screen.getByText("Runtime unavailable")).toBeInTheDocument();
    expect(screen.getByRole("button", {name: "Put record"})).toBeDisabled();
  });

  test("asks to select a delivery stream first", () => {
    render(<FirehoseRecordsPanel cloud="aws" runtimeReachable={true}/>);

    expect(screen.getByText("Select a delivery stream")).toBeInTheDocument();
  });
});
