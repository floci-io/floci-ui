import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { ResourceTable } from "@/components/ResourceTable";
import type { CloudResource } from "@/types/resource";
import type { ServiceSchema } from "@/types/schema";

const schema: ServiceSchema = {
  cloud: "aws",
  service: "storage",
  displayName: "Buckets",
  fields: [],
  actions: ["list", "delete"],
  filters: [],
  columns: [
    { name: "name", label: "Name" },
    { name: "region", label: "Region" },
  ],
};

function resource(name: string): CloudResource {
  return {
    id: name,
    name,
    cloud: "aws",
    service: "storage",
    type: "bucket",
    region: "us-east-1",
    createdAt: null,
    metadata: {},
  };
}

const resources = [resource("ux-assets"), resource("ux-logs")];

describe("ResourceTable a value that could not be read", () => {
  it("says the value is unknown rather than showing an empty one", () => {
    const unknownSchema: ServiceSchema = {
      ...schema,
      columns: [{ name: "names", label: "Name", path: "metadata.names", format: "list", emptyText: "—", unknownWhen: "namesUnavailable" }],
    };
    const unread: CloudResource = {
      ...resource("ux-assets"),
      metadata: {namesUnavailable: true},
    };

    render(
      <ResourceTable
        schema={unknownSchema}
        resources={[unread]}
        onSelect={vi.fn()}
        onDelete={vi.fn()}
      />,
    );

    // A value that could not be read is not an empty value, so the cell says so
    // rather than showing the empty text of a value that is not there.
    expect(screen.getByText("Unknown")).toBeDefined();
    expect(screen.queryByText("—")).toBeNull();
  });
});

describe("ResourceTable selection", () => {
  it("reaches the first resource name with Tab and selects it with Enter", async () => {
    const onSelect = vi.fn();
    const user = userEvent.setup();
    render(<ResourceTable schema={schema} resources={resources} onSelect={onSelect} onDelete={vi.fn()} />);

    await user.tab();
    const name = screen.getByRole("button", { name: "ux-assets" });
    expect(name).toHaveFocus();

    await user.keyboard("{Enter}");
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(resources[0]);
  });

  it("selects with Space too", async () => {
    const onSelect = vi.fn();
    const user = userEvent.setup();
    render(<ResourceTable schema={schema} resources={resources} onSelect={onSelect} onDelete={vi.fn()} />);

    screen.getByRole("button", { name: "ux-logs" }).focus();
    await user.keyboard(" ");
    expect(onSelect).toHaveBeenCalledWith(resources[1]);
  });

  it("still selects when another cell of the row is clicked", async () => {
    const onSelect = vi.fn();
    const user = userEvent.setup();
    render(<ResourceTable schema={schema} resources={resources} onSelect={onSelect} onDelete={vi.fn()} />);

    await user.click(screen.getAllByText("us-east-1")[1]);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(resources[1]);
  });

  it("marks the selected resource as current", () => {
    render(
      <ResourceTable schema={schema} resources={resources} selectedId="ux-logs" onSelect={vi.fn()} onDelete={vi.fn()} />,
    );

    expect(screen.getByRole("button", { name: "ux-logs" })).toHaveAttribute("aria-current", "true");
    expect(screen.getByRole("button", { name: "ux-assets" })).not.toHaveAttribute("aria-current");
  });
});

