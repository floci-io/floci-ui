import {capabilityAppliesToType, capabilityFor, normalizeCapabilities} from '@/lib/capabilities';
import {useEffect, useRef, useState} from 'react';
import {Link} from 'react-router-dom';
import {Pencil, Trash2} from 'lucide-react';
import type {CloudResource} from '@/types/resource';
import type {ServiceSchema} from '@/types/schema';
import {getPath} from '@/lib/resourcePath';
import {renderColumnValue} from '@/lib/columnFormat';
import {deleteWarning} from '@/lib/deleteWarning';
import {displayNameOf} from '@/lib/displayName';

interface ResourceTableProps {
  schema: ServiceSchema;
  resources: CloudResource[];
  selectedId?: string;
  onSelect: (resource: CloudResource) => void;
  onEdit?: (resource: CloudResource) => void;
  onDelete: (resource: CloudResource) => void;
  deletingId?: string;
  dataPath?: (resource: CloudResource) => string | undefined;
  isDeleteMulti?: boolean;
  selectedItems?: CloudResource[];
  onToggleSelect?: (resource: CloudResource) => void;
  onToggleSelectAll?: () => void;
  setAllSelected?: (value: boolean) => void;
  isAllSelected?: boolean;
  canDeleteResource?: (resource: CloudResource) => boolean;
  /** The region the list was read from, named in the empty state when the list is regional. */
  region?: string;
  /** A search or a chosen list filter narrowed the list, so an empty one says nothing matched. */
  filtered?: boolean;
}

