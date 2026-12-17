import { useEffect, useRef, useState, type FormEvent, type ChangeEvent } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { Activity, ArrowDownToLine, ArrowUpRight, Bell, Check, ChevronDown, CircleAlert, Download, Droplets, Gauge, History, Play, Plus, Radio, RotateCcw, Search, Send, ShieldCheck, TicketCheck, TriangleAlert, Waves, X, Zap } from "lucide-react";
import type { DailyBalance, Ticket, Role, WaterReading } from "./types";

const blockIds = ["A", "B", "C", "D"] as const;
const issueOptions = [
  ["DRIPPING_TAP", "Dripping tap"], ["LOW_PRESSURE", "Low water pressure"], ["LEAK", "Visible leak"], ["OTHER", "Other"]
] as const;
const inr = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
const dateLabel = (stamp?: number) => stamp ? new Date(stamp).toLocaleDateString("en-IN", { day: "numeric", month: "short" }) : "Just now";
const loadLocal = <T,>(key: string, fallback: T): T => {
  try { const saved = localStorage.getItem(key); return saved ? JSON.parse(saved) as T : fallback; }
  catch { return fallback; }
};
const demoReadings: WaterReading[] = [
  { deviceId: "sump-01", deviceType: "SUMP", levelPercent: 68, flowLpm: 0, timestamp: Date.now() - 18_000 },
  ...blockIds.map((block, index) => ({ deviceId: `oht-${block}`, deviceType: "OHT", block, levelPercent: [74, 62, 88, 34][index], timestamp: Date.now() - (index + 1) * 45_000 })),
  ...blockIds.map((block, index) => ({ deviceId: `riser-${block}`, deviceType: "BLOCK_RISER", block, flowLpm: [28.4, 33.1, 21.8, 41.6][index], timestamp: Date.now() - (index + 1) * 30_000 })),
];
const demoBalance: DailyBalance = { date: new Date(Date.now() - 86_400_000).toISOString().slice(0, 10), inflowLiters: 218_000, distributedLiters: 194_600, storedLiters: 4_800, estimatedLossLiters: 18_600, costSavedInr: 1_400, tankerEquivalent: 18, tankersAvoided: 4, paybackProgressPercent: 12.6 };
const demoTickets: Ticket[] = [
  { ticketId: "WT-24081", residentUid: "resident-demo", flatNo: "302", block: "B", issueType: "LOW_PRESSURE", description: "Low pressure in the kitchen tap since this morning.", status: "ASSIGNED", priority: "NORMAL", assignedStaff: "maintenance-demo", createdAt: Date.now() - 38 * 60_000, SLA_deadline: Date.now() + 82 * 60_000, residentFeedbackRating: null, photoPaths: [] },
  { ticketId: "WT-24076", residentUid: "resident-demo", flatNo: "302", block: "B", issueType: "DRIPPING_TAP", description: "Bathroom basin tap is dripping continuously.", status: "OPEN", priority: "NORMAL", assignedStaff: null, createdAt: Date.now() - 14 * 60_000, SLA_deadline: Date.now() + 106 * 60_000, residentFeedbackRating: null, photoPaths: [] },
];
type ScenarioType = "BURST" | "OVERFLOW" | "NOCTURNAL_LEAK" | "LOW_SUMP" | "LOW_OHT" | "SENSOR_OFFLINE" | "PUMP_FAILURE" | "TANKER_DELAY";
type Scenario = { type: ScenarioType; block: "A" | "B" | "C" | "D" | null; ticketId: string };
const faultLabels: Record<ScenarioType, string> = {
  BURST: "Riser burst detected", OVERFLOW: "Overflow detected", NOCTURNAL_LEAK: "Nocturnal leak detected",
  LOW_SUMP: "Low sump level", LOW_OHT: "Low OHT level", SENSOR_OFFLINE: "Sensor offline",
  PUMP_FAILURE: "Transfer pump failure", TANKER_DELAY: "Tanker supply delayed",
};
type ResponseMethod = { detect: string; isolate: string; repair: string; verify: string; owner: string };
const responseMethods: Record<ScenarioType, ResponseMethod> = {
  BURST: { detect: "Instant local threshold >100 L/min; confirm meter spike and affected riser.", isolate: "Close the affected block isolation valve and stop the nearest transfer source.", repair: "Contain water, inspect joint/pipe, replace damaged section and pressure-test.", verify: "Restore flow; confirm stable pressure and no leakage for 15 minutes.", owner: "Maintenance lead · plumber on site" },
  OVERFLOW: { detect: "OHT float switch or level ≥98% confirms overflow risk.", isolate: "Close OHT inlet valve and stop pump before overflow continues.", repair: "Inspect float switch, valve, inlet and control panel; replace or recalibrate.", verify: "Pump a controlled fill and confirm cut-off, level telemetry and dry overflow line.", owner: "Maintenance lead · electrician" },
  NOCTURNAL_LEAK: { detect: "Compare external riser flow for 15 continuous minutes during low-demand hours.", isolate: "Divide block riser supply into sections; close suspected branch without entering flats.", repair: "Trace the shared riser/valve; repair external pipework and restore metering.", verify: "Run overnight-style flow test until 15-minute discrepancy returns to baseline.", owner: "Maintenance lead · leak survey team" },
  LOW_SUMP: { detect: "Ultrasonic level drops below the site safety threshold.", isolate: "Prevent dry-run damage and keep transfer pumps off.", repair: "Check tanker supply, inlet valve, sump inlet blockage and pump suction.", verify: "Restore a safe level, run pump briefly and confirm stable intake/outflow.", owner: "Operations supervisor · pump technician" },
  LOW_OHT: { detect: "Block OHT sensor reports ≤15% or disagrees with riser flow.", isolate: "Balance pump dispatch to the affected block; conserve supply if pressure falls.", repair: "Inspect float, valve, pump branch and network blockage; restore fill command.", verify: "Fill above 40%, verify cross-check sensor and stable block pressure.", owner: "Maintenance lead · block technician" },
  SENSOR_OFFLINE: { detect: "No heartbeat after 5-minute reporting window or stale timestamp.", isolate: "Mark affected point unverified; use adjacent shared meters as fallback.", repair: "Check power, network, wiring, calibration and reseat the ESP32 interface.", verify: "Receive two consecutive signed readings and compare against the physical value.", owner: "IoT technician · network support" },
  PUMP_FAILURE: { detect: "Low pressure plus stopped riser flow and an abnormal sump/OHT pattern.", isolate: "Lock out failed pump; switch to the duty/standby pump if available.", repair: "Check overload, capacitor, starter, phase supply, impeller and isolation valves.", verify: "Test duty and standby pumps, confirm pressure and no dry-run alarm.", owner: "Licensed electrician · pump vendor" },
  TANKER_DELAY: { detect: "Scheduled tanker window passes with no inlet cumulative volume change.", isolate: "Protect remaining storage and trigger block supply prioritization if needed.", repair: "Confirm supplier dispatch, route, inlet valve readiness and transfer capacity.", verify: "Receive tanker, meter actual delivered volume and update billing/balance totals.", owner: "Facility manager · tanker coordinator" },
};