describe("ResourceTable empty state", () => {
  const named = { ...schema, resourceName: "buckets" };

  it("names the resource and the region it was given", () => {
    render(<ResourceTable schema={named} resources={[]} onSelect={vi.fn()} onDelete={vi.fn()} region="eu-west-3" />);

    expect(screen.getByRole("heading", { name: "No buckets in eu-west-3 yet." })).toBeInTheDocument();
    expect(screen.getByText("The connected runtime returned no buckets for Buckets in eu-west-3.")).toBeInTheDocument();
  });

  it("names no region without one", () => {
    render(<ResourceTable schema={named} resources={[]} onSelect={vi.fn()} onDelete={vi.fn()} />);

    expect(screen.getByRole("heading", { name: "No buckets yet." })).toBeInTheDocument();
    expect(screen.getByText("The connected runtime returned no buckets for Buckets.")).toBeInTheDocument();
  });

  it("says nothing matched, not that nothing exists, when a search or filter narrowed the list", () => {
    render(<ResourceTable schema={named} resources={[]} onSelect={vi.fn()} onDelete={vi.fn()} region="eu-west-3" filtered />);

    expect(screen.getByRole("heading", { name: "No matching buckets in eu-west-3." })).toBeInTheDocument();
    expect(screen.getByText("Nothing in Buckets in eu-west-3 matches the current search or filters.")).toBeInTheDocument();
  });

  it("falls back to resources and keeps the service name when the list mixes kinds", () => {
    render(<ResourceTable schema={schema} resources={[]} onSelect={vi.fn()} onDelete={vi.fn()} />);

    expect(screen.getByRole("heading", { name: "No resources yet." })).toBeInTheDocument();
    expect(screen.getByText("The connected runtime returned no resources for Buckets.")).toBeInTheDocument();
  });
});

describe("ResourceTable a resource that refuses delete", () => {
  it("says the adapter's reason on its disabled checkbox", () => {
    const managed: CloudResource = {
      ...resource("aws/s3"),
      unavailableActions: { delete: "An AWS managed key cannot be scheduled for deletion." },
    };

    render(
      <ResourceTable
        schema={schema}
        resources={[managed, resource("ux-logs")]}
        onSelect={vi.fn()}
        onDelete={vi.fn()}
        isDeleteMulti
        selectedItems={[]}
        onToggleSelect={vi.fn()}
        canDeleteResource={(r) => r.unavailableActions?.delete === undefined}
      />,
    );

    const boxes = screen.getAllByRole("checkbox").filter((box) => (box as HTMLInputElement).disabled);
    expect(boxes).toHaveLength(1);
    expect(boxes[0]).toHaveAttribute("title", "An AWS managed key cannot be scheduled for deletion.");
  });
});

describe('resource update restrictions', () => {
  it('offers editing for service accounts while keeping roles read-only', () => {
    const editingSchema: ServiceSchema = {...schema, actions: ['list', 'update'], updateFields: [{name: 'disabled', label: 'State', type: 'text', required: true}], capabilities: {resourceActions: [{name: 'update', label: 'Update service account', enabled: true, status: 'available', excludedTypes: ['role']}]}};
    render(<ResourceTable schema={editingSchema} resources={[{...resource('account'), type: 'serviceAccount'}, {...resource('role'), type: 'role'}, {...resource('blocked'), type: 'serviceAccount', unavailableActions: {update: 'Read only'}}]} onSelect={vi.fn()} onEdit={vi.fn()} onDelete={vi.fn()} />);
    expect(screen.getByRole('button', {name: 'Edit account'})).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Edit role'})).not.toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Edit blocked'})).not.toBeInTheDocument();
  });
  it('offers editing for sinks while keeping log rows read-only', () => {
    const editingSchema: ServiceSchema = {...schema, actions: ['list', 'update'], updateFields: [{name: 'disabled', label: 'State', type: 'text', required: true}], capabilities: {resourceActions: [{name: 'update', label: 'Update sink', enabled: true, status: 'available', excludedTypes: ['log-group']}]}};
    render(<ResourceTable schema={editingSchema} resources={[{...resource('sink'), type: 'log-sink'}, {...resource('log'), type: 'log-group'}, {...resource('blocked'), type: 'log-sink', unavailableActions: {update: 'Read only'}}]} onSelect={vi.fn()} onEdit={vi.fn()} onDelete={vi.fn()} />);
    expect(screen.getByRole('button', {name: 'Edit sink'})).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Edit log'})).not.toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Edit blocked'})).not.toBeInTheDocument();
  });
});

it('warns about cascading database deletion before the destructive action', async () => {
  const onDelete = vi.fn();
  const database = {...resource('catalog'), metadata: {deleteWarning: 'Deleting this database also deletes all tables in it.'}};
  render(<ResourceTable schema={schema} resources={[database]} onSelect={vi.fn()} onDelete={onDelete} />);
  await userEvent.click(screen.getByRole('button', {name: 'Delete catalog'}));
  expect(screen.getByText(/also deletes all tables/)).toBeVisible();
  expect(onDelete).not.toHaveBeenCalled();
});
