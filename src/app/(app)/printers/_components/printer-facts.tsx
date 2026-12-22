import { Droplets, Thermometer } from "lucide-react";
import { InstalledLines } from "@/components/accessories/installed-card";
import { humidityText } from "@/components/printer-sync/printer-sync-logic";
import type { PrinterInstalledView } from "@/lib/accessories/service";
import type { UnitView } from "@/lib/printer-sync/view";

/** Under the AMS: the air in it, and what is mounted on the printer. */
export function PrinterFacts({ units, installed }: { units: readonly UnitView[]; installed: PrinterInstalledView | null }) {
  const airs = units
    .map((u) => ({ unit: u, humidity: humidityText(u.humidityLevel, u.humidityPct), temp: u.tempC !== null && u.tempC > 0 ? Math.round(u.tempC) : null }))
    .filter((a) => a.humidity !== null || a.temp !== null);
  if (airs.length === 0 && !installed) return null;
  const several = airs.length > 1;
  return (
    <div className="printers-facts" data-several={several || undefined}>
      {airs.length > 0 ? (
        <div className={several ? "flex flex-col gap-2 lg:gap-3" : undefined}>
          {airs.map(({ unit, humidity, temp }) => (
            <div key={unit.unit}>
              <h3 className="printers-fact-title">{several ? [unit.label, unit.label.startsWith(unit.kindLabel) ? null : unit.kindLabel].filter(Boolean).join(", ") : unit.kindLabel}</h3>
              <div className={several ? "flex flex-wrap gap-x-5" : undefined}>
                {humidity ? (
                  <p className="printers-fact">
                    <Droplets aria-hidden="true" />
                    {humidity}
                  </p>
                ) : null}
                {temp !== null ? (
                  <p className="printers-fact">
                    <Thermometer aria-hidden="true" />
                    {temp} °C
                  </p>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      ) : null}
      {installed ? <InstalledLines printer={installed} returnTo="/printers" /> : null}
    </div>
  );
}
