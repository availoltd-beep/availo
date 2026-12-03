import { BrandBar, Chip } from "@availo/ui";
import { useGate } from "../gate.js";

const hm = (d: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", hour: "2-digit", minute: "2-digit", hour12: false }).format(d);

/** The gate header: the location as the console last set it (US-137), attendant, and whether this phone is online and when it last synced. */
export function GateBar() {
  const g = useGate();
  const lot = g.device.client.current?.location?.name || g.device.client.current?.lotName || "Gate";
  const synced = g.lastSync ? ` · synced ${hm(g.lastSync)}` : "";
  return (
    <BrandBar gate subtitle={`${lot}${g.device.attendantName ? " · " + g.device.attendantName : ""}`}
      right={g.online ? <Chip tone="status" icon="online">Online{synced}</Chip> : <Chip tone="status" icon="offline">Offline{synced}</Chip>} />
  );
}

/** US-138: where to send a driver, from the zones serving their booking. */
export function ZoneDirection({ accessible }: { accessible: boolean }) {
  const g = useGate();
  const zones = (g.device.client.current?.location?.zones ?? []).filter((z) => (z.serves === "accessible") === accessible);
  if (zones.length === 0) return null;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div className="av-kicker">{zones.length === 1 ? "Direct to" : "Direct to one of"}</div>
      {zones.map((z) => (
        <div key={z.code} className={`av-zone${z.serves === "accessible" ? " access" : ""}`}><b>{z.code}</b><span><strong>{z.label}</strong>{z.direction ? <><br />{z.direction}</> : null}</span></div>
      ))}
    </div>
  );
}
