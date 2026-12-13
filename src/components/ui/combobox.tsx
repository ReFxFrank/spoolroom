"use client";

import { Check } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent, type ReactNode } from "react";
import { useFieldContext, useFieldControlProps } from "@/components/forms/field";
import { cn } from "@/lib/utils";
import { limitResults, moveActiveIndex } from "./combobox-logic";

export type ComboboxProps<T> = {
  items: readonly T[];
  /** Selected key (controlled). Omit and use defaultValue for an uncontrolled form field. */
  value?: string | null;
  defaultValue?: string | null;
  /** Called with the selected key and item, or (null, null) when the selection is cleared by typing. */
  onChange?: (key: string | null, item: T | null) => void;
  getKey: (item: T) => string;
  /** Text put in the input once an item is chosen. */
  getLabel: (item: T) => string;
  /** Returns matching items for the typed query, best first. Called with "" for the initial list. */
  filter: (items: readonly T[], query: string) => readonly T[];
  /** Row content. Defaults to getLabel(item). */
  renderItem?: (item: T, state: { active: boolean; selected: boolean }) => ReactNode;
  placeholder?: string;
  /** Hidden input name: submits the selected key ("" when none). */
  name?: string;
  emptyText?: ReactNode;
  /** Shown at the bottom of the open list, e.g. an "Add a new product" link. Keyboard reachable with Tab. */
  footer?: ReactNode;
  id?: string;
  "aria-label"?: string;
  disabled?: boolean;
  autoFocus?: boolean;
  className?: string;
};

/**
 * Accessible combobox (ARIA 1.2 list autocomplete): type to filter, arrow keys
 * to move, Enter to choose, Esc to close. Renders at most 50 results. On
 * phones the list opens in the page flow (pushes content down, stays clear of
 * the keyboard); on md+ it floats.
 *
 *   <Field label="Brand">
 *     <Combobox name="brandId" items={brands} getKey={(b) => String(b.id)} getLabel={(b) => b.name}
 *       filter={(items, q) => filterByTokens(items, q, (b) => b.name)} />
 *   </Field>
 */
