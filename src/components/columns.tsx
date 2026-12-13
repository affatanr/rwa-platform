"use client";
import { useState } from "react";
import { Popover } from "radix-ui";
import {
  ArrowDown,
  ArrowUp,
  Columns3,
  GripVertical,
  RotateCcw,
} from "lucide-react";

export function ColumnPicker({
  columns,
  defaults,
  enabled,
  order,
  setEnabled,
  setOrder,
}: {
  columns: readonly (readonly [string, string])[];
  defaults?: string[];
  enabled: string[];
  order: string[];
  setEnabled: (value: string[]) => void;
  setOrder: (value: string[]) => void;
}) {
  const [dragged, drag] = useState<string | null>(null);
  const ids = [...new Set([...order, ...columns.map(([id]) => id)])].filter(
    (id) => columns.some(([key]) => key === id),
  );
  const move = (id: string, target: string) => {
    const next = ids.filter((key) => key !== id);
    next.splice(ids.indexOf(target), 0, id);
    setOrder(next);
  };
  return (
    <Popover.Root modal={false}>
      <Popover.Trigger asChild>
        <button className="btn" aria-label="Columns">
          <Columns3 size={15} />
          Columns{" "}
          <small>
            {enabled.filter((id) => ids.includes(id)).length}/{columns.length}
          </small>
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="columnsPopover"
          sideOffset={8}
          align="end"
          aria-label="Visible columns"
        >
          <div className="columnHeading">
            <strong>Visible columns</strong>
            <button
              className="icon"
              aria-label="Reset columns"
              onClick={() => {
                setEnabled(defaults ?? columns.map(([id]) => id));
                setOrder(columns.map(([id]) => id));
              }}
            >
              <RotateCcw size={14} />
            </button>
          </div>
          <p className="columnHint">
            {columns.some(([id]) => id === "marketCount")
              ? "Asset, issuer comparison, discrepancy and details stay visible."
              : "Asset, Pair / Route and Spread stay visible."}
          </p>
          {["Monitoring", "Market Data"].map((group) => (
            <section key={group}>
              <h3>{group}</h3>
              {ids
                .filter(
                  (id) =>
                    ([
                      "priority",
                      "next",
                      "duration",
                      "sampled",
                      "updated",
                      "trend",
                    ].includes(id)
                      ? "Monitoring"
                      : "Market Data") === group,
                )
                .map((id) => {
                  const label = columns.find(([key]) => key === id)![1],
                    index = ids.indexOf(id);
                  return (
                    <div
                      className="columnOption"
                      key={id}
                      draggable
                      onDragStart={() => drag(id)}
                      onDragEnd={() => drag(null)}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={(e) => {
                        e.preventDefault();
                        if (dragged && dragged !== id) move(dragged, id);
                        drag(null);
                      }}
                    >
                      <GripVertical size={13} aria-hidden="true" />
                      <label>
                        <span>{label}</span>
                        <input
                          role="switch"
                          type="checkbox"
                          checked={enabled.includes(id)}
                          onChange={() =>
                            setEnabled(
                              enabled.includes(id)
                                ? enabled.filter((key) => key !== id)
                                : [...enabled, id],
                            )
                          }
                        />
                      </label>
                      <button
                        className="icon"
                        disabled={index === 0}
                        aria-label={"Move " + label + " earlier"}
                        onClick={() => move(id, ids[index - 1])}
                      >
                        <ArrowUp size={12} />
                      </button>
                      <button
                        className="icon"
                        disabled={index === ids.length - 1}
                        aria-label={"Move " + label + " later"}
                        onClick={() => move(id, ids[index + 1])}
                      >
                        <ArrowDown size={12} />
                      </button>
                    </div>
                  );
                })}
            </section>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