function App() {
  const [role, setRole] = useState<Role>(() => loadLocal("waterworks.role", "MAINTENANCE"));
  const [readings, setReadings] = useState<WaterReading[]>(demoReadings);
  const [balance] = useState<DailyBalance>(demoBalance);
  const [tickets, setTickets] = useState<Ticket[]>(() => loadLocal("waterworks.tickets", demoTickets).filter((ticket) => !ticket.ticketId.startsWith("WT-AUTO-")));
  const [scenario, setScenario] = useState<Scenario | null>(null);
  const [drillRunning, setDrillRunning] = useState(false);
  const [actionError, setActionError] = useState("");
  const [activeTab, setActiveTab] = useState<"overview" | "tickets" | "history">("overview");
  const [showComplaint, setShowComplaint] = useState(false);
  const [ticketFilter, setTicketFilter] = useState<"ALL" | Ticket["status"]>("ALL");
  const [ticketSearch, setTicketSearch] = useState("");
  const [installPrompt, setInstallPrompt] = useState<{ prompt: () => Promise<void> } | null>(null);

  useEffect(() => { localStorage.setItem("waterworks.role", JSON.stringify(role)); }, [role]);
  useEffect(() => {
    const captureInstallPrompt = (event: Event) => {
      event.preventDefault();
      setInstallPrompt(event as unknown as { prompt: () => Promise<void> });
    };
    window.addEventListener("beforeinstallprompt", captureInstallPrompt);
    return () => window.removeEventListener("beforeinstallprompt", captureInstallPrompt);
  }, []);
  useEffect(() => { localStorage.setItem("waterworks.tickets", JSON.stringify(tickets)); }, [tickets]);
  useEffect(() => {
    if (!drillRunning || !scenario) return;
    const ticketId = scenario.ticketId;
    const assigned = window.setTimeout(() => {
      setTickets((current) => current.map((item) => item.ticketId === ticketId ? { ...item, status: "ASSIGNED", assignedStaff: "maintenance-demo" } : item));
    }, 1600);
    const resolved = window.setTimeout(() => {
      setTickets((current) => current.map((item) => item.ticketId === ticketId ? { ...item, status: "RESOLVED" } : item));
      setReadings((current) => current.map((reading) => {
        if (scenario.type === "BURST" && reading.deviceType === "BLOCK_RISER" && reading.block === scenario.block) return { ...reading, flowLpm: 33.1 };
        if (scenario.type === "OVERFLOW" && reading.deviceType === "OHT" && reading.block === scenario.block) return { ...reading, levelPercent: 72 };
        if (scenario.type === "NOCTURNAL_LEAK" && reading.deviceType === "BLOCK_RISER" && reading.block === scenario.block) return { ...reading, flowLpm: 22.4 };
        if (scenario.type === "LOW_SUMP" && reading.deviceType === "SUMP") return { ...reading, levelPercent: 68 };
        if (scenario.type === "LOW_OHT" && reading.deviceType === "OHT" && reading.block === scenario.block) return { ...reading, levelPercent: 62 };
        if (scenario.type === "PUMP_FAILURE" && reading.deviceType === "SUMP") return { ...reading, levelPercent: 68 };
        if (scenario.type === "TANKER_DELAY" && reading.deviceType === "SUMP") return { ...reading, levelPercent: 68 };
        return reading;
      }));
    }, 3300);
    const closed = window.setTimeout(() => {
      setTickets((current) => current.map((item) => item.ticketId === ticketId ? { ...item, status: "CLOSED" } : item));
      setDrillRunning(false);
    }, 5000);
    return () => { window.clearTimeout(assigned); window.clearTimeout(resolved); window.clearTimeout(closed); };
  }, [drillRunning, scenario?.ticketId]);
  useEffect(() => {
    const timer = window.setInterval(() => {
      setReadings((current) => current.map((reading) => ({
        ...reading,
        timestamp: Date.now(),
        ...(reading.levelPercent === undefined ? {} : { levelPercent: Math.min(100, Math.max(12, reading.levelPercent + (Math.random() - 0.5) * 1.4)) }),
        ...(reading.deviceType !== "BLOCK_RISER" || reading.flowLpm === undefined ? {} : { flowLpm: Math.max(4, reading.flowLpm + (Math.random() - 0.5) * 2.4) }),
      })));
    }, 5000);
    return () => window.clearInterval(timer);
  }, []);

  const isResident = role === "RESIDENT";
  const visibleTickets = tickets.filter((ticket) => {
    if (isResident && ticket.residentUid !== "resident-demo") return false;
    const isHistoryTicket = ticket.status === "RESOLVED" || ticket.status === "CLOSED";
    if (activeTab === "history" ? !isHistoryTicket : activeTab === "tickets" && isHistoryTicket) return false;
    if (ticketFilter !== "ALL" && ticket.status !== ticketFilter) return false;
    const needle = ticketSearch.trim().toLowerCase();
    if (!needle) return true;
    return [ticket.ticketId, ticket.description, ticket.issueType, ticket.block, ticket.flatNo].some((value) => String(value ?? "").toLowerCase().includes(needle));
  });
  const monthTankersAvoided = balance.tankersAvoided;
  const title = isResident ? "Resident view" : role === "SUPERVISOR" ? "Operations overview" : "Maintenance desk";
  const ticketFilters = activeTab === "history" ? ["ALL", "RESOLVED", "CLOSED"] as const : ["ALL", "OPEN", "ASSIGNED"] as const;
  const todaySavings = balance?.costSavedInr ?? 0;
  const inflowLiters = balance?.inflowLiters ?? 0;
  const usedLiters = balance?.distributedLiters ?? 0;
  const lostLiters = balance?.estimatedLossLiters ?? 0;
  const balanceScale = Math.max(1, inflowLiters, usedLiters + lostLiters);
  const usedWidth = Math.min(100, usedLiters / balanceScale * 100);
  const lostWidth = Math.min(100 - usedWidth, lostLiters / balanceScale * 100);
  const storedWidth = Math.max(0, 100 - usedWidth - lostWidth);
  const latest = (deviceType: string, block?: string) => readings.find((reading) => reading.deviceType === deviceType && (block ? reading.block === block : true));
  const updateTicket = (ticketId: string, update: Partial<Ticket>) => setTickets((current) => current.map((ticket) => ticket.ticketId === ticketId ? { ...ticket, ...update } : ticket));
  const createTicket = (issueType: Ticket["issueType"], description: string) => {
    const now = Date.now();
    setTickets((current) => [{ ticketId: `WT-${String(now).slice(-6)}`, residentUid: "resident-demo", flatNo: "302", block: "B", issueType, description, status: "OPEN", priority: "NORMAL", assignedStaff: null, createdAt: now, SLA_deadline: now + 2 * 60 * 60_000, residentFeedbackRating: null, photoPaths: [] }, ...current]);
    setActiveTab("tickets");
    setTicketFilter("ALL");
  };
  const runScenario = (type: ScenarioType) => {
    const blockByType: Record<ScenarioType, Scenario["block"]> = {
      BURST: "D", OVERFLOW: "C", NOCTURNAL_LEAK: "A", LOW_SUMP: null, LOW_OHT: "B",
      SENSOR_OFFLINE: "D", PUMP_FAILURE: null, TANKER_DELAY: null,
    };
    const block = blockByType[type];
    const now = Date.now();
    const ticketId = `WT-SIM-${String(now).slice(-6)}`;
    const descriptions: Record<ScenarioType, string> = {
      BURST: `DEMO ALERT: Block ${block} external riser burst detected at 126 L/min.`,
      OVERFLOW: `DEMO ALERT: Block ${block} OHT overflow threshold reached at 99%.`,
      NOCTURNAL_LEAK: `DEMO ALERT: Continuous low flow detected on Block ${block} riser overnight.`,
      LOW_SUMP: "DEMO ALERT: Ground sump level fell below the safe operating threshold.",
      LOW_OHT: `DEMO ALERT: Block ${block} OHT level fell below 15%.`,
      SENSOR_OFFLINE: `DEMO ALERT: Block ${block} riser sensor has stopped reporting.`,
      PUMP_FAILURE: "DEMO ALERT: Transfer pump pressure and flow stopped at the shared pump station.",
      TANKER_DELAY: "DEMO ALERT: Tanker inlet remains empty past the scheduled supply window.",
    };
    setReadings((current) => current.map((reading) => {
      if (type === "BURST" && reading.deviceType === "BLOCK_RISER" && reading.block === block) return { ...reading, flowLpm: 126, timestamp: now };
      if (type === "OVERFLOW" && reading.deviceType === "OHT" && reading.block === block) return { ...reading, levelPercent: 99, timestamp: now };
      if (type === "NOCTURNAL_LEAK" && reading.deviceType === "BLOCK_RISER" && reading.block === block) return { ...reading, flowLpm: 8.6, timestamp: now };
      if (type === "LOW_SUMP" && reading.deviceType === "SUMP") return { ...reading, levelPercent: 11, timestamp: now };
      if (type === "LOW_OHT" && reading.deviceType === "OHT" && reading.block === block) return { ...reading, levelPercent: 11, timestamp: now };
      if (type === "SENSOR_OFFLINE" && reading.deviceType === "BLOCK_RISER" && reading.block === block) return { ...reading, timestamp: now - 35 * 60_000, flowLpm: undefined };
      if (type === "PUMP_FAILURE" && reading.deviceType === "SUMP") return { ...reading, levelPercent: 82, timestamp: now };
      if (type === "TANKER_DELAY" && reading.deviceType === "SUMP") return { ...reading, levelPercent: 18, timestamp: now };
      return reading;
    }));
    setTickets((current) => [{ ticketId, residentUid: null, flatNo: null, block, issueType: "LEAK", description: descriptions[type], status: "OPEN", priority: "HIGH", assignedStaff: null, createdAt: now, SLA_deadline: now + 15 * 60_000, residentFeedbackRating: null, photoPaths: [] }, ...current]);
    setScenario({ type, block, ticketId });
    setDrillRunning(false);
    setActiveTab("overview");
  };

  return <div className="app-shell">
    <aside className="sidebar">
      <a className="brand" href="#overview"><span className="brand-icon"><Droplets size={20} /></span><span>waterworks<small>COMMUNITY / 01</small></span></a>
      <div className="side-section-label">WORKSPACE</div>
      <nav className="side-nav" aria-label="Main navigation">
        <button className={activeTab === "overview" ? "nav-item selected" : "nav-item"} onClick={() => setActiveTab("overview")}><Gauge size={17} /> Overview</button>
        <button className={activeTab === "tickets" ? "nav-item selected" : "nav-item"} onClick={() => { setActiveTab("tickets"); setTicketFilter("ALL"); }}><TicketCheck size={17} /> {isResident ? "My complaints" : "Job queue"}<span className="nav-count">{tickets.filter((item) => item.status === "OPEN" || item.status === "ASSIGNED").length}</span></button>
        <button className={activeTab === "history" ? "nav-item selected" : "nav-item"} onClick={() => { setActiveTab("history"); setTicketFilter("ALL"); }}><History size={17} /> History<span className="nav-count">{tickets.filter((item) => item.status === "RESOLVED" || item.status === "CLOSED").length}</span></button>
      </nav>
      <div className="sidebar-bottom">
        <div className="privacy-note"><ShieldCheck size={17} /><span><b>Shared meters only</b><small>No inside-flat monitoring</small></span></div>
        <label className="demo-role-switch">PREVIEW AS<select value={role} onChange={(event) => setRole(event.target.value as Role)}><option value="MAINTENANCE">Maintenance staff</option><option value="RESIDENT">Resident · Block B / 302</option><option value="SUPERVISOR">RWA supervisor</option></select></label>
      </div>
    </aside>

    <main className="main-area">
      <header className="topbar"><div className="breadcrumb">COMMUNITY SYSTEM <span>/</span> {title.toUpperCase()}</div><div className="topbar-right"><span className="demo-mode-label"><Bell size={12} /> DEMO / NO LIVE DATA</span>{installPrompt && <button className="header-install-button" onClick={async () => { await installPrompt.prompt(); setInstallPrompt(null); }}><Download size={13} /> Install</button>}<span className="top-date">{new Date().toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" })}</span></div></header>
      <div className="page-content">
        <section className="page-heading"><div><p className="eyebrow">WATER / OPERATIONS</p><h1>{activeTab === "tickets" ? (isResident ? "Your complaints" : "Service queue") : activeTab === "history" ? "Ticket history" : isResident ? "Your community, in flow." : "Water system overview."}</h1><p className="heading-sub">{activeTab === "tickets" ? "Keep every water issue moving toward a fix." : activeTab === "history" ? "Resolved and closed tickets, in one place." : "Shared infrastructure across Blocks A, B, C and D."}</p></div>
          {isResident && <button className="button button-dark" onClick={() => setShowComplaint(true)}><Plus size={17} /> Raise complaint</button>}
        </section>
        <div className="prototype-notice" role="note"><strong>Prototype / simulated data</strong><span>Sample readings and tickets only. No meters, gateway, Firebase feed, SMS, or staff alerts are connected.</span></div>
        {actionError && <div className="inline-error" role="alert"><CircleAlert size={16} /> {actionError}<button onClick={() => setActionError("")} aria-label="Dismiss"><X size={15} /></button></div>}

        {activeTab === "overview" && <>
          <SolutionSpotlight scenario={scenario} ticket={scenario ? tickets.find((ticket) => ticket.ticketId === scenario.ticketId) : undefined} drillRunning={drillRunning} onRunScenario={runScenario} onStartDrill={() => scenario && setDrillRunning(true)} onReset={() => { setScenario(null); setDrillRunning(false); setReadings(demoReadings); }} onOpenTicket={() => { setActiveTab("tickets"); setTicketFilter("ALL"); }} />
          <WhatIfPrivacyCard />
          <Infrastructure3D readings={readings} scenario={scenario} />
          <section className="stat-grid" aria-label="Daily water summary">
            <article className="stat-card balance-card"><div className="stat-top"><span>ILLUSTRATIVE WATER BALANCE</span><span className="stat-icon aqua"><ArrowDownToLine size={17} /></span></div><div className="stat-value">{inr.format(todaySavings)}</div><div className="stat-foot"><span className="up-mark"><ArrowUpRight size={14} /></span>Sample estimate; not calculated from live readings</div><div className="balance-gauge" role="img" aria-label={`Sample inflow ${Math.round(inflowLiters)} liters, used ${Math.round(usedLiters)} liters, estimated loss ${Math.round(lostLiters)} liters`}><span className="gauge-used" style={{ width: `${usedWidth}%` }} /><span className="gauge-lost" style={{ width: `${lostWidth}%` }} /><span className="gauge-stored" style={{ width: `${storedWidth}%` }} /></div><div className="gauge-legend"><span><i className="legend-inflow" /> In {Math.round(inflowLiters).toLocaleString("en-IN")} L</span><span><i className="legend-used" /> Used {Math.round(usedLiters).toLocaleString("en-IN")} L</span><span><i className="legend-lost" /> Lost {Math.round(lostLiters).toLocaleString("en-IN")} L</span></div><div className="bar-caption"><span>Illustrative payback</span><b>{(balance?.paybackProgressPercent ?? 0).toFixed(1)}%</b><span className="month-avoided">{monthTankersAvoided} sample avoided</span></div></article>
            <article className="stat-card"><div className="stat-top"><span>SAMPLE WATER IN / DAY</span><span className="stat-icon green"><ArrowDownToLine size={17} /></span></div><div className="stat-value">{Math.round(inflowLiters).toLocaleString("en-IN")}<small> L</small></div><div className="stat-foot">Illustrative tanker inlet reading</div><div className="stat-rule"><span style={{ width: `${Math.min(100, Math.round(inflowLiters / 240000 * 100))}%` }} /></div></article>
            <article className="stat-card"><div className="stat-top"><span>SAMPLE ESTIMATED LOSS</span><span className="stat-icon coral"><Activity size={17} /></span></div><div className="stat-value">{Math.round(balance?.estimatedLossLiters ?? 0).toLocaleString("en-IN")}<small> L</small></div><div className="stat-foot"><span className="loss-rate">{balance?.inflowLiters ? `${((balance.estimatedLossLiters / balance.inflowLiters) * 100).toFixed(1)}%` : "—"}</span> illustrative balance difference</div><div className="stat-rule loss-rule"><span style={{ width: `${Math.min(100, balance?.inflowLiters ? balance.estimatedLossLiters / balance.inflowLiters * 100 : 0)}%` }} /></div></article>
          </section>
          <div className="section-heading"><div><span className="section-index">01</span><h2>Sample tank status</h2></div><span className="section-meta">SIMULATED / {isResident ? "site summary" : "5 monitored points"}</span></div>
          <section className="tank-grid">
            <TankCard label="Sump" reading={latest("SUMP")} className="sump-card" resident={isResident} />
            {blockIds.map((block) => <TankCard key={block} label={`Block ${block}`} reading={latest("OHT", block)} resident={isResident} />)}
          </section>
          <FlowDiagram readings={readings} />
          <section className="monitor-row">
            <div className="monitor-heading"><div><span className="section-index">03</span><h2>External leak monitor</h2></div><p>Shared risers only. No sensors inside individual flats.</p></div>
            {isResident ? <div className="resident-meter-note"><ShieldCheck size={20} /><span>Block riser monitoring is active. Individual flat water use is not collected.</span></div> : <div className="riser-grid">{blockIds.map((block) => <RiserCard key={block} block={block} reading={latest("BLOCK_RISER", block)} />)}</div>}
          </section>
        </>}

        {(activeTab === "tickets" || activeTab === "history") && <><section className="ticket-toolbar" aria-label="Ticket filters"><label className="ticket-search"><Search size={14} /><input value={ticketSearch} onChange={(event) => setTicketSearch(event.target.value)} placeholder="Search ticket, block or flat" /></label><div className="ticket-filter-tabs" role="group" aria-label="Filter tickets">{ticketFilters.map((filter) => <button key={filter} className={ticketFilter === filter ? "active" : ""} onClick={() => setTicketFilter(filter)}>{filter === "ALL" ? "All" : filter.toLowerCase()}</button>)}</div></section><section className="ticket-list">{visibleTickets.length === 0 ? <div className="empty-state"><span><TicketCheck size={22} /></span><h2>{activeTab === "history" ? "No ticket history yet" : "No active tickets"}</h2><p>{activeTab === "history" ? "Tickets will appear here once they are resolved or closed." : isResident ? "When you report a water issue, its progress will appear here." : "New complaints will appear here as they are submitted."}</p>{isResident && activeTab === "tickets" && <button className="button button-dark" onClick={() => setShowComplaint(true)}><Plus size={16} /> Raise complaint</button>}</div> : visibleTickets.map((ticket) => <TicketRow key={ticket.ticketId} ticket={ticket} resident={isResident} onStatusChange={(status) => updateTicket(ticket.ticketId, { status, assignedStaff: status === "ASSIGNED" ? "maintenance-demo" : ticket.assignedStaff })} onRating={(rating) => updateTicket(ticket.ticketId, { residentFeedbackRating: rating })} onPhoto={(photoName) => updateTicket(ticket.ticketId, { photoPaths: [...ticket.photoPaths, photoName] })} onError={setActionError} />)}</section></>}

        <footer className="page-footer"><span>WATERWORKS / COMMUNITY INFRASTRUCTURE</span><span>200 HOMES <i /> 4 BLOCKS <i /> SHARED SYSTEM</span></footer>
      </div>
    </main>
    {showComplaint && <ComplaintModal onClose={() => setShowComplaint(false)} onSubmit={createTicket} />}
  </div>;
}

function TankCard({ label, reading, className = "", resident }: { label: string; reading?: WaterReading; className?: string; resident: boolean }) {
  const level = reading?.levelPercent;
  const state = level === undefined ? "offline" : level < 20 ? "low" : level < 40 || level >= 90 ? "watch" : "good";
  return <article className={`tank-card ${className}`}>
    <div className="tank-top"><span className="tank-name">{label}</span><span className={`status-pill ${state}`}><i />{state === "good" ? "Normal" : state === "watch" ? "Monitor" : state === "low" ? "Low" : "No data"}</span></div>
    <div className="tank-reading">{level === undefined ? "--" : Math.round(level)}<small>%</small></div>
    <div className="tank-graphic"><div className="tank-wave" style={{ height: `${Math.max(3, level ?? 0)}%` }}><span /></div><span className="tank-tick tick-one" /><span className="tank-tick tick-two" /><span className="tank-tick tick-three" /></div>
    <div className="tank-bottom"><span>{resident ? "Last shared reading" : reading ? new Date(reading.timestamp).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }) : "Awaiting reading"}</span><Waves size={15} /></div>
  </article>;
}