export function Combobox<T>({
  items,
  value,
  defaultValue = null,
  onChange,
  getKey,
  getLabel,
  filter,
  renderItem,
  placeholder,
  name,
  emptyText = "No matches",
  footer,
  id,
  disabled,
  autoFocus,
  className,
  ...rest
}: ComboboxProps<T>) {
  const [innerValue, setInnerValue] = useState<string | null>(defaultValue);
  const selectedKey = value !== undefined ? value : innerValue;
  const selectedItem = useMemo(
    () => (selectedKey == null ? null : (items.find((it) => getKey(it) === selectedKey) ?? null)),
    [items, selectedKey, getKey],
  );

  // null = show the selected item's label; a string = what the user is typing.
  const [query, setQuery] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);

  const autoId = useId();
  const field = useFieldContext();
  const a11y = useFieldControlProps({ id });
  const inputId = a11y.id ?? `cb${autoId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const listId = `${inputId}-list`;
  const optionId = (i: number) => `${inputId}-opt-${i}`;
  const listRef = useRef<HTMLUListElement>(null);

  const text = query ?? (selectedItem ? getLabel(selectedItem) : "");
  const results = useMemo(() => limitResults(filter(items, query ?? "")), [filter, items, query]);
  const visible = results.visible;
  const active = activeIndex >= 0 && activeIndex < visible.length ? activeIndex : -1;

  // Keep the active option visible while arrowing through a long list.
  useEffect(() => {
    if (!open || active < 0) return;
    listRef.current?.children[active]?.scrollIntoView({ block: "nearest" });
  }, [open, active]);

  function select(item: T) {
    const key = getKey(item);
    if (value === undefined) setInnerValue(key);
    onChange?.(key, item);
    setQuery(null);
    setOpen(false);
    setActiveIndex(-1);
  }

  function handleInput(next: string) {
    setQuery(next);
    setOpen(true);
    setActiveIndex(next.trim() ? 0 : -1);
    if (selectedKey != null) {
      if (value === undefined) setInnerValue(null);
      onChange?.(null, null);
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    switch (event.key) {
      case "ArrowDown":
      case "ArrowUp": {
        event.preventDefault();
        const delta = event.key === "ArrowDown" ? 1 : -1;
        if (!open) {
          setOpen(true);
          setActiveIndex(moveActiveIndex(-1, delta, visible.length));
        } else {
          setActiveIndex(moveActiveIndex(active, delta, visible.length));
        }
        break;
      }
      case "Enter":
        if (open && active >= 0) {
          event.preventDefault();
          select(visible[active]);
        }
        break;
      case "Escape":
        if (open) {
          event.preventDefault();
          setOpen(false);
        } else if (query) {
          event.preventDefault();
          setQuery(null);
        }
        break;
      case "Home":
      case "End":
        if (open && visible.length > 0 && event.altKey) {
          event.preventDefault();
          setActiveIndex(event.key === "Home" ? 0 : visible.length - 1);
        }
        break;
    }
  }

  // Close only when focus leaves the whole widget (input, list and footer).
  function handleBlur(event: FocusEvent<HTMLDivElement>) {
    const next = event.relatedTarget as Node | null;
    if (next && event.currentTarget.contains(next)) return;
    setOpen(false);
    setActiveIndex(-1);
  }

  const showList = open && !disabled;

  return (
    <div className={cn("combobox", className)} onBlur={handleBlur}>
      {name ? <input type="hidden" name={name} value={selectedKey ?? ""} /> : null}
      <input
        type="text"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={showList}
        aria-controls={listId}
        aria-activedescendant={showList && active >= 0 ? optionId(active) : undefined}
        aria-label={rest["aria-label"]}
        {...a11y}
        id={inputId}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="none"
        spellCheck={false}
        enterKeyHint="search"
        autoFocus={autoFocus}
        disabled={disabled}
        placeholder={placeholder}
        value={text}
        onChange={(e) => handleInput(e.target.value)}
        onFocus={(e) => {
          if (selectedItem && query === null) e.currentTarget.select();
        }}
        onClick={() => setOpen(true)}
        onKeyDown={handleKeyDown}
        className="input"
      />
      {showList ? (
        <div className="combobox-popup">
          <ul
            ref={listRef}
            id={listId}
            role="listbox"
            aria-label={rest["aria-label"]}
            aria-labelledby={rest["aria-label"] ? undefined : field?.labelId}
            className="combobox-list"
          >
            {visible.map((item, i) => {
              const key = getKey(item);
              const selected = key === selectedKey;
              const isActive = i === active;
              return (
                <li
                  key={key}
                  id={optionId(i)}
                  role="option"
                  aria-selected={selected}
                  data-active={isActive || undefined}
                  className="combobox-option"
                  // Keep focus in the input so the list doesn't close before the click lands.
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseMove={() => {
                    if (!isActive) setActiveIndex(i);
                  }}
                  onClick={() => select(item)}
                >
                  <div className="min-w-0 flex-1">{renderItem ? renderItem(item, { active: isActive, selected }) : getLabel(item)}</div>
                  {selected ? <Check className="size-4 shrink-0 text-hotend-text" aria-hidden="true" /> : null}
                </li>
              );
            })}
          </ul>
          {visible.length === 0 ? <p className="muted px-3 py-3 text-sm">{emptyText}</p> : null}
          {results.truncated ? (
            <p className="muted border-t border-line px-3 py-2 text-xs">
              Showing {visible.length} of {results.total}. Keep typing to narrow it down.
            </p>
          ) : null}
          {footer ? <div className="border-t border-line p-1.5">{footer}</div> : null}
        </div>
      ) : null}
      <span className="sr-only" aria-live="polite">
        {showList ? (visible.length === 0 ? "No matches" : `${results.total} ${results.total === 1 ? "match" : "matches"}`) : ""}
      </span>
    </div>
  );
}
