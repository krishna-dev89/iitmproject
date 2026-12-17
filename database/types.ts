export type Block = "A" | "B" | "C" | "D";
export type DeviceType = "TANKER_INLET" | "SUMP" | "BLOCK_RISER" | "OHT";
export type AlertType = "OVERFLOW" | "BURST" | "NOCTURNAL_LEAK" | "LOW_LEVEL";
export type TicketIssueType = "DRIPPING_TAP" | "LOW_PRESSURE" | "LEAK" | "OTHER";
export type TicketStatus = "OPEN" | "ASSIGNED" | "RESOLVED" | "CLOSED";

export interface WaterReading {
  deviceId: string;
  deviceType: DeviceType;
  block?: Block;
  timestamp: number;
  receivedAt: unknown;
  sequence: number;
  flowLpm?: number;
  cumulativeLiters?: number;
  levelPercent?: number;
  distanceMm?: number;
  event?: "OVERFLOW" | "BURST";
  source: "device";
}

export interface DailyWaterBalance {
  date: string;
  inflowLiters: number;
  storedLiters: number;
  distributedLiters: number;
  estimatedLossLiters: number;
  leakageRatePercent: number;
  tankerEquivalent: number;
  costSavedInr: number;
  hardwareBudgetInr: 300000;
  paybackProgressPercent: number;
  calculatedAt: unknown;
}

export interface Alert { alertId: string; type: AlertType; deviceId: string; message: string; status: "OPEN" | "ACKNOWLEDGED" | "RESOLVED"; createdAt: unknown; }

export interface Ticket {
  ticketId: string;
  source: "RESIDENT" | "SYSTEM_ALERT";
  residentUid: string | null;
  flatNo: string | null;
  block: Block | null;
  issueType: TicketIssueType;
  description: string;
  status: TicketStatus;
  priority: "NORMAL" | "HIGH";
  assignedStaff: string | null;
  createdAt: unknown;
  updatedAt: unknown;
  SLA_deadline: unknown;
  residentFeedbackRating: number | null;
  photoPaths: string[];
}