function RiserCard({ block, reading }: { block: string; reading?: WaterReading }) {
  const rate = reading?.flowLpm;
  const alarm = rate !== undefined && rate > 100;
  return <article className={`riser-card ${alarm ? "riser-alert" : ""}`}><div className="riser-head"><span className="riser-letter">{block}</span><span className={`riser-state ${alarm ? "state-alert" : ""}`}><i />{alarm ? "Simulated alert" : rate === undefined ? "No sample" : "Sample"}</span></div><div className="riser-number">{rate === undefined ? "--" : rate.toFixed(1)}<small> L/min</small></div><div className="riser-track"><span style={{ width: `${Math.min(100, rate === undefined ? 0 : rate)}%` }} /></div><div className="riser-foot"><span>External block riser</span><span>{reading ? "DEMO" : "NO SAMPLE"}</span></div></article>;
}

function Infrastructure3D({ readings, scenario }: { readings: WaterReading[]; scenario: Scenario | null }) {
  const mountRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const ohtRef = useRef<Record<string, THREE.Mesh>>({});
  const riserRef = useRef<Record<string, THREE.Mesh>>({});
  const alertRef = useRef<THREE.Mesh | null>(null);
  const readingsRef = useRef(readings);
  readingsRef.current = readings;

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#edf3ef");
    sceneRef.current = scene;

    const camera = new THREE.PerspectiveCamera(36, mount.clientWidth / mount.clientHeight, 0.1, 100);
    camera.position.set(18, 15, 21);

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(mount.clientWidth, mount.clientHeight);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    mount.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;
    controls.target.set(0, 1.4, 0);
    controls.minDistance = 16;
    controls.maxDistance = 34;
    controls.maxPolarAngle = Math.PI * 0.48;

    scene.add(new THREE.HemisphereLight("#ffffff", "#91a99b", 2.1));
    const sun = new THREE.DirectionalLight("#fff7df", 3.2);
    sun.position.set(-7, 14, 8);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    sun.shadow.camera.left = -14;
    sun.shadow.camera.right = 14;
    sun.shadow.camera.top = 14;
    sun.shadow.camera.bottom = -14;
    scene.add(sun);

    const ground = new THREE.Mesh(
      new THREE.BoxGeometry(22, 0.18, 15),
      new THREE.MeshStandardMaterial({ color: "#dfe8e1", roughness: 0.95 }),
    );
    ground.position.set(0, -0.12, 0);
    ground.receiveShadow = true;
    scene.add(ground);

    const grid = new THREE.GridHelper(22, 22, "#bccbc1", "#cbd6ce");
    grid.position.set(0, -0.02, 0);
    scene.add(grid);

    const makeBox = (width: number, height: number, depth: number, color: string, position: THREE.Vector3) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), new THREE.MeshStandardMaterial({ color, roughness: 0.7 }));
      mesh.position.copy(position);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      scene.add(mesh);
      return mesh;
    };

    const makeCylinder = (radius: number, height: number, color: string, position: THREE.Vector3) => {
      const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, height, 20), new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0.05 }));
      mesh.position.copy(position);
      mesh.castShadow = true;
      scene.add(mesh);
      return mesh;
    };

    const makePipe = (from: THREE.Vector3, to: THREE.Vector3, radius = 0.09, color = "#4f9e82") => {
      const direction = new THREE.Vector3().subVectors(to, from);
      const length = direction.length();
      const pipe = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, length, 10), new THREE.MeshStandardMaterial({ color, metalness: 0.15, roughness: 0.5 }));
      pipe.position.copy(from).add(to).multiplyScalar(0.5);
      pipe.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.normalize());
      pipe.castShadow = true;
      scene.add(pipe);
      return pipe;
    };

    const makeLabel = (text: string, position: THREE.Vector3, accent = "#244a3d") => {
      const canvas = document.createElement("canvas");
      canvas.width = 512;
      canvas.height = 128;
      const context = canvas.getContext("2d");
      if (context) {
        context.fillStyle = "rgba(255,255,255,.92)";
        context.beginPath();
        context.roundRect(6, 6, 500, 116, 18);
        context.fill();
        context.fillStyle = accent;
        context.font = "600 34px DM Sans, sans-serif";
        context.textAlign = "center";
        context.fillText(text, 256, 79);
      }
      const texture = new THREE.CanvasTexture(canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false }));
      sprite.position.copy(position);
      sprite.scale.set(2.5, 0.625, 1);
      scene.add(sprite);
      return sprite;
    };

    const pipeRadius = 0.075;

    // Tanker truck and metered inlet.
    makeBox(2.1, 0.7, 1.25, "#5e8da0", new THREE.Vector3(-9.0, 0.75, 0));
    makeBox(0.95, 1.0, 1.15, "#83b2c1", new THREE.Vector3(-10.25, 0.9, 0));
    makeBox(0.62, 0.38, 0.04, "#dce9e8", new THREE.Vector3(-10.25, 1.02, 0.59));
    const tankerBody = makeCylinder(0.58, 2.7, "#c8d7d2", new THREE.Vector3(-7.35, 1.0, 0));
    tankerBody.rotation.z = Math.PI / 2;
    makeCylinder(0.12, 0.08, "#5c756d", new THREE.Vector3(-6.0, 0.75, 0));
    [-10.0, -8.7, -6.5].forEach((x) => {
      makeCylinder(0.28, 0.16, "#344b48", new THREE.Vector3(x, 0.25, 0.68));
      makeCylinder(0.28, 0.16, "#344b48", new THREE.Vector3(x, 0.25, -0.68));
    });
    makeLabel("TANKER / INLET METER", new THREE.Vector3(-8.1, 2.1, 0));

    // Open underground sump with visible water level.
    makeBox(2.5, 0.12, 2.5, "#607c70", new THREE.Vector3(-4.65, 0.12, 0));
    makeBox(2.5, 1.0, 0.14, "#829c8e", new THREE.Vector3(-4.65, 0.62, 1.18));
    makeBox(2.5, 1.0, 0.14, "#829c8e", new THREE.Vector3(-4.65, 0.62, -1.18));
    makeBox(0.14, 1.0, 2.22, "#829c8e", new THREE.Vector3(-5.83, 0.62, 0));
    makeBox(0.14, 1.0, 2.22, "#829c8e", new THREE.Vector3(-3.47, 0.62, 0));
    const sumpWater = makeBox(2.16, 0.58, 2.16, "#58aecd", new THREE.Vector3(-4.65, 0.47, 0));
    sumpWater.scale.y = 0.68;
    makeLabel("UNDERGROUND SUMP", new THREE.Vector3(-4.65, 1.75, 0));
    makePipe(new THREE.Vector3(-6.0, 0.48, 0), new THREE.Vector3(-5.9, 0.48, 0), pipeRadius, "#d6a957");

    // Pump station links storage to the shared block distribution main.
    makeBox(1.8, 0.24, 1.55, "#82968c", new THREE.Vector3(-1.9, 0.12, 0));
    [-2.35, -1.45].forEach((x) => {
      const pump = makeCylinder(0.27, 0.76, "#6f8e80", new THREE.Vector3(x, 0.62, 0));
      pump.rotation.z = Math.PI / 2;
      makeCylinder(0.15, 0.13, "#b2c5ba", new THREE.Vector3(x + 0.42, 0.62, 0));
    });
    makeLabel("TRANSFER PUMPS", new THREE.Vector3(-1.9, 1.6, 0));
    makePipe(new THREE.Vector3(-3.45, 0.45, 0), new THREE.Vector3(-2.8, 0.45, 0), pipeRadius);
    makePipe(new THREE.Vector3(-1.05, 0.45, 0), new THREE.Vector3(8.35, 0.45, 0), pipeRadius);

    // Four apartment blocks with rooftop tanks and accessible external risers.
    const blockPositions: Record<string, THREE.Vector3> = {
      A: new THREE.Vector3(2.6, 0, -3.2),
      B: new THREE.Vector3(6.6, 0, -3.2),
      C: new THREE.Vector3(2.6, 0, 3.2),
      D: new THREE.Vector3(6.6, 0, 3.2),
    };
    blockIds.forEach((block) => {
      const base = blockPositions[block];
      makeBox(2.2, 3.15, 2.15, "#c2d1c8", new THREE.Vector3(base.x, 1.58, base.z));
      makeBox(2.28, 0.12, 2.23, "#829c8e", new THREE.Vector3(base.x, 3.2, base.z));
      for (let floor = 0; floor < 3; floor += 1) {
        makeBox(0.42, 0.48, 0.035, "#e4eee8", new THREE.Vector3(base.x - 0.55, 0.62 + floor * 0.92, base.z + 1.09));
        makeBox(0.42, 0.48, 0.035, "#e4eee8", new THREE.Vector3(base.x + 0.55, 0.62 + floor * 0.92, base.z + 1.09));
      }

      const tankBaseY = 3.34;
      makeCylinder(0.57, 1.32, "#94b8a7", new THREE.Vector3(base.x + 0.35, tankBaseY + 0.66, base.z));
      const level = readingsRef.current.find((reading) => reading.deviceType === "OHT" && reading.block === block)?.levelPercent ?? 60;
      const waterLevel = level / 100;
      const water = makeCylinder(0.49, 1.12, "#54b8d0", new THREE.Vector3(base.x + 0.35, tankBaseY + 1.12 * waterLevel * 0.5, base.z));
      water.scale.y = waterLevel;
      water.name = `oht-water-${block}`;
      ohtRef.current[block] = water;

      const riserX = base.x - 1.22;
      const riserZ = base.z + 0.65;
      const riser = makeCylinder(0.085, 3.0, "#6d9d89", new THREE.Vector3(riserX, 1.58, riserZ));
      riser.name = `riser-${block}`;
      riserRef.current[block] = riser;
      makePipe(new THREE.Vector3(base.x - 1.22, 0.45, 0), new THREE.Vector3(riserX, 0.45, riserZ), pipeRadius);
      makePipe(new THREE.Vector3(riserX, 3.08, riserZ), new THREE.Vector3(base.x + 0.35, 3.08, base.z), pipeRadius);
      makeLabel(`BLOCK ${block} / OHT`, new THREE.Vector3(base.x, 5.35, base.z), "#52665d");
    });

    makePipe(new THREE.Vector3(-4.65, 0.45, 0), new THREE.Vector3(-2.8, 0.45, 0), pipeRadius);

    // Edge gateway with antenna and status lights; radio/cloud are illustrative.
    makeBox(0.9, 0.68, 0.38, "#607f72", new THREE.Vector3(-0.2, 0.62, 5.35));
    makeBox(0.48, 0.15, 0.04, "#dbe9df", new THREE.Vector3(-0.2, 0.67, 5.56));
    makeCylinder(0.035, 0.9, "#526b61", new THREE.Vector3(-0.2, 1.39, 5.35));
    makeCylinder(0.06, 0.08, "#86bf74", new THREE.Vector3(0.13, 0.66, 5.59));
    makeLabel("IOT EDGE GATEWAY", new THREE.Vector3(-0.2, 2.05, 5.35));

    const particles: THREE.Mesh[] = [];
    for (let index = 0; index < 18; index += 1) {
      const particle = new THREE.Mesh(new THREE.SphereGeometry(0.055, 8, 8), new THREE.MeshBasicMaterial({ color: "#50a58a" }));
      particle.userData.offset = index / 18;
      scene.add(particle);
      particles.push(particle);
    }

    const clock = new THREE.Clock();
    let frame = 0;
    const animate = () => {
      frame = window.requestAnimationFrame(animate);
      const elapsed = clock.getElapsedTime();
      particles.forEach((particle) => {
        const progress = (particle.userData.offset + elapsed * 0.08) % 1;
        const x = progress < 0.3 ? -4.65 + (progress / 0.3) * 1.85 : -2.8 + ((progress - 0.3) / 0.7) * 10.8;
        particle.position.set(x, 0.55, 0);
      });
      Object.entries(riserRef.current).forEach(([block, riser]) => {
        const flow = readingsRef.current.find((reading) => reading.deviceType === "BLOCK_RISER" && reading.block === block)?.flowLpm ?? 0;
        if (riser.material instanceof THREE.MeshStandardMaterial) riser.material.color.set(flow > 100 ? "#df856d" : "#6d9d89");
      });
      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    const resize = () => {
      if (!mount) return;
      camera.aspect = mount.clientWidth / mount.clientHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(mount.clientWidth, mount.clientHeight);
    };
    const observer = new ResizeObserver(resize);
    observer.observe(mount);

    return () => {
      window.cancelAnimationFrame(frame);
      observer.disconnect();
      controls.dispose();
      renderer.dispose();
      mount.removeChild(renderer.domElement);
      scene.clear();
      sceneRef.current = null;
    };
  }, []);

  useEffect(() => {
    readings.forEach((reading) => {
      if (reading.deviceType === "OHT" && reading.block) {
        const tank = ohtRef.current[reading.block];
        if (tank) {
          const level = Math.min(100, Math.max(0, reading.levelPercent ?? 60)) / 100;
          tank.scale.y = level;
          tank.position.y = 3.34 + 1.12 * level * 0.5;
        }
      }
    });
  }, [readings]);

  useEffect(() => {
    if (!sceneRef.current) return;
    if (alertRef.current) {
      sceneRef.current.remove(alertRef.current);
      alertRef.current.geometry.dispose();
      if (alertRef.current.material instanceof THREE.Material) alertRef.current.material.dispose();
      alertRef.current = null;
    }
    if (!scenario) return;
    const blockPositions: Record<string, THREE.Vector3> = {
      A: new THREE.Vector3(2.6, 0, -3.2), B: new THREE.Vector3(6.6, 0, -3.2),
      C: new THREE.Vector3(2.6, 0, 3.2), D: new THREE.Vector3(6.6, 0, 3.2),
    };
    const blockPosition = scenario.block ? blockPositions[scenario.block] : null;
    const isBurst = scenario.type === "BURST";
    const isWaterFault = scenario.type === "LOW_SUMP" || scenario.type === "PUMP_FAILURE" || scenario.type === "TANKER_DELAY";
    const geometry = new THREE.TorusGeometry(isBurst ? 1.05 : 1.4, 0.08, 12, 48);
    const alarmColor = scenario.type === "SENSOR_OFFLINE" ? "#d8a23d" : isBurst ? "#e07d62" : "#d4a04a";
    const material = new THREE.MeshBasicMaterial({ color: alarmColor, transparent: true, opacity: 0.85 });
    const ring = new THREE.Mesh(geometry, material);
    const ringX = isWaterFault ? (scenario.type === "LOW_SUMP" ? -4.65 : -1.9) : blockPosition?.x ?? 2.6;
    const ringY = isWaterFault ? 1.6 : scenario.block ? 3.35 : 1.0;
    ring.position.set(ringX, ringY, isWaterFault ? 0 : blockPosition?.z ?? 0);
    ring.rotation.x = Math.PI / 2;
    sceneRef.current.add(ring);
    alertRef.current = ring;
  }, [scenario]);

  return <section className="scene-section" aria-labelledby="scene-title">
    <div className="scene-heading">
      <div><span className="section-index">01.5</span><h2 id="scene-title">3D infrastructure twin</h2><p>Tanker inlet → underground sump → pumps → four block risers and rooftop tanks</p></div>
      <div className="scene-status">POSTER SYSTEM / SIMULATED</div>
    </div>
    <div className="scene-canvas" ref={mountRef} />
  </section>;
}

