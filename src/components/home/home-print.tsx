"use client";

import { ArrowLeftRight } from "lucide-react";
import Link from "next/link";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { DURATION, prefersReducedMotion } from "@/components/motion/easing";
import { Figure } from "@/components/motion/rolling-number";
import { PrintEnglish } from "@/components/print-english";
import { StudioView } from "@/components/studio/studio-view";
import { barBackground, SwatchDisc } from "@/components/swatch";
import { firstChoice, openingOf, type HomePrinter } from "@/lib/home/print";
import { cn } from "@/lib/utils";

/** The printer picked last, for the way back to Home. Only ever set by a tap, so never on the server. */
let picked: string | null = null;

const SWAP_MS = 900;
const OPEN_MS = 1700;

/**
 * The print: one printer at a time, as large as it gets. The others are one tap away: as tabs on a
 * phone and from three printers on, else (two printers on desktop) as a small picture beside it.
 * Everything here is a value that changes, nothing is swapped out, so picking a printer lets the
 * scene glide, the digits roll and the bar run. `children` is the column beside it on desktop.
 */
export function HomePrint({ printers, children }: { printers: readonly HomePrinter[]; children?: ReactNode }) {
  const [chosen, setChosen] = useState(picked);
  // Nobody chose: whatever prints now, also when Home comes back from the background.
  const shown = printers.find((p) => p.serial === chosen) ?? firstChoice(printers);
  const words = useRef<HTMLElement>(null);
  const last = useRef(shown.serial);

  // The words change places with one short rise, when the printer does and never for a refresh.
  useLayoutEffect(() => {
    if (last.current === shown.serial) return;
    last.current = shown.serial;
    if (prefersReducedMotion()) return;
    for (const el of words.current?.querySelectorAll("[data-words]") ?? []) {
      el.animate([{ opacity: 0, translate: "0 0.625rem" }, { opacity: 1, translate: "0 0" }], { duration: DURATION.layout, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" });
    }
  }, [shown.serial]);

  const [opened, setOpened] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setOpened(true), OPEN_MS);
    return () => clearTimeout(timer);
  }, []);

  function pick(next: string) {
    picked = next;
    setChosen(next);
  }

  const other = printers.length === 2 ? printers.find((p) => p !== shown)! : null;
  return (
    <div className="home-top" data-printers={Math.min(3, printers.length)}>
      <section aria-label="What is printing" className="home-print" data-opened={opened || undefined} ref={words}>
        {printers.length > 1 ? <Tabs printers={printers} shown={shown.serial} onPick={pick} /> : null}
        <div className="home-hero">
          <StudioView scene={shown.scene} opening={openingOf(shown.scene)} openingMs={OPEN_MS} ms={SWAP_MS} className="home-scene" />
          <div className="home-big" data-word={shown.big.unit ? undefined : ""}>
            <Figure value={shown.big.value} unit={shown.big.unit} label={shown.big.label} />
          </div>
          <div className="home-when" data-words="">
            {shown.when ? <p className="home-ready">{shown.when}</p> : null}
            <p className="home-note">
              {shown.left ? <span className="home-aside">{shown.left}</span> : null}
              <span className="home-aside">{shown.name}</span>
              {shown.note}
            </p>
          </div>
          <h2 className="home-name headline" data-words="">
            {shown.href ? <Link href={shown.href}>{shown.title}</Link> : shown.title}
            <PrintEnglish english={shown.titleEnglish} className="font-normal" />
          </h2>
          {shown.filament ? <Filament filament={shown.filament} /> : null}
        </div>
      </section>
      <div className="home-side">
        {other ? <Peer printer={other} opened={opened} onPick={() => pick(other.serial)} /> : null}
        {children}
      </div>
    </div>
  );
}

function Tabs({ printers, shown, onPick }: { printers: readonly HomePrinter[]; shown: string; onPick: (serial: string) => void }) {
  return (
    <div role="group" aria-label="Printers" className="home-tabs">
      {printers.map((p) => (
        <button
          key={p.serial}
          type="button"
          className="home-tab press"
          aria-pressed={p.serial === shown}
          onClick={(e) => {
            onPick(p.serial);
            // A long name may have stood half outside.
            e.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest", behavior: prefersReducedMotion() ? "auto" : "smooth" });
          }}
        >
          <span className="home-tab-words">
            <span className="home-tab-name">{p.name}</span> <span className="home-tab-time">{p.tab}</span>
          </span>
          <span className="gauge" aria-hidden="true">
            <span
              className="gauge-fill"
              data-tint={p.scene.hexes.length > 0 ? "" : undefined}
              style={{ width: `${p.percent ?? 0}%`, background: p.scene.hexes.length > 0 ? barBackground(p.scene.hexes) : "var(--ink)" }}
            />
          </span>
        </button>
      ))}
    </div>
  );
}

/** What it prints from, in one row that leads to the spool. */
function Filament({ filament: f }: { filament: NonNullable<HomePrinter["filament"]> }) {
  return (
    <Link href={f.href} className="home-filament press" data-words="">
      <SwatchDisc name={f.name} hex={f.hexes} size="md" />
      <span className="min-w-0 flex-[1_1_7rem]">
        <span className="home-strong">{f.name}</span>
        <span className="home-quiet">{f.hexes.length > 0 ? f.hexes.join(" / ") : "No hex"}</span>
      </span>
      <span className="ml-auto text-right">
        <span className="home-strong">{f.value}</span>
        {f.note ? <span className="home-quiet">{f.note}</span> : null}
      </span>
    </Link>
  );
}

/** Closer than the big one: its box has no words to leave room for. */
const PEER = { zoom: 3.8, ty: 1.36 };

/** The second printer, small. A click puts it in the big place. */
function Peer({ printer: p, opened, onPick }: { printer: HomePrinter; opened: boolean; onPick: () => void }) {
  return (
    <button type="button" className="home-peer press" data-opened={opened || undefined} onClick={onPick}>
      <StudioView scene={{ ...p.scene, ...PEER }} ms={SWAP_MS} className="home-peer-scene" />
      <span className="home-peer-line">
        <span className="sr-only">Show </span>
        <span className={cn("home-peer-big", !p.big.unit && "home-peer-word")}>
          <Figure value={p.big.value} unit={p.big.unit} label={p.big.label} />
        </span>
        <span className="min-w-0 flex-1" data-words="">
          <span className="home-strong">{p.name}</span>
          <span className="home-quiet">{p.when ?? p.note}</span>
        </span>
        <span className="home-knob" aria-hidden="true">
          <ArrowLeftRight className="size-[1.1875rem]" strokeWidth={2} />
        </span>
      </span>
    </button>
  );
}
