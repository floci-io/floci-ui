import {fireEvent, render, screen} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {afterEach, describe, expect, test, vi} from "vitest";
import {
  deleteQueueMessage,
  purgeQueue,
  receiveQueueMessages,
  sendQueueMessage,
  type QueueMessage,
} from "@/api/cloudProxyClient";
import {SqsMessagingPanel} from "@/components/SqsMessagingPanel";
import {DEFAULT_ACCOUNT_ID, setAccountId} from "@/lib/accountStore";
import type {CloudResource} from "@/types/resource";

vi.mock("@/api/cloudProxyClient", () => ({
  sendQueueMessage: vi.fn(),
  receiveQueueMessages: vi.fn(),
  deleteQueueMessage: vi.fn(),
  purgeQueue: vi.fn(),
}));

const resource: CloudResource = {
  id: "orders-queue",
  name: "orders-queue",
  cloud: "aws",
  service: "messaging",
  type: "queue",
  region: null,
  createdAt: null,
  metadata: {provider: "aws", messagingService: "sqs", queueUrl: "http://localhost:4566/000000000000/orders-queue"},
};

afterEach(() => {
  vi.clearAllMocks();
  setAccountId(DEFAULT_ACCOUNT_ID);
});

describe("SqsMessagingPanel", () => {
  test("uses the shared queue panel for OCI without offering SQS-only actions", async () => {
    const ociQueue: CloudResource = {
      ...resource,
      id: "ocid1.queue.oc1.iad.aaaa",
      cloud: "oci",
      metadata: {provider: "oci", messagingService: "queue"},
    };
    vi.mocked(sendQueueMessage).mockResolvedValue({messageId: "42"});
    vi.mocked(receiveQueueMessages).mockResolvedValue([
      {messageId: "42", body: "hello", receiptHandle: "receipt/one"},
    ]);
    vi.mocked(deleteQueueMessage).mockResolvedValue(undefined);
    const user = userEvent.setup();
    const onMessagesChanged = vi.fn();

    render(<SqsMessagingPanel cloud="oci" service="messaging" canPurge={false} resource={ociQueue} runtimeReachable={true} onMessagesChanged={onMessagesChanged}/>);

    expect(screen.queryByRole("button", {name: "Purge"})).not.toBeInTheDocument();
    expect(screen.queryByText("Custom attributes")).not.toBeInTheDocument();
    expect(screen.getByText(/shared controls use immediate, unfiltered receives/)).toBeInTheDocument();
    await user.type(screen.getByLabelText("Message body"), "hello");
    const sendButtons = screen.getAllByRole("button", {name: "Send"});
    await user.click(sendButtons[sendButtons.length - 1]);
    expect(sendQueueMessage).toHaveBeenCalledWith("oci", "messaging", ociQueue.id, "hello", undefined);
    expect(onMessagesChanged).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", {name: "Receive"}));
    expect(screen.getByText(/Receives use the queue visibility timeout/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", {name: "Receive messages"}));
    expect(await screen.findByText("hello")).toBeInTheDocument();
    expect(onMessagesChanged).toHaveBeenCalledTimes(2);
    await user.click(screen.getByRole("button", {name: "Delete"}));
    await user.click(screen.getByRole("button", {name: "Confirm"}));
    expect(deleteQueueMessage).toHaveBeenCalledWith("oci", "messaging", ociQueue.id, "receipt/one");
    expect(onMessagesChanged).toHaveBeenCalledTimes(3);
  });

  test("sends to and clears an Azure queue, which takes no custom attributes", async () => {
    const azureQueue: CloudResource = {...resource, id: "orders", name: "orders", cloud: "azure", service: "queue", metadata: {}};
    vi.mocked(sendQueueMessage).mockResolvedValue({messageId: "m-1"});
    vi.mocked(purgeQueue).mockResolvedValue(undefined);
    const user = userEvent.setup();

    render(<SqsMessagingPanel cloud="azure" service="queue" canPurge resource={azureQueue} runtimeReachable={true}/>);

    expect(screen.getByText("Send, receive, and delete Azure Queue Storage messages here.")).toBeInTheDocument();
    expect(screen.queryByText("Custom attributes")).not.toBeInTheDocument();
    await user.type(screen.getByLabelText("Message body"), "hello");
    const sendButtons = screen.getAllByRole("button", {name: "Send"});
    await user.click(sendButtons[sendButtons.length - 1]);
    expect(sendQueueMessage).toHaveBeenCalledWith("azure", "queue", "orders", "hello", undefined);

    await user.click(screen.getByRole("button", {name: "Clear"}));
    await user.click(screen.getByRole("button", {name: /Purge queue/}));
    await user.click(screen.getByRole("button", {name: "Confirm purge"}));
    expect(purgeQueue).toHaveBeenCalledWith("azure", "queue", "orders");
  });

  test("publishes to a Pub/Sub topic and acknowledges what it pulled, with no purge", async () => {
    const topic: CloudResource = {...resource, id: "orders", name: "orders", cloud: "gcp", type: "topic", metadata: {}};
    vi.mocked(receiveQueueMessages).mockResolvedValue([{messageId: "7", body: "hi", receiptHandle: "orders-sub:ack-7"}]);
    vi.mocked(deleteQueueMessage).mockResolvedValue(undefined);
    const user = userEvent.setup();

    render(<SqsMessagingPanel cloud="gcp" service="messaging" canPurge={false} resource={topic} runtimeReachable={true}/>);

    expect(screen.getByText("Publish to this topic and pull from its subscriptions.")).toBeInTheDocument();
    expect(screen.getByText("Custom attributes")).toBeInTheDocument();
    expect(screen.queryByRole("button", {name: "Purge"})).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", {name: "Receive"}));
    expect(screen.getByText(/pulls from every subscription of the topic/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", {name: "Receive messages"}));
    expect(await screen.findByText("hi")).toBeInTheDocument();
    await user.click(screen.getByRole("button", {name: "Delete"}));
    await user.click(screen.getByRole("button", {name: "Confirm"}));
    expect(deleteQueueMessage).toHaveBeenCalledWith("gcp", "messaging", "orders", "orders-sub:ack-7");
  });

  test("sends a message and shows the returned message id", async () => {
    vi.mocked(sendQueueMessage).mockResolvedValue({messageId: "msg-1"});
    const user = userEvent.setup();

    render(<SqsMessagingPanel cloud="aws" service="messaging" canPurge resource={resource} runtimeReachable={true}/>);

    await user.type(screen.getByLabelText("Message body"), "hello");
    const sendButtons = screen.getAllByRole("button", {name: "Send"});
    await user.click(sendButtons[sendButtons.length - 1]);

    expect(sendQueueMessage).toHaveBeenCalledWith("aws", "messaging", "orders-queue", "hello", undefined);
    expect(await screen.findByText("msg-1")).toBeInTheDocument();
  });

  test("sends a message with custom attributes", async () => {
    vi.mocked(sendQueueMessage).mockResolvedValue({messageId: "msg-attr"});
    const user = userEvent.setup();

    render(<SqsMessagingPanel cloud="aws" service="messaging" canPurge resource={resource} runtimeReachable={true}/>);

    await user.type(screen.getByLabelText("Message body"), "hello with attr");
    await user.type(screen.getByRole("textbox", {name: "Attribute key"}), "TenantId");
    await user.type(screen.getByRole("textbox", {name: "Attribute value"}), "t-123");
    await user.click(screen.getByRole("button", {name: "Add attribute"}));

    const sendButtons = screen.getAllByRole("button", {name: "Send"});
    await user.click(sendButtons[sendButtons.length - 1]);

    expect(sendQueueMessage).toHaveBeenCalledWith("aws", "messaging", "orders-queue", "hello with attr", {TenantId: "t-123"});
    expect(await screen.findByText("msg-attr")).toBeInTheDocument();
  });

  test("receives messages as a non-consuming peek and deletes one by receipt handle", async () => {
    const received: QueueMessage[] = [
      {messageId: "msg-1", body: "hello", receiptHandle: "handle-1"},
    ];
    vi.mocked(receiveQueueMessages).mockResolvedValue(received);
    vi.mocked(deleteQueueMessage).mockResolvedValue(undefined);
    const user = userEvent.setup();

    render(<SqsMessagingPanel cloud="aws" service="messaging" canPurge resource={resource} runtimeReachable={true}/>);

    await user.click(screen.getByRole("button", {name: "Receive"}));
    await user.click(screen.getByRole("button", {name: "Receive messages"}));

    expect(await screen.findByText("hello")).toBeInTheDocument();

    await user.click(screen.getByRole("button", {name: "Delete"}));

    expect(screen.getByText("Delete this message?")).toBeInTheDocument();
    expect(deleteQueueMessage).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", {name: "Confirm"}));

    expect(deleteQueueMessage).toHaveBeenCalledWith("aws", "messaging", "orders-queue", "handle-1");
    expect(screen.queryByText("hello")).not.toBeInTheDocument();
  });

  test("keeps the message when the delete is cancelled", async () => {
    vi.mocked(receiveQueueMessages).mockResolvedValue([
      {messageId: "msg-1", body: "hello", receiptHandle: "handle-1"},
    ]);
    const user = userEvent.setup();

    render(<SqsMessagingPanel cloud="aws" service="messaging" canPurge resource={resource} runtimeReachable={true}/>);

    await user.click(screen.getByRole("button", {name: "Receive"}));
    await user.click(screen.getByRole("button", {name: "Receive messages"}));
    expect(await screen.findByText("hello")).toBeInTheDocument();

    await user.click(screen.getByRole("button", {name: "Delete"}));
    const cancel = screen.getByRole("button", {name: "Cancel"});
    expect(cancel).not.toHaveClass("success");
    await user.click(cancel);

    expect(deleteQueueMessage).not.toHaveBeenCalled();
    expect(screen.getByText("hello")).toBeInTheDocument();
    expect(screen.getByRole("button", {name: "Delete"})).toBeInTheDocument();
  });

  test("moves focus to Cancel when the delete confirm opens and back to Delete on Cancel", async () => {
    vi.mocked(receiveQueueMessages).mockResolvedValue([
      {messageId: "msg-1", body: "hello", receiptHandle: "handle-1"},
    ]);
    const user = userEvent.setup();

    render(<SqsMessagingPanel cloud="aws" service="messaging" canPurge resource={resource} runtimeReachable={true}/>);

    await user.click(screen.getByRole("button", {name: "Receive"}));
    await user.click(screen.getByRole("button", {name: "Receive messages"}));
    expect(await screen.findByText("hello")).toBeInTheDocument();

    screen.getByRole("button", {name: "Delete"}).focus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("button", {name: "Cancel"})).toHaveFocus();

    await user.keyboard("{Enter}");
    expect(screen.queryByText("Delete this message?")).not.toBeInTheDocument();
    expect(screen.getByRole("button", {name: "Delete"})).toHaveFocus();
  });

  test("finishing one message delete leaves another message's prompt open", async () => {
    vi.mocked(receiveQueueMessages).mockResolvedValue([
      {messageId: "msg-1", body: "first", receiptHandle: "handle-1"},
      {messageId: "msg-2", body: "second", receiptHandle: "handle-2"},
    ]);
    let finishFirst: () => void = () => {};
    vi.mocked(deleteQueueMessage).mockImplementationOnce(
      () => new Promise<void>((resolve) => { finishFirst = resolve; }),
    );
    const user = userEvent.setup();

    render(<SqsMessagingPanel cloud="aws" service="messaging" canPurge resource={resource} runtimeReachable={true}/>);

    await user.click(screen.getByRole("button", {name: "Receive"}));
    await user.click(screen.getByRole("button", {name: "Receive messages"}));
    expect(await screen.findByText("second")).toBeInTheDocument();

    await user.click(screen.getAllByRole("button", {name: "Delete"})[0]);
    await user.click(screen.getByRole("button", {name: "Confirm"}));
    await user.click(screen.getByRole("button", {name: "Delete"}));
    expect(screen.getByText("Delete this message?")).toBeInTheDocument();

    finishFirst();
    expect(await screen.findByText("second")).toBeInTheDocument();
    await vi.waitFor(() => expect(screen.queryByText("first")).not.toBeInTheDocument());
    expect(screen.getByText("Delete this message?")).toBeInTheDocument();
    expect(screen.getByRole("button", {name: "Confirm"})).toBeEnabled();
  });

  test("passes maxMessages to receiveQueueMessages and defaults to 10", async () => {
    vi.mocked(receiveQueueMessages).mockResolvedValue([]);
    const user = userEvent.setup();

    render(<SqsMessagingPanel cloud="aws" service="messaging" canPurge resource={resource} runtimeReachable={true}/>);

    await user.click(screen.getByRole("button", {name: "Receive"}));

    // default value is 10
    await user.click(screen.getByRole("button", {name: "Receive messages"}));
    expect(receiveQueueMessages).toHaveBeenCalledWith("aws", "messaging", "orders-queue", 10);

    // change to 5 — fireEvent.change is used because jsdom's number input
    // does not support userEvent interactions reliably for value replacement.
    fireEvent.change(screen.getByLabelText("Max messages to receive"), {target: {value: "5"}});
    await user.click(screen.getByRole("button", {name: "Receive messages"}));
    expect(receiveQueueMessages).toHaveBeenLastCalledWith("aws", "messaging", "orders-queue", 5);
  });

  test("shows message attributes in a collapsible block when present", async () => {
    const received: QueueMessage[] = [
      {
        messageId: "msg-2",
        body: "payload",
        receiptHandle: "handle-2",
        attributes: {SenderId: "AIDAJDPLRKLG7EXAMPLE", SentTimestamp: "1704067200000"},
      },
    ];
    vi.mocked(receiveQueueMessages).mockResolvedValue(received);
    const user = userEvent.setup();

    render(<SqsMessagingPanel cloud="aws" service="messaging" canPurge resource={resource} runtimeReachable={true}/>);

    await user.click(screen.getByRole("button", {name: "Receive"}));
    await user.click(screen.getByRole("button", {name: "Receive messages"}));

    expect(await screen.findByText("payload")).toBeInTheDocument();
    
    // system attributes summary should be present
    const summary = screen.getByText("System Attributes (2)");
    expect(summary).toBeInTheDocument();

    // open the details block and verify contents
    await user.click(summary);
    expect(screen.getByText("SenderId")).toBeInTheDocument();
    expect(screen.getByText("AIDAJDPLRKLG7EXAMPLE")).toBeInTheDocument();
  });

  test("shows custom message attributes in a separate collapsible block", async () => {
    const received: QueueMessage[] = [
      {
        messageId: "msg-3",
        body: "payload",
        receiptHandle: "handle-3",
        messageAttributes: {
          OrderId: {dataType: "Number", value: "ord-42"},
          Env: {dataType: "String", value: "prod"},
        },
      },
    ];
    vi.mocked(receiveQueueMessages).mockResolvedValue(received);
    const user = userEvent.setup();

    render(<SqsMessagingPanel cloud="aws" service="messaging" canPurge resource={resource} runtimeReachable={true}/>);

    await user.click(screen.getByRole("button", {name: "Receive"}));
    await user.click(screen.getByRole("button", {name: "Receive messages"}));

    const customSummary = await screen.findByText("Custom Attributes (2)");
    expect(customSummary).toBeInTheDocument();
    await user.click(customSummary);
    expect(screen.getByText("OrderId")).toBeInTheDocument();
    expect(screen.getByText("ord-42")).toBeInTheDocument();
    expect(screen.getByText("Number")).toBeInTheDocument();
  });

  test("disables actions when the runtime is unreachable", () => {
    render(<SqsMessagingPanel cloud="aws" service="messaging" canPurge resource={resource} runtimeReachable={false}/>);
    const sendButtons = screen.getAllByRole("button", {name: "Send"});
    expect(sendButtons[sendButtons.length - 1]).toBeDisabled();
  });
});