function FlowDiagram({ readings }: { readings: WaterReading[] }) {
  const [view, setView] = useState<"water" | "response">("water");
  const findReading = (type: string, block?: string) => readings.find((reading) => reading.deviceType === type && (!block || reading.block === block));
  const sump = findReading("SUMP");

  return <section className="flow-section" aria-labelledby="flow-title">
    <div className="flow-section-head">
      <div><span className="section-index">02</span><h2 id="flow-title">End-to-end flow</h2><p>Shared water route and the monitoring response, in one view.</p></div>
      <div className="flow-switch" role="group" aria-label="Choose flow diagram">
        <button className={view === "water" ? "active" : ""} onClick={() => setView("water")}>Water network</button>
        <button className={view === "response" ? "active" : ""} onClick={() => setView("response")}>Monitoring & response</button>
      </div>
    </div>
    {view === "water" ? <div className="flow-canvas">
      <div className="flow-chain">
        <FlowNode icon={<ArrowDownToLine size={17} />} label="Tanker inlet" value="Shared meter" detail="Measured source" />
        <FlowConnector />
        <FlowNode icon={<Waves size={17} />} label="Ground sump" value={`${Math.round(sump?.levelPercent ?? 0)}% full`} detail="Ultrasonic level" />
        <FlowConnector />
        <FlowNode icon={<Activity size={17} />} label="Transfer pumps" value="Distribution" detail="Shared infrastructure" />
        <FlowConnector />
        <FlowNode icon={<Gauge size={17} />} label="Block outlets" value="4 branches" detail="A · B · C · D" />
      </div>
      <div className="flow-branch-heading"><span>BLOCK</span><span>ROOFTOP STORAGE</span><span>EXTERNAL RISER</span><span>RESIDENT SUPPLY</span></div>
      <div className="flow-branches">{blockIds.map((block) => {
        const oht = findReading("OHT", block);
        const riser = findReading("BLOCK_RISER", block);
        return <div className="flow-branch" key={block}>
          <span className="flow-block">{block}</span>
          <FlowNode compact icon={<Waves size={15} />} label={`Block ${block} OHT`} value={`${Math.round(oht?.levelPercent ?? 0)}%`} detail="Level sensor" />
          <FlowConnector />
          <FlowNode compact icon={<Droplets size={15} />} label={`${block} riser meter`} value={`${(riser?.flowLpm ?? 0).toFixed(1)} L/min`} detail="External pipe only" />
          <FlowConnector />
          <FlowNode compact icon={<ShieldCheck size={15} />} label="Flats supplied" value="No flat meters" detail="Privacy preserved" />
        </div>;
      })}</div>
      <div className="flow-key"><span><i className="key-water" /> Water movement</span><span><i className="key-measure" /> Shared measurement point</span><span className="flow-demo-note">SIMULATED READINGS · refresh every 5 sec</span></div>
    </div> : <div className="flow-canvas response-canvas">
      <div className="flow-chain response-chain">
        <FlowNode icon={<Gauge size={17} />} label="Shared sensors" value="10 monitoring points" detail="Flow + tank levels" />
        <FlowConnector />
        <FlowNode icon={<Activity size={17} />} label="ESP32 nodes" value="Local thresholds" detail="Burst / overflow" />
        <FlowConnector />
        <FlowNode icon={<ArrowUpRight size={17} />} label="Uplink" value="LoRa / GSM target" detail="Current firmware: Wi-Fi / HTTPS" />
        <FlowConnector />
        <FlowNode icon={<CircleAlert size={17} />} label="Detection rules" value="Compare shared totals" detail="Loss / level alerts" />
      </div>
      <div className="response-branches">
        <FlowNode icon={<Activity size={17} />} label="Maintenance alert" value="Target under 15 min" detail="Acknowledge + resolve" />
        <FlowNode icon={<TicketCheck size={17} />} label="Service ticket" value="Auto or resident raised" detail="SLA timer + job queue" />
        <FlowNode icon={<ShieldCheck size={17} />} label="Resident update" value="Ticket lifecycle" detail="Track fix + rate service" />
      </div>
      <div className="flow-key"><span><i className="key-measure" /> Sensor / data path</span><span><i className="key-alert" /> Alert and service response</span><span className="flow-demo-note">Cloud delivery is not connected in this local demo</span></div>
    </div>}
  </section>;
}