export function ResourceTable({
  schema,
  resources,
  selectedId,
  onSelect,
  onEdit,
  onDelete,
  deletingId,
  dataPath,
  isDeleteMulti,
  selectedItems,
  onToggleSelect,
  onToggleSelectAll,
  setAllSelected,
  isAllSelected = false,
  canDeleteResource,
  region,
  filtered = false,
}: ResourceTableProps) {
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const returnFocusToId = useRef<string | null>(null);
  const canDelete = schema.actions.includes('delete');
  const updateCapability = capabilityFor(normalizeCapabilities(schema.capabilities?.resourceActions ?? schema.actions), 'update');
  const canEdit = schema.actions.includes('update') && Boolean(schema.updateFields?.length) && Boolean(onEdit);
  const rowCanDelete = (resource: CloudResource) => canDelete && (canDeleteResource?.(resource) ?? true);
  // A confirmation left open on a row that stops being deletable (a delete that only schedules
  // removal) would reappear the moment the row is deletable again, say after a recover.
  const confirming = confirmId === null ? undefined : resources.find((resource) => resource.id === confirmId);
  const confirmingDeletable = confirming ? rowCanDelete(confirming) : false;
  useEffect(() => {
    if (confirmId !== null && !confirmingDeletable) setConfirmId(null);
  }, [confirmId, confirmingDeletable]);
  const hasActions = canEdit
    || resources.some((resource) => rowCanDelete(resource))
    || Boolean(dataPath && resources.some((resource) => dataPath(resource)));

  if (resources.length === 0) {
    const inRegion = region ? ` in ${region}` : '';
    const noun = schema.resourceName ?? 'resources';
    const emptyTitle = filtered ? `No matching ${noun}${inRegion}.` : `No ${noun}${inRegion} yet.`;
    const emptyDescription = filtered
      ? `Nothing in ${schema.displayName}${inRegion} matches the current search or filters.`
      : `The connected runtime returned no ${noun} for ${schema.displayName}${inRegion}.`;
    return (
      <div className="empty compact">
        <h2>{emptyTitle}</h2>
        <p>{emptyDescription}</p>
      </div>
    );
  }

  return (
    <div className="table-scroll">
      <table className="table resource-table">
        <thead>
          <tr>
            {isDeleteMulti && (
              <th style={{ width: '1%' }}>
                <input
                  type="checkbox"
                  aria-label="Select all resources"
                  checked={isAllSelected && resources.length > 0}
                  onChange={() => {
                    if (onToggleSelectAll) {
                      onToggleSelectAll();
                    } else {
                      setAllSelected?.(!isAllSelected);
                    }
                  }}
                />
              </th>
            )}
            {schema.columns.map((column) => (
              <th key={column.name} style={column.width ? { width: column.width } : undefined}>
                {column.label}
              </th>
            ))}
            {hasActions && <th aria-label="Actions" />}
          </tr>
        </thead>
        <tbody>
          {resources.map((resource) => {
            const explorePath = dataPath?.(resource);
            const canDeleteRow = rowCanDelete(resource);
            const canEditRow = canEdit && !resource.unavailableActions?.update && capabilityAppliesToType(updateCapability, resource.type);
            return (
              <tr key={resource.id} className={selectedId === resource.id ? 'selected' : ''}>
                {isDeleteMulti && (
                  <td style={{ width: '1%' }} onClick={(e) => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      aria-label={`Select ${displayNameOf(resource)}`}
                      checked={canDeleteRow && (selectedItems?.some((item) => item.id === resource.id) ?? false)}
                      disabled={!canDeleteRow}
                      title={canDeleteRow ? undefined : resource.unavailableActions?.delete ?? `${displayNameOf(resource)} cannot be deleted`}
                      onChange={() => {
                        onToggleSelect?.(resource);
                      }}
                    />
                  </td>
                )}
                {schema.columns.map((column, index) => {
                  const value = renderColumnValue(
                    getPath(resource, column.path ?? column.name),
                    column,
                    resource.metadata,
                  );
                  return (
                    <td key={column.name} onClick={() => onSelect(resource)}>
                      {index === 0 ? (
                        <button
                          type="button"
                          className="resource-select-button"
                          aria-current={selectedId === resource.id ? 'true' : undefined}
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelect(resource);
                          }}
                        >
                          {value}
                        </button>
                      ) : value}
                    </td>
                  );
                })}
                {hasActions && (
                  <td className="table-actions">
                    <div className="table-actions-group">
                      {explorePath && (
                        <Link
                          className="button compact"
                          to={explorePath}
                          aria-label={`Explore data in ${displayNameOf(resource)}`}
                          onClick={(e) => e.stopPropagation()}
                        >
                          Explore data
                        </Link>
                      )}
                      {canEditRow && (
                        <button
                          className="icon-btn"
                          type="button"
                          title={`Edit ${displayNameOf(resource)}`}
                          aria-label={`Edit ${displayNameOf(resource)}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onEdit?.(resource);
                          }}
                        >
                          <Pencil size={13} />
                        </button>
                      )}
                      {canDeleteRow && (
                        confirmId === resource.id ? (
                          <div
                            className="table-confirm-actions"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <span>Delete {displayNameOf(resource)}? {deleteWarning([resource])}</span>
                            <button
                              className="button danger compact"
                              type="button"
                              disabled={deletingId === resource.id}
                              onClick={(e) => {
                                e.stopPropagation();
                                onDelete(resource);
                              }}
                            >
                              Delete
                            </button>
                            <button
                              className="button compact"
                              type="button"
                              autoFocus
                              disabled={deletingId === resource.id}
                              onClick={(e) => {
                                e.stopPropagation();
                                returnFocusToId.current = resource.id;
                                setConfirmId(null);
                              }}
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            ref={(el) => {
                              if (el && returnFocusToId.current === resource.id) {
                                returnFocusToId.current = null;
                                el.focus();
                              }
                            }}
                            className="icon-btn danger"
                            type="button"
                            title={`Delete ${displayNameOf(resource)}`}
                            aria-label={`Delete ${displayNameOf(resource)}`}
                            disabled={deletingId === resource.id}
                            onClick={(e) => {
                              e.stopPropagation();
                              setConfirmId(resource.id);
                            }}
                          >
                            <Trash2 size={13} />
                          </button>
                        )
                      )}
                    </div>
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