function SolutionSpotlight({ scenario, ticket, drillRunning, onRunScenario, onStartDrill, onReset, onOpenTicket }: { scenario: Scenario | null; ticket?: Ticket; drillRunning: boolean; onRunScenario: (type: ScenarioType) => void; onStartDrill: () => void; onReset: () => void; onOpenTicket: () => void }) {
  const ticketStatus = ticket?.status ?? "OPEN";
  const acknowledged = ["ASSIGNED", "RESOLVED", "CLOSED"].includes(ticketStatus);
  const resolved = ["RESOLVED", "CLOSED"].includes(ticketStatus);
  return <section className="solution-spotlight" aria-labelledby="solution-title">
    <div className="solution-main">
      <div className="solution-copy">
        <div className="solution-kicker"><span className="solution-live"><i /> SIMULATED DEMO</span><span>THE SOLUTION</span></div>
        <h2 id="solution-title">Catch the leak at the riser.<br />Get the right person moving.</h2>
        <p>Shared sensors spot abnormal flow or tank levels, create a timed service ticket, and keep residents in the loop. No meters inside flats.</p>
        <div className="solution-proof"><span><b>4</b> block risers</span><span><b>5 min</b> routine readings</span><span><b>&lt;15 min</b> alert target</span></div>
      </div>
      <div className="scenario-console fault-console">
        <div className="scenario-console-head"><span>RUN A SIMULATED FAULT DRILL</span><span className="demo-chip">SIMULATED</span></div>
        <div className="fault-grid">
          <button className="fault-button burst-button" onClick={() => onRunScenario("BURST")}><Zap size={14} /><span><b>Riser burst</b><small>126 L/min</small></span></button>
          <button className="fault-button overflow-button" onClick={() => onRunScenario("OVERFLOW")}><Waves size={14} /><span><b>OHT overflow</b><small>99% level</small></span></button>
          <button className="fault-button" onClick={() => onRunScenario("NOCTURNAL_LEAK")}><Activity size={14} /><span><b>Nocturnal leak</b><small>Night flow</small></span></button>
          <button className="fault-button" onClick={() => onRunScenario("LOW_SUMP")}><Droplets size={14} /><span><b>Low sump</b><small>Below 15%</small></span></button>
          <button className="fault-button" onClick={() => onRunScenario("LOW_OHT")}><Gauge size={14} /><span><b>Low OHT</b><small>Block B</small></span></button>
          <button className="fault-button" onClick={() => onRunScenario("SENSOR_OFFLINE")}><Radio size={14} /><span><b>Sensor offline</b><small>No telemetry</small></span></button>
          <button className="fault-button" onClick={() => onRunScenario("PUMP_FAILURE")}><Activity size={14} /><span><b>Pump failure</b><small>Zero pressure</small></span></button>
          <button className="fault-button" onClick={() => onRunScenario("TANKER_DELAY")}><ArrowDownToLine size={14} /><span><b>Tanker delay</b><small>Supply missed</small></span></button>
        </div>
        {scenario && <div className="drill-actions"><button className="drill-run" disabled={drillRunning} onClick={onStartDrill}><Play size={13} />{drillRunning ? "Response running" : "Run full response"}</button><button className="drill-reset" onClick={onReset} aria-label="Reset simulation"><RotateCcw size={13} /></button></div>}
      </div>
    </div>
    {scenario && ticket && <div className="scenario-result">
      <div className="scenario-result-title"><span className="scenario-result-icon"><TriangleAlert size={17} /></span><div><b>{faultLabels[scenario.type]}{scenario.block ? ` · Block ${scenario.block}` : ""}</b><small>{ticket.description}</small></div><span className={`scenario-ticket-status ${(ticket.status ?? "OPEN").toLowerCase()}`}>{ticket.status ?? "OPEN"}</span></div>
      <div className="solution-steps" aria-label="Scenario response progress">
        <span className="step-complete"><i><Check size={11} /></i>Sensor triggers alert</span>
        <span className="step-complete"><i><Check size={11} /></i>15-min ticket created</span>
        <span className={acknowledged ? "step-complete" : "step-current"}><i>{acknowledged ? <Check size={11} /> : "3"}</i>Staff acknowledges</span>
        <span className={resolved ? "step-complete" : "step-pending"}><i>{resolved ? <Check size={11} /> : "4"}</i>Fix verified</span>
      </div>
      {!resolved && <button className="scenario-open-ticket" onClick={onOpenTicket}>Open response ticket <ArrowUpRight size={14} /></button>}
      {resolved && <span className="scenario-success"><Check size={14} /> Response complete. The ticket is ready for resident feedback.</span>}
    </div>}
    {scenario && ticket && <div className="response-playbook">
      <div className="playbook-heading"><div><ShieldCheck size={16} /><span><b>Full resolution method</b><small>Shared-infrastructure response plan</small></span></div><span className="playbook-owner">OWNER · {responseMethods[scenario.type].owner}</span></div>
      <div className="playbook-grid">
        <article><span className="playbook-step">01</span><div><b>Detect & confirm</b><p>{responseMethods[scenario.type].detect}</p></div></article>
        <article><span className="playbook-step">02</span><div><b>Isolate safely</b><p>{responseMethods[scenario.type].isolate}</p></div></article>
        <article><span className="playbook-step">03</span><div><b>Repair & restore</b><p>{responseMethods[scenario.type].repair}</p></div></article>
        <article><span className="playbook-step">04</span><div><b>Verify & close</b><p>{responseMethods[scenario.type].verify}</p></div></article>
      </div>
      <div className="conflict-resolution">
        <div><b>Conflict resolution rule</b><span>Measure first, protect safety, and preserve one shared record.</span></div>
        <p><strong>Resident disputes:</strong> show the shared-meter evidence and ETA, not flat-level data. <strong>Staff/vendor disputes:</strong> compare timestamped readings and photos. <strong>Supply disputes:</strong> reconcile tanker receipt, inlet meter and approved log. If owners disagree, the RWA supervisor gives a written decision within the SLA escalation path.</p>
      </div>
    </div>}
  </section>;
}

function WhatIfPrivacyCard() {
  const [answerVisible, setAnswerVisible] = useState(false);
  return <section className="what-if-card" aria-labelledby="what-if-title">
    <div className="what-if-question">
      <span className="what-if-icon" aria-hidden="true">!</span>
      <div>
        <p>WHAT IF…</p>
        <h2 id="what-if-title">Residents refuse in-flat meters for privacy?</h2>
      </div>
    </div>
    <div className="what-if-answer">
      <p>The system does not need flat-level meters to detect or isolate a society-level loss.</p>
      <button className="what-if-button" aria-expanded={answerVisible} onClick={() => setAnswerVisible((visible) => !visible)}>
        {answerVisible ? "Hide the solution" : "Show the solution"}<ArrowUpRight size={14} />
      </button>
    </div>
    {answerVisible && <div className="what-if-proof">
      <article><span>01</span><div><b>Measure the boundaries</b><p>Compare tanker inlet, sump storage, four OHT levels and four external riser totals.</p></div></article>
      <article><span>02</span><div><b>Calculate the difference</b><p>Estimated loss = shared inflow minus external riser delivery minus measured storage change.</p></div></article>
      <article><span>03</span><div><b>Isolate without entry</b><p>Identify the likely block at the external riser; test isolation valves and shared pipe sections only.</p></div></article>
      <article><span>04</span><div><b>Verify with evidence</b><p>Run a 15-minute low-demand or sectional test; close only after stable flow and physical repair evidence.</p></div></article>
    </div>}
  </section>;
}

function FlowNode({ icon, label, value, detail, compact = false }: { icon: React.ReactNode; label: string; value: string; detail: string; compact?: boolean }) {
  return <article className={`flow-node ${compact ? "flow-node-compact" : ""}`}>
    <div className="flow-node-icon">{icon}</div>
    <div className="flow-node-copy"><strong>{label}</strong><span>{value}</span><small>{detail}</small></div>
  </article>;
}

function FlowConnector() {
  return <div className="flow-connector" aria-hidden="true"><span /></div>;
}

function TicketRow({ ticket, resident, onStatusChange, onRating, onPhoto, onError }: { ticket: Ticket; resident: boolean; onStatusChange: (status: Ticket["status"]) => void; onRating: (rating: number) => void; onPhoto: (photoName: string) => void; onError: (message: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [remaining, setRemaining] = useState("");
  useEffect(() => {
    const deadline = ticket.SLA_deadline;
    if (!deadline || ticket.status === "RESOLVED" || ticket.status === "CLOSED") return;
    const update = () => {
      const difference = deadline - Date.now();
      if (difference <= 0) { setRemaining("SLA passed"); return; }
      const minutes = Math.floor(difference / 60_000);
      setRemaining(`${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`);
    };
    update();
    const interval = window.setInterval(update, 30_000);
    return () => window.clearInterval(interval);
  }, [ticket.SLA_deadline, ticket.status]);

  const uploadEvidence = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith("image/") || file.size > 5 * 1024 * 1024) { onError("Choose an image under 5 MB."); return; }
    setBusy(true);
    try {
      onPhoto(file.name);
    } catch { onError("Photo could not be attached."); }
    finally { setBusy(false); event.target.value = ""; }
  };

  const status = ticket.status ?? "OPEN";
  const statusClass = status.toLowerCase();
  return <article className="ticket-row">
    <div className="ticket-main"><span className={`ticket-type-icon ${ticket.priority === "HIGH" ? "priority-high" : ""}`}><Droplets size={17} /></span><div className="ticket-description"><div className="ticket-titleline"><strong>{ticket.issueType.replaceAll("_", " ").toLowerCase()}</strong><span className={`ticket-status ${statusClass}`}>{ticket.status ?? "OPEN"}</span>{ticket.priority === "HIGH" && <span className="priority-label">URGENT</span>}</div><p>{ticket.description}</p><div className="ticket-meta"><span>{ticket.block ? `Block ${ticket.block}${ticket.flatNo ? ` / Flat ${ticket.flatNo}` : ""}` : "System alert"}</span><i /> <span>{dateLabel(ticket.createdAt)}</span><i /> <span>{ticket.ticketId.slice(0, 8)}</span></div></div></div>
    <div className="ticket-actions">{status !== "RESOLVED" && status !== "CLOSED" && remaining && <span className={`sla-clock ${remaining === "SLA passed" ? "expired" : ""}`}><Activity size={14} />{remaining}</span>}
      {!resident && <div className="action-buttons">
        {status === "OPEN" && <button className="button button-outline small-button" disabled={busy} onClick={() => onStatusChange("ASSIGNED")}>Acknowledge</button>}
        {status === "ASSIGNED" && <><label className="button button-outline small-button upload-button">Photo<input type="file" accept="image/*" onChange={uploadEvidence} disabled={busy} /></label><button className="button button-green small-button" disabled={busy} onClick={() => onStatusChange("RESOLVED")}><Check size={14} /> Resolve</button></>}
        {status === "RESOLVED" && <button className="button button-outline small-button" disabled={busy} onClick={() => onStatusChange("CLOSED")}>Close ticket</button>}
      </div>}
      {resident && status === "RESOLVED" && <div className="rating-control" aria-label="Rate this fix">{[1, 2, 3, 4, 5].map((score) => <button key={score} className={(ticket.residentFeedbackRating ?? 0) >= score ? "star active" : "star"} onClick={() => onRating(score)} aria-label={`Rate ${score} out of 5`}>★</button>)}</div>}
    </div>
    {ticket.photoPaths?.length > 0 && <div className="evidence-links">{ticket.photoPaths.length} service photo{ticket.photoPaths.length > 1 ? "s" : ""} attached</div>}
  </article>;
}

function ComplaintModal({ onClose, onSubmit }: { onClose: () => void; onSubmit: (issueType: Ticket["issueType"], description: string) => void }) {
  const [issueType, setIssueType] = useState<(typeof issueOptions)[number][0]>("LEAK");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    onSubmit(issueType, description.trim());
    setBusy(false);
    onClose();
  };
  return <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}><section className="complaint-modal" role="dialog" aria-modal="true" aria-labelledby="complaint-title">
    <div className="modal-head"><span className="modal-icon"><Send size={18} /></span><button className="icon-button" onClick={onClose} aria-label="Close"><X size={19} /></button></div>
    <p className="eyebrow">RESIDENT SERVICE / NEW</p><h2 id="complaint-title">What needs attention?</h2><p className="modal-copy">Demo ticket for Block B, Flat 302.</p>
    <form onSubmit={submit} className="complaint-form"><label>Issue type<select value={issueType} onChange={(event) => setIssueType(event.target.value as typeof issueType)}>{issueOptions.map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select><ChevronDown className="select-chevron" size={15} /></label><label>Describe the issue<textarea required minLength={5} maxLength={2000} rows={4} value={description} onChange={(event) => setDescription(event.target.value)} placeholder="Where is it, and when did you first notice it?" /></label><div className="privacy-inline"><ShieldCheck size={15} /> This demo saves tickets in this browser only.</div><button className="button button-dark submit-button" disabled={busy || description.trim().length < 5}>{busy ? "Saving..." : "Submit complaint"}<ArrowUpRight size={16} /></button></form>
  </section></div>;
}

export default App;